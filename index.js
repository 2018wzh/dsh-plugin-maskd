/**
 * maskd integration — host half.
 *
 * Installs a scoped `fetch` middleware in the Harness Host that masks provider
 * request bodies before they leave the machine and restores placeholder
 * aliases in the streamed response, using maskd's own detection, vault, and
 * protocol splicing through the native `maskd_napi` engine.
 *
 * Design notes:
 * - No listener, child process, or profile provider edit: interception is
 *   scoped by a per-call nonce that only this plugin's `llm-pi-ai/request-headers`
 *   listener writes, and the middleware removes it before dispatch.
 * - Fail-open: any masking or restoration defect forwards the original request
 *   or response and bumps a counter. Five consecutive defects open a circuit
 *   breaker that uninstalls the middleware until the plugin reloads.
 * - `enabled: false` installs nothing at all.
 */

import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { cpus, homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import z from '@deepseek-ai/schemastery'

import {
  MODEL_FILES,
  MODEL_TOTAL_BYTES,
  inspect as inspectModel,
  modelDirOf,
  prepare as prepareModel,
  workerBinOf,
} from './model.js'

/** Cordis plugin name; the bundle patch row uses the same id. */
export const name = 'maskd'

/** `llm` is optional here (the header listener is the only consumer). */
export const inject = []

/** Per-call header carrying the interception nonce; stripped before dispatch. */
const TOKEN_HEADER = 'x-dsh-maskd-token'

/** Read-only JSON route the settings tab polls. */
const STATS_PATH = '/dsh-maskd/stats'

/** Same-origin route the settings page posts configuration to. */
const CONFIG_PATH = '/dsh-maskd/config'

/** Per-category actions the engine understands, in display order. */
const ENTITY_ACTIONS = ['pseudonymize', 'redact', 'hash', 'block', 'allow']

/** Entity categories the policy form offers. */
const ENTITY_CATEGORIES = [
  'PERSON', 'PHONE', 'EMAIL', 'ADDRESS', 'ID_CARD', 'BANK_CARD', 'CREDIT_CODE',
  'PLATE', 'PASSPORT', 'ACCOUNT', 'URL', 'IP', 'MAC', 'PATH', 'DATE', 'SECRET', 'CUSTOM',
]

/** Numeric enforcement limits, so a form typo cannot starve the engine. */
const CONFIG_LIMITS = {
  timeoutMs: [100, 600_000],
  maxRequestBytes: [1024, 512 * 1024 * 1024],
  statsRefreshMs: [1000, 600_000],
  workers: [1, 8],
  bulkWorkers: [0, 8],
  threadsPerWorker: [0, 64],
  windowTokens: [256, 8192],
  contextTokensPerSide: [0, 4096],
  queueDeadlineMs: [50, 60_000],
  bulkThresholdTokens: [1024, 1_048_576],
  maxScanTokens: [0, 2_000_000],
}

/**
 * Coerce one numeric field into its allowed band.
 * @param value - candidate from the request body.
 * @param band - `[min, max]` pair.
 * @returns the rounded number, or undefined when the value is not numeric.
 */
function clampNumber(value, band) {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return undefined
  return Math.min(band[1], Math.max(band[0], Math.round(parsed)))
}


/** Model provisioning routes. */
const MODEL_PREPARE_PATH = '/dsh-maskd/model/prepare'
const MODEL_CANCEL_PATH = '/dsh-maskd/model/cancel'
const INSTALL_PATH = '/dsh-maskd/install'

/** Where the page fetches binaries from: GitHub resolves `latest` to the newest tag. */
const RELEASE_BASE = 'https://github.com/2018wzh/dsh-plugin-maskd/releases/latest/download'
const PLATFORM_KEY = `${process.platform}-${process.arch}`
const NATIVE_DIR = fileURLToPath(new URL('./native/', import.meta.url))

/** Download a release asset to disk; the bodies are tens of megabytes at most. */
async function fetchInto(url, target) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  writeFileSync(target, Buffer.from(await response.arrayBuffer()))
  return statSync(target).size
}

/** How long the settings tab may wait before a stuck worker is probed again. */
const OPF_PROBE_INTERVAL_MS = 10_000

/** Nonce lifetime; a request that never reaches fetch expires on its own. */
const NONCE_TTL_MS = 5 * 60 * 1000

/** Consecutive middleware defects that disable interception. */
const CIRCUIT_THRESHOLD = 5

