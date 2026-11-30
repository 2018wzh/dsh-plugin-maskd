# Maskd 隐私护栏（dsh-plugin-maskd）

中文 · [English](README.en.md)

为 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）打造的隐私护栏插件：模型请求离开本机前，把手机号、证件号、API Key、文件路径等敏感值换成占位符，回复时再还原成原文，并在设置页统计保护了多少内容。检测与脱敏由 [maskd](https://github.com/2018wzh/maskd) 的引擎在进程内完成，不经过任何外部服务。

<p align="center">
  <img src="https://img.shields.io/github/v/release/2018wzh/dsh-plugin-maskd?label=release" alt="Release">
  <img src="https://img.shields.io/github/actions/workflow/status/2018wzh/dsh-plugin-maskd/ci.yml?label=ci" alt="CI">
  <img src="https://img.shields.io/github/stars/2018wzh/dsh-plugin-maskd?logo=github" alt="GitHub Stars">
  <img src="https://img.shields.io/github/license/2018wzh/dsh-plugin-maskd" alt="License">
</p>

<p align="center">
  <b>8</b> 类语义实体 &nbsp;·&nbsp; <b>17</b> 条规则族 &nbsp;·&nbsp; 800 KB 请求体规则路径 <b>3.6 ms</b> &nbsp;·&nbsp; 神经检测 <b>2.1–2.3k</b> token/s &nbsp;·&nbsp; 除模型下载外 <b>0</b> 次外发
</p>

<!-- TOC -->
- [安装](#安装)
  - [桌面端（DeepSeek Harness 桌面版）：复制地址粘贴即可](#桌面端deepseek-harness-桌面版复制地址粘贴即可)
  - [Web 端 / CLI（`dsh web` 等）](#web-端--clidsh-web-等)
  - [原生模块与 worker：在页面里在线安装](#原生模块与-worker在页面里在线安装)
- [在设置页里做什么](#在设置页里做什么)
- [一次请求发生了什么](#一次请求发生了什么)
- [性能](#性能)
- [已知限制与免责声明](#已知限制与免责声明)
<!-- /TOC -->

## 安装

### 桌面端（DeepSeek Harness 桌面版）：复制地址粘贴即可

1. 复制本仓库地址：

   ```
   https://github.com/2018wzh/dsh-plugin-maskd
   ```

2. 打开桌面端 → 侧栏 **插件** → **添加插件**，把地址粘进输入框 → 点 **安装**。
3. 完成后**重启 DeepSeek Harness**；重启后在 **设置 → Maskd** 看到本页面。

> [!IMPORTANT]
> 桌面端的 `desktop` profile 由 Electron 应用独占，**不要**用 `dsh plugin --profile desktop …`，CLI 会直接拒绝。

### Web 端 / CLI（`dsh web` 等）

```bash
dsh plugin --profile web install 2018wzh/dsh-plugin-maskd
```

更新即重装：

```bash
dsh plugin --profile web remove 2018wzh/dsh-plugin-maskd
dsh plugin --profile web install 2018wzh/dsh-plugin-maskd
```

装完重跑 `dsh web` 并刷新页面，设置里出现 **Maskd** 页。

### 原生模块与 worker：在页面里在线安装

插件本体是纯 JavaScript，装好即可用；脱敏引擎是原生模块，需要单独就位。

1. **设置 → Maskd → 高级 → 神经检测**，点 **在线安装原生模块**（约 12–17 MB）。
2. 需要识别人名、地址、日期时，再点 **在线安装 worker**，然后在同一区域的开关里打开 AI 模型。
3. 模型（4 个文件，约 1.6 GB）由同一页面下载并做 sha256 校验。

页面会从最新 release 取当前平台的产物（Windows x64 / Linux x64·arm64 / macOS arm64·Intel），写入后立即生效，不需要工具链、不需要重启。

<details>
<summary>没有网络、或想自己编译</summary>

从 [maskd](https://github.com/2018wzh/maskd) 检出编译并热替换：

```bash
MACheckout=/path/to/maskd ./scripts/build-addon.sh   # Windows: .\scripts\build-addon.ps1
```

也可直接从 release 下载 `maskd_napi.<platform>-<arch>.node` 放进 `native/`，`maskd_opf-worker.<platform>.tar.gz` 解压到 `%DSH_HOME%/maskd/bin`（与它的 GGML 运行库放在一起）。没有原生模块时插件照样启动，报 `installed: false`，完全不改动流量。

</details>

## 在设置页里做什么

**设置 → Maskd** 有两个视图。

**简单**（默认）——三个分组加一个模型开关，改动立即生效：

| 分组 | 覆盖内容 |
|---|---|
| 个人身份信息 | 人名、电话、邮箱、地址、日期、证件号 |
| 口令与密钥 | API Key、令牌、私钥、连接串、账号 |
| 文件与网络地址 | 文件路径、URL、IP、MAC |
| AI 模型 | 神经检测：规则写不出来的人名、地址、日期 |

**高级**——规则族、按类别处理（`pseudonymize` / `redact` / `hash` / `block` / `allow`）、白名单与词典、限额（请求字节、扫描 token、延迟预算）、失败兜底、受保护的 provider，以及检测器调优。改动在点 **保存** 之前只是草稿。

页面同时给出效果数据：受保护请求数、脱敏值数量、最活跃类别、延迟；开启模型后还有神经 token、转发 token、缓存命中、worker 重启，以及因超预算被跳过的请求数。

## 一次请求发生了什么

1. **拦截** — 只处理配置里列出的 provider（默认 `deepseek-official`，即官方 DeepSeek 路由），其余请求原样放行。官方适配器不走 pi-ai 的请求头钩子，所以按主机名（默认 `api.deepseek.com`）识别它的端点；自定义路由仍按名字匹配。
2. **脱敏** — 命中的值替换为 `__MASKD_<TYPE>_<id>__`，原文以 AES-256-GCM 加密写入本机 SQLite 保管库。
3. **还原** — 回复里的占位符换回原文，跨流式分块也能正确拼接。

| 项 | 行为 |
|---|---|
| 离开本机的内容 | 只有脱敏后的请求体，且只发往配置中的 provider |
| 保管库 / 缓存 / 模型 | 全部在 `%DSH_HOME%/maskd`（或 `~/.dsh/maskd`）下，不上传 |
| 唯一的对外请求 | 模型下载，且只在你按「下载模型」时开始 |
| 出错时 | 失败即放行：请求原样发出并计数；连续 5 次出错熔断，关闭拦截直到插件重载 |
| 关闭插件后 | 中间件被完全移除：没有监听、没有进程、没有请求头残留 |

## 性能

规则路径基本免费，神经检测按「新内容」付费一次，之后全部走缓存。

| 场景 | 本机实测（Windows，12 线程） |
|---|---|
| 纯规则，8 KB 请求体 | p50 2.0 ms / p95 3.2 ms |
| 纯规则，800 KB 请求体 | p50 3.6 ms / p95 4.9 ms（重复） |
| 神经，10 万新 token | 冷 109 s，热 0.31 s（窗口全命中） |
| 神经吞吐 | 2.1–2.3k forward token/s |
| worker 启动（模型已缓存） | 2.6 s，常驻约 1.6 GB |

扫描预算（`opf.maxScanTokens`，默认 131,072 token，用模型自己的分词器计数）用来避免长会话卡死：超过预算的请求退回纯规则并计入「跳过」。`node scripts/scan-bench.mjs 64 200 900` 可在你的机器上复现。

## 已知限制与免责声明

- 神经检测默认关闭，需要 worker 与 1.6 GB 模型，且只在 Windows、Linux、macOS、WSL2 可用（这些平台才有共享内存与控制通道）。
- **中文人名目前不受保护**：模型对英文人名识别良好，对中文人名基本无效，而规则族不覆盖自由文本里的人名。
- 模型加载走窄字符路径：`%DSH_HOME%` 含非 ASCII 字符会导致模型加载失败。
- 删除 `%DSH_HOME%/maskd` 会连保管库一起删掉，旧会话将无法还原占位符；插件从不自动清理它。
- 扫描预算是安全阀而不是目标：很长的会话里大部分请求会因超预算跳过模型，这是设计。
- 脱敏降低泄露面，但**不保证零泄露**：无命中的内容仍会按原样发出。请自行评估会话内容的敏感程度。
- 模型来自第三方（maskd 固定的上游版本），其许可与质量由上游决定，与本插件及 DSH 无关。

<details>
<summary>与 maskd 的关系、目录结构、本地开发与发版</summary>

本插件是 [maskd](https://github.com/2018wzh/maskd) 的 DSH 前端：检测、保管库、协议拼接全部来自 maskd 的 `maskd-napi` 原生模块，插件只负责拦截、还原和界面。

```
index.js / client.js / model.js   主机侧、浏览器侧、模型供给
cordis.patch.yml                  默认配置（enabled / providers / opfEnabled）
locale/{en,zh}.json  icon.svg     插件元数据
scripts/                          构建、渲染检查、模型检查、端到端、扫描基准
native/                           原生模块落点（二进制不进仓库）
```

```bash
node scripts/render-check.mjs   # 用 React hook 桩渲染设置页
node scripts/model-check.mjs    # 模型供给：下载/续传/校验/取消
node scripts/e2e.mjs            # 主机侧端到端（需要原生模块）
```

发版靠打标签：`.github/workflows/release.yml` 在五个原生 runner 上针对固定的 maskd ref（`MASKD_REF`）编译原生模块与 worker，打包插件，校验 tag 与 `package.json` 版本一致，最后带 `SHA256SUMS.txt` 发布。

</details>

许可：Apache-2.0。引擎、worker 与模型绑定见 [maskd](https://github.com/2018wzh/maskd)（Apache-2.0）。
