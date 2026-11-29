// Verifies the model provisioner against a local HTTP server: fresh download,
// cache reuse, resume from a partial file, digest enforcement, and cancellation.
//
//   node scripts/model-check.mjs

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { inspect, prepare, readManifest } from '../model.js'

const ALPHA = Buffer.from('alpha '.repeat(4096))
const BETA = Buffer.from('beta '.repeat(2048))
const digest = (buffer) => createHash('sha256').update(buffer).digest('hex')

const requests = []
let honourRange = true
let slow = false
let serveWrongBytes = false

const server = createServer((req, res) => {
  requests.push({ url: req.url, range: req.headers.range })
  const body = serveWrongBytes
    ? Buffer.concat([Buffer.from('tampered '), BETA])
    : req.url === '/alpha.bin' ? ALPHA : BETA
  const range = honourRange ? /^bytes=(\d+)-$/.exec(req.headers.range ?? '') : null
  if (range !== null) {
    const start = Number(range[1])
    const slice = body.subarray(start)
    res.writeHead(206, {
      'content-length': String(slice.length),
      'content-range': `bytes ${start}-${body.length - 1}/${body.length}`,
      'accept-ranges': 'bytes',
    })
    res.end(slice)
    return
  }
  res.writeHead(200, { 'content-length': String(body.length), 'accept-ranges': 'bytes' })
  if (!slow) {
    res.end(body)
    return
  }
  // Dribble the body out so a cancel lands mid-transfer.
  let offset = 0
  const timer = setInterval(() => {
    if (offset >= body.length) {
      clearInterval(timer)
      res.end()
      return
    }
    res.write(body.subarray(offset, offset + 64))
    offset += 64
  }, 20)
  res.on('close', () => clearInterval(timer))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const files = [
  { name: 'alpha.bin', optional: false, url: `${origin}/alpha.bin` },
  { name: 'beta.bin', optional: false, url: `${origin}/beta.bin` },
]
const digests = {
  'alpha.bin': { bytes: ALPHA.length, sha256: digest(ALPHA) },
  'beta.bin': { bytes: BETA.length, sha256: digest(BETA) },
}

const failures = []
const check = async (name, body) => {
  try {
    await body()
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push(name)
    console.error(`FAIL ${name}: ${error.message}`)
  }
}

const dir = await mkdtemp(join(tmpdir(), 'maskd-model-check-'))
try {
  await check('fresh download writes both files and a manifest', async () => {
    const events = []
    const manifest = await prepare({ dir, files, digests, onProgress: (event) => events.push(event) })
    assert.equal(requests.length, 2)
    assert.deepEqual(Object.keys(manifest.files).sort(), ['alpha.bin', 'beta.bin'])
    assert.equal((await readFile(join(dir, 'alpha.bin'))).length, ALPHA.length)
    assert.equal(events.at(-1).phase, 'complete')
    const state = await inspect(dir)
    assert.equal(state.partBytes, 0)
  })

  await check('a second prepare is a cache hit', async () => {
    requests.length = 0
    await prepare({ dir, files, digests })
    assert.equal(requests.length, 0)
  })

  await check('a corrupted file is re-downloaded alone', async () => {
    requests.length = 0
    await writeFile(join(dir, 'beta.bin'), 'corrupted')
    await prepare({ dir, files, digests })
    // Only the corrupted member is fetched; `alpha.bin` stays a cache hit.
    assert.deepEqual(requests.map((request) => request.url), ['/beta.bin'])
    assert.equal(digest(await readFile(join(dir, 'beta.bin'))), digests['beta.bin'].sha256)
  })

  await check('a partial file resumes with a range request', async () => {
    requests.length = 0
    await writeFile(join(dir, 'alpha.bin.part'), ALPHA.subarray(0, 1024))
    // The final file is still present, so remove it to force the download path.
    await rm(join(dir, 'alpha.bin'))
    await prepare({ dir, files, digests })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].range, 'bytes=1024-')
    assert.equal(digest(await readFile(join(dir, 'alpha.bin'))), digests['alpha.bin'].sha256)
  })

  await check('a server that ignores ranges restarts cleanly', async () => {
    honourRange = false
    await rm(join(dir, 'alpha.bin'))
    await writeFile(join(dir, 'alpha.bin.part'), ALPHA.subarray(0, 512))
    const manifest = await prepare({ dir, files, digests })
    honourRange = true
    assert.equal(digest(await readFile(join(dir, 'alpha.bin'))), digests['alpha.bin'].sha256)
    assert.equal(manifest.files['alpha.bin'].sha256, digests['alpha.bin'].sha256)
  })

  await check('tampered bytes are rejected and never promoted', async () => {
    serveWrongBytes = true
    await rm(join(dir, 'beta.bin'))
    await assert.rejects(() => prepare({ dir, files, digests }), /digest mismatch/)
    serveWrongBytes = false
    const final = await stat(join(dir, 'beta.bin')).then(() => true, () => false)
    assert.equal(final, false, 'a mismatching download must not reach the final name')
  })

  await check('cancellation aborts mid-transfer and keeps the partial', async () => {
    slow = true
    await rm(join(dir, 'alpha.bin'))
    const controller = new AbortController()
    const running = prepare({ dir, files, digests, signal: controller.signal })
    await new Promise((resolve) => setTimeout(resolve, 120))
    controller.abort()
    await assert.rejects(() => running)
    slow = false
    const partSize = await stat(join(dir, 'alpha.bin.part')).then((info) => info.size, () => 0)
    assert.ok(partSize > 0, 'the partial file must survive a cancel so a retry can resume')
  })

  await check('prepare refuses files without a pinned digest', async () => {
    await assert.rejects(
      () => prepare({ dir, files: [{ name: 'x.bin', url: `${origin}/beta.bin` }], digests: {} }),
      /no pinned digest/,
    )
  })
} finally {
  server.close()
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nall model checks passed')
