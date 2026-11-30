# Maskd privacy guard

中文使用说明见 [README.md](../README.md)。

Masks personal data and secrets inside model requests with [maskd](https://github.com/2018wzh/maskd)'s
detection, reversible vault, and protocol splicing — running **in this process** through the
`maskd_napi` addon — then restores the original values in the reply.

## What happens to one model call

1. `llm-pi-ai/request-headers` stamps a one-off nonce on the outbound call for a protected provider
   and records which session it belongs to.
2. The Harness Host's `fetch` middleware sees that nonce on the very next request, removes the
   header, and asks the engine to mask the body. The engine splices the JSON in place: phone
   numbers, ID cards, bank cards, emails, IPs, MACs, URLs, home paths, API keys, private keys, and
   your dictionary terms become `__MASKD_<TYPE>_<id>__` placeholders that stay stable for the
   session.
3. The provider answers. Streaming SSE and non-streaming JSON responses are restored byte for byte
   with maskd's own per-protocol restorers, including placeholders that a chunk boundary splits.
4. The Maskd settings page shows a few numbers: protected requests, masked values, the busiest category,
   p50/p95 masking time, and restore errors.

Providers never receive the plaintext, the session log keeps it, and this plugin never rewrites your
provider configuration — disable the switch and the original `fetch` is restored.

## Configuration

The switch and provider list are on this page. Everything below lives in the plugin's own
configuration form:

| Field | Meaning |
|---|---|
| `enabled` | Master switch. `false` installs no interception at all (default). |
| `providers` | Provider routes to protect; defaults to `deepseek-official`, the official DeepSeek route. |
| `officialHosts` | Hosts of the official DeepSeek adapter, which builds its requests outside `llm-pi-ai` and therefore carries no nonce. Defaults to `api.deepseek.com`. |
| `maskRequests` / `restoreResponses` | One-way masking, or masking plus restoration. |
| `detect.cn` / `.common` / `.secrets` / `.dict` | Rule families to run. |
| `entityActions` | Per-category action: `pseudonymize`, `redact`, `hash`, `block`, or `allow`. |
| `allowlist` | Never-masked values (`example.com` and `localhost` by default). |
| `dictionaryTerms` | Extra terms to mask as `CUSTOM`. |
| `timeoutMs` | Detection budget per request. |
| `maxRequestBytes` | Requests above this size pass through unmasked. |
| `failOpen` | Forward the untouched request when the engine or middleware fails. |
| `opfEnabled` | Neural (OPF) detector switch, off by default (1.6 GB model, worker processes). |
| `opf.device` | `auto`, `cpu`, or `cuda` (CUDA needs a worker built with `OPF_CUDA=ON`). |
| `opf.workers` / `.bulkWorkers` | Worker processes for normal and oversized requests. |
| `opf.threadsPerWorker` | Threads per worker; `0` sizes it from the host (half the logical CPUs, 4–16). |
| `opf.modelDir` / `.workerBin` | Override the model directory or worker executable. |

## Neural detection (OPF)

The page has a second switch for maskd's neural detector. It adds a local NER model on top of the
rules (names, addresses, dates) and runs in isolated worker processes.

- **The model is not bundled.** `Download model` fetches the four files from the pinned Hugging Face
  revisions maskd itself pins — 1.6 GB — into `%DSH_HOME%/maskd/models/privacy-filter`, resumes
  interrupted transfers, verifies each file against a recorded SHA-256, and writes a manifest so later
  checks do not re-hash a gigabyte. A digest mismatch re-downloads that file instead of trusting it.
- **Readiness is reported, never guessed.** The strip shows `starting`, `ready`, `degraded`,
  `missing_model`, `missing_worker`, `unsupported_platform`, or `failed` with the reason, plus
  per-file state and the worker path.
- **Turning it on without a model is safe.** The engine keeps rules-only detection and the page says
  why; requests are never failed because the detector is absent.
- **Windows uses its own transport.** The worker talks over named shared memory plus a named pipe
  (Linux/macOS/WSL2 use POSIX shared memory plus a Unix socket); the protocol is identical, so the
  page, counters, and readiness states are the same everywhere. Build the worker with
  `scripts/build-opf-worker.ps1` in the maskd repository and put `opf-worker.exe` plus the GGML DLLs
  in `%DSH_HOME%/maskd/bin` (or point `opf.workerBin` at them).

## Limits worth knowing

- **Windows x64 artifact.** The shipped addon is built for `win32-x64`; other platforms need
  `scripts/build-napi.ps1` (or `.sh`) from the maskd repository. The neural model and worker are
  separate downloads by design.
- **No tools.** This version contributes no model-facing tool; the settings page reports state and
  the engine writes counters only.
- **Fail-open by default.** A defect in masking or restoration forwards the original bytes and
  increments a counter; five consecutive defects open a circuit breaker that stops interception
  until the plugin reloads, so a fault can never silently break every model call.
- **Dropped signed thinking.** Anthropic `thinking` blocks and Gemini `thoughtSignature` parts that
  this engine did not itself commit cannot be replay-verified. They are dropped (Gemini: the
  signature only) before masking, because forwarding an unverifiable signed block with plaintext is
  worse than losing it.

## What was verified

- maskd's Rust engine suite (19 cases: aliasing stability, session isolation, JSON splicing,
  split-chunk SSE restoration, redact/block policies, dictionary reload, counters, OPF span merging
  through a mock backend, and the status/readiness state machine), plus the ignored real-worker case
  run against a Windows build of `opf-worker.exe` and the 1.6 GB model: it warmed the pool and
  returned a `PERSON` span.
- The addon's Node smoke suite, its OPF surface checks (`scripts/opf-check.mjs`, 7 checks), and the
  model provisioner against a local HTTP server (`scripts/model-check.mjs`, 8 checks: fresh
  download, cache hit, single-file repair, range resume, range-ignoring servers, digest mismatch,
  cancellation, missing pins).
- The full plugin host half with a local upstream (`scripts/e2e.mjs`, 23 checks): nonce scoping,
  plaintext never leaving, split-chunk restoration, stats and config routes, neural status,
  model inspection against the real 1.6 GB download, `prepare` settling as a cache hit, the worker
  warming to `ready`, and a real request where the model detected and masked a person name.
- The same path inside a running Harness on Windows: the plugin spawned `opf-worker.exe`, the
  page reported `ready`, and probe requests produced `PERSON`/`DATE` vault entries (categories only
  the neural detector emits) whose aliases restored back to the original text.

Upstream detail worth knowing: maskd tags every placeholder with `LIT` when the value it is about to
replace already looks like a placeholder, and the neural detector also fires on such tokens inside a
long system prompt. The alias prefix is therefore sometimes `__MASKD_LIT_…` even for a `PERSON`
span; the vault row still records `PERSON`, the page counts it under `PERSON`, and restoration
chains back to the original value.

Rendered page appearance is left to the user.
