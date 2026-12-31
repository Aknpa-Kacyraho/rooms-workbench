JSON
{
  "schema_version": "1.0",
  "review_run_id": "ARL-84778c6f-00ce-459a-8beb-8efabb306e9c",
  "candidate_sha": "9081487f64848c3a8b7b0eafbb04800b9f1c0c30",
  "decision": "CHANGES_REQUESTED",
  "findings": [
    {
      "id": "F-016",
      "severity": "P1",
      "file": "scripts/Rooms.cs",
      "location": "RunWebView2(), CoreWebView2Environment.CreateAsync()",
      "description": "WebView2 环境初始化仍存在阻塞 STA 主线程的风险。当前实现使用 GetAwaiter().GetResult() 同步等待异步初始化，而且此时尚未进入 Application.Run(form) 消息循环。如果 WebView2 初始化完成依赖当前 STA 线程处理 COM 回调或窗口消息，启动可能永久挂起。即使不发生严格意义上的死锁，初始化异常缓慢时也没有可执行的超时退出路径。这与 0.21 的界面无响应防护目标直接冲突。",
      "evidence": [
        "RunWebView2() 中直接执行 CoreWebView2Environment.CreateAsync(null, userData).GetAwaiter().GetResult()。",
        "该调用发生在 Form 创建及 Application.Run(form) 之前。",
        "现有 20 秒启动超时只约束 Node stdout 首行读取，不约束 WebView2 环境初始化。",
        "正常机器上的成功启动不能证明异常初始化路径具有活性保证。"
      ],
      "required_change": "先创建 Form 并启动 WinForms 消息循环，在 Shown 异步事件中 await CoreWebView2Environment.CreateAsync() 和 EnsureCoreWebView2Async()。为整个初始化阶段设置独立超时，例如 30 秒；超时后使当前初始化代次失效，关闭窗口、清理 Node 服务，并进入明确的失败或 Edge 回退路径。禁止在 STA UI 线程同步等待 WebView2 初始化任务。补充初始化永不完成和延迟完成的故障注入测试。",
      "category": "correctness",
      "confidence": "high",
      "blocking": true
    },
    {
      "id": "F-017",
      "severity": "P1",
      "file": "scripts/Rooms.cs",
      "location": "RunWebView2(), NavigationCompleted, ready",
      "description": "宿主将发起导航错误地等同于界面已经就绪。ready 在 core.Navigate(url) 返回后立即置为 true，而 Navigate 是异步导航入口，并不表示页面加载成功。随后 NavigationCompleted 中用于处理首次导航失败的 !ready 条件通常已经不成立。因此首次导航失败可能留下一个空白或错误页面窗口，且既不会触发初始化失败提示，也不会执行预期的 Edge 回退。",
      "evidence": [
        "NavigationCompleted 事件仅在 !e2.IsSuccess && !ready 时记录 initError 并关闭窗口。",
        "紧接着的启动代码为 core.Navigate(url); ready = true;。",
        "Application.Run(form) 退出后，只有 !ready 才进入 WebView2 初始化失败回退路径。",
        "当前真机测试只覆盖成功导航，没有首次导航失败注入。"
      ],
      "required_change": "将启动状态至少拆分为 Initializing、Navigating、Ready、Failed、Stopping。Navigate 调用后只能进入 Navigating；首次目标页面 NavigationCompleted 成功后才允许进入 Ready。建议进一步由页面完成首次鉴权 state 请求后，通过受控 WebView2 消息向宿主报告应用就绪，因为 HTTP 403 或错误页面不一定表现为导航失败。为首次导航设置独立期限，并验证连接拒绝、HTTP 403、页面加载失败和成功加载四种情况。",
      "category": "correctness",
      "confidence": "high",
      "blocking": true
    },
    {
      "id": "F-018",
      "severity": "P1",
      "file": "scripts/Rooms.cs",
      "location": "RunWebView2(), nodeService.Exited",
      "description": "Node 提前退出监听仍存在明确的生命周期竞态。宿主先读取 Node 启动 URL，再同步初始化 WebView2 环境，之后才注册 Exited 事件。Node 如果在此期间退出，退出事件可能已经发生。即使退出发生在事件注册之后、Form 窗口句柄创建之前，BeginInvoke 也可能失败，而当前 catch 会静默吞掉异常。结果是宿主继续尝试加载已经停止的服务。",
      "evidence": [
        "StartService() 创建 Process 时已设置 EnableRaisingEvents=true。",
        "nodeService.Exited 订阅发生在 URL 读取、WebView2 环境初始化和 Form 创建之后。",
        "订阅后没有立即执行 HasExited 检查。",
        "Exited 回调直接调用 form.BeginInvoke()，外围 catch (Exception) {} 吞掉调度失败。",
        "F-017 所述 ready 状态错误会进一步放大服务提前退出造成的空白窗口问题。"
      ],
      "required_change": "在启动 Node 服务时即注册退出监听，将退出事实记录到独立的线程安全生命周期状态中，不依赖 Form 是否已创建。注册监听后检查 HasExited，消除事件订阅竞态。Form 创建及 Shown 时再次检查服务状态。只有窗口句柄有效时才调度 UI 更新，否则保留待处理失败状态。与 F-016、F-017 一起实现统一启动状态机，避免分别增加更多临时布尔变量。",
      "category": "correctness",
      "confidence": "high",
      "blocking": true
    },
    {
      "id": "F-019",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "CoreWebView2.ProcessFailed",
      "description": "浏览器主进程退出与渲染子进程异常使用了基本相同的 Reload 恢复策略，但两者的恢复要求不同。BrowserProcessExited 后原 WebView2 控制器可能已经失效，不能假设 Reload 可以重新建立浏览器进程和控制器。当前实现也没有重载次数限制、恢复互斥或连续失败后的稳定降级状态。",
      "evidence": [
        "BrowserProcessExited 分支弹出提示后调用 core.Reload()，异常时关闭 Form。",
        "其他 ProcessFailedKind 同样直接调用 core.Reload()。",
        "代码没有重新创建 WebView2 控件或控制器的恢复流程。",
        "提交方明确未执行 WebView2 崩溃故障注入。"
      ],
      "required_change": "按 ProcessFailedKind 分类处理。普通渲染进程退出可尝试有限次数 Reload；浏览器主进程退出应重新创建 WebView2 控件及控制器，或明确提示用户重新启动 Rooms。增加恢复中的互斥状态、最大恢复次数及退避。恢复过程中尽可能保留 Node 服务，不因可恢复的渲染故障直接中断在途 Agent。若暂不实现控制器重建，应删除文档中对浏览器主进程崩溃自动恢复的保证。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-020",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "RunWebView2(), Main(), StopService()",
      "description": "桌面宿主的失败返回值与进程退出码契约不一致。部分启动失败分支调用 Fail() 后返回 true，而 Main 将 RunWebView2() 返回 true 统一转换为退出码 0。因此端口冲突、Node 启动超时等失败可能被外部启动脚本、自动化测试或用户诊断工具识别为正常退出。另外，Node URL 等待超时分支直接 Kill 后返回，没有复用完整的 StopService 清理流程。",
      "evidence": [
        "first.Wait(20000) 超时分支调用 service.Kill()、Fail(...)，随后 return true。",
        "URL 无效分支调用 StopService()、Fail(...)，随后 return true。",
        "启动异常 catch 同样在 Fail(...) 后 return true。",
        "Main 中使用 if (RunWebView2(node, runtime)) return 0;。",
        "StopService() 的强杀分支在 current.Kill() 后没有再次等待进程退出。"
      ],
      "required_change": "使用明确的 DesktopRunResult，例如 Success、Failed、FallbackRequired，或者返回包含退出码与回退标志的结构。所有失败分支必须经过统一清理入口并返回非零退出码；只有正常关闭返回 0。强制终止后等待有限时间并记录终止结果。将端口占用和启动超时纳入桌面生命周期测试。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-021",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "trimHistory()",
      "description": "上一轮历史裁剪问题已从可能破坏工具消息关联，改进为按完整用户轮次裁剪；但 500000 字符目前只是软目标，并不是有效的历史体积上限。当单个用户轮次本身超过限制时，trimHistory 找不到下一轮起点并直接退出，随后仍然允许持久化和继续发送超限历史。具有大量工具调用的长任务容易触发该情况。",
      "evidence": [
        "trimHistory() 使用 JSON.stringify(messages).length 计算历史字符数。",
        "当 size > maxChars 时寻找下一条 isTurnStart 消息。",
        "找不到下一轮起点时执行 if (cut < 0) break。",
        "函数退出前没有验证最终 size 是否仍超过 maxChars。",
        "提交方尚未增加 500k 边界裁剪测试。"
      ],
      "required_change": "保留完整轮次裁剪策略，不要恢复逐条删除消息。增加单轮历史超限处理：限制单轮累计工具输出、对已完成轮次生成有界摘要，或明确终止当前轮次并提示上下文超限。区分持久化字符预算与供应商实际 token 上限。测试单个超大轮次、多个正常轮次、OpenAI 多工具调用和 Anthropic tool_result 块。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-022",
      "severity": "P2",
      "file": "src/workbench.ts",
      "location": "retryableFailure(), RETRY_DELAYS",
      "description": "API 请求层的重试语义已有明显改善，但工作台层仍存在第二层重试策略，尚未形成统一的请求预算和结果未知契约。API Agent 内部最多进行三次 HTTP 请求，而工作台又识别模型服务 HTTP 5xx 和多种自然语言错误为可重试失败。若整轮 Agent 被重新执行，重试范围可能不仅是失败的模型请求，还包括此前已经完成的工具副作用。",
      "evidence": [
        "postJson() 对 429/5xx 最多执行三次 HTTP 请求。",
        "Workbench.retryableFailure() 新增 message.startsWith(\"模型服务暂时不可用（HTTP\")。",
        "retryableFailure() 还使用 /rate.?limit|too many requests|overloaded|temporarily unavailable/i 匹配自然语言错误。",
        "Workbench 定义 RETRY_DELAYS=[15000,30000,60000,120000,300000]。",
        "现有证据没有覆盖 API Agent 已执行文件修改或命令后，后续模型请求失败并触发工作台重试的完整场景。"
      ],
      "required_change": "引入结构化失败分类，例如 rate_limited、transient_http、outcome_unknown、protocol_error，并显式记录当前轮次是否已经执行有副作用的工具。禁止仅依据自然语言错误匹配重放结果未知或已产生副作用的整轮 Agent。统一 API 请求层与 Workbench 投递层的重试预算。增加先执行计数器命令、后返回 503 的 mock 测试，验证自动恢复不会重复执行该命令。",
      "category": "correctness",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-023",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "insidePath()",
      "description": "F-003 的主要失败开放问题已经修复，但实际实现与本轮修复说明仍有细微差异。当前函数从 resolve(cwd) 开始检查目标路径的子组件，没有验证 root 自身及其上级目录，也没有使用 realpathSync 建立真实路径基准。若工作目录本身包含目录联接，或者检查后路径被其他并发 Agent 替换，仍不能提供严格的物理路径边界保证。考虑 API Agent 已明确采用 native 权限，本轮不将其作为系统级沙箱逃逸阻断。",
      "evidence": [
        "insidePath() 使用 const root = resolve(cwd)。",
        "current 初始化为 root，但 lstatSync(current) 仅在遍历 rel 的 parts 时调用。",
        "rel 为空时不执行任何 lstat 检查。",
        "实际函数没有 realpathSync 调用。",
        "路径检查与后续 statSync、mkdirSync、writeFileSync 之间仍存在检查使用时间差。",
        "新增测试验证目录联接和 ..notes.txt，但未报告根目录联接、悬空链接和并发路径替换专项测试。"
      ],
      "required_change": "启动时将 cwd 解析为可信真实目录，明确允许用户主动选择的联接目录是否作为合法项目根。以真实根目录作为后续路径验证基准，并继续拒绝其内部的符号链接及联接。补充悬空链接、根目录联接和父目录联接测试。文档保留 native 权限及路径检查非系统沙箱的限制说明，不宣称能够防御同用户恶意进程的并发路径替换。",
      "category": "security",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-024",
      "severity": "P2",
      "file": "web/app.js",
      "location": "act(), beginOp(), endOp(), api()",
      "description": "F-001 的核心并发回归已经修复，但操作令牌仍然不是弹窗归属令牌。activeOp === token 只能证明当前请求拥有业务操作锁，不能证明当前打开的弹窗仍是发起请求时的弹窗。如果用户在等待期间关闭旧弹窗并打开新的设置或编辑弹窗，旧操作完成后仍可能无条件关闭当前弹窗。另外，api() 的 JSON 解析内层 catch 可能吞掉响应体读取阶段的 AbortError，使实际超时被报告为无法解析响应。",
      "evidence": [
        "act() 在 activeOp === token 后直接执行 $(\"#modal\").close()。",
        "beginOp() 仅维护 opSeq、activeOp、busy 和 busyAt，没有记录弹窗身份。",
        "api() 对成功响应的 res.json() 使用内层 catch，并统一抛出无法解析响应错误。",
        "AbortError 的超时语义判断位于外层 catch。",
        "目前没有前端 DOM 或模拟时钟回归测试。"
      ],
      "required_change": "为 modal() 增加递增 dialogRevision，操作启动时捕获对应 revision，只有当前弹窗仍属于该操作时才自动关闭。JSON 解析 catch 应保留 AbortError，或通过 ctrl.signal.aborted 判断并统一转换为结果未知的超时提示。增加旧弹窗关闭、新弹窗打开、旧操作完成及响应头到达后正文超时的测试。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-025",
      "severity": "P2",
      "file": "web/app.js",
      "location": "api() 成功响应验证",
      "description": "F-010 已修复无法解析 JSON 时返回空对象的问题，但成功响应仍缺少最低业务结构验证。typeof result === 'object' 同时接受数组和任意普通对象，因此 HTTP 200 返回 [] 或 {} 时仍可能进入 render()，导致界面渲染异常或者先关闭弹窗再报告错误。",
      "evidence": [
        "api() 当前只检查 !result || typeof result !== \"object\"。",
        "JavaScript 数组的 typeof 为 object。",
        "act() 先执行 $(\"#modal\").close()，随后执行 render(next)。",
        "render() 使用 data.rooms、data.tools 等业务字段。"
      ],
      "required_change": "针对返回工作台快照的操作增加轻量 validateSnapshot()，至少验证 rooms、tools 等必需字段及其类型。针对 apiFetchModels 等非快照响应使用各自的最低结构验证。验证失败时保留最后一次有效数据和当前弹窗，不要求引入第三方 schema 库。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-026",
      "severity": "P2",
      "file": "src/desktop.ts",
      "location": "ownsWebviewConnection()",
      "description": "WebView2 连接归属检查较上一轮更加严格，但仍不属于真正的命令行参数精确匹配。当前正则允许 profile 后紧接路径分隔符，因此接受目标 profile 的子目录；同时没有验证 --user-data-dir 参数的起始边界，也没有解析完整的 Windows 命令行引用规则。考虑现有进程名称、祖先进程链和本机可信用户边界，该问题暂不构成已确认的鉴权绕过。",
      "evidence": [
        "profilePattern 由 '--user-data-dir=\"?'、转义后的 wanted 和 '(?:[\\\\\\\\/\"]|$)' 拼接。",
        "正则使用 test(head.command)，没有要求参数起始位置为独立命令行参数边界。",
        "尾部允许路径分隔符，不要求该参数立即结束。",
        "netstat 调用位于 PowerShell 查询的 try/catch 之外，查询异常的完整 HTTP 错误处理需要额外验证。"
      ],
      "required_change": "解析实际 --user-data-dir 参数值，再进行规范化后的完整路径相等比较，而不是继续扩展字符串匹配正则。要求有效的正整数宿主 PID，验证进程链查询失败时统一拒绝授权。补充目标 profile、同名前缀目录、子目录、含空格路径、查询失败和无效 PID 测试。保留同用户进程之间无强隔离的威胁模型。",
      "category": "security",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-027",
      "severity": "P3",
      "file": "docs/changelog.zh-CN.md",
      "location": "0.21.0 更新、界面全部点不动防护",
      "description": "本轮修复后文档仍保留上一轮已废弃的行为描述，导致用户手册、变更日志和真实实现不一致。",
      "evidence": [
        "changelog 仍写有 busy 超过 150 秒自动复位并提示，但 guardUi 已移除该逻辑。",
        "changelog 将其他操作统一描述为 120 秒，但 checkProject 为 30 分钟，startFlow/confirmFlow 为 600 秒。",
        "docs/guide.zh-CN.md 仍写有模型请求超时或 429/5xx 会自动简短重试，但 postJson 已停止对网络错误和超时的内部自动重试。",
        "文档仍将 API 用量描述为流式用量统计，而 callOpenAI 请求显式使用 stream:false。"
      ],
      "required_change": "同步修订变更日志与使用手册：准确描述操作令牌、不同请求期限、超时不代表取消、HTTP 与网络失败的重试区别，以及 API 模式当前采用非流式模型响应。桌面崩溃恢复说明应与 F-019 的最终实现保持一致。",
      "category": "other",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-028",
      "severity": "P2",
      "file": "src/workbench.ts",
      "location": "apiProviders(), configureApis(), configureAgents()",
      "description": "供应商配置缓存属于合理的低风险优化，但运行时注册表仍然具有模块级共享状态，且 mtime+size 不是严格的配置版本标识。对于当前单服务、单 Workbench 实例的桌面产品，尚无证据证明该问题构成生产阻断，不建议在 0.21 修复阶段扩大为全面架构重构。",
      "evidence": [
        "Workbench 新增 private apiCache: { stamp: string; list: ApiProvider[] } | null。",
        "构造阶段调用 configureApis(this.apiProviders(), join(data, \"api-sessions\"))。",
        "保存和删除 provider 后重新配置 API 注册表。",
        "提交方明确未完成实例级 RuntimeRegistry、400 模型性能基准及多实例并发测试。"
      ],
      "required_change": "当前版本先补充配置缓存失效、两个 Workbench 实例及供应商变更期间任务一致性的测试。记录 snapshot 响应体大小、序列化耗时、磁盘读取次数及 CLI 探测次数。后续版本再依据数据决定是否拆分 RuntimeRegistry 和低频模型目录接口。",
      "category": "architecture",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-029",
      "severity": "P2",
      "file": "src/api.ts",
      "location": "供应商凭据存储与脱敏",
      "description": "F-015 仍属于已明确接受但需要持续管理的产品风险。当前版本不应因未引入 DPAPI 而单独阻断，但 API 凭据泄露检查应成为发布前的自动化安全回归项目。",
      "evidence": [
        "使用手册明确 data/api-providers.json 与 API 会话历史为本机明文保存。",
        "API Agent 命令环境已由完整继承改为白名单。",
        "提交方未提供覆盖配置快照、stderr、错误正文、会话历史和诊断导出的统一密钥泄露扫描结果。"
      ],
      "required_change": "使用虚构长密钥、短密钥和包含特殊字符的密钥建立泄露扫描测试，检查页面快照、日志、错误消息、子命令环境和分发包。明确禁止打包真实 data 目录。后续 Windows 版本可独立引入 DPAPI CurrentUser，但不要将其宣传为同用户 native Agent 的安全隔离机制。",
      "category": "security",
      "confidence": "medium",
      "blocking": false
    }
  ],
  "test_assessment": {
    "passed": [
      "证据链校验通过：实际上传 bundle 长度为 643927 字节。",
      "独立计算 bundle SHA-256 为 6f9c5866e7bdda16f22ef0f027b68b49529db47dd4849db1e5a5bfc30b94b5d9，与声明完全一致。",
      "独立提取 bundle 前 630444 字节作为原始 diff，SHA-256 为 bdf3926f76ce2e44007b63f70a5ea6a23da6274a713bd8c58e9112fa9b99b591，与声明完全一致。",
      "独立提取从字节偏移 630495 开始的完整测试日志，保留 UTF-8 BOM 和原始换行，SHA-256 为 0d12379712cfdf2613fcfb3fae6543f81072930d5179f85366af99cb03051a71，与声明完全一致。",
      "上一轮附件哈希不一致的问题已经闭合，本轮无需再次调整评审包生成方式。",
      "提交方提供的自动化测试证据为 128 tests、128 pass、0 fail；本评审已核验日志文件哈希，但没有独立重新执行测试。",
      "提交方报告全部 web/*.js 语法检查、C# 编译、桌面重新构建、WebView2 窗口正常加载及外部 GET 返回 403。",
      "F-001：核心阻断问题关闭。guardUi 不再无条件释放业务锁，beginOp/endOp 消除了上一轮 150 秒守护与合法长请求的直接冲突。剩余弹窗归属问题见 F-024。",
      "F-002：原阻断问题降级。超时提示已明确操作可能仍在执行，客户端不自动重新提交；接受提交方关于既有房间互斥和 revision 校验的说明作为暂定契约，但不将其视为已独立证明的跨请求幂等保证。",
      "F-003：原阻断问题关闭。lstatSync 逐级检查及非 ENOENT 异常失败关闭已经消除上一轮确认的主要缺陷。剩余路径边界问题见 F-023。",
      "F-004：关闭。最小环境变量白名单与 native 权限说明符合本轮修复目标。",
      "F-005：接受当前改进。终止请求与终止结果未确认已经区分，Job Object 不作为 0.21 必须实现的功能。",
      "F-006：API 请求层主要问题已处理。网络错误与响应体读取异常不再自动重试，HTTP 429/5xx 增加退避；跨层重试风险见 F-022。",
      "F-007：接受当前降级规则收紧及用户可见提示。仍建议后续补充错误分类与流程完成状态的契约测试。",
      "F-008：接受当前纵深防御方向，但不将 bootstrap 和进程归属检查视为同用户强安全隔离；剩余匹配精度问题见 F-026。",
      "F-009：部分处理，尚未关闭。Node 退出监听和关闭期限已有改进，但发现新的具体生命周期问题 F-016 至 F-020。",
      "F-010：主要解析错误已修复；最低业务响应结构验证仍需补充，见 F-025。",
      "F-011：完整轮次裁剪方向正确，历史文件原子替换方向合理；单轮超限问题见 F-021。",
      "F-012：接受当前缓存优化，实例级注册表和性能优化延后，见 F-028。",
      "F-013：接受运行中 Agent 使用启动时配置快照的设计，仍需补充供应商更新删除与运行任务并发测试。",
      "F-014：接受为非阻断兼容性残余，不要求本轮完成九种真实 CLI 的全部版本矩阵。",
      "F-015：继续作为明确记录的非阻断安全风险管理，见 F-029。"
    ],
    "failed": [
      "F-016：静态生命周期活性检查未通过。WebView2 环境初始化同步等待发生在 STA 消息循环启动之前，且没有初始化超时。",
      "F-017：静态启动状态检查未通过。ready 在异步导航完成之前被置为 true，使首次导航失败处理条件失效。",
      "F-018：静态服务退出竞态检查未通过。Node 退出监听注册过晚，且缺少 HasExited 补偿检查和窗口句柄未创建时的失败状态保存。",
      "F-020：静态退出码契约检查未通过。部分桌面启动失败最终返回进程退出码 0。",
      "F-021：静态历史预算检查未通过。单个超大用户轮次可以突破声明的历史体积目标。",
      "F-024、F-025：前端操作归属及最低响应结构检查仍存在非阻断缺陷。",
      "以上为静态代码评审结果，不是实际运行失败的自动化测试记录。没有发现提交方报告的 128 项测试中存在失败。"
    ],
    "not_run": [
      "优先级 1，必须完成：新增 Windows 桌面启动生命周期故障注入测试，覆盖 WebView2 环境初始化挂起、首次导航失败、Node 输出 URL 后立即退出、Form 句柄创建前退出、端口占用及正常关闭。建议使用 scripts/test-desktop-lifecycle.ps1，并对退出码、最大启动时间和残留 Node 进程作断言。该组测试直接对应三个 P1 阻断项。",
      "优先级 2，建议完成：前端操作状态测试，覆盖合法长请求超过 150 秒、请求超时、重复提交、旧操作与新弹窗、响应体超时和无效快照。可将纯操作状态机提取为独立 JS 模块，使用 Node 原生测试框架，不必引入完整 DOM 测试框架。",
      "优先级 3，建议完成：API Agent 重试与副作用测试，使用 mock HTTP 服务和临时计数文件，覆盖执行工具后返回 503、429 Retry-After、响应体中断、结果未知错误及 Workbench 整轮重试。",
      "优先级 4，建议完成：API 历史与安全边界测试，覆盖单轮超过 500000 字符、多轮完整裁剪、悬空符号链接、项目根目录联接和虚构凭据泄露扫描。",
      "优先级 5，后续完成：真实 WebView2 浏览器主进程退出、渲染进程退出、缺失 Runtime 回退 Edge，以及 Windows 10 环境验证。",
      "真实收费模型 API 端到端测试未运行，需要用户授权费用及凭据。",
      "九种外部 CLI 的真实版本矩阵、受限权限与 Git 隔离组合测试未运行。",
      "400 模型目录和长时快照轮询性能基准未运行。",
      "npm run typecheck 未运行；建议在开发环境或 CI 安装仅开发期 TypeScript 依赖，不改变零第三方运行时依赖的产品约束。",
      "上述建议新增的测试脚本及测试文件不是已经存在或已经执行的候选仓库文件。"
    ],
    "insufficient_evidence": [
      "本轮附件、diff 和测试日志三个哈希均已独立验证，上一轮证据包完整性问题不再构成阻断。",
      "本评审环境无法直接访问 D:\\Works\\Rcodex\\Rooms\\，因此不能独立执行 git log、git status 或证明附件确实由声明的 Git 对象生成；哈希一致性证明的是收到的附件与提交方声明一致，而非独立验证 Git 提交来源。",
      "本轮采用实际附件字节校验与关键实现定向静态审查，没有逐行完成全部 630444 字节变更的完整安全审计。",
      "没有 Windows WebView2 实际执行环境，因此 F-016 的具体死锁表现未进行动态复现；阻断依据是初始化路径缺少活性保证，而不是声称已经观察到真机死锁。",
      "未独立验证 Workbench 所有写操作的完整串行、revision 和重复提交契约，因此 F-002 的降级接受不等于确认所有操作已经具有严格幂等性。",
      "未充分验证 toolsUnavailable 是否由所有下游流程消费者作为结构化能力缺失状态处理；当前仅接受 Agent 输出明确提示的改进。",
      "ROOMS_WEBVIEW_BOOTSTRAP 在提交方描述中称为一次性凭证，但已观察到的实现将其用于启动 URL 和会话 key；未充分证明其具备交换后立即失效的真正一次性消费语义。建议明确其实际生命周期，不将其作为已验证的一次性令牌安全属性。",
      "未对 WebView2 二进制 SDK 进行来源、数字签名及供应链独立核验。",
      "未获得真实供应商协议兼容性、长时运行性能及桌面异常恢复的动态验证证据。"
    ]
  },
  "architecture_assessment": {
    "contract_consistency": "concern",
    "lifecycle_correctness": "fail",
    "compatibility": "concern",
    "regression_risk": "medium"
  },
  "final_rationale": "第二轮修复总体有效，上一轮三个 P1 的主要问题均已修复或得到合理降级，评审附件与测试日志的哈希证据链也已完整闭合；本轮不要求重写 API Agent、引入第三方运行时依赖、完成全部真实 CLI 兼容矩阵、实现 DPAPI 或全面重构运行时注册表，但独立 WebView2 宿主仍存在 F-016、F-017、F-018 三个相互关联的启动生命周期阻断问题，建议将其合并为一次范围受控的异步启动状态机修复，并同时处理 F-020 的退出码契约，完成桌面故障注入测试后即可进入下一轮针对性复验，其余 P2/P3 项允许明确记录后分批处理，不应继续扩大 0.21 的发布范围。"
}