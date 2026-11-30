# Maskd 隐私护栏

对 DeepSeek Harness 发出的模型请求做可逆脱敏——手机号、证件号、API Key、文件路径，可选还包括人名、地址、日期——回复时再还原。引擎来自 [maskd](https://github.com/2018wzh/maskd)，以原生模块的形式跑在进程内；设置入口在**设置 → Maskd**。

English: [README.md](README.md)

## 一次请求发生了什么

1. **拦截** — 只处理配置中列出的 provider（默认 `ecnu`），其余请求原样放行。
2. **脱敏** — 命中的值替换为 `__MASKD_<TYPE>_<id>__` 占位符，原文以 AES-256-GCM 加密存入本机 SQLite 保管库。离开这台机器的请求体不含任何明文。
3. **还原** — 回复中的占位符换回原文，跨流式分块也能正确拼接。

占位符在同一会话内稳定、会话之间隔离。任何环节出错都**失败即放行**：请求不做改动直接发出并计数；连续五次出错触发熔断，关闭拦截直到插件重载。

## 安装

插件本体和原生模块是两件东西，都能在页面里装：

- **在线安装** — 在**设置 → Maskd → 高级 → 神经检测**里点「在线安装原生模块」或「在线安装 worker」，页面会从最新 release 取当前平台的产物放到位置并重载引擎，不需要工具链、不需要重启。
- **Release 产物** — 每个 tag 都发布 `maskd_napi.<platform>-<arch>.node` 与 `maskd_opf-worker.<platform>.tar.gz`，覆盖 Windows x64、Linux x64/arm64、macOS arm64/Intel，附 `SHA256SUMS.txt`。
- **本地编译** — `scripts/build-addon.sh`（或 `.ps1`）从 [maskd](https://github.com/2018wzh/maskd) 检出编译并热替换。

没有原生模块时插件照样启动，报 `installed: false`，并且完全不改动流量。神经检测还需要 worker 和 1.6 GB 模型：模型由页面下载并校验 sha256，`maskd_opf-worker.*` 解压到 `%DSH_HOME%/maskd/bin`，与其 GGML 运行库放在一起。

## 配置

**设置 → Maskd** 有两个视图。

**简单**（默认）——三个分组加一个模型开关，改动立即生效：

| 分组 | 覆盖内容 |
|---|---|
| 个人身份信息 | 人名、电话、邮箱、地址、日期、证件号 |
| 口令与密钥 | API Key、令牌、私钥、连接串、账号 |
| 文件与网络地址 | 文件路径、URL、IP、MAC |
| AI 模型 | 神经检测（规则写不出来的人名、地址、日期） |

**高级**——规则族、按类别处理（`pseudonymize` / `redact` / `hash` / `block` / `allow`）、白名单与词典、限额（请求字节、扫描 token、延迟预算）、失败兜底、受保护的 provider，以及检测器调优。改动在点「保存」之前只是草稿。

页面同时报告效果：受保护请求数、脱敏值数量、最活跃类别、延迟；开启模型后还有神经 token、转发 token、缓存命中、worker 重启、以及因超出扫描预算被跳过的请求数。

## 什么会离开这台机器

只有脱敏后的请求体，且只发往配置中列出的 provider。不会向 maskd 或任何第三方发送任何东西：引擎、保管库、缓存、模型都在 `%DSH_HOME%/maskd`（或 `~/.dsh/maskd`）下。唯一的对外请求是模型下载，且只在你按下「下载模型」时才开始。

关闭插件会彻底移除中间件——没有监听、没有进程、没有请求头残留。

## 性能

规则路径基本免费；神经检测按「新内容」付费一次，之后走缓存。

| 场景 | 本机实测 |
|---|---|
| 纯规则，8 KB 请求体 | p50 2.0 ms / p95 3.2 ms |
| 纯规则，800 KB 请求体 | p50 3.6 ms / p95 4.9 ms（重复） |
| 神经，10 万新 token | 冷 109 s，热 0.31 s（窗口全部命中） |
| 神经吞吐 | 12 线程 2.1–2.3k forward token/s |
| worker 启动（模型已缓存） | 2.6 s，常驻约 1.6 GB |

扫描预算（`opf.maxScanTokens`，默认 131,072 token，用模型自己的分词器计数）用来避免长会话卡死：超过预算的请求退回纯规则，并计入「跳过」。`node scripts/scan-bench.mjs 64 200 900` 可以在你的机器上复现这张表。

## 需要知道的限制

- 神经检测默认关闭，需要 worker 与模型，且只在 Windows、Linux、macOS、WSL2 上可用——这些平台才有共享内存与控制通道。
- 模型对英文人名识别较好，对中文人名基本无效；规则族又不覆盖自由文本里的人名，因此**中文人名目前不受保护**。
- 模型加载走窄字符路径：`%DSH_HOME%` 含非 ASCII 字符会导致模型加载失败。
- 删除 `%DSH_HOME%/maskd` 会连保管库一起删掉，旧会话将无法还原占位符；插件从不自动清理它。
- 扫描预算是安全阀而不是目标：很长的会话里大部分请求会因超预算而跳过模型，这是设计。

## 开发

```bash
node scripts/render-check.mjs     # 用 React hook 桩渲染设置页
node scripts/model-check.mjs      # 对着本地服务器验证模型供给
node scripts/e2e.mjs              # 主机侧端到端（需要原生模块）
```

`MASKD_ADDON_PATH` 可覆盖原生模块路径，`MASKD_E2E_MODEL_DIR` / `MASKD_E2E_WORKER` 用于在 e2e 中启用真实检测器分支。

发版靠打标签：`.github/workflows/release.yml` 在五个原生 runner 上、针对固定的 maskd ref（`MASKD_REF`）编译原生模块与 worker，打包插件，校验 tag 与 `package.json` 版本一致，最后带校验和发布。`.github/workflows/ci.yml` 在每次推送时跑上面的检查。

## 许可

Apache-2.0。引擎、worker 与模型绑定都在 [maskd](https://github.com/2018wzh/maskd)。
