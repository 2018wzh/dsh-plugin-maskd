# Maskd 隐私护栏 · 中文说明

DeepSeek Harness 插件：在模型请求离开本机之前，把个人信息与凭证换成占位符；模型返回后，在本机还原成原文。本次说明覆盖安装、配置、神经检测（OPF）的准备与排错。

- 插件包名：`@local/dsh-plugin-maskd`（当前以 `link:` 方式安装本目录）
- 依赖：maskd 仓库的引擎与 Node-API 原生模块（`native/maskd_napi.<平台>-<架构>.node`）
- 界面：**设置 → Maskd**（顶层设置页，和「通用设置」「模型」「内置插件」同级）

---

## 一、它做什么

一次模型调用会经过三个动作：

1. **拦截**：插件按 provider 名字（默认 `ecnu`）判断这条请求要不要保护，只对登记过的路由生效。
2. **脱敏**：本地引擎把请求体里的电话、邮箱、身份证、银行卡、密钥、路径、URL、IP 以及（开启 OPF 后）人名、地址、日期等替换成 `__MASKD_<类别>_<随机串>__` 形式的占位符，原始值加密存进本地 vault。
3. **还原**：模型返回的流式内容里只要出现占位符，就替换回原文，并按块处理跨块的占位符边界。

几件刻意为之的事：

- 发送给模型的请求里**不含明文**；本机 vault（`%DSH_HOME%\maskd\core.db`，AES-256-GCM）才保存映射。
- 同一会话内同一个值始终对应同一个占位符，模型可以正常指代；不同会话的别名互不通用。
- 任何一步出错都**失败开放（fail-open）**：请求照原样发出、计数加一，不会因为脱敏把对话打断；连续 5 次缺陷会自动熔断拦截并在页面上写明原因。

---

## 二、安装与启用

1. 把本目录安装为插件包（已安装在 `desktop` profile 中，`package.json` 里是 `link:D:/Workspace/dsh-maskd`）。
2. 在 `cordis.patch.yml` 里确认这个条目存在：

```yaml
- id: maskd
  name: "@local/dsh-plugin-maskd"
  config:
    enabled: true
    providers:
      - ecnu
    opfEnabled: true   # 需要神经检测时打开
```

3. 重启 Harness（首次安装原生模块必须重启；之后只换原生模块可以用下面的「热换」方法）。
4. 打开 **设置 → Maskd**，确认状态是「保护中」。

> **热换原生模块**：Windows 会锁住已加载的 `.node`。把新构建放到 `native/` 下、名字仍然匹配 `maskd_napi.<平台>-<架构>*.node`（例如 `...update.node`）即可，插件按修改时间取最新，重启插件（禁用→启用）就生效，不需要重启应用。`scripts/install-addon.ps1` 会做这件事并清理旧副本。

---

## 三、配置项

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `false` | 总开关；关掉就完全不拦截 |
| `providers` | `['ecnu']` | 要保护的 provider 名字（`llm-pi-ai` 表里的名字） |
| `maskRequests` | `true` | 脱敏请求体 |
| `restoreResponses` | `true` | 还原响应里的占位符 |
| `detect.cn` | `true` | 中文规则（手机号、身份证、银行卡等） |
| `detect.common` | `true` | 通用规则（邮箱、URL、IP、路径等） |
| `detect.secrets` | `true` | 密钥类（API key、私钥、JWT…） |
| `detect.dict` | `true` | 词典/自定义词 |
| `entityActions` | `{}` | 按类别指定 `pseudonymize` / `redact` / `hash` / `block` / `allow` |
| `allowlist` | `['example.com','localhost']` | 永不脱敏的值 |
| `dictionaryTerms` | `[]` | 额外按 `CUSTOM` 处理 |
| `timeoutMs` | `10000` | 单次检测的时间预算（毫秒） |
| `maxRequestBytes` | `8388608` | 请求体超过此值直接跳过脱敏 |
| `failOpen` | `true` | 出错时放行原请求 |
| `statsRefreshMs` | `5000` | 页面轮询间隔 |
| `opfEnabled` | `false` | 神经检测总开关 |
| `opf.device` | `auto` | `auto` / `cpu` / `cuda`（CUDA 需 worker 用 `-DOPF_CUDA=ON` 构建） |
| `opf.workers` | `1` | 常驻 worker 进程数 |
| `opf.bulkWorkers` | `0` | 大请求专用 worker 数；`0` 表示不额外占用内存 |
| `opf.threadsPerWorker` | `0` | 每 worker 线程数；`0` = 按本机自动（逻辑核数一半，4–16） |
| `opf.windowTokens` | `4096` | 每次推理的窗口大小 |
| `opf.contextTokensPerSide` | `1024` | 窗口两侧保留的上下文 |
| `opf.queueDeadlineMs` | `2000` | 单个窗口的排队截止时间 |
| `opf.bulkThresholdTokens` | `32768` | 超过多少 token 走 bulk 池 |
| `opf.modelDir` | 空 | 模型目录；空表示 `<DSH_HOME>/maskd/models/privacy-filter` |
| `opf.workerBin` | 空 | worker 可执行文件；空表示 `<DSH_HOME>/maskd/bin/opf-worker(.exe)` |
| `opf.ggufFilename` | `privacy-filter-q8.gguf` | 模型目录里的 GGUF 文件名 |
| `opf.maxScanTokens` | `131072` | 扫描文本超过该 **token 数** 的请求**只用规则**、跳过模型（用模型分词器计数；131k ≈ 512 KiB，覆盖普通代码任务）；`0` = 不设限 |