/** Plugin configuration. */
export const Config = z.object({
  /** Master switch; `false` installs no interception at all. */
  enabled: z.boolean().default(false),
  /** Provider routes to protect, as named in the `llm-pi-ai` provider table. */
  providers: z.array(z.string()).default(['deepseek-official']),
  /**
   * Hosts the official DeepSeek adapter calls. That route builds its request
   * outside `llm-pi-ai`, so it never fires the header hook the nonce rides on;
   * recognising the endpoint is what lets the same engine protect it.
   */
  officialHosts: z.array(z.string()).default(['api.deepseek.com']),
  /** Mask outbound request bodies. */
  maskRequests: z.boolean().default(true),
  /** Restore aliases in responses. */
  restoreResponses: z.boolean().default(true),
  /** Rule families to run in-process (the ML detector needs maskd's isolated worker). */
  detect: z
    .object({
      cn: z.boolean().default(true),
      common: z.boolean().default(true),
      secrets: z.boolean().default(true),
      dict: z.boolean().default(true),
    })
    .default({}),
  /** Per-category action: pseudonymize, redact, hash, block, or allow. */
  entityActions: z.dict(z.union(['pseudonymize', 'redact', 'hash', 'block', 'allow'])).default({}),
  /** Entities never masked (`example.com` by default, as in maskd). */
  allowlist: z.array(z.string()).default(['example.com', 'localhost']),
  /** Extra dictionary terms to mask as `CUSTOM`. */
  dictionaryTerms: z.array(z.string()).default([]),
  /** Detection budget per request, in milliseconds. */
  timeoutMs: z.natural().default(10000),
  /** Request bodies larger than this bypass masking. */
  maxRequestBytes: z.natural().default(8 * 1024 * 1024),
  /** Forward the untouched request when the engine or middleware fails. */
  failOpen: z.boolean().default(true),
  /** Settings-tab polling interval. */
  statsRefreshMs: z.natural().default(5000),
  /**
   * Neural (OPF) detector master switch. Off by default: the model is 1.6 GB and
   * the worker competes for CPU with the harness itself.
   */
  opfEnabled: z.boolean().default(false),
  /** Neural detector tuning; paths default under the harness home. */
  opf: z
    .object({
      /** `auto`, `cpu`, or `cuda` (CUDA needs a worker built with `-DOPF_CUDA=ON`). */
      device: z.union(['auto', 'cpu', 'cuda']).default('auto'),
      /** Normal-priority worker processes. */
      workers: z.natural().default(1),
      /** Bulk workers used for requests above `bulkThresholdTokens`; 0 keeps one pool. */
      bulkWorkers: z.natural().default(0),
      /** Threads per worker; 0 keeps maskd's default. */
      threadsPerWorker: z.natural().default(0),
      /** Token window handed to the model per inference. */
      windowTokens: z.natural().default(4096),
      /** Context tokens kept on each side of a window. */
      contextTokensPerSide: z.natural().default(1024),
      /** Queue deadline per window, in milliseconds. */
      queueDeadlineMs: z.natural().default(2000),
      /** Token count above which a request uses the bulk pool. */
      bulkThresholdTokens: z.natural().default(32768),
      /** Override the model directory (defaults to `<dataDir>/models/privacy-filter`). */
      modelDir: z.string().default(''),
      /** Override the worker executable (defaults to `<dataDir>/bin/opf-worker`). */
      workerBin: z.string().default(''),
      /** GGUF file name inside the model directory. */
      ggufFilename: z.string().default('privacy-filter-q8.gguf'),
      /**
       * Scanned tokens above which one request skips the neural detector and is
       * masked by the rules only. Counted with the model tokenizer, so the same
       * number means the same work on prose and on code.
       *
       * 128k tokens covers a normal coding turn (the harness system prompt plus a
       * few exchanges) and a moderately long task. Measured on a 24-thread host:
       * 20k tokens scan in ~20 s, 50k in ~50 s, 128k in ~2 min; the window cache
       * makes every later turn cost only the new tail. 0 removes the budget.
       */
      maxScanTokens: z.natural().default(131072),
    })
    .default({}),
})

/**
 * Load the platform addon shipped beside this plugin.
 * @returns the addon module, or an error describing what was missing.
 */
function loadAddon() {
  const require = createRequire(import.meta.url)
  const arch = process.arch
  const platform = process.platform
  const nativeDir = fileURLToPath(new URL('./native/', import.meta.url))
  const override = process.env.MASKD_ADDON_PATH
  const prefix = `maskd_napi.${platform}-${arch}`
  const candidates = []
  if (override !== undefined && override !== '') candidates.push(override)
  // Newest artefact wins: Windows keeps a loaded `.node` mapped until the process
  // exits, so a rebuilt addon lands beside the locked one (`...update.node`) and a
  // plugin reload picks it up without restarting the harness.
  try {
    const fresh = readdirSync(nativeDir)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.node') && !name.includes('.stale.'))
      .map((name) => ({ path: join(nativeDir, name), mtime: statSync(join(nativeDir, name)).mtimeMs }))
      .sort((left, right) => right.mtime - left.mtime)
      .map((entry) => entry.path)
    candidates.push(...fresh)
  } catch {
    // No directory listing (unusual layout): the canonical names below still apply.
  }
  candidates.push(
    join(nativeDir, `${prefix}.node`),
    join(nativeDir, 'maskd_napi.node'),
  )
  const failures = []
  const tried = new Set()
  for (const candidate of candidates) {
    if (tried.has(candidate)) continue
    tried.add(candidate)
    try {
      return { addon: require(candidate), path: candidate }
    } catch (error) {
      failures.push(`${candidate}: ${error?.message ?? String(error)}`)
    }
  }
  return { addon: undefined, error: failures.join('; ') }
}

/**
 * Build the maskd policy document from plugin configuration.
 * @param config - validated plugin configuration.
 * @returns JSON maskd's policy schema accepts.
 */
function policyJsonOf(config) {
  return JSON.stringify({
    enable_cn_rules: config.detect?.cn !== false,
    enable_common_rules: config.detect?.common !== false,
    enable_secrets: config.detect?.secrets !== false,
    enable_dict: config.detect?.dict !== false,
    // The engine owns this gate: it follows `opfEnabled` so the neural spans
    // actually survive policy filtering.
    enable_opf: false,
    timeout_ms: Number(config.timeoutMs) || 10000,
    entity_actions: config.entityActions ?? {},
    allowlist: config.allowlist ?? [],
    dictionary_terms: config.dictionaryTerms ?? [],
  })
}

/**
 * Resolve the neural-detector paths for this harness home.
 * @param config - validated plugin configuration.
 * @param dataDir - engine data directory.
 * @returns model directory and worker executable.
 */
function opfPathsOf(config, dataDir) {
  const opf = config.opf ?? {}
  return {
    modelDir: typeof opf.modelDir === 'string' && opf.modelDir.trim() !== ''
      ? opf.modelDir.trim()
      : modelDirOf(dataDir),
    workerBin: typeof opf.workerBin === 'string' && opf.workerBin.trim() !== ''
      ? opf.workerBin.trim()
      : workerBinOf(dataDir),
    ggufFilename: typeof opf.ggufFilename === 'string' && opf.ggufFilename.trim() !== ''
      ? opf.ggufFilename.trim()
      : 'privacy-filter-q8.gguf',
  }
}

/**
 * Build the addon's `inferenceJson` payload from plugin configuration.
 * @param config - validated plugin configuration.
 * @param dataDir - engine data directory.
 * @returns JSON accepted by the native engine.
 */
