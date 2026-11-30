// End-to-end harness for the maskd DSH plugin's host half.
//
// It drives the real plugin module with a minimal Cordis-shaped context, a real
// local upstream that records what it receives, and the real native engine: the
// only thing simulated is the Harness host. Run with:
//
//   node scripts/e2e.mjs
//
// Exits non-zero on the first failed assertion.

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PHONE = '13800138000'
const SECRET = 'sk-proj-9x8y7z6w5v4u3t2s1r'
const TOKEN_HEADER = 'x-dsh-maskd-token'

const dataHome = await mkdtemp(join(tmpdir(), 'maskd-dsh-e2e-'))
process.env.DSH_HOME = dataHome

/** Minimal Cordis-shaped context: effects, events, optional services, routes. */
function makeHost() {
  const listeners = new Map()
  const routes = new Map()
  const disposers = []
  const settingsCalls = []
  const ctx = {
    logger: {
      warn: (...args) => console.error('[warn]', ...args),
      error: (...args) => console.error('[error]', ...args),
    },
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    on(event, listener) {
      listeners.set(event, listener)
      return () => listeners.delete(event)
    },
    inject(_names, callback) { callback(ctx) },
    get(name) {
      if (name === 'settings') {
        return {
          update(ns, patch) {
            settingsCalls.push({ ns, patch })
            return Promise.resolve()
          },
        }
      }
      return undefined
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
  return { ctx, listeners, routes, disposers, settingsCalls }
}

const received = []
const server = createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    received.push({ url: req.url, headers: req.headers, body })
    const match = body.match(/__MASKD_PHONE_[a-z0-9]+__/)
    const alias = match?.[0] ?? 'unknown'
    const event = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: `dialing ${alias} now` } }] })}\n\n`
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    // Split the alias across two writes to exercise placeholder holdback.
    const cut = event.indexOf(alias) + Math.floor(alias.length / 2)
    res.write(event.slice(0, cut))
    setTimeout(() => {
      res.write(event.slice(cut))
      res.end('data: [DONE]\n\n')
    }, 20)
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const host = makeHost()
// Prefer the freshly built addon from the sibling maskd checkout; the shipped
// artefact in `native/` may predate the neural-detector surface. Until the
// harness restarts, the live process keeps the older module mapped.
const builtAddon = process.env.MASKD_E2E_ADDON
  ?? fileURLToPath(new URL('../../maskd/crates/maskd-napi/target/release/maskd_napi.win32-x64.node', import.meta.url))
const hasOpfAddon = existsSync(builtAddon)
if (hasOpfAddon) process.env.MASKD_ADDON_PATH = builtAddon
// The neural model is 1.6 GB, so a populated directory is opt-in: point
// MASKD_E2E_MODEL_DIR at one (and MASKD_E2E_WORKER at a built opf-worker) to
// cover the real detection path.
const modelDir = process.env.MASKD_E2E_MODEL_DIR ?? join(dataHome, 'models', 'privacy-filter')
const workerBin = process.env.MASKD_E2E_WORKER ?? join(dataHome, 'bin', process.platform === 'win32' ? 'opf-worker.exe' : 'opf-worker')
const plugin = await import('../index.js')
plugin.apply(host.ctx, {
  enabled: true,
  providers: ['ecnu', 'deepseek-official'],
  officialHosts: ['localhost'],
  maskRequests: true,
  restoreResponses: true,
  detect: { cn: true, common: true, secrets: true, dict: true },
  entityActions: {},
  allowlist: ['example.com', 'localhost'],
  dictionaryTerms: [],
  timeoutMs: 10000,
  maxRequestBytes: 8 * 1024 * 1024,
  failOpen: true,
  statsRefreshMs: 5000,
  opfEnabled: true,
  opf: {
    device: 'cpu',
    workers: 1,
    bulkWorkers: 0,
    threadsPerWorker: 4,
    modelDir,
    workerBin,
  },
})

const failures = []
const check = (name, body) => {
  try {
    body()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.error(`FAIL ${name}: ${error.message}`)
  }
}

try {
  const headersListener = host.listeners.get('llm-pi-ai/request-headers')
  check('request-headers listener registered', () => assert.equal(typeof headersListener, 'function'))

  const prepared = headersListener(
    { provider: 'ecnu', model: 'ecnu-max', sessionId: 'session-e2e', baseURL: origin },
    new Headers({ authorization: 'Bearer test-key' }),
    () => new Headers({ authorization: 'Bearer test-key' }),
  )
  const token = prepared.get(TOKEN_HEADER)
  check('nonce stamped for a protected provider', () => assert.match(token ?? '', /^[0-9a-f]{32}$/))

  const other = headersListener(
    { provider: 'unlisted-provider', model: 'x', sessionId: 's2', baseURL: origin },
    new Headers(),
    () => new Headers(),
  )
  check('nonce absent for an unprotected provider', () => assert.equal(other.get(TOKEN_HEADER), null))

  const requestBody = JSON.stringify({
    model: 'ecnu-max',
    stream: true,
    messages: [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: `Call ${PHONE} with key ${SECRET}` },
    ],
  })

  const response = await fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: new Headers({
      'content-type': 'application/json',
      authorization: 'Bearer test-key',
      [TOKEN_HEADER]: token,
    }),
    body: requestBody,
  })
  const text = await response.text()

  check('upstream received exactly one request', () => assert.equal(received.length, 1))
  check('upstream never saw the plaintext', () => {
    const body = received[0].body
    assert.ok(!body.includes(PHONE), body)
    assert.ok(!body.includes(SECRET), body)
    assert.ok(body.includes('__MASKD_'), body)
    const parsed = JSON.parse(body)
    assert.equal(parsed.model, 'ecnu-max')
    assert.equal(parsed.messages[1].role, 'user')
  })
  check('internal nonce stripped before dispatch', () => {
    assert.equal(received[0].headers[TOKEN_HEADER], undefined)
    assert.equal(received[0].headers.authorization, 'Bearer test-key')
  })
  check('response aliases restored across chunk boundaries', () => {
    assert.ok(text.includes(PHONE), text)
    assert.ok(!text.includes('__MASKD_'), text)
  })

  const installRoute = host.routes.get('/dsh-maskd/install')
  const statsRoute = host.routes.get('/dsh-maskd/stats')
  check('stats route registered', () => assert.equal(typeof statsRoute?.handler, 'function'))
  check('install route registered and validates its request', async () => {
    assert.equal(typeof installRoute?.handler, 'function')
    const call = (method, body) => new Promise((resolve) => {
      const res = {
        headersSent: false,
        writeHead(status) { this.status = status; this.headersSent = true },
        end(payload) { resolve({ status: this.status, body: payload === undefined ? '' : String(payload) }) },
      }
      installRoute.handler({
        method,
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
        on() {},
        async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(body) },
      }, res, undefined)
    })
    const wrongMethod = await call('GET')
    assert.equal(wrongMethod.status, 405)
    const badBody = await call('POST', JSON.stringify({ what: 'everything' }))
    assert.equal(badBody.status, 400)
  })

  const payload = await new Promise((resolve) => {
    const res = {
      headersSent: false,
      writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true },
      end(body) { resolve({ status: this.status, body: body === undefined ? '' : String(body) }) },
    }
    statsRoute.handler({ method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res, undefined)
  })
  const stats = JSON.parse(payload.body)
  check('stats report the interception', () => {
    assert.equal(payload.status, 200)
    assert.equal(stats.enabled, true)
    assert.equal(stats.engineReady, true)
    assert.equal(stats.installed, true)
    assert.equal(stats.middleware.intercepted, 1)
    assert.ok(stats.stats.requestsMasked >= 1, JSON.stringify(stats.stats))
    assert.ok(stats.stats.spansMasked >= 2, JSON.stringify(stats.stats))
    assert.equal(stats.stats.restoreErrors, 0)
  })

  // A request without a nonce must bypass the middleware untouched.
  const plain = await fetch(`${origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: requestBody,
  })
  await plain.text()
  check('requests without a nonce pass through unchanged', () => {
    assert.equal(received.length, 2)
    assert.ok(received[1].body.includes(PHONE), 'second request must stay plaintext')
  })

  // The official DeepSeek adapter never fires the pi-ai header hook, so its calls
  // are recognised by host instead: no nonce, still masked.
  const beforeOfficial = received.length
  const official = await fetch(`http://localhost:${new URL(origin).port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: requestBody,
  })
  await official.text()
  check('an official-route call without a nonce is masked too', () => {
    assert.equal(official.status, 200)
    assert.equal(received.length, beforeOfficial + 1, 'the upstream must receive the call')
    const upstream = received[received.length - 1].body
    assert.ok(!upstream.includes(PHONE), 'the phone number must not leave unmasked')
    assert.match(upstream, /__MASKD_/)
  })

  // The settings tab's write path: POST the switch through the config route.
  const configRoute = host.routes.get('/dsh-maskd/config')
  check('config route registered', () => assert.equal(typeof configRoute?.handler, 'function'))

  const controlServer = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const route = host.routes.get(pathname)
    if (route === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('no such route')
      return
    }
    route.handler(req, res, undefined)
  })
  await new Promise((resolve) => controlServer.listen(0, '127.0.0.1', resolve))
  const controlOrigin = `http://127.0.0.1:${controlServer.address().port}`
  try {
    const toggled = await fetch(`${controlOrigin}/dsh-maskd/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, providers: ['ecnu', '', 'ecnu-plus'] }),
    })
    const answer = await toggled.json()
    check('config route answers and writes settings', () => {
      assert.equal(toggled.status, 200)
      assert.deepEqual(answer.applied, { enabled: true, providers: ['ecnu', 'ecnu-plus'] })
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    check('settings service received the merged patch', () => {
      assert.deepEqual(host.settingsCalls, [
        { ns: 'maskd', patch: { enabled: true, providers: ['ecnu', 'ecnu-plus'] } },
      ])
    })
    const rejected = await fetch(`${controlOrigin}/dsh-maskd/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    check('config route rejects an empty patch', () => assert.equal(rejected.status, 400))

    // The settings page posts the whole draft; the route validates and clamps it.
    const fullDraft = await fetch(`${controlOrigin}/dsh-maskd/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        detect: { cn: false, common: true, secrets: true, dict: false },
        entityActions: { PERSON: 'redact', PHONE: 'allow' },
        allowlist: ['example.com', '', 'localhost'],
        dictionaryTerms: ['Project Falcon'],
        timeoutMs: 5000,
        maxRequestBytes: 4 * 1024 * 1024,
        failOpen: false,
        statsRefreshMs: 3000,
        opf: { device: 'cpu', workers: 99, bulkWorkers: 5, maxScanTokens: 0, threadsPerWorker: 4 },
        maskRequests: true,
        restoreResponses: false,
      }),
    })
    const fullAnswer = await fullDraft.json()
    check('config route accepts the whole form and clamps it', () => {
      assert.equal(fullDraft.status, 200)
      assert.deepEqual(fullAnswer.applied.detect, { cn: false, common: true, secrets: true, dict: false })
      assert.deepEqual(fullAnswer.applied.entityActions, { PERSON: 'redact', PHONE: 'allow' })
      assert.deepEqual(fullAnswer.applied.allowlist, ['example.com', 'localhost'])
      assert.equal(fullAnswer.applied.timeoutMs, 5000)
      // Above the documented ceilings: workers saturates, bulk workers cap at 1.
      assert.equal(fullAnswer.applied.opf.workers, 8)
      assert.equal(fullAnswer.applied.opf.bulkWorkers, 1)
      assert.equal(fullAnswer.applied.opf.device, 'cpu')
      assert.equal(fullAnswer.applied.opf.maxScanTokens, 0)
      // Unspecified fields keep their current value (merged, not replaced).
      assert.equal(typeof fullAnswer.applied.opf.modelDir, 'string')
    })
    check('clamped patch reached the settings service', () => {
      const call = host.settingsCalls.at(-1)
      assert.equal(call.ns, 'maskd')
      assert.equal(call.patch.opf.workers, 8)
      assert.deepEqual(call.patch.entityActions, { PERSON: 'redact', PHONE: 'allow' })
    })
    const badAction = await fetch(`${controlOrigin}/dsh-maskd/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entityActions: { PERSON: 'banana' } }),
    })
    check('unknown actions are refused with a reason', async () => {
      assert.equal(badAction.status, 400)
      const body = await badAction.json()
      assert.match(String(body.error), /entityActions\.PERSON/)
    })
    const badNumbers = await fetch(`${controlOrigin}/dsh-maskd/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ timeoutMs: 'soon', opf: { device: 'gpu' } }),
    })
    check('non-numeric and unknown enum values are refused', async () => {
      assert.equal(badNumbers.status, 400)
      const body = await badNumbers.json()
      assert.ok(body.rejected.length >= 2, JSON.stringify(body.rejected))
    })

    // ---- neural detector + model provisioning ---------------------------
    const getStats = async () => {
      const collected = await new Promise((resolve) => {
        const res = {
          headersSent: false,
          writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true },
          end(body) { resolve({ status: this.status, body: body === undefined ? '' : String(body) }) },
        }
        statsRoute.handler(
          { method: 'GET', headers: {}, socket: { remoteAddress: '127.0.0.1' } },
          res,
          undefined,
        )
      })
      return JSON.parse(collected.body)
    }

    // The model directory inspection is asynchronous; let it settle once.
    await new Promise((resolve) => setTimeout(resolve, 150))
    let withOpf = await getStats()

    // A populated model directory plus a built worker unlock the real detector.
    const modelPresent = process.env.MASKD_E2E_MODEL_DIR !== undefined
    const workerPresent = process.env.MASKD_E2E_WORKER !== undefined

    // Activation loads 1.6 GB on a libuv thread, so the page reports `starting`
    // until it settles; wait for the terminal state instead of racing it.
    if (modelPresent && workerPresent) {
      for (let attempt = 0; attempt < 200 && withOpf.opf?.state !== 'ready'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250))
        withOpf = await getStats()
      }
    } else {
      for (let attempt = 0; attempt < 60 && withOpf.opf?.state === 'starting'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        withOpf = await getStats()
      }
    }

    check('stats expose the editable configuration', () => {
      assert.equal(typeof withOpf.settings, 'object')
      // The e2e host never reloads on a settings write, so this is the value the
      // engine is actually running with, not the one just posted.
      assert.equal(withOpf.settings.timeoutMs, 10000)
      assert.equal(typeof withOpf.settings.entityActions, 'object')
      assert.ok(withOpf.categories.includes('PERSON'))
      assert.deepEqual(withOpf.actionOptions, ['pseudonymize', 'redact', 'hash', 'block', 'allow'])
    })

    check('neural status is surfaced', () => {
      const opf = withOpf.opf
      assert.equal(opf.enabled, true)
      assert.equal(opf.supported, hasOpfAddon)
      if (!hasOpfAddon) {
        // No rebuilt addon on disk: the shipped module predates OPF and the tab
        // must say so instead of pretending neural detection is configured.
        assert.equal(opf.state, 'stale_addon', JSON.stringify(opf))
        assert.match(String(opf.reason), /restart/)
        return
      }
      if (!modelPresent) {
        assert.equal(opf.state, 'missing_model', JSON.stringify(opf))
      } else if (!workerPresent) {
        assert.equal(opf.state, 'missing_worker', JSON.stringify(opf))
      } else {
        assert.equal(opf.state, 'ready', JSON.stringify(opf))
      }
      assert.equal(opf.errors, 0)
      assert.equal(opf.device, 'cpu')
      assert.deepEqual(opf.workers, { normal: 1, bulk: 0 })
    })

    check('model inspection lists the required files', () => {
      const model = withOpf.model
      assert.equal(model.files.length, 4)
      assert.ok(model.totalBytes > 1_600_000_000, String(model.totalBytes))
      const populated = process.env.MASKD_E2E_MODEL_DIR !== undefined
      assert.equal(model.ready, populated)
      if (populated) assert.equal(model.verified, true)
    })

    if (process.env.MASKD_E2E_MODEL_DIR !== undefined) {
      const started = await fetch(`${controlOrigin}/dsh-maskd/model/prepare`, { method: 'POST' })
      check('prepare starts without touching the network on a populated cache', () => {
        assert.equal(started.status, 202)
      })
      let settled
      for (let attempt = 0; attempt < 50; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        settled = await getStats()
        if (settled.model?.download?.active === false) break
      }
      check('prepare settles as a cache hit', () => {
        assert.equal(settled?.model?.download?.phase, 'complete', JSON.stringify(settled?.model?.download))
      })
      const cancelled = await fetch(`${controlOrigin}/dsh-maskd/model/cancel`, { method: 'POST' })
      check('cancel answers even when nothing is running', async () => assert.equal(cancelled.status, 200))
    }

    if (modelPresent && workerPresent) {
      const opfToken = headersListener(
        { provider: 'ecnu', model: 'ecnu-max', sessionId: 'session-opf', baseURL: origin },
        new Headers({ 'content-type': 'application/json' }),
        () => new Headers({ 'content-type': 'application/json' }),
      ).get(TOKEN_HEADER)
      const opfRequest = JSON.stringify({
        model: 'ecnu-max',
        stream: true,
        messages: [{ role: 'user', content: 'Alice Wong from Berlin asked about the invoice' }],
      })
      const opfResponse = await fetch(`${origin}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [TOKEN_HEADER]: opfToken },
        body: opfRequest,
      })
      await opfResponse.text()
      const afterNeural = await getStats()

      check('the neural detector participates in a real request', () => {
        assert.ok(afterNeural.opf.tokens > 0, JSON.stringify(afterNeural.opf))
        assert.equal(afterNeural.opf.state, 'ready')
      })
      check('a person name is detected by the model', () => {
        assert.ok((afterNeural.stats.categories.PERSON ?? 0) >= 1, JSON.stringify(afterNeural.stats.categories))
      })
    }

    host.settingsCalls.length = 0
    const opfToggle = await fetch(`${controlOrigin}/dsh-maskd/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ opfEnabled: false }),
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    check('the neural switch is written through settings', () => {
      assert.equal(opfToggle.status, 200)
      assert.deepEqual(host.settingsCalls, [{ ns: 'maskd', patch: { opfEnabled: false } }])
    })
  } finally {
    controlServer.close()
  }

  for (const dispose of host.disposers) dispose()
  check('disposal restores the original fetch', () => assert.notEqual(globalThis.fetch?.name, 'maskdFetch'))
} finally {
  server.close()
  await rm(dataHome, { recursive: true, force: true }).catch(() => {})
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nall end-to-end checks passed')
