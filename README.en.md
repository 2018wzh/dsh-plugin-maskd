# Maskd privacy guard (dsh-plugin-maskd)

[中文](README.md) · English

A privacy guard for [DeepSeek Harness](https://github.com/deepseek-ai) (DSH): before a model request leaves this machine, phone numbers, IDs, API keys, file paths and similar values become placeholders, and they are restored in the reply. The settings page reports how much was protected. Detection and masking run in-process through [maskd](https://github.com/2018wzh/maskd)'s engine — no external service is involved.

<p align="center">
  <img src="https://img.shields.io/github/v/release/2018wzh/dsh-plugin-maskd?label=release" alt="Release">
  <img src="https://img.shields.io/github/actions/workflow/status/2018wzh/dsh-plugin-maskd/ci.yml?label=ci" alt="CI">
  <img src="https://img.shields.io/github/stars/2018wzh/dsh-plugin-maskd?logo=github" alt="GitHub Stars">
  <img src="https://img.shields.io/github/license/2018wzh/dsh-plugin-maskd" alt="License">
</p>

<p align="center">
  <b>8</b> semantic entity types &nbsp;·&nbsp; <b>17</b> rule families &nbsp;·&nbsp; <b>3.6 ms</b> rules path on an 800 KB body &nbsp;·&nbsp; <b>2.1–2.3k</b> neural tokens/s &nbsp;·&nbsp; <b>0</b> outbound requests besides the model download
</p>

<!-- TOC -->
- [Install](#install)
  - [Desktop app: paste the repository URL](#desktop-app-paste-the-repository-url)
  - [Web / CLI (`dsh web`)](#web--cli-dsh-web)
  - [Native module and worker: install from the page](#native-module-and-worker-install-from-the-page)
- [What the settings page does](#what-the-settings-page-does)
- [What happens to one request](#what-happens-to-one-request)
- [Performance](#performance)
- [Known limits and disclaimer](#known-limits-and-disclaimer)
<!-- /TOC -->

## Install

### Desktop app: paste the repository URL

1. Copy the repository address:

   ```
   https://github.com/2018wzh/dsh-plugin-maskd
   ```

2. In the desktop app open **Plugins** in the sidebar → **Add plugin**, paste the address, press **Install**.
3. Restart DeepSeek Harness; **Settings → Maskd** then shows this page.

> [!IMPORTANT]
> The desktop `desktop` profile belongs to the Electron app. Do not use `dsh plugin --profile desktop …` — the CLI refuses it.

### Web / CLI (`dsh web`)

```bash
dsh plugin --profile web install 2018wzh/dsh-plugin-maskd
```

Updating means reinstalling:

```bash
dsh plugin --profile web remove 2018wzh/dsh-plugin-maskd
dsh plugin --profile web install 2018wzh/dsh-plugin-maskd
```

Run `dsh web` again afterwards and reload the page; **Maskd** appears in Settings.

### Native module and worker: install from the page

The plugin is plain JavaScript and works once installed; the masking engine is a native module that has to be in place.

1. **Settings → Maskd → Advanced → neural detection**, press **Install native module** (12–17 MB).
2. To also catch names, addresses and dates, press **Install worker**, then flip the AI switch in the same section.
3. The page downloads the model (four files, about 1.6 GB) and sha256-verifies it.

Both buttons fetch the current platform's asset from the latest release (Windows x64, Linux x64/arm64, macOS arm64/Intel) and take effect immediately — no toolchain, no restart.

<details>
<summary>Offline, or build it yourself</summary>

Compile the addon from a [maskd](https://github.com/2018wzh/maskd) checkout and swap it in:

```bash
MASKD_CHECKOUT=/path/to/maskd ./scripts/build-addon.sh   # Windows: .\scripts\build-addon.ps1
```

Or take `maskd_napi.<platform>-<arch>.node` from a release into `native/`, and unpack `maskd_opf-worker.<platform>.tar.gz` into `%DSH_HOME%/maskd/bin` beside its GGML runtime. Without an addon the plugin still starts, reports `installed: false`, and changes nothing.

</details>

## What the settings page does

**Settings → Maskd** has two views.

**Simple** (default) — three groups plus the model switch, each applied immediately:

| Group | Covers |
|---|---|
| Personal details | names, phone numbers, emails, addresses, dates, ID numbers |
| Passwords and keys | API keys, tokens, private keys, connection strings, account numbers |
| Files and network | file paths, URLs, IP and MAC addresses |
| AI model | neural detection: names, addresses and dates that rules cannot express |

**Advanced** — rule families, per-category action (`pseudonymize` / `redact` / `hash` / `block` / `allow`), allowlist and dictionaries, limits (request bytes, scan tokens, latency budget), the fail-safe, protected providers, and the detector's tuning. Edits stay a draft until **Save**.

The page also reports what it did: protected requests, masked values, busiest category, latency, and — with the model on — neural tokens, forwarded tokens, cache hits, worker restarts, and requests skipped for exceeding the scan budget.

## What happens to one request

1. **Intercept** — only the providers named in the configuration are touched (default `deepseek-official`, the official DeepSeek route); everything else passes through untouched. The official adapter never fires the pi-ai header hook, so its endpoints are recognised by host (default `api.deepseek.com`), while custom routes match by name.
2. **Mask** — detected values become `__MASKD_<TYPE>_<id>__`, and the originals are stored AES-256-GCM-encrypted in a local SQLite vault.
3. **Restore** — aliases are replaced in the response, including across streamed chunk boundaries.

| Item | Behaviour |
|---|---|
| What leaves this machine | Only the masked body, and only to configured providers |
| Vault, caches, model | All under `%DSH_HOME%/maskd` (or `~/.dsh/maskd`); nothing is uploaded |
| Only outbound request | The model download, and only when you press **Download model** |
| On failure | Fail open: the request goes out unchanged and a counter increments; five consecutive defects open a circuit breaker until the plugin reloads |
| When turned off | The middleware is removed entirely: no listener, no process, no header |

## Performance

The rules path is essentially free; the neural detector costs once per distinct content and is cached afterwards.

| Workload | Measured here (Windows, 12 threads) |
|---|---|
| Rules only, 8 KB body | 2.0 ms p50 / 3.2 ms p95 |
| Rules only, 800 KB body | 3.6 ms p50 / 4.9 ms p95 (repeat) |
| Neural, 100k new tokens | 109 s cold, 0.31 s warm (all windows cached) |
| Neural throughput | 2.1–2.3k forward tokens/s |
| Worker start (model cached) | 2.6 s, about 1.6 GB resident |

The scan budget (`opf.maxScanTokens`, default 131,072 tokens, counted with the model's tokenizer) keeps a long conversation from stalling: a request above it stays rules-only and is counted as skipped. `node scripts/scan-bench.mjs 64 200 900` reproduces the table.

## Known limits and disclaimer

- Neural detection is off by default, needs the worker plus a 1.6 GB model, and only runs on Windows, Linux, macOS and WSL2 — platforms with shared memory and a control channel.
- **Chinese person names are not protected today**: the model recognises English names well and Chinese names poorly, and rule families never cover free-form names.
- The model loader takes a narrow-character path: a non-ASCII `%DSH_HOME%` breaks model loading.
- Deleting `%DSH_HOME%/maskd` removes the vault, and old sessions can no longer restore their aliases. The plugin never prunes it.
- The scan budget is a safety valve, not a target: on a very long session most requests will exceed it and skip the model by design.
- Masking narrows the leak surface but does not guarantee zero leakage: content without a hit is still sent as-is. Judge the sensitivity of a session yourself.
- The model comes from a third party (the upstream version maskd pins); its licence and quality are the upstream's concern, not this plugin's or DSH's.

<details>
<summary>Relationship to maskd, layout, development and releases</summary>

This plugin is the DSH front end of [maskd](https://github.com/2018wzh/maskd): detection, the vault and protocol splicing all come from maskd's `maskd-napi` native module. The plugin intercepts, restores, and draws the page.

```
index.js / client.js / model.js   host half, browser half, model provisioning
cordis.patch.yml                  default config (enabled / providers / opfEnabled)
locale/{en,zh}.json  icon.svg     plugin metadata
scripts/                          build, render check, model check, e2e, scan bench
native/                           where the addon lands (binaries stay out of git)
```

```bash
node scripts/render-check.mjs   # renders the settings page with a React hook shim
node scripts/model-check.mjs    # model provisioning: download, resume, verify, cancel
node scripts/e2e.mjs            # host half end-to-end (needs the addon)
```

Releases are cut by tag: `.github/workflows/release.yml` builds the addon and the worker on five native runners against a pinned maskd ref (`MASKD_REF`), packs the plugin, refuses a tag that disagrees with `package.json`, and publishes everything with `SHA256SUMS.txt`.

</details>

Licence: Apache-2.0. The engine, worker and model bindings live in [maskd](https://github.com/2018wzh/maskd) (Apache-2.0).