function inferenceJsonOf(config, dataDir) {
  const opf = config.opf ?? {}
  const paths = opfPathsOf(config, dataDir)
  const inference = {
    enabled: config.opfEnabled === true,
    worker_bin: paths.workerBin,
    model_dir: paths.modelDir,
    gguf_filename: paths.ggufFilename,
    device: typeof opf.device === 'string' ? opf.device : 'auto',
    normal_workers: Math.max(1, Number(opf.workers) || 1),
    bulk_workers: Math.max(0, Number(opf.bulkWorkers) || 0),
    bulk_threshold_tokens: Math.max(1, Number(opf.bulkThresholdTokens) || 32768),
    window_tokens: Math.max(256, Number(opf.windowTokens) || 4096),
    context_tokens_per_side: Math.max(0, Number(opf.contextTokensPerSide) || 1024),
    queue_deadline_ms: Math.max(100, Number(opf.queueDeadlineMs) || 2000),
  }
  // 0 means "size it for this machine": half the logical CPUs, capped at 16.
  // Measured on a 24-thread host: 8 threads forward 2.2k tokens/s, 16 forward
  // 3.0k, so a wider worker scans a long body proportionally faster.
  const configuredThreads = Number(opf.threadsPerWorker) || 0
  const logical = typeof cpus === 'function' ? cpus().length : 0
  const threads = configuredThreads > 0
    ? configuredThreads
    : Math.min(16, Math.max(4, Math.floor((logical || 8) / 2)))
  inference.threads_per_worker = threads
  return JSON.stringify(inference)
}

