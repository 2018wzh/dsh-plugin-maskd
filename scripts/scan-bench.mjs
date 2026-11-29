// Measure what the neural detector costs on a realistic request body.
//
//   node scripts/scan-bench.mjs [kib...]        # default: 64 200 900
//
// Requires MASKD_OPF_WORKER and MASKD_OPF_MODEL_DIR, or a worker and model in
// the default `<DSH_HOME>/maskd` layout. Each size is masked twice: the first
// pass pays for every window, the second one only for what the window cache has
// not seen yet — the difference is what a continuing session actually pays.

import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const here = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const addonPath = process.env.MASKD_E2E_ADDON ?? join(here, '..', 'maskd', 'crates', 'maskd-napi', 'target', 'release', 'maskd_napi.win32-x64.node')
const addon = require(addonPath)

const sizes = process.argv.slice(2).map((value) => Number(value)).filter((value) => value > 0)
const targets = sizes.length > 0 ? sizes : [64, 200, 900]

const worker = process.env.MASKD_OPF_WORKER
const modelDir = process.env.MASKD_OPF_MODEL_DIR
const dataDir = mkdtempSync(join(tmpdir(), 'maskd-scan-bench-'))
const engine = addon.MaskdEngine.open({
  dataDir,
  opfMaxScanTokens: 0,
  inferenceJson: JSON.stringify({
    enabled: worker !== undefined && modelDir !== undefined,
    worker_bin: worker,
    model_dir: modelDir,
    device: 'cpu',
    normal_workers: 1,
    bulk_workers: 0,
    threads_per_worker: Number(process.env.MASKD_BENCH_THREADS ?? 8),
  }),
})

/** A code-shaped body with no repetition, so every window is a cache miss. */
const words = ['invoice', 'router', 'migration', 'latency', 'schema', 'pipeline', 'tenant', 'quota', 'billing', 'callback', 'webhook', 'digest', 'throttle', 'backoff', 'cursor', 'facet', 'shard', 'lease', 'ledger', 'replica']

function body(bytes) {
  const lines = ['Alice Wong from Berlin called about invoice 4471.']
  let size = lines[0].length
  let index = 0
  while (size < bytes) {
    const line = `case ${index}: return build_${words[index % words.length]}_${(index * 7919) % 100003}(ctx, ${index % 31}, '${words[(index * 3) % words.length]}-${index}');`
    lines.push(line)
    size += line.length + 1
    index += 1
  }
  const content = lines.join('\n').slice(0, bytes)
  return Buffer.from(JSON.stringify({
    model: 'model',
    messages: [
      { role: 'system', content: 'You are a coding agent.' },
      { role: 'user', content },
    ],
  }))
}

async function warm() {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (JSON.parse(engine.opfStatus()).state === 'ready') return true
    await new Promise((resolve) => setTimeout(resolve, 500))
    await engine.refreshOpfHealth()
  }
  return JSON.parse(engine.opfStatus()).state === 'ready'
}

const ready = await warm()
console.log(`worker: ${ready ? 'ready' : JSON.parse(engine.opfStatus()).state}`, worker ?? '(default path)')
let before = engine.stats()
for (const kib of targets) {
  const payload = body(kib * 1024)
  for (const pass of ['cold', 'warm']) {
    const started = Date.now()
    const masked = await engine.maskBody('openai_chat', payload, `bench-${kib}`, false)
    const elapsed = Date.now() - started
    engine.releaseRestore(masked.restoreToken)
    const stats = engine.stats()
    const forwarded = stats.opfForwardTokens - before.opfForwardTokens
    const cached = stats.opfCacheHits - before.opfCacheHits
    before = stats
    console.log(
      `${String(kib).padStart(4)} KiB ${pass.padEnd(4)} ${(elapsed / 1000).toFixed(1).padStart(6)}s  `
      + `forward=${String(forwarded).padStart(7)}  cachedWindows=${String(cached).padStart(4)}  `
      + `spans=${masked.spans}  categories=${Object.keys(masked.categories).join(',') || 'none'}`,
    )
  }
}
engine.close()
try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* the engine still holds handles on Windows */ }
