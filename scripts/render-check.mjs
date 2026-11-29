// Render the settings page with a hook shim and check the tree it produces.
//
// The client half is plain `React.createElement` inside a module factory, so a
// tiny fake React is enough to catch the failures that would otherwise only show
// up as a blank page in the browser: a bad hook order, a missing style key, an
// option list built from an undefined field.
//
//   node scripts/render-check.mjs

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** Minimal React stand-in: identity hooks plus a recorded element tree. */
function makeReact() {
  const elements = []
  const createElement = (type, props, ...children) => {
    const element = { type, props: props ?? {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) }
    elements.push(element)
    return element
  }
  return { react: { createElement, Fragment: 'Fragment' }, elements }
}

/** Run the module factory and hand back the plugin object. */
function loadPlugin(react, stateSeed) {
  const calls = { useState: 0 }
  const hooks = {
    createElement: react.createElement,
    Fragment: react.Fragment,
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useState: (initial) => {
      const index = calls.useState++
      const seeded = stateSeed[index]
      const value = seeded !== undefined ? seeded : (typeof initial === 'function' ? initial() : initial)
      return [value, () => {}]
    },
  }
  const registered = []
  const sandbox = {
    __ModuleLoader__: {
      load(definition) {
        const plugin = definition.factory(() => hooks)
        plugin.apply({
          effect: () => {},
          get: () => undefined,
          locale: { register: () => {}, bind: () => (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`) },
          slots: {
            inject: (_name, registration) => registration(),
            register: (options, Component) => {
              registered.push({ slot: options.name, Component })
              return () => {}
            },
          },
        })
      },
    },
    document: { visibilityState: 'visible' },
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  }
  const fn = new Function('window', 'document', 'fetch', 'setInterval', 'clearInterval', 'setTimeout', source)
  fn(sandbox, sandbox.document, sandbox.fetch, () => 1, () => {}, () => 0)
  return { components: new Map(registered.map((entry) => [entry.slot, entry.Component])), calls }
}

/** Every string a tree contains, for coarse assertions. */
function flatten(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) flatten(child, out); return out }
  if (typeof node === 'object' && 'children' in node) {
    for (const child of node.children) flatten(child, out)
  }
  return out
}

let failures = 0
const check = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`) } catch (error) { failures += 1; console.log(`FAIL ${name}: ${error.message}`) }
}

const snapshot = {
  ok: true,
  enabled: true,
  engineReady: true,
  providers: ['ecnu'],
  dataDir: 'C:/tmp/data',
  stats: { requestsMasked: 3, spansMasked: 9, categories: { PHONE: 2, PERSON: 1 }, p50MaskMs: 1, p95MaskMs: 3, restoreErrors: 0 },
  opf: { enabled: true, supported: true, state: 'ready', device: 'cpu', workers: { normal: 1, bulk: 0 }, tokens: 5, forwardTokens: 6, cacheHits: 0, respawns: 0, skipped: 0, modelDir: 'C:/model', workerBin: 'C:/bin/opf-worker.exe', maxScanBytes: 131072 },
  model: { dir: 'C:/model', workerBin: 'C:/bin/opf-worker.exe', ready: true, verified: true, bytes: 1, totalBytes: 1, files: [], download: { active: false, phase: 'complete' } },
  categories: ['PERSON', 'PHONE', 'EMAIL'],
  actionOptions: ['pseudonymize', 'redact', 'hash', 'block', 'allow'],
  settings: {
    enabled: true,
    providers: ['ecnu'],
    maskRequests: true,
    restoreResponses: true,
    detect: { cn: true, common: true, secrets: true, dict: true },
    entityActions: { PHONE: 'redact' },
    allowlist: ['example.com'],
    dictionaryTerms: ['Project Falcon'],
    timeoutMs: 10000,
    maxRequestBytes: 8388608,
    failOpen: true,
    statsRefreshMs: 5000,
    opfEnabled: true,
    opf: { device: 'auto', workers: 1, bulkWorkers: 0, threadsPerWorker: 0, windowTokens: 4096, contextTokensPerSide: 1024, queueDeadlineMs: 2000, bulkThresholdTokens: 32768, maxScanTokens: 131072, modelDir: '', workerBin: '', ggufFilename: 'privacy-filter-q8.gguf' },
  },
}

// Hook order in MaskdTab: refreshMs, data, error, busy, updating, opfBusy,
// downloadBusy, installBusy, installNote, form, dirty, saveState.
const renderPage = (overrides = {}) => {
  const { react } = makeReact()
  // installBusy and installNote sit after downloadBusy.
  const seed = [5000, snapshot, null, false, false, false, false, false, "", snapshot.settings, false, null, false]
  for (const [index, value] of Object.entries(overrides)) seed[Number(index)] = value
  const { components } = loadPlugin(react, seed)
  const Component = components.get('settings.section')
  assert.equal(typeof Component, 'function', 'the plugin registered the settings section')
  const tree = Component({ t: (key) => key })
  return flatten(tree).join('\n')
}

check('the simple view is the default and shows the three groups', () => {
  const text = renderPage()
  // Guards the hook order above: a shifted seed would hide every section.
  assert.match(text, /detail\.engine: ready/)
  assert.match(text, /simple\.title/)
  assert.match(text, /simple\.personal/)
  assert.match(text, /simple\.secrets/)
  assert.match(text, /simple\.network/)
  assert.match(text, /simple\.ai/)
  // The detailed knobs stay out of the way until the user asks for them.
  assert.doesNotMatch(text, /cfg\.groupActions/)
  assert.doesNotMatch(text, /opf\.worker/)
})

check('the advanced view renders every group', () => {
  const text = renderPage({ 12: true })
  assert.match(text, /cfg\.title/)
  assert.match(text, /cfg\.groupDetect/)
  assert.match(text, /cfg\.groupActions/)
  assert.match(text, /cfg\.groupLists/)
  assert.match(text, /cfg\.groupLimits/)
  assert.match(text, /cfg\.groupOpf/)
  // Entity rows come from the snapshot, not a hardcoded list.
  assert.match(text, /PERSON/)
  assert.match(text, /PHONE/)
  assert.match(text, /cfg\.action\.redact/)
})

check('both views survive a missing snapshot', () => {
  for (const seed of [{ 9: null }, { 9: null, 12: true }]) {
    const text = renderPage(seed)
    assert.match(text, /cfg\.loading/)
  }
})

check('a saved notice is rendered, with ignored fields in advanced mode', () => {
  const notice = { ok: true, message: 'cfg.saved', rejected: ['opf.device'] }
  assert.match(renderPage({ 11: notice }), /cfg\.saved/)
  assert.match(renderPage({ 11: notice, 12: true }), /cfg\.rejected/)
})

check('a save error is rendered instead of a page failure', () => {
  const text = renderPage({ 11: { ok: false, message: 'HTTP 400' } })
  assert.match(text, /HTTP 400/)
})


if (failures > 0) {
  console.log(`\n${failures} check(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nall render checks passed')
}