---

## 四、神经检测（OPF）

规则能抓住"格式固定"的东西，抓不住"Alice Wong 住在柏林"这种人名、地址、日期。OPF 用一个 1.6 GB 的隐私模型补上这部分，模型跑在**独立进程**里，崩溃不影响 Harness。

### 4.1 需要准备什么

| 组成 | 位置（默认） | 来源 |
|---|---|---|
| 模型文件（4 个，共 ~1.6 GB） | `<DSH_HOME>/maskd/models/privacy-filter/` | 页面「下载模型」，或 `node scripts/fetch-model.mjs <目录>`（maskd 仓库） |
| worker 可执行文件 + GGML 运行库 | `<DSH_HOME>/maskd/bin/opf-worker(.exe)`、三个 `ggml*.dll` / `libggml*.so*` | maskd 仓库 `scripts/build-opf-worker.ps1`（Windows）或 `scripts/build-opf-worker.sh` |

Windows 构建 worker：

```powershell
cd D:\Workspace\maskd
./scripts/build-opf-worker.ps1 -OutDir "$env:DSH_HOME\maskd\bin"
```

Linux / macOS：`./scripts/build-opf-worker.sh "$DSH_HOME/maskd/bin"`。

### 4.2 传输方式（与平台有关，协议一致）

| 平台 | 共享缓冲 | 控制通道 |
|---|---|---|
| Linux / macOS / WSL2 | POSIX 共享内存 | Unix domain socket |
| **原生 Windows** | 命名共享内存（`Local\maskd_opf_*`） | 命名管道（`\\.\pipe\maskd_opf_*`） |

两边都是「32 字节控制帧 + 一块零拷贝窗口」，所以页面、计数、状态在各平台完全一致。

### 4.3 状态含义

| 状态 | 含义 | 怎么办 |
|---|---|---|
| `disabled` | 开关没开 | 打开 `opfEnabled` |
| `missing_model` | 模型目录不完整 | 点「下载模型」 |
| `missing_worker` | 找不到 worker 可执行文件 | 用构建脚本生成并放到 `bin/` |
| `starting` | 正在加载模型（约 5–7 秒） | 等它变 `ready` |
| `ready` | 正常工作 | — |
| `degraded` | 曾经就绪，最近有错误 | 看页面错误数与原因 |
| `failed` | 启动失败 | 页面会写明原因（路径、DLL、内存） |
| `unsupported_platform` | 该平台没有共享内存传输 | 桌面三平台都不受影响 |
| `stale_addon` | 加载的原生模块太旧 | 重启 Harness 换新模块 |

**没有模型时不会失败**：引擎自动退回规则检测，页面照实写原因，请求不会被拒。

### 4.4 扫描预算与性能

模型推理速度约 **2.3k token/秒**（本机 8 线程，CPU）。实测：4 KB→0.47 s、32 KB→7.1 s、128 KB→27.3 s。

长对话的整体请求体可能到几百 KB 甚至 MB，首轮全量扫描要几分钟，因此：

- 预算按 **token** 计（用模型自己的分词器，不是估算）：默认 `opf.maxScanTokens = 131072`，约等于 512 KiB 英文/代码。普通代码任务（20k–50k token）会真正跑模型；超过预算的请求**只用规则**，页面「超预算跳过」+1。
- 为什么用 token：同样的「128k」在中文、代码、日志里对应的实际工作量差别很大，token 才是模型的实际成本单位。
- 想让它也覆盖超长会话：把 `maxScanTokens` 调大（`0` = 不设限），或用 `node scripts/scan-bench.mjs 200 900` 先量一下本机成本。
- 实测（本机，自动 12 线程，**全新内容**）：20k token → 20 s、50k token → 66 s、128k token ≈ 2 min；同一内容再扫 **0 s**（窗口缓存全命中）。持续会话每轮只需扫新增的尾部。

---

## 五、界面：在哪里看什么

**设置 → Maskd**（侧边栏独立一行，位于「内置插件」之后）：

