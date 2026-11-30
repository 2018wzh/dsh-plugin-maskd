# Maskd privacy guard

Masks sensitive values in DeepSeek Harness model requests — phone numbers, IDs, API keys, file paths, and optionally names, addresses and dates — then restores them in the reply. The engine is [maskd](https://github.com/2018wzh/maskd)'s, running in-process through a native addon; the settings live in **Settings → Maskd**.

中文说明：[README.zh-CN.md](README.zh-CN.md)

## What happens to one request

1. **Intercept** — only the providers named in the configuration are touched (default `ecnu`); every other call passes through untouched.
2. **Mask** — detected values become `__MASKD_<TYPE>_<id>__` aliases, and the originals are stored AES-256-GCM-encrypted in a local SQLite vault. The body that leaves this machine contains no plaintext.
3. **Restore** — aliases are replaced in the response, including across streamed chunk boundaries.

Aliases are stable inside one session and isolated between sessions. Any defect fails open: the request goes out unmasked, a counter increments, and five consecutive defects open a circuit breaker that switches interception off until the plugin reloads.

## Install

The plugin is one piece; the native addon is the other. Both are installable from this page:

- **Online** — in **Settings → Maskd → Advanced → neural detection**, press **Install native module** (or **Install worker**). The page fetches the matching asset from the latest release, writes it into place, and reloads the engine. No toolchain, no restart.
- **Release assets** — every tag publishes `maskd_napi.<platform>-<arch>.node` and `maskd_opf-worker.<platform>.tar.gz` for Windows x64, Linux x64/arm64 and macOS arm64/Intel, plus `SHA256SUMS.txt`.
- **From source** — `scripts/build-addon.sh` (or `.ps1`) compiles the addon from a [maskd](https://github.com/2018wzh/maskd) checkout and swaps it in.

Without an addon the plugin still starts, reports `installed: false`, and changes nothing. Neural detection additionally needs the worker and a 1.6 GB model: the page downloads and sha256-verifies the model, and `maskd_opf-worker.*` unpacks into `%DSH_HOME%/maskd/bin` beside its GGML runtime.

## Settings

**Settings → Maskd** has two views.

**Simple** (default) — three plain groups plus the model switch, each applied immediately:

| Group | Covers |
|---|---|
| Personal details | names, phone numbers, emails, addresses, dates, ID numbers |
| Passwords and keys | API keys, tokens, private keys, connection strings, account numbers |
| Files and network | file paths, URLs, IP and MAC addresses |
| AI model | the neural detector (names, addresses, dates that rules cannot express) |

**Advanced** — rule families, per-category action (`pseudonymize` / `redact` / `hash` / `block` / `allow`), allowlist and dictionaries, limits (request bytes, scan tokens, latency budget), the fail-safe, protected providers, and the detector's tuning. Edits stay a draft until **Save**.

The page also reports what it did: protected requests, masked values, busiest category, latency, and — with the model on — neural tokens, forwarded tokens, cache hits, worker restarts, and requests skipped for exceeding the scan budget.

## What leaves this machine

Only the masked body, and only for providers named in the configuration. Nothing is sent to maskd or anywhere else: the engine, the vault, the caches and the model all live under `%DSH_HOME%/maskd` (or `~/.dsh/maskd`). The model download is the one outbound request the plugin makes, and it only starts when you press **Download model**.

Turning the plugin off removes the middleware entirely — no listener, no process, no header.

## Performance

The rules path is essentially free; the neural detector costs once per distinct content and is cached afterwards.

| Workload | Measured here |
|---|---|
| Rules only, 8 KB body | 2.0 ms p50 / 3.2 ms p95 |
| Rules only, 800 KB body | 3.6 ms p50 / 4.9 ms p95 (repeat) |
| Neural, 100k new tokens | ~109 s cold, 0.31 s warm (all windows cached) |
| Neural throughput | 2.1–2.3k forward tokens/s on 12 threads |
| Worker start (model cached) | 2.6 s, ~1.6 GB resident |

The scan budget (`opf.maxScanTokens`, default 131,072 tokens, counted with the model's tokenizer) keeps a long conversation from stalling: a request above it stays rules-only and is counted as skipped. `node scripts/scan-bench.mjs 64 200 900` reproduces the table.

## Limits worth knowing

- Neural detection is off by default, needs the worker plus the model, and only runs on Windows, Linux, macOS and WSL2 — platforms with shared memory and a control channel.
- The model recognises English names well and Chinese names poorly; rule families never cover free-form names, so Chinese person names are not protected today.
- The model loader takes a narrow-character path: a non-ASCII `%DSH_HOME%` breaks model loading.
- Deleting `%DSH_HOME%/maskd` removes the vault, and old sessions can no longer restore their aliases. The plugin never prunes it.
- The scan budget is a safety valve, not a target: on a very long session most requests will exceed it and skip the model by design.

## Development

```bash
node scripts/render-check.mjs     # renders the settings page with a React hook shim
node scripts/model-check.mjs      # model provisioning against a local server
node scripts/e2e.mjs              # host half end-to-end (needs the addon)
```

`MASKD_ADDON_PATH` overrides the addon, `MASKD_E2E_MODEL_DIR` / `MASKD_E2E_WORKER` unlock the real-detector branch of the e2e run.

Releases are cut by tag: `.github/workflows/release.yml` builds the addon and the worker on five native runners against a pinned maskd ref (`MASKD_REF`), packs the plugin, refuses a tag that disagrees with `package.json`, and publishes everything with checksums. `.github/workflows/ci.yml` runs the checks above on every push.

## License

Apache-2.0. The engine, worker and model bindings live in [maskd](https://github.com/2018wzh/maskd).