/**
 * Mount the integration.
 * @param ctx - the Host plugin context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx, config) {
  const state = {
    enabled: config.enabled === true,
    engineReady: false,
    engineError: undefined,
    addonPath: undefined,
    circuitOpen: false,
    circuitReason: undefined,
    installed: false,
    originalFetch: undefined,
    nonces: new Map(),
    startedAt: Date.now(),
    counters: {
      intercepted: 0,
      skipped: 0,
      middlewareErrors: 0,
      consecutiveErrors: 0,
      lastError: undefined,
    },
    engine: undefined,
    addon: undefined,
    /** True when the loaded addon understands the neural-detector surface. */
    addonSupportsOpf: false,
    /** Last status reported by the addon (JSON-decoded). */
    opfStatus: undefined,
    /** True while the detector is being loaded on a background thread. */
    opfActivating: false,
    /** Why the last activation attempt failed, if it did. */
    opfActivationError: undefined,
    lastOpfProbe: 0,
    opfProbeInFlight: false,
    /** Model directory inspection, refreshed on demand. */
    model: undefined,
    modelCheckedAt: 0,
    /** Background model download state. */
    download: undefined,
    downloadAbort: undefined,
    /** Last online install (addon or worker), so the page can report it. */
    install: undefined,
  }
  const dataDir = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'maskd')
  const providers = new Set(config.providers ?? [])
  const paths = opfPathsOf(config, dataDir)

  // ---- engine -----------------------------------------------------------
  /**
   * Open the engine from whichever addon the loader finds, closing any previous
   * one. Called at activation and again after an online install: Windows keeps a
   * loaded `.node` mapped until the process exits, so the new file lands beside
   * it and the loader prefers the newest one.
   */
  function openEngine() {
    try {
      state.engine?.close?.()
    } catch {
      // Already closed.
    }
    state.engine = undefined
    state.engineReady = false
    const loaded = loadAddon()
    state.addon = loaded.addon
    state.addonPath = loaded.path ?? loaded.error
    // Probe free exports, not prototype members: napi-rs installs class methods in a
    // way that is not reliably reachable through `MaskdEngine.prototype`.
    state.addonSupportsOpf = typeof loaded.addon?.inspectModel === 'function'
      && typeof loaded.addon?.defaultInferenceJson === 'function'
    if (loaded.addon === undefined) {
      state.engineError = `addon unavailable: ${loaded.error}`
      ctx.logger?.warn?.(`maskd: ${state.engineError}`)
      return false
    }
    try {
      state.engine = loaded.addon.MaskdEngine.open({
        dataDir,
        policyJson: policyJsonOf(config),
        // Opening must stay fast: loading 1.6 GB into a worker takes seconds, so
        // the detector is configured afterwards on a libuv thread instead.
        ...(state.addonSupportsOpf
          ? {
            inferenceJson: JSON.stringify({ enabled: false }),
            opfMaxScanTokens: Math.max(0, Number(config.opf?.maxScanTokens) || 0),
          }
          : {}),
      })
      state.engineReady = true
      state.engineError = undefined
      return true
    } catch (error) {
      state.engineError = error?.message ?? String(error)
      ctx.logger?.error?.(`maskd: engine failed to open: ${state.engineError}`)
      return false
    }
  }

  openEngine()

  // ---- neural detector ------------------------------------------------
  /** Read the addon's OPF status, tolerating an addon built before OPF support. */
  const readOpfStatus = () => {
    if (!state.addonSupportsOpf || !state.engineReady) return undefined
    try {
      state.opfStatus = JSON.parse(state.engine.opfStatus())
      return state.opfStatus
    } catch (error) {
      return {
        state: 'failed',
        reason: error?.message ?? String(error),
      }
    }
  }

  /**
   * Probe a `starting` worker pool in the background.
   *
   * The addon loads the model asynchronously after `open`, so the tab sees
   * `starting` until the pool answers. Probing is rate-limited because it wakes
   * the workers.
   */
  const maybeProbeWorkers = () => {
    const status = state.opfStatus
    if (status?.state !== 'starting' || state.opfProbeInFlight) return
    if (Date.now() - state.lastOpfProbe < OPF_PROBE_INTERVAL_MS) return
    if (typeof state.engine?.refreshOpfHealth !== 'function') return
    state.opfProbeInFlight = true
    state.lastOpfProbe = Date.now()
    Promise.resolve(state.engine.refreshOpfHealth())
      .then((json) => {
        state.opfStatus = JSON.parse(json)
      })
      .catch((error) => {
        ctx.logger?.warn?.(`maskd: neural probe failed: ${error?.message ?? String(error)}`)
      })
      .finally(() => {
        state.opfProbeInFlight = false
      })
  }

  /** Inspect the model directory, at most once per two seconds. */
  const inspectModelDir = async (force = false) => {
    if (!force && state.model !== undefined && Date.now() - state.modelCheckedAt < 2000) {
      return state.model
    }
    try {
      state.model = await inspectModel(paths.modelDir)
      state.modelCheckedAt = Date.now()
    } catch (error) {
      state.model = {
        dir: paths.modelDir,
        ready: false,
        verified: false,
        error: error?.message ?? String(error),
        files: [],
      }
    }
    return state.model
  }

  ctx.effect(() => () => {
    try {
      state.downloadAbort?.abort()
    } catch {
      // Aborting is best-effort.
    }
    try {
      state.engine?.close()
    } catch {
      // Closing is best-effort; the process is going away anyway.
    }
    state.engine = undefined
    state.engineReady = false
  }, 'maskd: engine lifecycle')

  // The worker may still be loading the model; refresh the status once it settles.
  if (state.addonSupportsOpf) {
    readOpfStatus()
    void inspectModelDir(true)
    if (config.opfEnabled === true && state.engineReady
      && typeof state.engine.configureInference === 'function') {
      // Model loading happens on the libuv pool, so activation never freezes the UI.
      state.opfActivating = true
      state.opfActivationError = undefined
      Promise.resolve(state.engine.configureInference(inferenceJsonOf(config, dataDir)))
        .then((json) => {
          state.opfStatus = JSON.parse(json)
          ctx.logger?.info?.(`maskd: neural detector ${state.opfStatus.state}`)
        })
        .catch((error) => {
          state.opfActivationError = error?.message ?? String(error)
          state.opfStatus = { state: 'failed', reason: state.opfActivationError }
          ctx.logger?.warn?.(`maskd: neural detector failed to start: ${state.opfActivationError}`)
        })
        .finally(() => {
          state.opfActivating = false
        })
    }
    const timer = setInterval(() => {
      if (!state.engineReady) return
      readOpfStatus()
      maybeProbeWorkers()
    }, 15_000)
    if (typeof timer.unref === 'function') timer.unref()
    ctx.effect(() => () => clearInterval(timer), 'maskd: neural status poll')
  }

  // ---- nonce bookkeeping ------------------------------------------------
  // Compare hostnames, so a configured entry never has to carry a port.
  const officialHosts = new Set(
    (config.officialHosts ?? [])
      .map((host) => String(host).trim().toLowerCase())
      .filter((host) => host !== '')
      .map((host) => host.replace(/:\d+$/, '')),
  )

  /** Session of the call in flight, so official traffic keeps per-session isolation. */
  const currentSessionId = (fallback) => {
    try {
      const agent = ctx.get('agents')?.currentInitiator?.()
      const id = agent?.session?.id ?? agent?.id
      return id === undefined || id === null ? fallback : String(id)
    } catch {
      return fallback
    }
  }

  /** Nonce entry for an official-provider call, or undefined when the host does not match. */
  const officialEntryOf = (url) => {
    if (officialHosts.size === 0) return undefined
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      return undefined
    }
    if (!officialHosts.has(parsed.hostname.toLowerCase())) return undefined
    return {
      sessionId: currentSessionId('deepseek-official'),
      baseURL: `${parsed.protocol}//${parsed.host}`,
    }
  }

  const pruneNonces = () => {
    const now = Date.now()
    for (const [nonce, entry] of state.nonces) {
      if (entry.expiresAt <= now) state.nonces.delete(nonce)
    }
  }

  ctx.effect(
    () => ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
      const prepared = next()
      if (!state.enabled || !state.engineReady || !state.installed) return prepared
      if (!providers.has(request?.provider)) return prepared
      pruneNonces()
      const nonce = randomBytes(16).toString('hex')
      state.nonces.set(nonce, {
        sessionId: typeof request.sessionId === 'string' ? request.sessionId : request.provider,
        baseURL: request.baseURL,
        expiresAt: Date.now() + NONCE_TTL_MS,
      })
      try {
        prepared.set(TOKEN_HEADER, nonce)
      } catch {
        // A header the Fetch layer rejects is not worth failing the call for.
        state.nonces.delete(nonce)
      }
      return prepared
    }),
    'maskd: session-nonce headers',
  )

  // ---- fetch middleware -------------------------------------------------
  const failOpen = (input, init) => (state.originalFetch ?? globalThis.fetch).call(globalThis, input, init)

  const recordDefect = (error) => {
    state.counters.middlewareErrors += 1
    state.counters.consecutiveErrors += 1
    state.counters.lastError = error?.message ?? String(error)
    ctx.logger?.warn?.(`maskd: middleware defect: ${state.counters.lastError}`)
    if (state.counters.consecutiveErrors >= CIRCUIT_THRESHOLD && !state.circuitOpen) {
      state.circuitOpen = true
      state.circuitReason = `${CIRCUIT_THRESHOLD} consecutive interception defects; last: ${state.counters.lastError}`
      uninstall()
    }
  }

  /**
   * Restore an SSE response stream in place.
   * @returns a replacement Response whose body carries restored bytes.
   */
  const wrapStream = (response, restoreToken, protocol, url) => {
    const addon = state.addon
    const isGeminiArray = typeof addon.isGeminiJsonArray === 'function'
      ? addon.isGeminiJsonArray(url)
      : false
    const restorer = state.engine.openRestorer(restoreToken, protocol, isGeminiArray)
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      try {
        restorer.dispose()
      } catch {
        // Disposal only frees the Rust half.
      }
    }
    const body = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        try {
          const out = restorer.push(Buffer.from(chunk))
          if (out.length > 0) controller.enqueue(new Uint8Array(out))
        } catch (error) {
          recordDefect(error)
          // Forward the un-restored chunk rather than truncating the stream.
          controller.enqueue(chunk)
        }
      },
      flush(controller) {
        try {
          const out = restorer.finish()
          if (out.length > 0) controller.enqueue(new Uint8Array(out))
        } catch (error) {
          recordDefect(error)
        } finally {
          finish()
        }
      },
      cancel() {
        finish()
      },
    }))
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: cleanHeaders(response.headers),
    })
  }

  const cleanHeaders = (headers) => {
    const next = new Headers(headers)
    next.delete('content-length')
    next.delete('content-encoding')
    return next
  }

  /**
   * Restore a non-streaming JSON response body.
   * @returns the replacement Response, or undefined when restoration is not applicable.
   */
  const restoreJson = async (response, restoreToken, protocol) => {
    const text = await response.text()
    let restored
    try {
      restored = state.engine.restoreBody(restoreToken, protocol, Buffer.from(text, 'utf8'))
    } catch (error) {
      recordDefect(error)
      state.engine.releaseRestore(restoreToken)
      return new Response(text, {
        status: response.status,
        statusText: response.statusText,
        headers: cleanHeaders(response.headers),
      })
    }
    const headers = cleanHeaders(response.headers)
    headers.set('content-length', String(restored.length))
    return new Response(restored, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }

  const intercept = async (input, init) => {
    const original = state.originalFetch
    const isRequest = typeof Request !== 'undefined' && input instanceof Request
    const url = isRequest ? input.url : String(input)
    const method = (isRequest ? input.method : init?.method) ?? 'GET'
    const headers = new Headers(isRequest ? input.headers : init?.headers)
    const nonce = headers.get(TOKEN_HEADER)
    let entry
    if (nonce === null) {
      entry = officialEntryOf(url)
      if (entry === undefined) return original.call(globalThis, input, init)
    } else {
      entry = state.nonces.get(nonce)
      state.nonces.delete(nonce)
      headers.delete(TOKEN_HEADER)
    }

    const passthrough = () => {
      if (isRequest) {
        return original.call(globalThis, new Request(url, {
          method,
          headers,
          body: undefined,
          signal: input.signal,
          redirect: input.redirect,
        }))
      }
      return original.call(globalThis, url, { ...init, headers })
    }

    if (entry === undefined || !state.engineReady) {
      state.counters.skipped += 1
      return passthrough()
    }
    if (entry.baseURL !== undefined && !url.startsWith(entry.baseURL)) {
      state.counters.skipped += 1
      return passthrough()
    }

    const pathname = new URL(url).pathname
    const protocol = state.addon.classifyRequest(method, pathname)
    if (protocol === null || !config.maskRequests) {
      state.counters.skipped += 1
      return passthrough()
    }

    // Read the body without consuming the caller's request.
    let bodyText
    if (isRequest) {
      bodyText = await input.clone().text()
    } else if (typeof init?.body === 'string') {
      bodyText = init.body
    } else if (init?.body instanceof Uint8Array) {
      bodyText = Buffer.from(init.body).toString('utf8')
    } else {
      state.counters.skipped += 1
      return passthrough()
    }
    if (bodyText.length > (Number(config.maxRequestBytes) || 8 * 1024 * 1024)) {
      state.counters.skipped += 1
      return passthrough()
    }

    const streamHint = pathname.includes(':streamGenerateContent')
    const masked = await state.engine.maskBody(protocol, Buffer.from(bodyText, 'utf8'), entry.sessionId, streamHint)
    state.counters.intercepted += 1
    state.counters.consecutiveErrors = 0

    const dispatch = (body) => {
      if (isRequest) {
        return original.call(globalThis, new Request(url, {
          method,
          headers,
          body,
          signal: input.signal,
          redirect: input.redirect,
          duplex: 'half',
        }))
      }
      return original.call(globalThis, url, { ...init, method, headers, body })
    }

    const response = await dispatch(masked.body)

    if (!config.restoreResponses) {
      state.engine.releaseRestore(masked.restoreToken)
      return response
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (response.status === 204 || response.body === null) {
      state.engine.releaseRestore(masked.restoreToken)
      return response
    }
    if (contentType.includes('text/event-stream')) {
      return wrapStream(response, masked.restoreToken, protocol, url)
    }
    if (contentType.includes('json')) {
      return restoreJson(response, masked.restoreToken, protocol)
    }
    state.engine.releaseRestore(masked.restoreToken)
    return response
  }

  const middleware = async function maskdFetch(input, init) {
    if (!state.installed || !state.enabled) {
      return (state.originalFetch ?? globalThis.fetch).call(globalThis, input, init)
    }
    try {
      return await intercept(input, init)
    } catch (error) {
      if (state.circuitOpen) return failOpen(input, init)
      // A masking defect must never break the model call when `failOpen`.
      if (config.failOpen !== false) {
        recordDefect(error)
        return failOpen(input, init)
      }
      throw error
    }
  }

  function install() {
    if (state.installed) return
    if (!state.enabled || !state.engineReady) return
    if (typeof globalThis.fetch !== 'function') return
    state.originalFetch = globalThis.fetch
    state.installed = true
    globalThis.fetch = middleware
  }

  function uninstall() {
    if (!state.installed) return
    if (globalThis.fetch === middleware && state.originalFetch !== undefined) {
      globalThis.fetch = state.originalFetch
    }
    state.installed = false
  }

  ctx.effect(() => {
    install()
    return () => uninstall()
  }, 'maskd: fetch middleware')

  // ---- stats ------------------------------------------------------------
  const snapshot = () => {
    const engineStats = state.engineReady && state.engine !== undefined
      ? state.engine.stats()
      : undefined
    const stats = engineStats ?? {
      requestsMasked: 0,
      spansMasked: 0,
      maskErrors: 0,
      blocked: 0,
      thinkingDropped: 0,
      requestsSkipped: 0,
      restoreCalls: 0,
      restoreErrors: 0,
      restoreBytes: 0,
      bytesIn: 0,
      bytesOut: 0,
      p50MaskUs: 0,
      p95MaskUs: 0,
      categories: {},
      opfEnabled: false,
      opfState: 'disabled',
      opfTokens: 0,
      opfForwardTokens: 0,
      opfCacheHits: 0,
      opfErrors: 0,
      opfRespawns: 0,
      opfSkipped: 0,
    }
    const opf = state.addonSupportsOpf
      ? (state.opfActivating
        ? { state: 'starting', reason: 'loading the model into the worker' }
        : (state.opfStatus ?? readOpfStatus() ?? { state: 'unknown' }))
      : {
        state: 'stale_addon',
        reason: 'the loaded native addon predates neural-detector support; restart the harness to load the rebuilt module',
      }
    return {
      ok: true,
      enabled: state.enabled,
      engineReady: state.engineReady,
      engineError: state.engineError,
      circuitOpen: state.circuitOpen,
      circuitReason: state.circuitReason,
      installed: state.installed,
      providers: [...providers],
      // Effective configuration, with defaults filled in: the settings form edits
      // exactly what the engine runs with.
      settings: {
        enabled: config.enabled,
        providers: [...config.providers],
        maskRequests: config.maskRequests,
        restoreResponses: config.restoreResponses,
        detect: { ...config.detect },
        entityActions: { ...config.entityActions },
        allowlist: [...config.allowlist],
        dictionaryTerms: [...config.dictionaryTerms],
        timeoutMs: config.timeoutMs,
        maxRequestBytes: config.maxRequestBytes,
        failOpen: config.failOpen,
        statsRefreshMs: config.statsRefreshMs,
        opfEnabled: config.opfEnabled,
        opf: { ...config.opf },
      },
      categories: ENTITY_CATEGORIES,
      actionOptions: ENTITY_ACTIONS,
      dataDir,
      addonPath: state.addonPath,
      uptimeSecs: Math.floor((Date.now() - state.startedAt) / 1000),
      middleware: {
        intercepted: state.counters.intercepted,
        skipped: state.counters.skipped,
        defects: state.counters.middlewareErrors,
        lastError: state.counters.lastError,
      },
      stats: {
        requestsMasked: stats.requestsMasked,
        spansMasked: stats.spansMasked,
        maskErrors: stats.maskErrors,
        blocked: stats.blocked,
        thinkingDropped: stats.thinkingDropped,
        restoreCalls: stats.restoreCalls,
        restoreErrors: stats.restoreErrors,
        bytesIn: stats.bytesIn,
        bytesOut: stats.bytesOut,
        p50MaskMs: Math.round((stats.p50MaskUs / 1000) * 100) / 100,
        p95MaskMs: Math.round((stats.p95MaskUs / 1000) * 100) / 100,
        categories: stats.categories,
      },
      opf: {
        enabled: config.opfEnabled === true,
        supported: state.addonSupportsOpf && state.engine?.opfSupported?.() !== false,
        platform: process.platform,
        state: opf.state,
        reason: opf.reason,
        device: opf.device,
        workers: { normal: opf.normal_workers, bulk: opf.bulk_workers },
        model: opf.model,
        modelDir: opf.model_dir ?? paths.modelDir,
        workerBin: opf.worker_bin ?? paths.workerBin,
        missing: opf.missing ?? [],
        tokens: stats.opfTokens,
        forwardTokens: stats.opfForwardTokens,
        cacheHits: stats.opfCacheHits,
        errors: stats.opfErrors,
        respawns: stats.opfRespawns,
        skipped: stats.opfSkipped,
        maxScanTokens: Number(config.opf?.maxScanTokens) || 0,
      },
      model: {
        dir: paths.modelDir,
        workerBin: paths.workerBin,
        ready: state.model?.ready === true,
        verified: state.model?.verified === true,
        bytes: state.model?.bytes ?? 0,
        totalBytes: state.model?.totalBytes ?? MODEL_TOTAL_BYTES,
        partBytes: state.model?.partBytes ?? 0,
        files: state.model?.files ?? MODEL_FILES.map((file) => ({
          name: file.name,
          optional: file.optional === true,
          present: false,
          bytes: 0,
        })),
        error: state.model?.error,
        download: state.download,
      },
    }
  }

  const sendJson = (res, status, payload) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8')
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(body.byteLength),
      'cache-control': 'no-store',
    })
    res.end(body)
  }

  const refusalOf = (req, peer) => {
    if (peer !== undefined) {
      if (peer === null || typeof peer !== 'object') return 403
      return peer.principal?.kind === 'owner' ? undefined : 403
    }
    const connection = ctx.get('connection')
    if (typeof connection?.requestRejection === 'function') return connection.requestRejection(req)
    const address = req.socket?.remoteAddress ?? ''
    const loopback = address === '::1' || address === '::ffff:127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(address)
    if (!loopback) return 403
    const host = req.headers.host
    if (host !== undefined) {
      if (!URL.canParse(`http://${host}`)) return 403
      const name = new URL(`http://${host}`).hostname
      if (name !== 'localhost' && name !== '[::1]' && !/^127\.\d+\.\d+\.\d+$/.test(name)) return 403
    }
    const site = req.headers['sec-fetch-site']
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return 403
    return undefined
  }

  /**
   * Read a small JSON request body.
   * @returns the parsed value, or undefined when the body is missing, too large, or not JSON.
   */
  const readJson = (req, limit) => new Promise((settle) => {
    const chunks = []
    let size = 0
    let over = false
    req.on('data', (chunk) => {
      if (over) return
      size += chunk.length
      if (size > limit) {
        over = true
        settle(undefined)
        req.destroy()
        return
      }
      chunks.push(Buffer.from(chunk))
    })
    req.on('end', () => {
      if (over) return
      try {
        settle(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        settle(undefined)
      }
    })
    req.on('error', () => settle(undefined))
  })

  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => {
      const disposers = []
      const register = (label, route) => {
        try {
          const dispose = scope.webServer.register(route)
          if (typeof dispose === 'function') disposers.push(dispose)
        } catch (error) {
          ctx.logger?.warn?.(`maskd: ${label} route unavailable: ${error?.message ?? String(error)}`)
        }
      }

      register('stats', {
        kind: 'exact',
        path: STATS_PATH,
        handler: (req, res, peer) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { allow: 'GET, HEAD' })
            res.end()
            return
          }
          const refusal = refusalOf(req, peer)
          if (refusal !== undefined) {
            sendJson(res, refusal, { ok: false, error: 'forbidden' })
            return
          }
          if (req.method === 'HEAD') {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
            res.end()
            return
          }
          readOpfStatus()
          maybeProbeWorkers()
          void inspectModelDir()
          sendJson(res, 200, snapshot())
        },
      })

      // The settings tab writes only the two switches it renders; policy knobs
      // stay in the plugin's own configuration form, which owns validation.
      register('config', {
        kind: 'exact',
        path: CONFIG_PATH,
        handler: async (req, res, peer) => {
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' })
            res.end()
            return
          }
          const refusal = refusalOf(req, peer)
          if (refusal !== undefined) {
            sendJson(res, refusal, { ok: false, error: 'forbidden' })
            return
          }
          const settings = ctx.get('settings')
          if (settings === undefined) {
            sendJson(res, 503, { ok: false, error: 'settings service unavailable' })
            return
          }
          const payload = await readJson(req, 64 * 1024)
          if (payload === undefined || typeof payload !== 'object' || payload === null) {
            sendJson(res, 400, { ok: false, error: 'expected a JSON object' })
            return
          }
          // Every field is optional and merged over the current values, so a
          // partial form (or a single toggle) updates only what it names.
          const patch = {}
          const rejected = []

          const boolField = (key) => {
            if (payload[key] === undefined) return
            if (typeof payload[key] !== 'boolean') { rejected.push(`${key}: expected a boolean`); return }
            patch[key] = payload[key]
          }
          const numberField = (key, band, target = patch) => {
            if (payload[key] === undefined) return
            const value = clampNumber(payload[key], band)
            if (value === undefined) { rejected.push(`${key}: expected a number`); return }
            target[key] = value
          }
          const listField = (key, target = patch) => {
            if (payload[key] === undefined) return
            if (!Array.isArray(payload[key])) { rejected.push(`${key}: expected an array`); return }
            target[key] = payload[key]
              .filter((value) => typeof value === 'string' && value.trim() !== '')
              .map((value) => value.trim())
              .slice(0, 512)
          }

          boolField('enabled')
          boolField('maskRequests')
          boolField('restoreResponses')
          boolField('failOpen')
          boolField('opfEnabled')
          listField('providers')
          listField('officialHosts')
          listField('allowlist')
          listField('dictionaryTerms')
          numberField('timeoutMs', CONFIG_LIMITS.timeoutMs)
          numberField('maxRequestBytes', CONFIG_LIMITS.maxRequestBytes)
          numberField('statsRefreshMs', CONFIG_LIMITS.statsRefreshMs)

          if (payload.detect !== undefined) {
            if (typeof payload.detect !== 'object' || payload.detect === null) {
              rejected.push('detect: expected an object')
            } else {
              const detect = { ...config.detect }
              for (const key of ['cn', 'common', 'secrets', 'dict']) {
                const value = payload.detect[key]
                if (value === undefined) continue
                if (typeof value !== 'boolean') { rejected.push(`detect.${key}: expected a boolean`); continue }
                detect[key] = value
              }
              if (JSON.stringify(detect) !== JSON.stringify(config.detect)) patch.detect = detect
            }
          }

          if (payload.entityActions !== undefined) {
            if (typeof payload.entityActions !== 'object' || payload.entityActions === null) {
              rejected.push('entityActions: expected an object')
            } else {
              const actions = { ...config.entityActions }
              for (const [category, action] of Object.entries(payload.entityActions)) {
                const key = String(category).toUpperCase()
                if (!ENTITY_CATEGORIES.includes(key)) { rejected.push(`entityActions.${key}: unknown category`); continue }
                if (action === null || action === 'default' || action === '') { delete actions[key]; continue }
                if (!ENTITY_ACTIONS.includes(action)) {
                  rejected.push(`entityActions.${key}: expected one of ${ENTITY_ACTIONS.join(', ')}`)
                  continue
                }
                actions[key] = action
              }
              if (JSON.stringify(actions) !== JSON.stringify(config.entityActions)) patch.entityActions = actions
            }
          }

          if (payload.opf !== undefined) {
            if (typeof payload.opf !== 'object' || payload.opf === null) {
              rejected.push('opf: expected an object')
            } else {
              const opf = { ...config.opf }
              if (payload.opf.device !== undefined) {
                if (['auto', 'cpu', 'cuda'].includes(payload.opf.device)) opf.device = payload.opf.device
                else rejected.push('opf.device: expected auto, cpu, or cuda')
              }
              for (const [key, band] of Object.entries({
                workers: CONFIG_LIMITS.workers,
                bulkWorkers: CONFIG_LIMITS.bulkWorkers,
                threadsPerWorker: CONFIG_LIMITS.threadsPerWorker,
                windowTokens: CONFIG_LIMITS.windowTokens,
                contextTokensPerSide: CONFIG_LIMITS.contextTokensPerSide,
                queueDeadlineMs: CONFIG_LIMITS.queueDeadlineMs,
                bulkThresholdTokens: CONFIG_LIMITS.bulkThresholdTokens,
                maxScanTokens: CONFIG_LIMITS.maxScanTokens,
              })) {
                if (payload.opf[key] === undefined) continue
                const value = clampNumber(payload.opf[key], band)
                if (value === undefined) { rejected.push(`opf.${key}: expected a number`); continue }
                // Bulk workers are deliberately capped at 1: each one is another
                // 1.6 GB model resident in memory.
                opf[key] = key === 'bulkWorkers' ? Math.min(1, value) : value
              }
              for (const key of ['modelDir', 'workerBin', 'ggufFilename']) {
                if (payload.opf[key] === undefined) continue
                if (typeof payload.opf[key] !== 'string') { rejected.push(`opf.${key}: expected a string`); continue }
                opf[key] = payload.opf[key].trim().slice(0, 512)
              }
              if (JSON.stringify(opf) !== JSON.stringify(config.opf)) patch.opf = opf
            }
          }

          if (Object.keys(patch).length === 0) {
            sendJson(res, 400, { ok: false, error: rejected[0] ?? 'nothing to update', rejected })
            return
          }
          // Answer before the Loader reconciles, which reloads this plugin.
          sendJson(res, 200, { ok: true, applied: patch, rejected })
          void Promise.resolve(settings.update('maskd', patch)).catch((error) => {
            ctx.logger?.warn?.(`maskd: configuration update failed: ${error?.message ?? String(error)}`)
          })
        },
      })

      // Model provisioning: the 1.6 GB download only ever starts on a click.
      register('model-prepare', {
        kind: 'exact',
        path: MODEL_PREPARE_PATH,
        handler: async (req, res, peer) => {
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' })
            res.end()
            return
          }
          const refusal = refusalOf(req, peer)
          if (refusal !== undefined) {
            sendJson(res, refusal, { ok: false, error: 'forbidden' })
            return
          }
          if (state.download?.active === true) {
            sendJson(res, 409, { ok: false, error: 'a download is already running', download: state.download })
            return
          }
          const controller = new AbortController()
          state.downloadAbort = controller
          state.download = {
            active: true,
            phase: 'starting',
            bytes: 0,
            total: MODEL_TOTAL_BYTES,
            startedAt: Date.now(),
          }
          sendJson(res, 202, { ok: true, download: state.download })
          void prepareModel({
            dir: paths.modelDir,
            signal: controller.signal,
            onProgress: (event) => {
              state.download = {
                ...state.download,
                ...event,
                active: event.phase !== 'complete',
              }
            },
          })
            .then(async (manifest) => {
              state.download = {
                active: false,
                phase: 'complete',
                bytes: manifest.files?.['privacy-filter-q8.gguf']?.bytes ?? 0,
                total: MODEL_TOTAL_BYTES,
                completedAt: Date.now(),
              }
              await inspectModelDir(true)
              if (config.opfEnabled === true && state.addonSupportsOpf
                && typeof state.engine?.configureInference === 'function') {
                const status = JSON.parse(
                  await state.engine.configureInference(inferenceJsonOf(config, dataDir)),
                )
                state.opfStatus = status
              }
              ctx.logger?.info?.('maskd: neural model is ready')
            })
            .catch((error) => {
              const message = error?.message ?? String(error)
              state.download = {
                active: false,
                phase: controller.signal.aborted ? 'cancelled' : 'failed',
                error: message,
                bytes: state.download?.bytes ?? 0,
                total: MODEL_TOTAL_BYTES,
              }
              ctx.logger?.warn?.(`maskd: neural model download stopped: ${message}`)
            })
            .finally(() => {
              state.downloadAbort = undefined
            })
        },
      })

      // Online installation: every release ships the addon and the worker for each
      // supported platform, so the page can fetch them instead of asking for a
      // local build.
      register('install', {
        kind: 'exact',
        path: INSTALL_PATH,
        handler: async (req, res, peer) => {
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' })
            res.end()
            return
          }
          const refusal = refusalOf(req, peer)
          if (refusal !== undefined) {
            sendJson(res, refusal, { ok: false, error: 'forbidden' })
            return
          }
          const payload = await readJson(req, 4 * 1024)
          const what = payload?.what
          if (what !== 'addon' && what !== 'worker') {
            sendJson(res, 400, { ok: false, error: "expected what: 'addon' or 'worker'" })
            return
          }
          if (state.install?.active === true) {
            sendJson(res, 409, { ok: false, error: 'an install is already running', install: state.install })
            return
          }
          state.install = { active: true, what, startedAt: Date.now() }
          try {
            if (what === 'addon') {
              const asset = `maskd_napi.${PLATFORM_KEY}.node`
              mkdirSync(NATIVE_DIR, { recursive: true })
              // A stamp keeps the running process from writing over a mapped module.
              const target = join(NATIVE_DIR, `maskd_napi.${PLATFORM_KEY}.${Date.now()}.node`)
              const bytes = await fetchInto(`${RELEASE_BASE}/${asset}`, target)
              const reloaded = openEngine()
              state.install = { active: false, ok: true, what, bytes, asset, reloaded, at: Date.now() }
              ctx.logger?.info?.(`maskd: installed ${asset} (${bytes} bytes), reloaded=${reloaded}`)
              sendJson(res, 200, state.install)
              return
            }
            const asset = `maskd_opf-worker.${PLATFORM_KEY}.tar.gz`
            const archive = join(tmpdir(), `maskd-worker-${Date.now()}.tar.gz`)
            const bytes = await fetchInto(`${RELEASE_BASE}/${asset}`, archive)
            const binDir = dirname(paths.workerBin)
            mkdirSync(binDir, { recursive: true })
            execFileSync('tar', ['-xzf', archive, '-C', binDir], { stdio: 'ignore' })
            if (!existsSync(paths.workerBin)) {
              throw new Error(`the archive did not contain ${basename(paths.workerBin)}`)
            }
            // A worker that appears after activation needs the detector configured again.
            if (config.opfEnabled === true && state.addonSupportsOpf
              && typeof state.engine?.configureInference === 'function') {
              state.opfStatus = JSON.parse(
                await state.engine.configureInference(inferenceJsonOf(config, dataDir)),
              )
            }
            state.install = { active: false, ok: true, what, bytes, asset, at: Date.now() }
            ctx.logger?.info?.(`maskd: installed ${asset} (${bytes} bytes)`)
            sendJson(res, 200, state.install)
          } catch (error) {
            state.install = {
              active: false,
              ok: false,
              what,
              error: error?.message ?? String(error),
              at: Date.now(),
            }
            ctx.logger?.warn?.(`maskd: install failed: ${state.install.error}`)
            sendJson(res, 502, state.install)
          }
        },
      })

      register('model-cancel', {
        kind: 'exact',
        path: MODEL_CANCEL_PATH,
        handler: (req, res, peer) => {
          if (req.method !== 'POST') {
            res.writeHead(405, { allow: 'POST' })
            res.end()
            return
          }
          const refusal = refusalOf(req, peer)
          if (refusal !== undefined) {
            sendJson(res, refusal, { ok: false, error: 'forbidden' })
            return
          }
          const running = state.download?.active === true
          try {
            state.downloadAbort?.abort()
          } catch {
            // Already settled.
          }
          if (running) {
            state.download = {
              ...state.download,
              active: false,
              phase: 'cancelled',
            }
          }
          sendJson(res, 200, { ok: true, download: state.download })
        },
      })

      return () => {
        for (const dispose of disposers) dispose()
      }
    }, 'maskd: settings routes')
  })
}