- **顶部**：保护中 / 已关闭；provider 列表。
- **神经检测区块**：状态、设备与 worker 数（如 `cpu · 1+0`）、模型文件清单与校验、worker 路径、「下载模型 / 取消 / 打开开关」。
- **计数卡**：请求数、占位符数、响应还原数、最高频类别；OPF 就绪后追加神经 token、实际推理 token、窗口缓存命中、worker 重启、超预算跳过。
- **简单模式（默认）**：三组开关——个人身份信息 / 口令与密钥 / 文件与网络地址，加一个「用 AI 模型识别姓名和地址」开关；拨一下立即生效，不需要点保存。需要细调时点右上角「高级」或区块里的「高级设置」。
- **高级模式**（点「保存」才生效，保存后插件重载一次）：
  - **检测**：中文规则 / 通用规则 / 密钥类 / 词典词条 四个开关，外加「脱敏请求」「还原响应」；
  - **按类别处理**：17 个实体类别逐行下拉——`pseudonymize`（默认）/ `redact` / `hash` / `block` / `allow`；
  - **白名单与词典**：两个多行输入框，每行一个值；
  - **预算与兜底**：检测时间预算、最大脱敏体积、页面刷新间隔、失败开放开关；
  - **受保护的 provider**：每行一个名字（留空即不拦截）；
  - **神经检测调参**：设备、worker 数、大请求 worker、每 worker 线程、窗口 token、两侧上下文、大请求阈值、排队截止、神经扫描预算、模型目录、worker 路径、GGUF 文件名。
- **两个即时开关**：总开关与神经检测开关切换即生效（会重载插件），适合会话中随手开关。

---

## 六、排错

| 现象 | 排查 |
|---|---|
| 状态一直 `stale_addon` | 重启 Harness，让新原生模块加载 |
| `missing_worker` | `opf.workerBin` 指向的文件存在吗？Windows 还需要同目录的 `ggml*.dll` |
| `failed` 且原因是 `pf_load` | 模型路径含非 ASCII（如中文用户名）时 maskd 的 C++ 加载器可能打不开；换到纯 ASCII 目录 |
| 页面「超预算跳过」一直涨 | 当前请求超过 token 预算（默认 131k）；需要就调大 `opf.maxScanTokens`，先跑 `scripts/scan-bench.mjs` 看成本 |
| 首个请求明显变慢 | 模型加载 + 首轮扫描；之后走缓存 |
| 内存占用高 | 每个 worker 常驻一份 ~1.6 GB 模型映射；`opf.workers` 保持 1，`bulkWorkers` 保持 0 |
| 全程没脱敏 | 看 provider 名字是否匹配；`enabled` 是否 true；页面是否处于熔断 |
| 回复里出现占位符没还原 | 说明还原链断了（会话被删/库被清）；不要删除 `%DSH_HOME%\maskd` 下的 SQLite 文件 |

---

## 七、限制

- 只保护**登记过的 provider**；其它流量原样通过。
- 脱敏作用于请求体的文本单元（消息内容等），不改变 token 计数以外的协议结构；过大的请求体（>`maxRequestBytes`）整条跳过。
- 会话密钥与别名映射在本地库里；换机、清库会导致历史会话的占位符无法还原。
- 模型判定有误差：人名/地址这类由模型判断的类别，漏检与误检都可能；确定性规则不受影响。
- 神经检测会消耗 CPU，和 Harness 抢线程；笔记本上建议保持默认单 worker。
- 别名前缀可能显示为 `__MASKD_LIT_…` 而非类别名（上游 maskd 把"看起来像占位符"的值统一按字面量转义）；vault 里记录的类别仍是 `PERSON` 等，页面按真实类别统计，还原也正确。

---

## 八、验证记录（本机 Windows 实测）

- 原生 workspace `cargo check --all-targets` 干净；引擎测试 20 项通过；真实 worker 用例（预热 + 检出 `PERSON`）通过。
- 原生模块自检 7 项、Node smoke 9 项、模型供给 8 项通过。
- 插件端到端 23 项通过，包含：真实模型预热到 `ready`、一次真实请求里 `opf.tokens > 0`、人名被模型检出并脱敏。
- 运行中的 Harness 实测：`opf-worker.exe` 1 个（工作集 ~1.8 GB），探测请求产生 `PERSON`/`DATE` 记录（仅神经检测会产出这两类），回复逐字还原；同一时期 890 KB 的长会话请求按设计走「超预算跳过」。

---

## 附：脚本与环境变量

| 位置 | 用途 |
|---|---|
| `scripts/e2e.mjs` | 插件端到端测试；`MASKD_E2E_MODEL_DIR` / `MASKD_E2E_WORKER` 打开真实神经检测分支 |
| `scripts/model-check.mjs` | 模型下载/续传/校验/取消的离线测试 |
| `scripts/scan-bench.mjs` | 量神经扫描成本：`node scripts/scan-bench.mjs 64 200 900` 输出冷/热两种耗时与 forward token 数 |
| `scripts/install-addon.ps1` | 安装新原生模块并清理旧副本 |

| 变量 | 用途 |
|---|---|
| `MASKD_ADDON_PATH` | 强制指定原生模块路径（测试用） |
| `MASKD_OPF_WORKER` / `MASKD_OPF_MODEL_DIR` | 引擎测试直连 worker 与模型 |
| `DSH_HOME` | 数据根目录（默认 `~/.dsh`） |

更多实现细节与设计取舍见 [`docs/DETAIL.md`](docs/DETAIL.md)。
