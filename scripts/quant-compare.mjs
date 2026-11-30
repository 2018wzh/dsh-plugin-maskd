/**
 * Compare quantized builds of the privacy-filter model on the same corpus.
 *
 *   node scripts/quant-compare.mjs <modelDir> [<modelDir> …]
 *
 * Each directory must hold config.json, tokenizer.json, viterbi_calibration.json
 * and `privacy-filter-q8.gguf` (the file name the engine expects, whatever the
 * weights actually are). Prints one row per directory: ready time, throughput on
 * a fixed body, and which categories each probe sentence yields, so a narrower
 * quantization can be judged on detection parity rather than size alone.
 *
 * The worker must be installed: set MASKD_E2E_WORKER, or it defaults to
 * <DSH_HOME>/maskd/bin/opf-worker[.exe].
 */
import { createRequire } from 'node:module'
import { copyFileSync, existsSync, linkSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const ADDON = process.env.MASKD_E2E_ADDON
  ?? 'D:/Workspace/maskd/crates/maskd-napi/target/release/maskd_napi.win32-x64.node'
const addon = require(ADDON)

const worker = process.env.MASKD_E2E_WORKER
  ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'maskd', 'bin', process.platform === 'win32' ? 'opf-worker.exe' : 'opf-worker')

const PROBES = [
  ['person', 'Hi, this is Alice Wong from the platform team. I reviewed the invoice and it looks wrong.'],
  ['phone', 'This is Alice Wong. Please call me back on +1 415 555 0132 before Friday.'],
  ['email', 'Please send the signed contract to alice.wong@acme-corp.test and cc the finance team.'],
  ['address', 'The package should go to 88 Market Street, San Francisco, CA 94103, not the office.'],
  ['date', 'The migration window is 2026-03-14 from 02:00 to 04:00, please confirm you can cover it.'],
  ['url', 'The runbook lives at https://internal.acme-corp.test/runbooks/42, bookmark it.'],
  ['account', 'Please transfer the balance to account number 8842 1190 0022 at the end of the month.'],
  ['secret', 'The deploy token is sk-live-9f8e7d6c5b4a3210 and must stay out of the log.'],
  ['person-cn', '你好，我是张伟，负责这次的迁移项目，想确认一下排期。'],
]

const WORDS = ['invoice', 'router', 'migration', 'latency', 'schema', 'pipeline', 'tenant']
const line = (n) => `  case ${n}: return build_${WORDS[n % WORDS.length]}_${(n * 7919) % 100003}(ctx.request.body, ${n % 31});`
const corpus = (chars) => {
  let text = 'Alice Wong from Berlin called about invoice 4471, reach her at +1 415 555 0132 or alice.wong@acme-corp.test.\n'
  for (let n = 0; text.length < chars; n += 1) text += line(n) + '\n'
  return text.slice(0, chars)
}

const body = (text) => Buffer.from(JSON.stringify({
  model: 'm',
  messages: [{ role: 'system', content: 'You are a coding agent.' }, { role: 'user', content: text }],
}))

/** Copy the files the engine wants into a scratch dir and point it at one gguf. */
function variantDir(dir) {
  const target = join(tmpdir(), `maskd-cmp-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(target, { recursive: true })
  const gguf = join(dir, 'privacy-filter-q8.gguf')
  if (!existsSync(gguf)) throw new Error(`no privacy-filter-q8.gguf in ${dir}`)
  // Link, do not copy: these weights are ~1 GB each and temp space is finite.
  for (const name of ['config.json', 'tokenizer.json', 'viterbi_calibration.json']) {
    const source = join(dir, name)
    const fallback = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'maskd', 'models', 'privacy-filter', name)
    copyFileSync(existsSync(source) ? source : fallback, join(target, name))
  }
  linkSync(gguf, join(target, 'privacy-filter-q8.gguf'))
  return target
}

async function waitReady(engine, limitMs) {
  const started = Date.now()
  let state = JSON.parse(engine.opfStatus()).state
  while (state !== 'ready' && Date.now() - started < limitMs) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    await engine.refreshOpfHealth()
    state = JSON.parse(engine.opfStatus()).state
  }
  return { state, ms: Date.now() - started }
}

const results = []
for (const dir of process.argv.slice(2)) {
  const prepared = variantDir(dir)
  const engine = addon.MaskdEngine.open({
    dataDir: join(tmpdir(), `maskd-cmp-db-${Math.random().toString(36).slice(2, 8)}`),
    opfMaxScanTokens: 0,
    inferenceJson: JSON.stringify({
      enabled: true,
      worker_bin: worker,
      model_dir: prepared,
      device: 'cpu',
      normal_workers: 1,
      bulk_workers: 0,
      threads_per_worker: Number(process.env.MASKD_THREADS ?? 12),
    }),
  })

  const ready = await waitReady(engine, 300_000)
  if (ready.state !== 'ready') {
    console.log(`${dir}: not ready (${ready.state}) after ${(ready.ms / 1000).toFixed(1)}s`)
    engine.close()
    continue
  }

  const before = engine.stats()
  const t0 = performance.now()
  const masked = await engine.maskBody('openai_chat', body(corpus(120_000)), 'qcmp', false)
  const elapsed = performance.now() - t0
  const after = engine.stats()
  engine.releaseRestore(masked.restoreToken)

  // Parity on the shared corpus: counts per category, not just "did it fire".
  const corpusCounts = { ...masked.categories }
  const spans = {}
  for (const [label, text] of PROBES) {
    const probe = await engine.maskBody('openai_chat', body(text), 'qcmp-probe', false)
    spans[label] = Object.keys(probe.categories).sort().join(',')
    engine.releaseRestore(probe.restoreToken)
  }
  engine.close()
  rmSync(prepared, { recursive: true, force: true })

  const bytes = statSync(join(dir, 'privacy-filter-q8.gguf')).size
  const forward = after.opfForwardTokens - before.opfForwardTokens
  results.push({
    dir,
    mb: (bytes / 1024 / 1024).toFixed(0),
    readyS: (ready.ms / 1000).toFixed(1),
    scanS: (elapsed / 1000).toFixed(1),
    tokPerS: forward > 0 ? Math.round(forward / (elapsed / 1000)) : 0,
    corpusCounts,
    spans,
  })
  console.log(`${dir}: ${results.at(-1).mb} MB, ready ${results.at(-1).readyS}s, scan ${results.at(-1).scanS}s @ ${results.at(-1).tokPerS} tok/s`)
}

if (results.length > 0) {
  console.log('\ncorpus spans per category (120 KB shared body):')
  for (const row of results) {
    console.log(`  ${row.dir.split(/[\\/]/).pop()}: ${JSON.stringify(row.corpusCounts)}`)
  }
  console.log('\nprobe detection (categories per sentence):')
  const labels = PROBES.map(([label]) => label)
  console.log(['variant', ...labels].join('\t'))
  for (const row of results) {
    console.log([row.dir.split(/[\\/]/).pop(), ...labels.map((label) => row.spans[label] || '-')].join('\t'))
  }
}
