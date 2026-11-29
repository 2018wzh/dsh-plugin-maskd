// Model provisioning for the neural (OPF) detector.
//
// The model is 1.6 GB, so it never ships inside this plugin: this module
// downloads the exact files from the pinned Hugging Face revisions the maskd
// repository itself pins, resumes interrupted transfers, verifies every byte
// against a recorded SHA-256, and writes a manifest that later readiness checks
// read without re-hashing a gigabyte on every page load.
//
// Everything here is plain Node built-ins so the plugin keeps its zero-dependency
// packaging story.

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, statSync, truncateSync } from 'node:fs'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Immutable Hugging Face revisions, identical to `maskd model pull`. */
export const MODEL_REVISIONS = {
  model: '7ffa9a043d54d1be65afb281eddf0ffbe629385b',
  gguf: '935d86882f4b5dc6e0eef05aae48ae5ba0a82a7a',
}

const HF = 'https://huggingface.co'

/** Model files in download order: metadata first, weights last. */
export const MODEL_FILES = [
  {
    name: 'config.json',
    optional: false,
    url: `${HF}/openai/privacy-filter/resolve/${MODEL_REVISIONS.model}/config.json`,
  },
  {
    name: 'tokenizer.json',
    optional: false,
    url: `${HF}/openai/privacy-filter/resolve/${MODEL_REVISIONS.model}/tokenizer.json`,
  },
  {
    name: 'viterbi_calibration.json',
    optional: true,
    url: `${HF}/openai/privacy-filter/resolve/${MODEL_REVISIONS.model}/viterbi_calibration.json`,
  },
  {
    name: 'privacy-filter-q8.gguf',
    optional: false,
    url: `${HF}/LocalAI-io/privacy-filter-GGUF/resolve/${MODEL_REVISIONS.gguf}/privacy-filter-q8.gguf`,
  },
]

/**
 * SHA-256 and size of every file at the revisions above, recorded by
 * `scripts/fetch-model.mjs` from the immutable revisions. A file whose digest
 * does not match is re-downloaded rather than trusted.
 */
export const MODEL_DIGESTS = {
  'config.json': {
    bytes: 3039,
    sha256: 'b2b26a4a4a000639ad30b0c264adbefe365bdb567fbd7bb27303b8c438375bd1',
  },
  'tokenizer.json': {
    bytes: 27868174,
    sha256: '0614fe83cadab421296e664e1f48f4261fa8fef6e03e63bb75c20f38e37d07d3',
  },
  'viterbi_calibration.json': {
    bytes: 372,
    sha256: 'bbc8611ef08a55ed72d64856cbbbb9a91db8dfa881f0a92e2afbad6e4bbc775a',
  },
  'privacy-filter-q8.gguf': {
    bytes: 1637572192,
    sha256: '80efc1803eda7c095a79741d2008c07e2e0a57b01bac8825fbeb448fd097998c',
  },
}

/** Total model size, for progress reporting before any request is made. */
export const MODEL_TOTAL_BYTES = Object.values(MODEL_DIGESTS).reduce(
  (total, entry) => total + entry.bytes,
  0,
)

const MANIFEST = 'manifest.json'

/**
 * Default model directory for one harness home.
 * @param dataDir - the plugin's engine data directory.
 * @returns `<dataDir>/models/privacy-filter`.
 */
export function modelDirOf(dataDir) {
  return join(dataDir, 'models', 'privacy-filter')
}

/**
 * Default worker executable location for one harness home.
 * @param dataDir - the plugin's engine data directory.
 * @returns `<dataDir>/bin/opf-worker[.exe]`.
 */
export function workerBinOf(dataDir) {
  return join(dataDir, 'bin', process.platform === 'win32' ? 'opf-worker.exe' : 'opf-worker')
}

/**
 * Read the recorded manifest.
 * @param dir - model directory.
 * @returns the manifest, or undefined when absent or unreadable.
 */
