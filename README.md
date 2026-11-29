# dsh-plugin-maskd

Privacy guard for [DeepSeek Harness](https://github.com/deepseek-ai): masks phones, IDs, keys, paths — and optionally names, addresses and dates via a local neural model — in model requests, then restores them in the reply. Comes from [maskd](https://github.com/2018wzh/maskd), the same engine that drives maskd's proxy.

中文说明：[README.zh-CN.md](README.zh-CN.md) · 实现与验证细节：[docs/DETAIL.md](docs/DETAIL.md)

## What it does

A model call passes through three steps:

1. **Intercept** — only provider routes named in the configuration (default `ecnu`) are touched; everything else goes through untouched.
2. **Mask** — the in-process engine replaces detected entities with `__MASKD_<TYPE>_<id>__` aliases and stores the originals AES-256-GCM-encrypted in a local vault. The request that leaves this machine contains no plaintext.
3. **Restore** — aliases are put back in the response, across streamed chunk boundaries.

Any defect fails open (the request goes out unchanged, a counter increments), and five consecutive defects open a circuit breaker. Aliases are stable within a session and isolated between sessions.

## Install

Two pieces: this plugin, and the native addon it loads.

**Plugin.** Install the checkout as a DeepSeek Harness bundle — through the plugin manager in Settings, or by adding it to a profile's `package.json` dependencies:

```json
"@local/dsh-plugin-maskd": "link:D:/path/to/dsh-maskd"
```

Then add the bundle to `cordis.patch.yml`:

```yaml
- id: maskd
  name: "@local/dsh-plugin-maskd"
  config:
    enabled: true
    providers: [ecnu]
```

**Addon and worker, online.** Settings → Maskd → *Install native module* / *Install worker* fetches the matching asset from the latest release and puts it in place — no toolchain needed. The native module reloads immediately; the worker activates on the next switch flip.

**Addon, local build.** `native/maskd_napi.<platform>-<arch>.node` is a build artifact and is not in the repo:

```bash
./scripts/build-addon.sh          # needs a maskd checkout: MASK_CHECKOUT=/path/to/maskd
```

or drop the matching release asset in — every release ships all five targets:

| asset | platform |
|---|---|
| `maskd_napi.win32-x64.node` | Windows x64 |
| `maskd_napi.linux-x64.node` | Linux x64 |
| `maskd_napi.linux-arm64.node` | Linux arm64 |
| `maskd_napi.darwin-arm64.node` | macOS arm64 |
| `maskd_napi.darwin-x64.node` | macOS Intel |

Without it the plugin still starts, reports `installed: false`, and changes nothing.

Neural detection (names, addresses, dates) additionally needs the isolated worker and a 1.6 GB model. Each release ships `maskd_opf-worker.<platform>.tar.gz`; extract it into the harness data dir so that `opf-worker` (and its GGML runtime) sit in `%DSH_HOME%/maskd/bin` next to each other, then enable the switch. The settings page downloads and verifies the model. Without either the engine stays rules-only and says why.

## Settings

**Settings → Maskd**, its own page beside General / Models / Plugins:

- **Simple** (default): three plain switches — personal details, passwords and keys, files and network addresses — plus one switch for the AI model. Flips apply immediately.
- **Advanced**: rule families, per-category action (`pseudonymize` / `redact` / `hash` / `block` / `allow`), allowlist and dictionary, budgets and fail-safe, protected providers, and the neural detector's tuning. Edits are a draft until Save.

The page also shows counters: protected requests, masked values, busiest category, latency, and — with the model on — neural tokens, forwarded tokens, window-cache hits, worker restarts, and requests skipped for exceeding the scan budget.

## Performance

The neural detector is the only expensive part, and it is cached:

| Body | First scan (cold) | Same body again |
|---|---|---|
| 20k tokens | ~15-20 s | 0.0 s |
| 50k tokens | ~50-65 s | 0.0 s |
| 128k tokens | ~2 min | 0.0 s |

Unchanged windows are never re-forwarded, so a continuing session pays only for the new tail. The scan budget (`opf.maxScanTokens`, default 131,072, counted with the model tokenizer) keeps a huge conversation from stalling; requests above it stay rules-only and are counted as skipped. `node scripts/scan-bench.mjs 64 200 900` reproduces the numbers on your machine.

## Development

```bash
node scripts/render-check.mjs      # renders the settings page with a hook shim
node scripts/model-check.mjs       # model provisioning against a local server
node scripts/e2e.mjs               # host half end-to-end (needs the addon)
```

`MASKD_ADDON_PATH` overrides the addon path; `MASKD_E2E_MODEL_DIR` / `MASKD_E2E_WORKER` unlock the real neural-detector branch in the e2e run.

## License

Apache-2.0. The engine, worker and model bindings live in [maskd](https://github.com/2018wzh/maskd).
