/**
 * maskd integration — browser half.
 *
 * One page inside Settings → Plugins. It polls the Host's read-only stats route
 * and posts the master switch back to the Host, which writes it through the
 * settings service. Nothing here talks to maskd directly: the engine lives in
 * the Host process and the browser never holds masked or original values.
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-plugin-maskd',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'plugin.maskd'
    const STATS_PATH = '/dsh-maskd/stats'
    const CONFIG_PATH = '/dsh-maskd/config'

    const dictionaries = {
      en: {
        tab: 'Maskd',
        title: 'Maskd privacy guard',
        subtitle: 'Sensitive values leave this machine as placeholders and return restored.',
        'status.on': 'Protecting',
        'status.off': 'Protection off',
        'status.engineDown': 'Engine unavailable',
        'status.circuit': 'Interception paused',
        'status.loading': 'Checking',
        'toggle.label': 'Mask model traffic',
        'toggle.hint': 'Applies to the providers listed below. Changing it reloads this plugin.',
        'providers.label': 'Protected providers',
        'providers.empty': 'No provider selected; add one in the plugin configuration.',
        'metrics.requests': 'Protected requests',
        'metrics.spans': 'Masked values',
        'metrics.topCategory': 'Top category',
        'metrics.p50': 'p50 mask time',
        'metrics.p95': 'p95 mask time',
        'metrics.restoreErrors': 'Restore errors',
        'detail.engine': 'Engine',
        'detail.addon': 'Addon',
        'detail.dataDir': 'Vault directory',
        'detail.intercepted': 'Intercepted',
        'detail.skipped': 'Passed through',
        'detail.defects': 'Defects',
        'actions.refresh': 'Refresh',
        'actions.updated': 'Updated {time}',
        'actions.configHint': 'Detection rules, entity actions, allowlist, and dictionary terms live in this plugin configuration form.',
        'opf.label': 'Neural detection (OPF)',
        'opf.hint': 'Adds a local NER model for names, addresses, and dates. It runs in an isolated worker and needs a 1.6 GB model.',
        'opf.off': 'Neural detection off',
        'opf.on': 'Neural detection on',
        'opf.state.disabled': 'Not loaded',
        'opf.state.starting': 'Loading worker',
        'opf.state.ready': 'Ready',
        'opf.state.degraded': 'Worker unhealthy',
        'opf.state.missing_model': 'Model missing',
        'opf.state.missing_worker': 'Worker missing',
        'opf.state.unsupported_platform': 'Unsupported on this platform',
        'opf.state.failed': 'Failed',
        'opf.state.stale_addon': 'Native module needs a restart',
        'opf.state.unknown': 'Unknown',
        'opf.unsupported': 'This build cannot host the isolated worker: it needs shared memory plus a control channel, provided on Linux, macOS, WSL2, and Windows. Install the worker and model, or run the harness on one of those platforms.',
        'opf.stale': 'The native module loaded by this harness predates neural detection. Restart the harness to load the rebuilt addon.',
        'opf.model': 'Model',
        'opf.modelReady': '{size} on disk, verified',
        'opf.modelPartial': '{bytes} of {total}',
        'opf.download': 'Download model',
        'opf.cancelDownload': 'Cancel download',
        'opf.downloading': 'Downloading {file} · {percent}%',
        'opf.downloadDone': 'Download complete',
        'opf.downloadFailed': 'Download failed: {message}',
        'opf.worker': 'Worker',
        'opf.workerReady': 'found',
        'opf.workerMissing': 'not found',
        'opf.installAddon': 'Install native module',
        'opf.installWorker': 'Install worker',
        'opf.installHint': 'Downloaded from the latest GitHub release for this platform.',
        'opf.installing': 'Installing…',
        'opf.installAddonDone': 'Native module installed ({size}); it is live already.',
        'opf.installWorkerDone': 'Worker installed ({size}). Enable the switch above to start the detector.',
        'opf.installFailed': 'Install failed: {message}',
        'opf.tokens': 'Neural tokens',
        'opf.forwardTokens': 'Forwarded tokens',
        'opf.cacheHits': 'Window cache hits',
        'opf.respawns': 'Worker restarts',
        'mode.simple': 'Simple',
        'mode.advanced': 'Advanced',
        'simple.title': 'What should be protected',
        'simple.hint': 'Flip a switch to include or skip a whole group. Nothing else needs setting.',
        'simple.personal': 'Personal details',
        'simple.personalHint': 'Phone numbers, ID cards, emails, names, addresses and dates.',
        'simple.secrets': 'Passwords and keys',
        'simple.secretsHint': 'API keys, private keys, tokens, card and account numbers.',
        'simple.network': 'Files and network addresses',
        'simple.networkHint': 'File paths, URLs, IP and MAC addresses.',
        'simple.ai': 'Use the AI model for names and addresses',
        'simple.aiHint': 'A local 1.6 GB model catches names, addresses and dates the rules miss. Needs the model and worker below.',
        'simple.aiReady': 'Model loaded and answering',
        'simple.aiOnDisk': 'Model files verified',
        'simple.applied': 'Applied.',
        'simple.advanced': 'Advanced settings',
        'cfg.title': 'Configuration',
        'cfg.hint': 'Changes apply when you save; the plugin reloads to pick them up.',
        'cfg.loading': 'Reading the current configuration…',
        'cfg.dirty': 'unsaved',
        'cfg.save': 'Save',
        'cfg.reset': 'Discard',
        'cfg.saved': 'Saved. The plugin is reloading…',
        'cfg.rejected': '{count} field(s) were ignored',
        'cfg.inherit': 'default',
        'cfg.groupDetect': 'Detection',
        'cfg.groupDetectHint': 'Which rule families run in-process. The neural model is configured below.',
        'cfg.cn': 'Chinese rules',
        'cfg.cnHint': 'Mobile numbers, ID cards, landlines, plates, credit codes.',
        'cfg.common': 'Common rules',
        'cfg.commonHint': 'Email, URL, IPv4/IPv6, MAC, Unix and Windows paths.',
        'cfg.secrets': 'Secrets',
        'cfg.secretsHint': 'API keys, private keys, JWTs, passwords, connection strings.',
        'cfg.dict': 'Dictionary terms',
        'cfg.dictHint': 'The custom list below, matched as CUSTOM entities.',
        'cfg.maskRequests': 'Mask requests',
        'cfg.maskRequestsHint': 'Replace values before the request leaves this machine.',
        'cfg.restore': 'Restore responses',
        'cfg.restoreHint': 'Put the original values back in the reply, including streamed chunks.',
        'cfg.groupActions': 'Per-category action',
        'cfg.groupActionsHint': 'pseudonymize replaces with a stable alias, redact emits [REDACTED_*], hash emits a short digest, block refuses the request, allow leaves it alone.',
        'cfg.action.default': 'pseudonymize (default)',
        'cfg.action.pseudonymize': 'pseudonymize',
        'cfg.action.redact': 'redact',
        'cfg.action.hash': 'hash',
        'cfg.action.block': 'block',
        'cfg.action.allow': 'allow',
        'cfg.groupLists': 'Allowlist and dictionary',
        'cfg.allowlist': 'Never mask (one per line)',
        'cfg.allowlistHint': 'Exact values, one per line. `example.com` and `localhost` are the defaults.',
        'cfg.dictionary': 'Extra terms to mask (one per line)',
        'cfg.dictionaryHint': 'Useful for internal project names and hostnames.',
        'cfg.groupProviders': 'Protected providers',
        'cfg.providers': 'Provider names (one per line)',
        'cfg.officialHosts': 'Official route hosts (one per line)',
        'cfg.officialHostsHint': 'The official DeepSeek adapter does not fire the pi-ai header hook, so its endpoints are recognised by host instead.',
        'cfg.providersHint': 'Provider names to protect, e.g. `deepseek-official` or a custom route like `ecnu`. Empty means nothing is intercepted.',
        'cfg.groupLimits': 'Budgets and fail-safe',
        'cfg.timeout': 'Detection budget',
        'cfg.timeoutHint': 'Scales with body size; a slow request falls back to the original body.',
        'cfg.maxBytes': 'Largest body to mask',
        'cfg.maxBytesHint': 'Larger requests bypass masking entirely.',
        'cfg.refresh': 'Page refresh',
        'cfg.refreshHint': 'How often this page re-reads the counters.',
        'cfg.failOpen': 'Fail open',
        'cfg.failOpenHint': 'On an engine fault, send the original request instead of blocking the session.',
        'cfg.groupOpf': 'Neural detector',
        'cfg.groupOpfHint': 'Turned on by the switch above. These are its tuning knobs; save must reload the plugin.',
        'cfg.device': 'Device',
        'cfg.deviceHint': 'cuda needs a worker built with -DOPF_CUDA=ON.',
        'cfg.workers': 'Workers',
        'cfg.workersHint': 'Each worker keeps the whole model resident.',
        'cfg.bulkWorkers': 'Bulk workers',
        'cfg.bulkWorkersHint': 'Extra pool for huge requests; 0 saves 1.6 GB of memory.',
        'cfg.threads': 'Threads per worker',
        'cfg.threadsUnit': '0 = maskd default',
        'cfg.window': 'Window tokens',
        'cfg.context': 'Context per side',
        'cfg.bulkThreshold': 'Bulk threshold',
        'cfg.queue': 'Queue deadline',
        'cfg.maxScan': 'Neural scan budget',
        'cfg.maxScanHint': 'Counted with the model tokenizer. Larger requests stay rules-only; 0 = unlimited.',
        'cfg.tokensUnit': 'tokens',
        'cfg.modelDir': 'Model directory',
        'cfg.modelDirHint': 'Empty means <dataDir>/models/privacy-filter.',
        'cfg.workerBin': 'Worker executable',
        'cfg.workerBinHint': 'Empty means <dataDir>/bin/opf-worker.',
        'cfg.gguf': 'GGUF file name',
        'opf.skipped': 'Skipped (over budget)',
        'opf.budget': 'Neural scan budget',
        'opf.budgetHint': 'Requests whose scanned text exceeds the budget stay on rules-only detection; raise `opf.maxScanBytes` to include them.',
        'opf.files': 'Files',
        'opf.fileOk': 'ok',
        'opf.fileMissing': 'missing',
        'opf.enableHint': 'Turning this on reloads the plugin and starts the worker.',
        'opf.reason': 'Reason',
        'errors.stats': 'Host statistics unavailable.',
        'errors.toggle': 'Could not update the switch: {message}',
        'errors.opfToggle': 'Could not update neural detection: {message}',
        'errors.download': 'Could not start the download: {message}',
      },
      zh: {
        tab: 'Maskd',
        title: 'Maskd 隐私守护',
        subtitle: '敏感值以占位符离开本机，返回时再还原。',
        'status.on': '保护中',
        'status.off': '保护已关闭',
        'status.engineDown': '引擎不可用',
        'status.circuit': '拦截已暂停',
        'status.loading': '检查中',
        'toggle.label': '脱敏模型流量',
        'toggle.hint': '仅对下列 provider 生效。切换会重新加载本插件。',
        'providers.label': '受保护的 provider',
        'providers.empty': '尚未选择 provider，请在插件配置里添加。',
        'metrics.requests': '受保护请求',
        'metrics.spans': '已脱敏实体',
        'metrics.topCategory': '最高频类别',
        'metrics.p50': 'p50 脱敏耗时',
        'metrics.p95': 'p95 脱敏耗时',
        'metrics.restoreErrors': '还原错误',
        'detail.engine': '引擎',
        'detail.addon': '原生模块',
        'detail.dataDir': 'Vault 目录',
        'detail.intercepted': '已拦截',
        'detail.skipped': '已放行',
        'detail.defects': '异常',
        'actions.refresh': '刷新',
        'actions.updated': '更新于 {time}',
        'actions.configHint': '检测规则、实体处置方式、白名单与自定义词典在该插件的配置表单里。',
        'opf.label': '神经检测（OPF）',
        'opf.hint': '启用本地 NER 模型识别姓名、地址、日期。它在隔离的 worker 进程里运行，需要下载 1.6 GB 模型。',
        'opf.off': '神经检测已关闭',
        'opf.on': '神经检测已开启',
        'opf.state.disabled': '未加载',
        'opf.state.starting': '正在加载 worker',
        'opf.state.ready': '就绪',
        'opf.state.degraded': 'worker 不健康',
        'opf.state.missing_model': '缺少模型',
        'opf.state.missing_worker': '缺少 worker',
        'opf.state.unsupported_platform': '当前平台不支持',
        'opf.state.failed': '加载失败',
        'opf.state.stale_addon': '原生模块需重启后更新',
        'opf.state.unknown': '未知',
        'opf.unsupported': '当前构建无法承载隔离 worker：它需要共享内存加控制通道，Linux、macOS、WSL2 与 Windows 都提供。请安装 worker 与模型，或换到这些平台运行。',
        'opf.stale': '当前 Harness 加载的原生模块早于神经检测功能。重启 Harness 以加载重新构建的 addon。',
        'opf.model': '模型',
        'opf.modelReady': '已就位 {size}，校验通过',
        'opf.modelPartial': '已下载 {bytes} / {total}',
        'opf.download': '下载模型',
        'opf.cancelDownload': '取消下载',
        'opf.downloading': '正在下载 {file} · {percent}%',
        'opf.downloadDone': '下载完成',
        'opf.downloadFailed': '下载失败：{message}',
        'opf.worker': 'Worker',
        'opf.workerReady': '已找到',
        'opf.workerMissing': '未找到',
        'opf.installAddon': '在线安装原生模块',
        'opf.installWorker': '在线安装 worker',
        'opf.installHint': '从 GitHub Release 最新版下载当前平台的构建。',
        'opf.installing': '安装中…',
        'opf.installAddonDone': '原生模块已安装（{size}），已立即生效。',
        'opf.installWorkerDone': 'worker 已安装（{size}）。打开上面的开关即可启动检测。',
        'opf.installFailed': '安装失败：{message}',
        'opf.tokens': '神经检测 token',
        'opf.forwardTokens': '实际推理 token',
        'opf.cacheHits': '窗口缓存命中',
        'opf.respawns': 'worker 重启次数',
        'mode.simple': '简单',
        'mode.advanced': '高级',
        'simple.title': '要保护什么',
        'simple.hint': '按组开关即可，不需要逐项配置。',
        'simple.personal': '个人身份信息',
        'simple.personalHint': '手机号、身份证、邮箱、姓名、地址、日期。',
        'simple.secrets': '口令与密钥',
        'simple.secretsHint': 'API key、私钥、令牌、银行卡与账号。',
        'simple.network': '文件与网络地址',
        'simple.networkHint': '文件路径、URL、IP 与 MAC 地址。',
        'simple.ai': '用 AI 模型识别姓名和地址',
        'simple.aiHint': '本地 1.6 GB 模型，补上规则抓不到的姓名、地址、日期。需要先准备模型与 worker。',
        'simple.aiReady': '模型已加载，正在工作',
        'simple.aiOnDisk': '模型文件已校验',
        'simple.applied': '已应用。',
        'simple.advanced': '高级设置',
        'cfg.title': '配置',
        'cfg.hint': '保存后生效，插件会重新加载一次。',
        'cfg.loading': '正在读取当前配置…',
        'cfg.dirty': '未保存',
        'cfg.save': '保存',
        'cfg.reset': '撤销修改',
        'cfg.saved': '已保存，插件正在重新加载…',
        'cfg.rejected': '有 {count} 项被忽略',
        'cfg.inherit': '默认',
        'cfg.groupDetect': '检测规则',
        'cfg.groupDetectHint': '选择在进程内运行哪些规则族；神经模型在下面单独配置。',
        'cfg.cn': '中文规则',
        'cfg.cnHint': '手机号、身份证、固话、车牌、统一社会信用代码。',
        'cfg.common': '通用规则',
        'cfg.commonHint': '邮箱、URL、IPv4/IPv6、MAC、Unix 与 Windows 路径。',
        'cfg.secrets': '密钥类',
        'cfg.secretsHint': 'API key、私钥、JWT、口令、连接串。',
        'cfg.dict': '词典词条',
        'cfg.dictHint': '下面自定义列表里的词，按 CUSTOM 处理。',
        'cfg.maskRequests': '脱敏请求',
        'cfg.maskRequestsHint': '请求离开本机前替换敏感值。',
        'cfg.restore': '还原响应',
        'cfg.restoreHint': '把原文还原回回复里，包括流式分块。',
        'cfg.groupActions': '按类别处理',
        'cfg.groupActionsHint': 'pseudonymize 换成稳定别名，redact 替换成 [REDACTED_*]，hash 换短摘要，block 直接拒绝该请求，allow 不处理。',
        'cfg.action.default': 'pseudonymize（默认）',
        'cfg.action.pseudonymize': 'pseudonymize',
        'cfg.action.redact': 'redact',
        'cfg.action.hash': 'hash',
        'cfg.action.block': 'block',
        'cfg.action.allow': 'allow',
        'cfg.groupLists': '白名单与词典',
        'cfg.allowlist': '永不脱敏（每行一个）',
        'cfg.allowlistHint': '精确值，每行一个；默认包含 `example.com` 与 `localhost`。',
        'cfg.dictionary': '额外要脱敏的词（每行一个）',
        'cfg.dictionaryHint': '适合内部项目名、主机名。',
        'cfg.groupProviders': '受保护的 provider',
        'cfg.providers': 'provider 名称（每行一个）',
        'cfg.officialHosts': '官方路由主机（每行一个）',
        'cfg.officialHostsHint': '官方 DeepSeek 适配器不走 pi-ai 的请求头钩子，因此按主机名识别它的端点。',
        'cfg.providersHint': '要保护的 provider 名，例如 `deepseek-official` 或自定义路由 `ecnu`；留空则不拦截任何流量。',
        'cfg.groupLimits': '预算与兜底',
        'cfg.timeout': '检测时间预算',
        'cfg.timeoutHint': '会随笔体大小放大；超时则按原文发送。',
        'cfg.maxBytes': '最大脱敏体积',
        'cfg.maxBytesHint': '超过该体积的请求整条跳过脱敏。',
        'cfg.refresh': '页面刷新间隔',
        'cfg.refreshHint': '本页重新读取计数的频率。',
        'cfg.failOpen': '失败开放',
        'cfg.failOpenHint': '引擎出错时照原样发送请求，而不是中断对话。',
        'cfg.groupOpf': '神经检测',
        'cfg.groupOpfHint': '由上面的开关启用；以下是它的调参项，保存后会重载插件。',
        'cfg.device': '设备',
        'cfg.deviceHint': 'cuda 需要 worker 用 -DOPF_CUDA=ON 构建。',
        'cfg.workers': 'worker 数量',
        'cfg.workersHint': '每个 worker 都会常驻整份模型。',
        'cfg.bulkWorkers': '大请求 worker',
        'cfg.bulkWorkersHint': '给超大请求的额外池；填 0 可省下 1.6 GB 内存。',
        'cfg.threads': '每 worker 线程数',
        'cfg.threadsUnit': '0 = 用 maskd 默认值',
        'cfg.window': '窗口 token',
        'cfg.context': '窗口两侧上下文',
        'cfg.bulkThreshold': '大请求阈值',
        'cfg.queue': '排队截止',
        'cfg.maxScan': '神经扫描预算',
        'cfg.maxScanHint': '按模型分词计算。超过该 token 数的请求只用规则；0 = 不设限。',
        'cfg.tokensUnit': 'token',
        'cfg.modelDir': '模型目录',
        'cfg.modelDirHint': '留空表示 <dataDir>/models/privacy-filter。',
        'cfg.workerBin': 'worker 可执行文件',
        'cfg.workerBinHint': '留空表示 <dataDir>/bin/opf-worker。',
        'cfg.gguf': 'GGUF 文件名',
        'opf.skipped': '超预算跳过',
        'opf.budget': '神经扫描预算',
        'opf.budgetHint': '扫描文本超过预算的请求只用规则检测；如需覆盖，调大 `opf.maxScanBytes`。',
        'opf.files': '文件',
        'opf.fileOk': '就绪',
        'opf.fileMissing': '缺失',
        'opf.enableHint': '开启后会重新加载插件并启动 worker。',
        'opf.reason': '原因',
        'errors.stats': 'Host 统计不可用。',
        'errors.toggle': '切换失败：{message}',
        'errors.opfToggle': '切换神经检测失败：{message}',
        'errors.download': '无法开始下载：{message}',
      },
    }

    const colors = {
      text: 'var(--dsw-alias-label-primary)',
      muted: 'var(--dsw-alias-label-secondary)',
      border: 'var(--dsw-alias-border-l1)',
      borderStrong: 'var(--dsw-alias-border-l2)',
      surface: 'var(--dsw-alias-bg-layer-1)',
      surfaceAlt: 'var(--dsw-alias-bg-layer-2)',
      brand: 'var(--dsw-alias-brand-primary)',
      ok: 'var(--dsw-alias-state-success-primary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      bad: 'var(--dsw-alias-state-error-primary)',
      idle: 'var(--dsw-alias-state-idle-primary)',
    }

    const styles = {
      page: {
        display: 'flex',
        flexDirection: 'column',
        gap: '18px',
        padding: '4px 0 24px',
        color: colors.text,
      },
      header: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' },
      title: { margin: 0, fontSize: '17px', fontWeight: 600, lineHeight: 1.4 },
      subtitle: { margin: '4px 0 0', fontSize: '13px', color: colors.muted, lineHeight: 1.5 },
      pill: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '4px 10px',
        borderRadius: '999px',
        border: `1px solid ${colors.border}`,
        background: colors.surfaceAlt,
        fontSize: '12px',
        whiteSpace: 'nowrap',
        color: colors.text,
      },
      dot: (color) => ({ width: '8px', height: '8px', borderRadius: '50%', background: color }),
      panel: {
        border: `1px solid ${colors.border}`,
        borderRadius: '12px',
        background: colors.surface,
        padding: '16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      },
      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' },
      rowLabel: { fontSize: '14px', fontWeight: 550 },
      hint: { fontSize: '12px', color: colors.muted, lineHeight: 1.5 },
      switch: (on) => ({
        position: 'relative',
        width: '40px',
        height: '22px',
        flex: '0 0 auto',
        borderRadius: '999px',
        border: `1px solid ${on ? colors.brand : colors.borderStrong}`,
        background: on ? colors.brand : colors.surfaceAlt,
        cursor: 'pointer',
        transition: 'background 120ms ease, border-color 120ms ease',
        padding: 0,
      }),
      knob: (on) => ({
        position: 'absolute',
        top: '2px',
        left: on ? '20px' : '2px',
        width: '16px',
        height: '16px',
        borderRadius: '50%',
        background: '#fff',
        transition: 'left 120ms ease',
      }),
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(148px, 1fr))', gap: '10px' },
      card: {
        border: `1px solid ${colors.border}`,
        borderRadius: '10px',
        background: colors.surfaceAlt,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      cardLabel: { fontSize: '12px', color: colors.muted },
      cardValue: { fontSize: '20px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', lineHeight: 1.2 },
      chips: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
      chip: {
        border: `1px solid ${colors.border}`,
        borderRadius: '999px',
        padding: '2px 10px',
        fontSize: '12px',
        background: colors.surfaceAlt,
      },
      footer: { display: 'flex', flexWrap: 'wrap', gap: '14px', fontSize: '12px', color: colors.muted },
      button: {
        alignSelf: 'flex-start',
        border: `1px solid ${colors.borderStrong}`,
        borderRadius: '8px',
        background: colors.surfaceAlt,
        color: colors.text,
        fontSize: '12px',
        padding: '5px 12px',
        cursor: 'pointer',
      },
      error: { fontSize: '12px', color: colors.bad },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '11px' },
      section: {
        border: `1px solid ${colors.border}`,
        borderRadius: '12px',
        background: colors.surface,
        padding: '16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      },
      sectionHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' },
      notice: {
        fontSize: '12px',
        lineHeight: 1.6,
        color: colors.muted,
        border: `1px dashed ${colors.borderStrong}`,
        borderRadius: '8px',
        padding: '10px 12px',
        background: colors.surfaceAlt,
      },
      progress: {
        height: '6px',
        borderRadius: '999px',
        background: colors.surfaceAlt,
        border: `1px solid ${colors.border}`,
        overflow: 'hidden',
      },
      progressFill: (ratio) => ({
        height: '100%',
        width: `${Math.max(0, Math.min(1, ratio)) * 100}%`,
        background: colors.brand,
        transition: 'width 200ms ease',
      }),
      fileRow: { display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '12px' },
      actions: { display: 'flex', alignItems: 'center', gap: '10px' },
    }

    /** Extra controls the configuration form renders. */
    Object.assign(styles, {

      input: {
        width: '100%',
        boxSizing: 'border-box',
        border: `1px solid ${colors.borderStrong}`,
        borderRadius: '8px',
        background: colors.surface,
        color: colors.text,
        fontSize: '13px',
        padding: '6px 10px',
        font: 'inherit',
      },
      textarea: {
        width: '100%',
        boxSizing: 'border-box',
        minHeight: '64px',
        resize: 'vertical',
        border: `1px solid ${colors.borderStrong}`,
        borderRadius: '8px',
        background: colors.surface,
        color: colors.text,
        fontSize: '13px',
        padding: '8px 10px',
        font: 'inherit',
        lineHeight: 1.6,
      },
      group: {
        border: `1px solid ${colors.border}`,
        borderRadius: '10px',
        background: colors.surfaceAlt,
        padding: '14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      },
      groupTitle: { fontSize: '13px', fontWeight: 600, margin: 0 },
      field: { display: 'flex', flexDirection: 'column', gap: '4px' },
      inline: { display: 'flex', alignItems: 'center', gap: '10px' },
      number: {
        width: '110px',
        border: `1px solid ${colors.borderStrong}`,
        borderRadius: '8px',
        background: colors.surface,
        color: colors.text,
        fontSize: '13px',
        padding: '5px 8px',
        font: 'inherit',
        fontVariantNumeric: 'tabular-nums',
      },
      error: { fontSize: '12px', color: colors.bad },
      ok: { fontSize: '12px', color: colors.good ?? colors.brand },
      actionRow: { display: 'grid', gridTemplateColumns: 'minmax(96px, 140px) 1fr', gap: '10px', alignItems: 'center' },
      modeTabs: { display: 'inline-flex', borderRadius: '999px', padding: '2px', gap: '2px', border: '1px solid ' + colors.border, background: colors.surfaceAlt },
      modeTab: (active) => ({
        border: 'none',
        borderRadius: '999px',
        padding: '4px 12px',
        fontSize: '12px',
        cursor: 'pointer',
        color: active ? colors.text : colors.muted,
        background: active ? colors.surface : 'transparent',
        font: 'inherit',
      }),
      select: {
        border: `1px solid ${colors.borderStrong}`,
        borderRadius: '8px',
        background: colors.surface,
        color: colors.text,
        fontSize: '13px',
        padding: '5px 8px',
        font: 'inherit',
      },
    })

    /** Read a dotted path out of a plain object. */
    function readPath(source, path) {
      return path.split('.').reduce((node, key) => (node === undefined || node === null ? undefined : node[key]), source)
    }

    /** Return a copy of `source` with one dotted path replaced. */
    function writePath(source, path, value) {
      const keys = path.split('.')
      const next = { ...source }
      let cursor = next
      for (const key of keys.slice(0, -1)) {
        cursor[key] = { ...(cursor[key] ?? {}) }
        cursor = cursor[key]
      }
      cursor[keys[keys.length - 1]] = value
      return next
    }

    /** Lines of a textarea, without the blanks the user typed while editing. */
    function linesOf(text) {
      return text.split('\n').map((line) => line.trim()).filter((line) => line !== '')
    }

    /** Model provisioning routes, mirroring the Host half. */
    const INSTALL_PATH = '/dsh-maskd/install'
    const MODEL_PREPARE_PATH = '/dsh-maskd/model/prepare'
    const MODEL_CANCEL_PATH = '/dsh-maskd/model/cancel'

    /** Install the native addon or the worker from the latest GitHub release. */
    const installAsset = async (what) => {
      setInstallBusy(true)
      setInstallNote('')
      try {
        const response = await fetch(INSTALL_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ what }),
        })
        const payload = await response.json()
        if (response.ok !== true || payload.ok !== true) {
          throw new Error(payload.error ?? `HTTP ${response.status}`)
        }
        setInstallNote(t(
          what === 'addon' ? 'opf.installAddonDone' : 'opf.installWorkerDone',
          { size: formatBytes(payload.bytes) },
        ))
        await load()
      } catch (error) {
        setInstallNote(t('opf.installFailed', { message: String(error?.message ?? error) }))
      } finally {
        setInstallBusy(false)
      }
    }

        /** Human-readable byte count. */
    function formatBytes(bytes) {
      const value = Number(bytes) || 0
      if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`
      if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
      if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`
      return `${value} B`
    }

    function formatTime(t) {
      try {
        return new Date().toLocaleTimeString(t === undefined ? undefined : undefined)
      } catch {
        return ''
      }
    }

    function statusOf(data, t) {
      if (!data) return { label: t('status.loading'), color: colors.idle }
      if (data.circuitOpen) return { label: t('status.circuit'), color: colors.warn }
      if (!data.engineReady) return { label: t('status.engineDown'), color: colors.bad }
      if (!data.enabled) return { label: t('status.off'), color: colors.idle }
      return { label: t('status.on'), color: colors.ok }
    }

    function Metric(props) {
      return h('div', { style: styles.card },
        h('span', { style: styles.cardLabel }, props.label),
        h('span', { style: styles.cardValue }, props.value))
    }

    function MaskdTab(props) {
      const t = props.t
      const [refreshMs, setRefreshMs] = useState(props.refreshMs ?? 5000)
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      const [updating, setUpdating] = useState(false)
      const [opfBusy, setOpfBusy] = useState(false)
      const [downloadBusy, setDownloadBusy] = useState(false)
      const [installBusy, setInstallBusy] = useState(false)
      const [installNote, setInstallNote] = useState('')
      // The configuration form is a draft: it starts from what the engine runs
      // with and only reaches the Host when the user saves it.
      const [form, setForm] = useState(null)
      const [dirty, setDirty] = useState(false)
      const [saveState, setSaveState] = useState(null)
      // Simple view by default: most people only flip a couple of switches.
      const [advanced, setAdvanced] = useState(() => {
        try { return globalThis.localStorage?.getItem('maskd.advanced') === '1' } catch { return false }
      })
      const setMode = useCallback((next) => {
        setAdvanced(next)
        try { globalThis.localStorage?.setItem('maskd.advanced', next ? '1' : '0') } catch {}
      }, [])
      const dirtyRef = useRef(false)
      const markDirty = useCallback((next) => {
        dirtyRef.current = next
        setDirty(next)
      }, [])


      const load = useCallback(async () => {
        try {
          const response = await fetch(STATS_PATH, { headers: { accept: 'application/json' } })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const payload = await response.json()
          setData(payload)
          setError(null)
          // Keep the user's draft; only adopt the Host's values when it is clean.
          if (!dirtyRef.current && payload.settings !== undefined) setForm(payload.settings)
          const wanted = Number(payload.settings?.statsRefreshMs)
          if (Number.isFinite(wanted) && wanted >= 1000) {
            setRefreshMs((current) => (current === wanted ? current : wanted))
          }
        } catch (reason) {
          setError(t('errors.stats'))
        } finally {
          setUpdating(false)
        }
      }, [t])

      useEffect(() => {
        let disposed = false
        void load()
        const timer = setInterval(() => {
          if (!disposed && document.visibilityState !== 'hidden') void load()
        }, Math.max(1000, Number(refreshMs) || 5000))
        return () => {
          disposed = true
          clearInterval(timer)
        }
      }, [load, refreshMs])

      /** Change one draft field; the Host sees it only on save. */
      const setField = useCallback((path, value) => {
        setForm((current) => writePath(current ?? {}, path, value))
        dirtyRef.current = true
        setDirty(true)
        setSaveState(null)
      }, [])

      /** Send the whole draft; every field is optional and merged Host-side. */
      const saveConfig = useCallback(async () => {
        if (form === null || busy) return
        setBusy(true)
        setSaveState(null)
        try {
          const { enabled, opfEnabled, categories, actionOptions, ...draft } = form
          const response = await fetch(CONFIG_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              ...draft,
              providers: (draft.providers ?? []).map((value) => String(value).trim()).filter((value) => value !== ''),
              allowlist: (draft.allowlist ?? []).map((value) => String(value).trim()).filter((value) => value !== ''),
              dictionaryTerms: (draft.dictionaryTerms ?? []).map((value) => String(value).trim()).filter((value) => value !== ''),
            }),
          })
          const payload = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`)
          dirtyRef.current = false
          setDirty(false)
          setSaveState({ ok: true, message: t('cfg.saved'), rejected: payload.rejected ?? [] })
          // The Loader reloads this plugin on the config change; refetch after it.
          setTimeout(() => { void load() }, 1200)
        } catch (reason) {
          setSaveState({ ok: false, message: reason?.message ?? String(reason) })
        } finally {
          setBusy(false)
        }
      }, [busy, form, load, t])

      const toggle = useCallback(async () => {
        if (busy || data === null) return
        setBusy(true)
        setUpdating(true)
        try {
          const response = await fetch(CONFIG_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ enabled: !data.enabled }),
          })
          if (!response.ok) {
            const payload = await response.json().catch(() => ({}))
            throw new Error(payload.error ?? `HTTP ${response.status}`)
          }
          // The Host reloads this plugin; give it a beat before polling again.
          setTimeout(() => { void load() }, 600)
        } catch (reason) {
          setError(t('errors.toggle', { message: reason?.message ?? String(reason) }))
          setUpdating(false)
        } finally {
          setBusy(false)
        }
      }, [busy, data, load, t])

      const toggleOpf = useCallback(async () => {
        if (opfBusy || data === null) return
        setOpfBusy(true)
        try {
          const response = await fetch(CONFIG_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ opfEnabled: !(data.opf?.enabled === true) }),
          })
          if (!response.ok) {
            const payload = await response.json().catch(() => ({}))
            throw new Error(payload.error ?? `HTTP ${response.status}`)
          }
          setTimeout(() => { void load() }, 900)
        } catch (reason) {
          setError(t('errors.opfToggle', { message: reason?.message ?? String(reason) }))
        } finally {
          setOpfBusy(false)
        }
      }, [data, load, opfBusy, t])

      const startDownload = useCallback(async () => {
        if (downloadBusy) return
        setDownloadBusy(true)
        try {
          const response = await fetch(MODEL_PREPARE_PATH, { method: 'POST' })
          if (!response.ok) {
            const payload = await response.json().catch(() => ({}))
            throw new Error(payload.error ?? `HTTP ${response.status}`)
          }
          setTimeout(() => { void load() }, 400)
        } catch (reason) {
          setError(t('errors.download', { message: reason?.message ?? String(reason) }))
        } finally {
          setDownloadBusy(false)
        }
      }, [downloadBusy, load, t])

      const cancelDownload = useCallback(async () => {
        try {
          await fetch(MODEL_CANCEL_PATH, { method: 'POST' })
        } catch {
          // The next poll reports the settled state either way.
        }
        setTimeout(() => { void load() }, 300)
      }, [load])

      const status = statusOf(data, t)
      const stats = data?.stats ?? {}
      const categories = stats.categories ?? {}
      const topCategory = Object.entries(categories)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 1)
        .map(([name, count]) => `${name} · ${count}`)[0] ?? t('detail.none')
      const providers = Array.isArray(data?.providers) ? data.providers : []

      /** One-click install of both binaries from the latest GitHub release. */
      const installRow = () => h('div', { style: styles.row },
        h('button', {
          type: 'button',
          disabled: installBusy,
          onClick: () => installAsset('addon'),
          style: { ...styles.button, opacity: installBusy ? 0.55 : 1 },
        }, installBusy ? t('opf.installing') : t('opf.installAddon')),
        h('button', {
          type: 'button',
          disabled: installBusy,
          onClick: () => installAsset('worker'),
          style: { ...styles.button, opacity: installBusy ? 0.55 : 1 },
        }, installBusy ? t('opf.installing') : t('opf.installWorker')),
        h('span', { style: styles.hint }, installNote !== '' ? installNote : t('opf.installHint')))

      /** Neural-detector block: state, model provisioning, and worker paths. */
      const opfSection = () => {
        const opf = data?.opf ?? {}
        const model = data?.model ?? {}
        const download = model.download ?? {}
        const supported = opf.supported === true
        const opfState = typeof opf.state === 'string' ? opf.state : 'unknown'
        const stateColor = {
          ready: colors.ok,
          starting: colors.idle,
          degraded: colors.warn,
          failed: colors.bad,
          unsupported_platform: colors.warn,
          missing_model: colors.warn,
          missing_worker: colors.warn,
          stale_addon: colors.warn,
          disabled: colors.idle,
        }[opfState] ?? colors.idle
        const downloaded = (Number(model.bytes) || 0) + (Number(model.partBytes) || 0)
        const total = Number(model.totalBytes) || Number(download.total) || 0
        const percent = total > 0 ? Math.min(99, Math.floor((downloaded / total) * 100)) : 0
        const downloadPercent = Number(download.total) > 0
          ? Math.min(100, Math.floor(((Number(download.bytes) || 0) / Number(download.total)) * 100))
          : 0
        const canToggle = data !== null && supported && opfBusy === false
        const files = Array.isArray(model.files) ? model.files : []

        return h('div', { style: styles.section },
          h('div', { style: styles.sectionHead },
            h('div', null,
              h('div', { style: styles.rowLabel }, t('opf.label')),
              h('div', { style: styles.hint }, t('opf.hint'))),
            h('button', {
              type: 'button',
              role: 'switch',
              'aria-checked': opf.enabled === true,
              'aria-label': t('opf.label'),
              disabled: !canToggle,
              onClick: toggleOpf,
              style: { ...styles.switch(opf.enabled === true), opacity: canToggle ? 1 : 0.55 },
            }, h('span', { style: styles.knob(opf.enabled === true) }))),

          h('div', { style: styles.row },
            h('span', { style: styles.pill },
              h('span', { style: styles.dot(stateColor) }),
              t(`opf.state.${opfState}`)),
            h('span', { style: styles.hint },
              opf.enabled === true
                ? `${opf.device ?? 'auto'} · ${opf.workers?.normal ?? 0}+${opf.workers?.bulk ?? 0} ${t('opf.worker')}`
                : t('opf.off'))),

          installRow(),

          opfState === 'stale_addon'
            ? h('div', { style: styles.notice }, t('opf.stale'))
            : (supported ? null : h('div', { style: styles.notice }, t('opf.unsupported'))),

          supported && opfState !== 'ready' && typeof opf.reason === 'string' && opf.reason !== ''
            ? h('div', { style: styles.notice }, `${t('opf.reason')}: ${opf.reason}`)
            : null,

          opf.enabled === true && (opfState === 'ready' || opfState === 'degraded')
            ? h('div', { style: styles.grid },
              h(Metric, { label: t('opf.tokens'), value: opf.tokens ?? 0 }),
              h(Metric, { label: t('opf.forwardTokens'), value: opf.forwardTokens ?? 0 }),
              h(Metric, { label: t('opf.cacheHits'), value: opf.cacheHits ?? 0 }),
              h(Metric, { label: t('opf.respawns'), value: opf.respawns ?? 0 }),
              h(Metric, { label: t('opf.skipped'), value: opf.skipped ?? 0 }))
            : null,

          opf.enabled === true && (opf.skipped ?? 0) > 0
            ? h('div', { style: styles.hint }, t('opf.budgetHint'))
            : null,

          h('div', { style: styles.row },
            h('div', null,
              h('div', { style: styles.cardLabel }, t('opf.model')),
              h('div', { style: styles.hint },
                model.ready === true
                  ? (model.verified === true
                    ? t('opf.modelReady', { size: formatBytes(model.bytes) })
                    : formatBytes(model.bytes))
                  : t('opf.modelPartial', { bytes: formatBytes(downloaded), total: formatBytes(total) }))),
            h('div', { style: styles.actions },
              download.active === true
                ? h('button', {
                  type: 'button',
                  style: styles.button,
                  onClick: cancelDownload,
                }, t('opf.cancelDownload'))
                : h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled: downloadBusy || !supported || model.ready === true,
                  onClick: startDownload,
                }, downloadBusy ? '…' : t('opf.download')))),

          download.active === true
            ? h('div', null,
              h('div', { style: styles.progress },
                h('div', { style: styles.progressFill(downloadPercent / 100) })),
              h('div', { style: styles.hint },
                t('opf.downloading', { file: download.file ?? '…', percent: downloadPercent })))
            : null,

          model.ready !== true && download.active !== true && total > 0
            ? h('div', null,
              h('div', { style: styles.progress },
                h('div', { style: styles.progressFill(percent / 100) })),
              h('div', { style: styles.hint }, `${formatBytes(downloaded)} / ${formatBytes(total)}`))
            : null,

          download.phase === 'failed'
            ? h('div', { style: styles.error },
              t('opf.downloadFailed', { message: download.error ?? '' }))
            : null,

          files.length === 0
            ? null
            : h('div', null,
              h('div', { style: styles.cardLabel }, t('opf.files')),
              ...files.map((file) => h('div', { key: file.name, style: styles.fileRow },
                h('span', { style: styles.mono }, file.name),
                h('span', { style: styles.hint },
                  file.present === true
                    ? `${formatBytes(file.bytes)}${file.verified === true ? ` · ${t('opf.fileOk')}` : ''}`
                    : t('opf.fileMissing'))))),

          h('div', { style: styles.row },
            h('span', { style: styles.hint }, t('opf.worker')),
            h('span', { style: styles.mono, title: opf.workerBin ?? model.workerBin ?? '' },
              opf.workerBin ?? model.workerBin ?? '—')),
        )
      }

      /** Apply one small set of changes immediately, without the draft form. */
      const applyNow = useCallback(async (patch) => {
        if (busy || data === null) return
        setBusy(true)
        setSaveState(null)
        try {
          const response = await fetch(CONFIG_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          })
          const payload = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`)
          dirtyRef.current = false
          setDirty(false)
          setSaveState({ ok: true, message: t('simple.applied') })
          setTimeout(() => { void load() }, 1200)
        } catch (reason) {
          setSaveState({ ok: false, message: reason?.message ?? String(reason) })
        } finally {
          setBusy(false)
        }
      }, [busy, data, load, t])

      /**
       * Simple view.
       *
       * Three plain-language groups instead of seventeen categories: a switch is
       * on when nothing inside it is allowed through, and flipping it writes the
       * rule family plus the category allow-entries in one request.
       */
      const simpleSection = () => {
        if (form === null) {
          return h('section', { style: styles.section },
            h('h3', { style: styles.groupTitle }, t('simple.title')),
            h('div', { style: styles.hint }, t('cfg.loading')))
        }
        const actions = form.entityActions ?? {}
        // Which rule family and which categories each group owns.
        const GROUPS = [
          {
            id: 'personal',
            label: t('simple.personal'),
            hint: t('simple.personalHint'),
            family: 'detect.cn',
            categories: ['PHONE', 'ID_CARD', 'EMAIL', 'PERSON', 'ADDRESS', 'DATE'],
          },
          {
            id: 'secrets',
            label: t('simple.secrets'),
            hint: t('simple.secretsHint'),
            family: 'detect.secrets',
            categories: ['SECRET', 'ACCOUNT', 'BANK_CARD', 'CREDIT_CODE', 'PASSPORT', 'PLATE'],
          },
          {
            id: 'network',
            label: t('simple.network'),
            hint: t('simple.networkHint'),
            family: undefined,
            categories: ['URL', 'IP', 'MAC', 'PATH'],
          },
        ]
        const groupOn = (group) => {
          const familyOn = group.family === undefined ? true : readPath(form, group.family) !== false
          const anyAllowed = group.categories.some((category) => actions[category] === 'allow')
          return familyOn && !anyAllowed
        }
        const flipGroup = (group) => {
          const next = groupOn(group)
          const patch = {}
          const nextActions = { ...actions }
          for (const category of group.categories) {
            if (next) nextActions[category] = 'allow'
            else delete nextActions[category]
          }
          patch.entityActions = nextActions
          if (group.family !== undefined) {
            // The rule family and the category allow-entries switch together, so
            // the group is authoritative no matter which detector would have hit.
            const key = group.family.split('.')[1]
            patch.detect = { ...(form.detect ?? {}), [key]: !next }
          }
          void applyNow(patch)
        }

        const opfReady = data?.opf?.state === 'ready'
        const opfStateLabel = data?.opf === undefined
          ? t('opf.state.unknown')
          : t(`opf.state.${data.opf.state}`, { state: data.opf.state })
        const needsModel = data?.model?.ready !== true

        return h('section', { style: styles.section },
          h('div', { style: styles.sectionHead },
            h('div', null,
              h('h3', { style: styles.groupTitle }, t('simple.title')),
              h('div', { style: styles.hint }, t('simple.hint'))),
            h('button', {
              type: 'button',
              style: styles.button,
              onClick: () => setMode(true),
            }, t('simple.advanced'))),

          h('div', { style: styles.group },
            ...GROUPS.map((group) => h('div', { key: group.id, style: styles.row },
              h('div', null,
                h('div', { style: styles.rowLabel }, group.label),
                h('div', { style: styles.hint }, group.hint)),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': groupOn(group),
                'aria-label': group.label,
                disabled: busy,
                onClick: () => flipGroup(group),
                style: styles.switch(groupOn(group)),
              }, h('span', { style: styles.knob(groupOn(group)) }))))),

          h('div', { style: styles.group },
            h('div', { style: styles.row },
              h('div', null,
                h('div', { style: styles.rowLabel }, t('simple.ai')),
                h('div', { style: styles.hint }, t('simple.aiHint'))),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': data?.opf?.enabled === true,
                'aria-label': t('simple.ai'),
                disabled: opfBusy || data === null || data?.opf?.supported === false,
                onClick: toggleOpf,
                style: styles.switch(data?.opf?.enabled === true),
              }, h('span', { style: styles.knob(data?.opf?.enabled === true) }))),
            h('div', { style: styles.row },
              h('span', { style: styles.hint }, opfReady ? t('simple.aiReady') : opfStateLabel),
              needsModel
                ? h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled: downloadBusy || data?.model?.download?.active === true,
                  onClick: () => { void startDownload() },
                }, downloadBusy || data?.model?.download?.active === true ? '…' : t('opf.download'))
                : h('span', { style: styles.hint }, t('simple.aiOnDisk')))),

          saveState === null
            ? null
            : h('div', { style: saveState.ok ? styles.ok : styles.error }, saveState.message))
      }

      /** Configuration form.
       *
       * Every control edits a draft; nothing reaches the Host until Save. The two
       * master switches above stay instant because people flip them mid-session,
       * while these knobs are set once and left alone.
       */
      const configSection = () => {
        const head = h('div', { style: styles.sectionHead },
          h('div', null,
            h('h3', { style: styles.groupTitle }, t('cfg.title')),
            h('div', { style: styles.hint }, t('cfg.hint'))),
          h('div', { style: styles.inline },
            form !== null && dirty ? h('span', { style: styles.hint }, t('cfg.dirty')) : null,
            h('button', {
              type: 'button',
              style: { ...styles.button, opacity: form === null || !dirty || busy ? 0.55 : 1 },
              disabled: form === null || !dirty || busy,
              onClick: () => { void saveConfig() },
            }, busy ? '…' : t('cfg.save')),
            h('button', {
              type: 'button',
              style: styles.button,
              disabled: form === null || busy,
              onClick: () => {
                if (data?.settings !== undefined) setForm(data.settings)
                markDirty(false)
                setSaveState(null)
              },
            }, t('cfg.reset'))))

        if (form === null) {
          return h('section', { style: styles.section }, head, h('div', { style: styles.hint }, t('cfg.loading')))
        }

        const boolField = (path, label, hint) => h('div', { key: path, style: styles.row },
          h('div', null,
            h('div', { style: styles.rowLabel }, label),
            hint === undefined ? null : h('div', { style: styles.hint }, hint)),
          h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': readPath(form, path) === true,
            'aria-label': label,
            onClick: () => setField(path, readPath(form, path) !== true),
            style: styles.switch(readPath(form, path) === true),
          }, h('span', { style: styles.knob(readPath(form, path) === true) })))

        const numberField = (path, label, hint, unit) => h('div', { key: path, style: styles.field },
          h('div', { style: styles.inline },
            h('span', { style: styles.rowLabel }, label),
            h('input', {
              type: 'number',
              style: styles.number,
              value: String(readPath(form, path) ?? ''),
              'aria-label': label,
              onChange: (event) => {
                const raw = event.target.value
                setField(path, raw === '' ? 0 : Number(raw))
              },
            }),
            unit === undefined ? null : h('span', { style: styles.hint }, unit)),
          hint === undefined ? null : h('div', { style: styles.hint }, hint))

        const textField = (path, label, hint) => h('div', { key: path, style: styles.field },
          h('span', { style: styles.rowLabel }, label),
          h('input', {
            type: 'text',
            style: styles.input,
            value: String(readPath(form, path) ?? ''),
            'aria-label': label,
            placeholder: t('cfg.inherit'),
            onChange: (event) => setField(path, event.target.value),
          }),
          hint === undefined ? null : h('div', { style: styles.hint }, hint))

        const linesField = (path, label, hint) => h('div', { key: path, style: styles.field },
          h('span', { style: styles.rowLabel }, label),
          h('textarea', {
            style: styles.textarea,
            value: (readPath(form, path) ?? []).join('\n'),
            'aria-label': label,
            spellCheck: false,
            onChange: (event) => setField(path, linesOf(event.target.value)),
          }),
          hint === undefined ? null : h('div', { style: styles.hint }, hint))

        const categories = Array.isArray(data?.categories) ? data.categories : []
        const actionOptions = Array.isArray(data?.actionOptions) ? data.actionOptions : []

        const actionRow = (category) => {
          const current = (form.entityActions ?? {})[category] ?? 'default'
          return h('div', { key: category, style: styles.actionRow },
            h('span', { style: styles.mono }, category),
            h('select', {
              style: styles.select,
              value: current,
              'aria-label': `${category} action`,
              onChange: (event) => {
                const next = { ...(form.entityActions ?? {}) }
                if (event.target.value === 'default') delete next[category]
                else next[category] = event.target.value
                setField('entityActions', next)
              },
            },
              h('option', { value: 'default' }, t('cfg.action.default')),
              ...actionOptions.map((action) => h('option', { key: action, value: action }, t(`cfg.action.${action}`)))))
        }

        const device = form.opf?.device ?? 'auto'
        const opfGroup = h('div', { style: styles.group },
          h('h4', { style: styles.groupTitle }, t('cfg.groupOpf')),
          h('div', { style: styles.hint }, t('cfg.groupOpfHint')),
          h('div', { style: styles.field },
            h('span', { style: styles.rowLabel }, t('cfg.device')),
            h('select', {
              style: styles.select,
              value: device,
              'aria-label': t('cfg.device'),
              onChange: (event) => setField('opf.device', event.target.value),
            },
              h('option', { value: 'auto' }, 'auto'),
              h('option', { value: 'cpu' }, 'cpu'),
              h('option', { value: 'cuda' }, 'cuda')),
            h('div', { style: styles.hint }, t('cfg.deviceHint'))),
          h('div', { style: styles.grid },
            numberField('opf.workers', t('cfg.workers'), t('cfg.workersHint')),
            numberField('opf.bulkWorkers', t('cfg.bulkWorkers'), t('cfg.bulkWorkersHint')),
            numberField('opf.threadsPerWorker', t('cfg.threads'), undefined, t('cfg.threadsUnit')),
            numberField('opf.windowTokens', t('cfg.window'), undefined, t('cfg.tokensUnit'))),
          h('div', { style: styles.grid },
            numberField('opf.contextTokensPerSide', t('cfg.context'), undefined, t('cfg.tokensUnit')),
            numberField('opf.bulkThresholdTokens', t('cfg.bulkThreshold'), undefined, t('cfg.tokensUnit')),
            numberField('opf.queueDeadlineMs', t('cfg.queue'), undefined, 'ms'),
            numberField('opf.maxScanTokens', t('cfg.maxScan'), t('cfg.maxScanHint'), 'tokens')),
          textField('opf.modelDir', t('cfg.modelDir'), t('cfg.modelDirHint')),
          textField('opf.workerBin', t('cfg.workerBin'), t('cfg.workerBinHint')),
          textField('opf.ggufFilename', t('cfg.gguf'), undefined))

        return h('section', { style: styles.section },
          head,

          h('div', { style: styles.group },
            h('h4', { style: styles.groupTitle }, t('cfg.groupDetect')),
            h('div', { style: styles.hint }, t('cfg.groupDetectHint')),
            boolField('detect.cn', t('cfg.cn'), t('cfg.cnHint')),
            boolField('detect.common', t('cfg.common'), t('cfg.commonHint')),
            boolField('detect.secrets', t('cfg.secrets'), t('cfg.secretsHint')),
            boolField('detect.dict', t('cfg.dict'), t('cfg.dictHint')),
            boolField('maskRequests', t('cfg.maskRequests'), t('cfg.maskRequestsHint')),
            boolField('restoreResponses', t('cfg.restore'), t('cfg.restoreHint'))),

          h('div', { style: styles.group },
            h('h4', { style: styles.groupTitle }, t('cfg.groupActions')),
            h('div', { style: styles.hint }, t('cfg.groupActionsHint')),
            ...categories.map(actionRow)),

          h('div', { style: styles.group },
            h('h4', { style: styles.groupTitle }, t('cfg.groupLists')),
            linesField('allowlist', t('cfg.allowlist'), t('cfg.allowlistHint')),
            linesField('dictionaryTerms', t('cfg.dictionary'), t('cfg.dictionaryHint'))),

          h('div', { style: styles.group },
            h('h4', { style: styles.groupTitle }, t('cfg.groupLimits')),
            h('div', { style: styles.grid },
              numberField('timeoutMs', t('cfg.timeout'), t('cfg.timeoutHint'), 'ms'),
              numberField('maxRequestBytes', t('cfg.maxBytes'), t('cfg.maxBytesHint'), 'bytes'),
              numberField('statsRefreshMs', t('cfg.refresh'), t('cfg.refreshHint'), 'ms')),
            boolField('failOpen', t('cfg.failOpen'), t('cfg.failOpenHint'))),

          h('div', { style: styles.group },
            h('h4', { style: styles.groupTitle }, t('cfg.groupProviders')),
            linesField('providers', t('cfg.providers'), t('cfg.providersHint')),
            linesField('officialHosts', t('cfg.officialHosts'), t('cfg.officialHostsHint'))),

          opfGroup,

          saveState === null
            ? null
            : h('div', { style: saveState.ok ? styles.ok : styles.error },
              saveState.message,
              saveState.ok && (saveState.rejected ?? []).length > 0
                ? ` · ${t('cfg.rejected', { count: String(saveState.rejected.length) })}`
                : ''))
      }
      return h('div', { style: styles.page },
        h('div', { style: styles.header },
          h('div', null,
            h('h2', { style: styles.title }, t('title')),
            h('p', { style: styles.subtitle }, t('subtitle'))),
          h('div', { style: styles.inline },
            h('div', { style: styles.modeTabs },
              h('button', {
                type: 'button',
                style: styles.modeTab(!advanced),
                onClick: () => setMode(false),
              }, t('mode.simple')),
              h('button', {
                type: 'button',
                style: styles.modeTab(advanced),
                onClick: () => setMode(true),
              }, t('mode.advanced'))),
            h('span', { style: styles.pill },
              h('span', { style: styles.dot(status.color) }),
              status.label))),

        h('div', { style: styles.panel },
          h('div', { style: styles.row },
            h('div', null,
              h('div', { style: styles.rowLabel }, t('toggle.label')),
              h('div', { style: styles.hint }, t('toggle.hint'))),
            h('button', {
              type: 'button',
              role: 'switch',
              'aria-checked': data?.enabled === true,
              'aria-label': t('toggle.label'),
              disabled: busy || data === null || data.engineReady !== true,
              onClick: toggle,
              style: { ...styles.switch(data?.enabled === true), opacity: busy || data === null ? 0.6 : 1 },
            }, h('span', { style: styles.knob(data?.enabled === true) }))),

          h('div', null,
            h('div', { style: styles.cardLabel }, t('providers.label')),
            providers.length === 0
              ? h('div', { style: styles.hint }, t('providers.empty'))
              : h('div', { style: styles.chips },
                ...providers.map((provider) => h('span', { key: provider, style: styles.chip }, provider)))),

          h('div', { style: styles.grid },
            h(Metric, { label: t('metrics.requests'), value: stats.requestsMasked ?? 0 }),
            h(Metric, { label: t('metrics.spans'), value: stats.spansMasked ?? 0 }),
            h(Metric, { label: t('metrics.topCategory'), value: topCategory }),
            h(Metric, { label: t('metrics.p50'), value: `${stats.p50MaskMs ?? 0} ms` }),
            h(Metric, { label: t('metrics.p95'), value: `${stats.p95MaskMs ?? 0} ms` }),
            h(Metric, { label: t('metrics.restoreErrors'), value: stats.restoreErrors ?? 0 })),

          advanced ? configSection() : simpleSection(),

          advanced ? opfSection() : null,

          error === null ? null : h('div', { style: styles.error }, error),

          h('div', { style: styles.footer },
            h('span', null, `${t('detail.engine')}: ${data?.engineReady ? 'ready' : (data?.engineError ?? 'unavailable')}`),
            h('span', null, `${t('detail.intercepted')}: ${data?.middleware?.intercepted ?? 0}`),
            h('span', null, `${t('detail.skipped')}: ${data?.middleware?.skipped ?? 0}`),
            h('span', null, `${t('detail.defects')}: ${data?.middleware?.defects ?? 0}`),
            h('span', { style: styles.mono, title: data?.dataDir ?? '' }, `${t('detail.dataDir')}: ${data?.dataDir ?? '—'}`)),

          h('div', { style: styles.row },
            h('div', { style: styles.hint }, t('actions.configHint')),
            h('button', {
              type: 'button',
              style: styles.button,
              disabled: updating,
              onClick: () => { setUpdating(true); void load() },
            }, updating ? '…' : t('actions.refresh'))))
      )
    }

    /** Required services for slot and dictionary registration. */
    const inject = ['slots', 'locale']

    /**
     * Mount the Maskd page as a top-level settings section.
     *
     * It used to be one tab inside the Plugins section; a section of its own
     * gives it a permanent nav row beside General / Models / Plugins, which is
     * where a privacy switch people flip often belongs.
     *
     * @param ctx - the browser plugin context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'maskd: dictionaries')
      const t = ctx.locale.bind(NS)
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'maskd',
        order: 16,
        locale: NS,
        label: () => t('tab'),
        inject: () => ({ t }),
      }, MaskdTab))
    }

    return { inject, apply }
  },
})