export async function readManifest(dir) {
  try {
    return JSON.parse(await readFile(join(dir, MANIFEST), 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Inspect a directory without hashing: presence, sizes, and manifest agreement.
 * @param dir - model directory.
 * @returns per-file state plus whether the detector could start from it.
 */
export async function inspect(dir) {
  const manifest = await readManifest(dir)
  const files = []
  for (const descriptor of MODEL_FILES) {
    const path = join(dir, descriptor.name)
    let bytes = 0
    try {
      const info = await stat(path)
      if (info.isFile()) bytes = info.size
    } catch {
      bytes = 0
    }
    let partBytes = 0
    try {
      const info = await stat(`${path}.part`)
      if (info.isFile()) partBytes = info.size
    } catch {
      partBytes = 0
    }
    const recorded = manifest?.files?.[descriptor.name]
    const pinned = MODEL_DIGESTS[descriptor.name]
    files.push({
      name: descriptor.name,
      optional: descriptor.optional === true,
      present: bytes > 0,
      bytes,
      partBytes,
      expectedBytes: pinned?.bytes,
      verified:
        pinned !== undefined
        && typeof recorded?.sha256 === 'string'
        && recorded.sha256 === pinned.sha256
        && bytes === pinned.bytes,
    })
  }
  const required = files.filter((file) => !file.optional)
  const ready = required.every((file) => file.present && file.bytes > 0)
  return {
    dir,
    ready,
    verified: ready && files.every((file) => file.optional || file.verified),
    bytes: files.reduce((total, file) => total + file.bytes, 0),
    partBytes: files.reduce((total, file) => total + file.partBytes, 0),
    totalBytes: MODEL_TOTAL_BYTES,
    manifestUpdatedAt: manifest?.updatedAt,
    files,
  }
}

/** Hash a file and return the lowercase hex digest. */
async function digestOf(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

/** Resolve once the write stream is flushed and closed. */
const closeStream = (stream) =>
  new Promise((resolve, reject) => stream.end((error) => (error ? reject(error) : resolve())))

/** Total size a response advertises, or 0 when unknown. */
function contentLength(response) {
  const value = Number(response.headers.get('content-length') ?? 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Download one file, resuming a partial `.part` when the server honours ranges.
 * @returns the number of bytes on disk and the computed digest.
 */
async function downloadOne(descriptor, dir, { signal, onProgress, overall, digests = MODEL_DIGESTS }) {
  const dest = join(dir, descriptor.name)
  const part = `${dest}.part`
  let offset = existsSync(part) ? statSync(part).size : 0
  let hash = createHash('sha256')
  if (offset > 0) {
    for await (const chunk of createReadStream(part)) hash.update(chunk)
  }

  onProgress?.({ file: descriptor.name, phase: 'requesting', bytes: overall.bytes, total: overall.total })
  const response = await fetch(descriptor.url, {
    headers: offset > 0 ? { range: `bytes=${offset}-` } : {},
    redirect: 'follow',
    signal,
  })
  if (!response.ok && response.status !== 206) {
    throw new Error(`${descriptor.name}: HTTP ${response.status} ${response.statusText}`)
  }
  if (offset > 0 && response.status !== 206) {
    // A proxy or CDN ignored the range: start over rather than splice two bodies.
    truncateSync(part, 0)
    offset = 0
    hash = createHash('sha256')
  }

  const expected = contentLength(response)
  if (expected > 0 && overall.total === 0) overall.total = expected
  let written = offset
  let nextReport = 0
  const sink = createWriteStream(part, { flags: offset > 0 ? 'a' : 'w' })
  try {
    for await (const chunk of response.body) {
      if (signal?.aborted) throw new Error(`${descriptor.name}: cancelled`)
      if (!sink.write(chunk)) await new Promise((resolve) => sink.once('drain', resolve))
      hash.update(chunk)
      written += chunk.length
      overall.bytes += chunk.length
      if (written >= nextReport) {
        nextReport = written + 16 * 1024 * 1024
        onProgress?.({
          file: descriptor.name,
          phase: 'downloading',
          fileBytes: written,
          fileTotal: expected + offset,
          bytes: overall.bytes,
          total: overall.total,
        })
      }
    }
  } finally {
    await closeStream(sink)
  }

  const sha256 = hash.digest('hex')
  const pinned = digests[descriptor.name]?.sha256
  if (pinned !== undefined && pinned !== sha256) {
    // Keep the bytes as `.part` so a retry can resume after the mismatch is
    // understood; never promote unverified bytes to the final name.
    await rename(dest, part).catch(() => {})
    throw new Error(
      `${descriptor.name}: digest mismatch (expected ${pinned.slice(0, 12)}…, got ${sha256.slice(0, 12)}…)`,
    )
  }
  await rename(part, dest)
  onProgress?.({ file: descriptor.name, phase: 'done', bytes: overall.bytes, total: overall.total })
  return { bytes: written, sha256 }
}

/**
 * Download everything that is missing or unverified, then write the manifest.
 *
 * Files already on disk with a matching digest are kept; partial transfers are
 * resumed; a digest mismatch restarts only that file.
 *
 * @param options.dir - model directory.
 * @param options.onProgress - progress callback.
 * @param options.signal - abort signal used by the cancel route.
 * @param options.hasher - digest function (tests inject a cheaper one).
 * @param options.files - file list override (tests serve local fixtures).
 * @param options.digests - digest table override, keyed like {@link MODEL_DIGESTS}.
 * @returns the manifest that was written.
 */
export async function prepare({
  dir,
  onProgress,
  signal,
  hasher = digestOf,
  files: descriptors = MODEL_FILES,
  digests = MODEL_DIGESTS,
}) {
  await mkdir(dir, { recursive: true })
  const existing = await readManifest(dir)
  const files = {}
  const overall = { bytes: 0, total: 0 }

  for (const descriptor of descriptors) {
    const dest = join(dir, descriptor.name)
    const pinned = digests[descriptor.name]
    if (pinned === undefined) {
      throw new Error(`no pinned digest for ${descriptor.name}; refusing to download unverified bytes`)
    }

    let reuse
    if (existsSync(dest)) {
      const info = await stat(dest)
      const recorded = existing?.files?.[descriptor.name]
      if (recorded?.sha256 === pinned.sha256 && recorded.bytes === info.size) {
        reuse = { bytes: info.size, sha256: pinned.sha256 }
        onProgress?.({ file: descriptor.name, phase: 'cached', bytes: overall.bytes, total: overall.total })
      } else {
        onProgress?.({ file: descriptor.name, phase: 'verifying', bytes: overall.bytes, total: overall.total })
        const digest = await hasher(dest)
        if (digest === pinned.sha256) {
          reuse = { bytes: info.size, sha256: digest }
        } else {
          // Poisoned or stale: remove so the download below cannot append to it.
          truncateSync(dest, 0)
        }
      }
    }

    if (reuse === undefined) {
      reuse = await downloadOne(descriptor, dir, { signal, onProgress, overall, digests })
    } else {
      overall.bytes += reuse.bytes
    }
    files[descriptor.name] = { bytes: reuse.bytes, sha256: reuse.sha256 }
  }

  const manifest = {
    commit: MODEL_REVISIONS,
    updatedAt: new Date().toISOString(),
    files,
  }
  await writeFile(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
  onProgress?.({ phase: 'complete', bytes: overall.bytes, total: overall.total })
  return manifest
}
