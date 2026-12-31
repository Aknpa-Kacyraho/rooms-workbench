JSON
{
  "schema_version": "1.0",
  "review_run_id": "ARL-e5acf665-ce19-42a7-b866-17597e54a459",
  "candidate_sha": "fb60a18068cc1b5959d228d7f4e319c40ec60bd3",
  "decision": "APPROVE",
  "findings": [
    {
      "id": "F-030",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "RunWebView2(), Form.Shown, FormClosing, watchdog",
      "description": "F-016 的主要阻断问题已经修复：WebView2 初始化不再同步阻塞 STA 消息循环，且具有整体启动期限。但当前异步初始化仍缺少显式取消或初始化代次失效机制。用户主动关闭窗口、Node 意外退出或 watchdog 触发关闭后，尚未完成的环境创建和控件初始化任务仍可能继续完成，其 continuation 没有在每次 await 后检查 shuttingDown、form.IsDisposed 或当前初始化代次。此外 watchdog 仅在部分路径调用 Stop，没有统一 Dispose。",
      "evidence": [
        "Form.Shown 异步处理器使用 Task.WhenAny(envTask, Task.Delay(30000)) 和 Task.WhenAny(ensureTask, Task.Delay(30000))。",
        "await envTask 之后直接执行 view.EnsureCoreWebView2Async(environment)。",
        "await ensureTask 之后直接访问 view.CoreWebView2 并注册事件。",
        "FormClosing 设置 shuttingDown，FormClosed 释放 view，但异步初始化 continuation 未显式检查该状态。",
        "watchdog 为 Shown 处理器中的局部变量，未纳入统一资源释放路径。"
      ],
      "required_change": "后续将初始化状态与资源释放统一管理，在每个 await 后检查关闭状态和初始化代次，禁止失效任务继续操作已释放控件。关闭时统一停止并释放 watchdog。区分用户主动取消、服务退出和 WebView2 初始化失败，避免用户主动关闭窗口后被迟到的初始化异常重新引导至 Edge。增加初始化期间主动关闭及任务延迟完成的测试。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-031",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "RunWebView2(), WebMessageReceived",
      "description": "页面就绪握手已经解决 F-017 的核心问题，但握手来源校验仍比实际需要宽松。当前接受任意 http://127.0.0.1: 开头的消息来源，没有将来源严格绑定到本次启动的工作台端口和目标文档。对于可信本地桌面应用，这不是已确认的鉴权绕过，但不应将其描述为严格的应用身份验证。",
      "evidence": [
        "WebMessageReceived 通过 msg == \"rooms-ready\" 判断握手消息。",
        "来源校验使用 source.StartsWith(\"http://127.0.0.1:\", StringComparison.OrdinalIgnoreCase)。",
        "宿主已经持有本次启动的完整 url，可以据此建立精确的预期来源。",
        "收到符合当前条件的消息后立即设置 ready=true 并停止 watchdog。"
      ],
      "required_change": "使用 Uri.TryCreate 解析启动 URL 与消息来源，严格比较 scheme、host、port 和预期文档路径。可进一步限制 WebView2 顶层导航只能进入工作台自身来源，外部 HTTP/HTTPS 链接交给系统浏览器。握手只承担应用就绪确认，不承担同用户进程安全隔离职责。",
      "category": "security",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-032",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "StartService(), ShowNodeExitNotice(), StopService()",
      "description": "F-018 的原始事件订阅竞态已经修复，但服务退出状态仍使用宿主级共享变量，没有绑定到具体 Process 实例或启动代次。退出回调先修改 nodeExited/nodeExitCode，之后才检查 suppressNodeExit；如果后续增加服务重启能力，或者旧服务回调延迟到达，新服务可能受到旧退出事件污染。当前版本的单服务启动和退出模式显著降低了该风险。",
      "evidence": [
        "StartService 在 process.Start() 前注册 Exited，修复上一轮注册过晚问题。",
        "Exited 回调在 stateLock 内更新静态 nodeExited 和 nodeExitCode。",
        "suppressNodeExit 检查发生在更新共享退出状态之后。",
        "StartService 会重新清空 nodeExited、nodeExitCode 和 suppressNodeExit。",
        "Form.Shown 已重新检查退出状态，ShowNodeExitNotice 会设置 shuttingDown，避免重复提示。"
      ],
      "required_change": "在后续宿主生命周期整理中，将退出状态绑定到具体服务实例或递增 serviceGeneration。回调先确认其属于当前服务，再更新当前状态。记录实际退出码及退出原因到 host.log，方便区分端口冲突、启动失败、异常退出和主动停止。不要求为本版本引入服务自动重启功能。",
      "category": "architecture",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-033",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "ProcessFailed, RunWebView2() 返回值",
      "description": "F-019 和 F-020 已完成主要修复，但浏览器主进程崩溃、重载次数耗尽及 Reload 抛出异常等路径仍没有统一设置失败退出结果。这些路径关闭窗口后可能最终返回 0，与正常用户关闭无法区分。浏览器崩溃提示还使用了未经当前故障路径确认的“工作台数据已保存”表述，可能让用户误以为所有在途任务和未提交数据均已安全持久化。",
      "evidence": [
        "BrowserProcessExited 分支设置 shuttingDown=true，显示提示后关闭 Form。",
        "超过三次 reloadAttempts 的分支同样关闭 Form，但未设置独立的运行失败状态。",
        "core.Reload() 异常处理仅尝试关闭 Form。",
        "RunWebView2 末尾只有 initFailedFromWebview、nodeExitNoticeShown 和 initError 参与失败结果判定，其余情况返回 0。",
        "浏览器主进程退出提示包含“工作台数据已保存，请重新打开 Rooms”。"
      ],
      "required_change": "增加明确的运行期失败结果或统一 closeReason。浏览器主进程退出、恢复次数耗尽和恢复异常应返回非零退出码。提示改为“界面内核进程已退出，请重新打开 Rooms 并检查任务状态”，除非已经验证相关数据和任务状态完成持久化。保持浏览器主进程退出时不盲目 Reload 的当前策略。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-034",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "StopService(), FormClosed",
      "description": "Node 服务停止流程已经增加强制终止后的有限等待，但终止结果仍未被可靠记录或向上层传播。若 Kill 失败或 WaitForExit(1500) 返回 false，当前实现仍然释放 Process 对象并继续清理，不能确认服务确实退出。在 WebView2 初始化失败后回退 Edge 的场景中，残留 Node 服务还可能继续占用工作台端口。",
      "evidence": [
        "StopService 首先将静态 service 置为 null。",
        "关闭 stdin 后等待最多 5000ms，随后尝试 current.Kill()。",
        "强杀后的 current.WaitForExit(1500) 返回值未被使用。",
        "Kill、WaitForExit 和 Dispose 的异常均被捕获但没有记录。",
        "RunWebView2 返回 2 后 Main 会直接进入 RunLegacy。"
      ],
      "required_change": "让 StopService 返回已退出、终止未确认或终止失败的明确结果，并记录 PID、退出码及异常。只有确认旧服务退出后才执行自动 Edge 回退；否则提示用户检查残留进程。验证 Node 主进程及在途 Agent 子进程的关闭行为。Windows Job Object 可以作为后续增强，不要求本轮引入。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-035",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "桌面生命周期故障注入测试",
      "description": "本轮三个 P1 的具体实现缺陷已得到针对性修复，但桌面生命周期仍缺少独立的动态异常路径验证。128 项既有测试通过不能替代新增异步启动状态机的故障注入测试。本轮测试数量与上一轮相同，提交方也明确说明没有执行这些故障场景。",
      "evidence": [
        "提交方报告 Windows 11、WebView2 Runtime 159 下正常启动并完整渲染工作台。",
        "提交方报告普通 Node fetch 访问桌面入口得到 HTTP 403。",
        "本轮没有执行环境初始化挂起、首次导航失败、Node 提前退出、端口冲突及缺失 Runtime 等故障注入。",
        "测试日志仍为 128 项通过，与第二轮测试数量一致。",
        "新宿主涉及异步事件、WinForms 消息循环、跨线程退出通知和回退启动等不能仅由 Node 单元测试充分覆盖的行为。"
      ],
      "required_change": "建立可重复运行的 Windows 桌面生命周期测试脚本，优先覆盖初始化超时、首次导航失败、HTTP 403 页面、Node 输出 URL 后退出、端口占用、初始化期间主动关闭、正常退出及缺失 Runtime 回退。断言最大完成时间、退出码、窗口状态和残留进程。建议在扩大公开分发范围前完成该测试矩阵。本 finding 为测试覆盖风险，不将尚未观察到的故障直接判定为现存 P1 缺陷。",
      "category": "test_gap",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-036",
      "severity": "P2",
      "file": "web/app.js",
      "location": "api(), isSnapshot(), act(), manageRoom()",
      "description": "F-025 的响应契约已经明显改善，但当前验证仍采用部分响应内容驱动的策略，而不是完全由请求操作决定预期返回类型。state 和 apiFetchModels 具有明确验证，其他响应只有在包含 rooms/tools/detail 等字段时才会触发快照验证。因此本应返回工作台快照的写操作，如果错误地返回 HTTP 200 和空对象，仍可能绕过 isSnapshot 检查。",
      "evidence": [
        "api() 对 op === \"state\" 强制执行 isSnapshot(result)。",
        "apiFetchModels 具有 models 数组验证。",
        "其他响应通过 \"rooms\" in result || \"tools\" in result || \"detail\" in result 决定是否验证快照。",
        "空对象不包含上述三个字段。",
        "提交方明确说明尚未覆盖所有非快照操作字段。"
      ],
      "required_change": "建立轻量的操作返回契约表，将返回快照的业务操作明确标记为 snapshot 类型，按 op 选择验证器。返回模型目录、配置结果或其他数据的操作使用各自最低结构验证。只有响应通过验证后才关闭所属弹窗或更新界面。无需引入第三方 schema 验证库。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-037",
      "severity": "P2",
      "file": "web/app.js",
      "location": "beginOp(), endOp(), dialogRevision, api()",
      "description": "F-001、F-002、F-024 的主要问题已经修复，但前端操作状态机目前仍主要依靠静态审查和人工操作验证。操作令牌、弹窗版本、请求取消及结果未知状态已经形成相互关联的契约，应通过自动化测试防止未来维护重新引入旧问题。",
      "evidence": [
        "提交方报告 guardUi 不再强制释放业务 busy。",
        "act/manageRoom 使用操作令牌和 originDialog 判断操作归属及弹窗归属。",
        "响应体读取阶段的 AbortError 已被纳入统一超时处理。",
        "当前没有 DOM 自动化测试或模拟时钟测试。",
        "没有跨请求幂等键，客户端超时后仍需要用户刷新确认服务端状态。"
      ],
      "required_change": "将操作令牌和弹窗归属逻辑提取为可独立测试的轻量状态模块，使用 Node 原生测试框架和 mock fetch 覆盖合法长请求、旧请求迟到、新弹窗归属、重复提交、响应体超时及无效快照。后续对有不可逆副作用的写操作增加 requestId 或幂等键。当前版本不要求引入完整浏览器测试框架。",
      "category": "test_gap",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-038",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "HISTORY_LIMIT, historySize(), trimHistory(), 工具循环",
      "description": "F-021 已通过明确拒绝超限历史消除静默突破历史体积限制的问题。但当前超限策略仍可能在工具已经执行之后终止整个用户轮次，导致实际文件或命令副作用与最终对话历史不完全一致。对于长时间、多工具任务，500000 字符限制应同时考虑可恢复性和失败语义。",
      "evidence": [
        "新增 HISTORY_LIMIT=500000 和 historySize()。",
        "模型调用前与最终保存前均增加历史体积检查。",
        "超限时抛出要求拆分任务或新开会话的错误。",
        "API Agent 工具循环允许执行文件修改和命令。",
        "提交方明确未增加 500k 边界专项测试，也未实现单轮摘要压缩。"
      ],
      "required_change": "增加单轮历史超限专项测试，覆盖首次模型调用前超限、工具执行后超限、最终保存前超限及完整多轮裁剪。对已执行工具的失败轮次保留必要的执行记录，并明确提示此前文件修改或命令可能已经生效。后续可以引入单轮工具输出预算和有界摘要，但不要破坏 OpenAI/Anthropic 工具调用与结果的协议关联。",
      "category": "correctness",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-039",
      "severity": "P2",
      "file": "src/workbench.ts",
      "location": "process(), retryableFailure()",
      "description": "F-022 的核心副作用重放风险已经得到合理控制：API 成员不再由 Workbench 自动重放整轮任务。但仍需建立专门的回归测试，保证 API 请求级重试与工作台投递级重试之间的边界不会在后续修改中失效。CLI 成员继续采用原有退避重试，因此不能将当前修复泛化为所有 Agent 的严格副作用幂等保证。",
      "evidence": [
        "本轮 diff 将重试条件修改为 retryableFailure(err) && !String(runtime).startsWith(\"api-\")。",
        "API 请求层继续保留收到 HTTP 429/5xx 后的有限重试。",
        "提交方明确 API 网络错误和超时不会自动重发。",
        "没有提供先执行有副作用工具、后续模型请求失败的新增端到端回归测试。"
      ],
      "required_change": "增加 mock API 回归测试：先执行写入计数器文件的工具，再令后续模型请求持续返回 503，验证 Workbench 不会重新启动整轮 API Agent，且计数器只发生一次预期变化。长期将自然语言错误匹配替换为结构化失败分类，并分别管理请求级与任务级重试预算。",
      "category": "test_gap",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-040",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "insidePath(), runCommandTool()",
      "description": "F-023 可以按当前 native 权限威胁模型接受，但文件工具路径约束与命令工具实际权限之间仍需保持明确边界。项目根真实路径、逐组件 lstat 检查和最小环境变量白名单能够降低误访问与凭据意外继承风险，但不能抵御同用户进程主动修改路径或读取用户凭据文件。",
      "evidence": [
        "提交方报告工作目录由 Workbench 使用 realpathSync 规范化。",
        "insidePath 保留逐组件 lstatSync、拒绝符号链接及非 ENOENT 错误失败关闭。",
        "已有目录联接、合法 ..notes.txt 文件名和 GH_TOKEN 环境隔离测试。",
        "使用手册明确文件工具约束不等同于系统级沙箱。",
        "根目录联接、悬空链接及并发路径替换专项测试仍未提供。"
      ],
      "required_change": "补充根目录联接、父目录联接和悬空链接测试，验证所有 API Agent 启动入口使用一致的真实工作目录基准。继续保持 native 权限警示，不将路径检查或环境变量白名单宣传为完整凭据隔离。不要求在 0.21.1 引入操作系统级沙箱。",
      "category": "security",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-041",
      "severity": "P2",
      "file": "src/desktop.ts",
      "location": "ownsWebviewConnection()",
      "description": "F-026 的路径前缀匹配问题已经得到合理处理。剩余风险主要来自 Windows 进程查询和命令行解析的兼容性，以及每次入口文档请求对 netstat/PowerShell 查询结果的依赖，而非已确认的安全绕过。当前正常窗口加载和外部 fetch 403 的证据覆盖了基本成功与拒绝路径，但尚未覆盖复杂环境。",
      "evidence": [
        "提交方报告改为解析 --user-data-dir 参数值并进行规范化后的精确路径比较。",
        "允许实际 WebView2 使用的 profile/EBWebView 子目录。",
        "提交方报告新增合法 parentPid 检查及 netstat 查询失败拒绝。",
        "仍要求 msedgewebview2.exe 进程名与宿主祖先进程链。",
        "Windows 10、多实例、进程查询失败和不同 WebView2 Runtime 版本未进行完整动态验证。"
      ],
      "required_change": "补充命令行参数解析和进程链验证的独立测试，覆盖含空格路径、同名前缀目录、非允许子目录、EBWebView 子目录、无效 PID、查询超时及权限不足。文档明确 bootstrap 是启动会话凭证；如果未实现首次消费后立即失效，不应将其宣传为具有严格一次性消费属性的令牌。",
      "category": "compatibility",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-042",
      "severity": "P2",
      "file": "src/workbench.ts",
      "location": "apiProviders(), configureApis(), configureAgents()",
      "description": "F-028 保持为后续架构事项。模块级运行时注册表与 mtime+size 缓存对于当前单本地服务模式可以接受，但尚不适合作为未来多 Workbench 实例、复杂热更新及大模型目录场景的长期架构基础。",
      "evidence": [
        "本轮保留 apiCache 的 mtime+size 缓存方案。",
        "提交方明确没有完成实例级 RuntimeRegistry。",
        "没有提供 400 模型目录、长时间状态轮询或多实例并发性能基准。",
        "当前产品文档仍规定不同启动入口共用本机数据和端口，同一时间只能运行一个。"
      ],
      "required_change": "后续版本先建立 snapshot 大小、序列化耗时、磁盘访问和 CLI 探测次数基准，再决定是否拆分实例级 RuntimeRegistry、catalogRevision 和条件快照接口。增加 provider 更新、删除及任务执行期间配置快照一致性的测试。不要求在 0.21.1 发布前进行全局架构重构。",
      "category": "architecture",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-043",
      "severity": "P2",
      "file": "src/api.ts",
      "location": "API 凭据存储、错误脱敏及分发安全",
      "description": "F-029 仍属于明确记录的安全技术债。当前明文凭据存储与可信本地用户模型一致，已有短密钥保护和命令环境白名单改进，但尚缺少覆盖所有输出面的统一凭据泄露回归测试。",
      "evidence": [
        "使用手册明确 api-providers.json 和 API 会话历史均为本地明文保存。",
        "提交方报告已有短密钥不显示尾号及错误正文不回显短密钥的测试。",
        "没有提供覆盖页面快照、错误正文、stderr、会话历史和分发包的统一虚构密钥扫描结果。",
        "当前版本未引入 Windows DPAPI。"
      ],
      "required_change": "将虚构凭据泄露扫描加入发布检查，覆盖长密钥、短密钥及包含特殊字符的密钥。确认分发 ZIP 不包含实际用户 data、projects、.tmp、会话历史或诊断日志。后续可采用 DPAPI CurrentUser 改善静态存储安全，但不要将其描述为 native Agent 同用户权限隔离。",
      "category": "security",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-044",
      "severity": "P3",
      "file": "docs/changelog.zh-CN.md",
      "location": "0.21.0、0.20.0 历史条目",
      "description": "F-027 的主要文档不一致已经修正，但部分历史条目仍可能让读者误解当前版本行为。建议进一步区分历史版本能力与当前有效契约，避免旧描述覆盖 0.21.1 的修复说明。",
      "evidence": [
        "0.21.1 条目明确说明浏览器主进程退出后提示重新打开，而非尝试 Reload。",
        "0.21.0 条目仍描述“渲染/浏览器进程崩溃或未响应时自动重新载入界面”。",
        "0.20.0 独立审查修复清单仍包含“API 5xx 纳入工作台退避重试”。",
        "0.21.1 已明确禁止 API 成员整轮自动重放。",
        "使用手册和更新记录使用“内嵌 WebView2 运行时”等表述，但实际分发的是 SDK 程序集和 Loader，运行时依赖系统安装。"
      ],
      "required_change": "为历史行为增加“已由 0.21.1 调整”的简短标注，明确当前 API 重试边界与浏览器主进程退出策略。将容易误解的“内嵌 WebView2 运行时”统一改为“内置 WebView2 窗口宿主，使用系统 WebView2 Runtime”。保留历史版本记录，不需要重写全部文档。",
      "category": "other",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-045",
      "severity": "P3",
      "file": "test/agents.test.ts",
      "location": "外部 CLI 与自定义 Agent 兼容性",
      "description": "上一轮保留的外部 CLI 真实版本矩阵问题仍未关闭。当前 mock、参数构造和输出协议测试适合作为基础契约验证，但不足以证明九种 CLI 在所有版本和登录状态下均可正常工作。考虑产品已经公开说明工具原有权限及兼容边界，不构成此次修复版本的发布阻断。",
      "evidence": [
        "提交方明确未执行全部外部和自定义 Agent 的真实 CLI 版本矩阵。",
        "当前主要依赖 mock、参数构造及输出解析测试。",
        "使用手册列出了各 CLI 的非交互调用参数、会话续接及权限限制。",
        "本轮目标集中于桌面生命周期与 API/UI 契约修复，并非新增 CLI 适配器。"
      ],
      "required_change": "后续建立按 CLI 名称、实际版本、登录状态、首次调用、会话续接、摘要调用及取消行为组织的兼容性矩阵。优先验证用户实际使用的工具，其余适配器标记为实验性或待实机验证。不要求本轮进行真实收费模型调用。",
      "category": "compatibility",
      "confidence": "medium",
      "blocking": false
    }
  ],
  "test_assessment": {
    "passed": [
      "附件完整性独立校验通过：实际 bundle 文件长度为 656676 字节。",
      "独立计算 bundle SHA-256 为 ccac1f4827963a9778b8d9d9af2fe5a4db2771c1e221b9b643a9ac227be250b5，与提交方声明完全一致。",
      "独立提取前 643192 字节作为原始 diff，SHA-256 为 3c11038db62b515f088ebdbb74c5ac5cd0356a896a128d52c64ba9097cd1a2b4，与提交方声明完全一致。",
      "独立提取从字节偏移 643243 开始的 13433 字节测试日志，SHA-256 为 54a2be9e6d64841c6544b551537be6dbfd94d0c2abf4d737474ff73a0c60cc99，与提交方声明完全一致。",
      "本轮评审包、原始 diff 和测试日志的三层哈希证据链完整，无需重新打包。",
      "提交方报告全量 15 个测试文件共 128 tests、128 pass、0 fail。本评审验证了日志原始字节的完整性，但未独立重新执行测试。",
      "提交方报告全部 web/*.js 语法检查通过、C# 编译零错误及 0.21.1 分发包构建成功。",
      "提交方报告 Windows 11 和 WebView2 Runtime 159 下新宿主正常启动、页面完整渲染，普通 Node fetch 访问桌面入口返回 HTTP 403。",
      "F-016：原 P1 关闭。实际 diff 确认同步 GetAwaiter().GetResult() 已移除，初始化进入 Form.Shown 异步事件，并增加 Task.WhenAny 超时和整体 watchdog。剩余异步取消与资源释放问题降为 F-030。",
      "F-017：原 P1 关闭。实际 diff 确认 core.Navigate(url) 不再直接设置 ready，改由 WebMessageReceived 接收 rooms-ready 后设置就绪。首次导航失败仍有独立处理，未收到握手时 watchdog 提供有界退出。剩余来源校验精度问题见 F-031。",
      "F-018：原 P1 关闭。实际 diff 确认 Exited 在 process.Start() 前订阅，退出事实独立于窗口句柄记录，Form.Shown 再次检查退出状态。上一轮明确的事件订阅竞态已消除。后续状态代次管理见 F-032。",
      "F-019：主要问题关闭。浏览器主进程退出不再盲目 Reload，其他异常最多尝试三次 Reload。当前选择提示重启而非自动重建控制器，是合理的范围控制。",
      "F-020：启动失败退出码契约已修复。RunWebView2 返回 0/1/2，Main 明确区分正常退出、不可回退失败及允许回退。运行期异常退出码与停止结果仍需完善，见 F-033、F-034。",
      "F-021：主要问题关闭。实际 diff 中存在 HISTORY_LIMIT、historySize 及模型调用前和最终保存前的历史超限检查。不再将单轮超限历史静默视为正常结果。",
      "F-022：主要问题关闭。实际 diff 确认 Workbench 排除 api- runtime 的整轮自动重试，避免 API Agent 已执行工具后被工作台自动重放。",
      "F-023：按 native 权限模型接受。项目真实根目录与文件工具路径约束方向合理，不要求提供系统级沙箱；残余测试见 F-040。",
      "F-024：接受本轮操作归属修复。dialogRevision 与操作令牌分别管理弹窗身份和业务锁，响应体 AbortError 继续沿用结果未知的超时语义。尚需自动化回归测试。",
      "F-025：部分关闭。isSnapshot 和模型目录结构验证已加入，但其他写操作仍需要显式返回类型契约，见 F-036。",
      "F-026：接受本轮改进方向。提交方报告 profile 参数解析、精确路径比较、PID 校验和查询失败拒绝，剩余兼容性测试见 F-041。",
      "F-027：主要问题关闭。实际文档已同步异步启动、操作令牌、超时语义、API 整轮不重放、非流式用量及 native 权限边界。历史条目残余见 F-044。",
      "F-028：作为后续架构事项接受，不要求当前版本重构 RuntimeRegistry 或拆分快照接口。",
      "F-029：作为已明确记录的非阻断安全技术债接受，不要求当前版本引入 DPAPI。"
    ],
    "failed": [
      "未发现足以维持上一轮 F-016、F-017、F-018 三个 P1 阻断等级的现存实现缺陷。",
      "没有证据表明提交方报告的 128 项自动化测试存在失败。",
      "静态审查仍发现异步初始化取消、运行期异常退出码、服务终止结果传播及部分响应结构验证不完整等问题，均按 P2 记录。",
      "上述 P2 静态发现不代表已经动态复现对应故障，也不应被解释为 Windows 桌面故障注入测试已经执行。"
    ],
    "not_run": [
      "本评审未独立执行 Node 全量测试、node --check、C# 编译或 Windows 分发包构建。",
      "桌面故障注入未运行：WebView2 环境初始化永不完成、延迟完成、控件初始化失败、首次导航失败、HTTP 403 页面、Node 提前退出、端口冲突、初始化期间主动关闭。",
      "WebView2 浏览器主进程崩溃、渲染进程崩溃、恢复次数耗尽及缺失 Runtime 的 Edge 回退未进行自动化动态验证。",
      "前端 DOM、模拟时钟、操作令牌、弹窗归属、响应体超时和无效业务快照的专项测试未运行。",
      "API Agent 已执行有副作用工具后遭遇 503 的跨层重试回归测试未运行。",
      "500000 字符历史边界、超限失败后的工具副作用记录及协议完整性专项测试未运行。",
      "根目录联接、父目录联接、悬空链接及虚构凭据统一泄露扫描未运行。",
      "真实收费模型 API 端到端测试未运行；此项不要求未经用户授权执行。",
      "九种外部 CLI 的真实版本矩阵未运行。",
      "npm run typecheck 未运行。",
      "400 模型目录、长时状态轮询、多个 Workbench 实例及供应商配置变更并发基准未运行。",
      "Windows 10、多显示器 DPI、不同 GPU 环境和不同 WebView2 Runtime 版本兼容性测试未运行。"
    ],
    "insufficient_evidence": [
      "本轮附件及两个组成部分的 SHA-256 均已独立验证，但评审环境不能直接访问提交方 Windows Git 工作树，无法独立执行 git log、git status 或验证声明的 Git 对象与 diff 的生成关系。",
      "本轮采用实际附件字节校验、关键宿主实现定向静态复核、相关 API/UI 修改定位及提交方测试说明进行评审，没有对全部 643192 字节变更逐行执行完整安全审计。",
      "测试日志的哈希一致性证明收到的原始日志与声明一致，不等同于独立重跑测试。本轮没有完整逐项解析日志中的所有测试输出。",
      "Windows 正常启动、PrintWindow 截图、host.log 和外部 fetch 403 属于提交方报告的真机结果，本轮未独立取得截图、原始宿主日志或 Windows 执行环境进行复现。",
      "异步启动状态机的故障恢复能力主要由代码路径支持，尚未通过完整故障注入矩阵证明。批准发布不代表这些异常路径已经动态验收。",
      "F-023、F-024、F-026 等部分修复的接受同时依赖提交方说明，未对其所有调用入口和边界组合完成独立证明。",
      "未独立验证所有写操作的跨请求幂等性；客户端超时后仍应将结果视为未知，并由用户刷新确认。",
      "未独立验证 bootstrap 的严格一次性消费语义，不将启动凭证和进程归属检查视为同用户恶意进程的安全隔离机制。",
      "未独立验证 WebView2 SDK 二进制来源、数字签名、最终 ZIP 内容及分发包供应链。",
      "没有真实供应商协议兼容性、长期运行稳定性或全部 CLI 版本矩阵的完整动态证据。",
      "本轮采用与当前 0.21.1 修复范围相匹配的发布判断：已经确认的 P1 缺陷必须关闭；尚未观察到实际故障、且具有合理失败处理路径的剩余异常场景按 P2 测试风险管理，不因缺少全面测试而无限扩大阻断范围。"
    ]
  },
  "architecture_assessment": {
    "contract_consistency": "concern",
    "lifecycle_correctness": "pass",
    "compatibility": "concern",
    "regression_risk": "medium"
  },
  "final_rationale": "APPROVE：第三轮候选 fb60a18068cc1b5959d228d7f4e319c40ec60bd3 已通过附件完整性校验，第二轮 F-016、F-017、F-018 三个 P1 的具体根因均得到实质性修复，桌面启动、页面就绪、服务退出、前端操作归属及 API 副作用重放等关键契约已达到当前 Rooms 0.21.1 修复版本的合理发布门槛；本轮未确认新的 P0/P1 阻断缺陷，允许结束独立评审循环并进入人工发布决策，剩余 F-030 至 F-045 作为非阻断技术债和测试覆盖事项管理，优先补充 Windows 桌面生命周期故障注入、服务终止确认及前端/API 回归测试，不建议为了追求理论上的零风险继续扩大本版本施工范围，但本批准不等同于全面兼容性认证、完整安全审计或授权自动合并发布。"
}