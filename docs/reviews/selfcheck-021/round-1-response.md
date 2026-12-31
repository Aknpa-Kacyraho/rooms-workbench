JSON
{
  "schema_version": "1.0",
  "review_run_id": "ARL-eb25d3c6-b2a8-486a-a978-7f0a9008470d",
  "candidate_sha": "8a33e854a62215a6094a5905d6741a5d907765da",
  "decision": "CHANGES_REQUESTED",
  "findings": [
    {
      "id": "F-001",
      "severity": "P1",
      "file": "web/app.js",
      "location": "guardUi(), api(), act()",
      "description": "界面守护机制将解除界面阻塞与结束业务操作混为一谈。guardUi 在 150 秒后无条件清除 busy，但 startFlow 和 confirmFlow 的请求允许持续 600 秒，checkProject 更没有请求超时。原操作仍然执行时，用户可以发起第二次操作；原操作随后进入 finally 又会清除第二次操作的 busy，造成连续的并发状态失控。旧请求返回的快照还可能覆盖较新的界面状态，或者关闭用户后来打开的弹窗。这是本次无响应防护直接引入的正确性回归。",
      "evidence": [
        "候选 diff 中 api() 对 startFlow/confirmFlow 设置 timeoutMs=600000，对 checkProject 设置 timeoutMs=0。",
        "guardUi() 在 Date.now() - busyAt > 150000 时直接执行 busy=false 和 busyAt=0，没有检查请求是否仍在执行。",
        "act() 在请求返回后无条件调用 $('#modal').close()，并在 finally 中无条件清除 busy 和 busyAt。",
        "guardUi 通过 setInterval 每 1200ms 执行，因此超过 150 秒的合法长任务能够稳定触发上述状态转换。"
      ],
      "required_change": "移除 guardUi 对业务 busy 的无条件复位。引入带唯一 operationId、开始时间、操作类型及状态的 pendingOperation，只有持有当前 operationId 的请求才能更新操作状态、关闭关联弹窗或释放锁。将导航、关闭弹窗等纯界面操作与业务写操作锁分离。长任务允许界面继续交互，但必须保持相关写操作的互斥约束。补充模拟时钟与延迟响应测试，覆盖 A 操作超过 150 秒、B 操作尝试启动、A 延迟返回以及 B 操作状态不被旧请求清除的完整序列。",
      "category": "correctness",
      "confidence": "high",
      "blocking": true
    },
    {
      "id": "F-002",
      "severity": "P1",
      "file": "web/app.js",
      "location": "api() AbortController 超时处理",
      "description": "客户端请求超时被错误描述为业务操作已经取消。AbortController 只能保证客户端停止等待对应 fetch，不能单独保证服务端停止执行已接收的写操作。当前超时提示直接鼓励重试，可能造成重复启动流程、重复执行 Agent、重复收费或状态覆盖。",
      "evidence": [
        "api() 通过 setTimeout(() => ctrl.abort(), timeoutMs) 实现客户端超时。",
        "AbortError 被转换为“请求超时，已取消本次操作，请重试”。",
        "客户端请求体为 JSON.stringify({ op, room, ...fields })，该新增实现没有统一生成业务幂等键。",
        "现有测试说明未提供客户端断开连接后服务端业务取消、提交状态确认或重复请求去重的端到端证据。"
      ],
      "required_change": "立即将超时提示修改为“等待响应超时，操作可能仍在执行，请先刷新确认状态”。对 startFlow、confirmFlow 等具有执行或收费副作用的操作建立服务端 operationId 与幂等机制。客户端超时后进入 unknown/pending 状态并查询执行结果，不直接开放重复提交。仅在服务端确认取消完成后显示已取消。若已有服务端去重机制，应补充覆盖本次超时路径的回归测试并明确其适用范围。",
      "category": "correctness",
      "confidence": "high",
      "blocking": true
    },
    {
      "id": "F-003",
      "severity": "P1",
      "file": "src/api-agent.ts",
      "location": "insidePath(), writeFileTool(), editFileTool()",
      "description": "文件工具的路径检查采用部分失败开放策略。真实路径解析过程中，除特定自定义越界错误之外的异常均被吞掉，随后仍返回原始目标路径。尤其是指向项目外尚不存在目标的悬空符号链接，可能因 existsSync 返回 false 而未被识别，后续写入则跟随该链接创建项目外文件。API Agent 的 native 权限意味着这不是操作系统沙箱逃逸，但仍违反文件工具自身声明的项目目录限制。",
      "evidence": [
        "insidePath() 使用 existsSync(probe) 和 realpathSync(probe) 检查真实路径。",
        "catch 分支仅在错误消息以“路径超出”开头时重新抛出异常，其他异常被忽略。",
        "writeFileTool() 在路径检查后直接调用 mkdirSync(dirname(file), { recursive: true }) 和 writeFileSync(file, args.content, 'utf8')。",
        "existsSync 和 statSync 默认跟随符号链接，不能可靠识别悬空链接。",
        "检查与实际文件打开之间没有消除路径替换竞态。"
      ],
      "required_change": "使用 lstatSync 逐级检查从可信项目根目录到目标路径的组件，明确识别符号链接、junction 和悬空链接。对无法验证的路径采用失败关闭策略，不得吞掉 realpath 或权限异常后继续写入。对于新建文件，验证最近的真实存在父目录及剩余路径组件；对于现有文件，验证最终真实路径。补充 Windows junction、悬空符号链接、目录外目标和路径替换测试。明确说明该限制属于文件工具的路径约束，不等同于 native Agent 的系统级安全沙箱。",
      "category": "security",
      "confidence": "high",
      "blocking": true
    },
    {
      "id": "F-004",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "runCommandTool()",
      "description": "子命令环境变量清理采用有限的名称黑名单，不能形成可靠的凭据隔离边界。当前实现能够阻止已知 ROOMS_* 和部分供应商 API Key 的直接继承，但仍可能继承 GitHub、Azure、AWS、代理认证以及其他自定义服务的凭据。同时，native shell 本身可以读取当前用户有权访问的本地凭据文件，因此不能将环境变量剥离描述为完整的密钥保护。",
      "evidence": [
        "runCommandTool() 通过 { ...process.env } 复制父进程完整环境。",
        "删除规则为 /^ROOMS_/i 和限定供应商名称的 API_KEY 正则表达式。",
        "该规则不覆盖 GH_TOKEN、GITHUB_TOKEN、AWS_SECRET_ACCESS_KEY、AZURE_OPENAI_API_KEY 等常见变量。",
        "用户提供的权限契约明确 API Agent 使用 native 权限，run_command 可以执行任意 shell 命令。"
      ],
      "required_change": "优先构造最小必要环境变量集合，保留 PATH、SystemRoot、TEMP、TMP、HOME、USERPROFILE 等运行必需变量，并通过显式配置允许项目所需的额外变量。若兼容性要求继续继承完整环境，则至少扩大敏感变量过滤范围并提供可配置剥离策略。界面和文档应明确区分防止意外凭据继承与真正的凭据隔离。测试使用虚构凭据验证大小写、不同供应商名称及自定义 token 不会意外传递。",
      "category": "security",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-005",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "runCommandTool(), killTree()",
      "description": "命令超时处理没有确认进程树确实终止，就向上层报告已终止。Windows taskkill 可能失败、超时或者只完成部分清理；POSIX 进程组终止也不能覆盖主动脱离进程组的后代。Windows 分支还使用同步进程调用，使 Agent 自身事件循环在清理期间额外阻塞。",
      "evidence": [
        "Windows killTree() 使用 spawnSync(taskkill.exe, ['/pid', String(child.pid), '/t', '/f'], { timeout: 5000, stdio: 'ignore' })。",
        "代码没有检查 spawnSync 返回的 status、error 或 signal。",
        "POSIX 分支调用 process.kill(-child.pid, 'SIGKILL')，异常被吞掉。",
        "超时回调执行 killTree() 后立即调用 finish('超时', '，已超时终止...')，没有等待 child close 或验证后代进程状态。"
      ],
      "required_change": "改为异步、可观测的终止流程，区分 timeout_requested、terminated 和 termination_failed。检查 taskkill 执行结果，等待有限时间的 close 事件，失败时返回明确的清理异常。Windows 桌面长期方案可评估 Job Object 管理受控子进程树，不要求为此引入 npm 运行时依赖。补充多级子进程、父进程提前退出和终止失败的测试。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-006",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "postJson()",
      "description": "模型请求自动重试没有区分确定未执行的失败与结果未知的失败。网络超时可能发生在供应商已经接受请求、执行推理甚至产生费用之后，自动重新 POST 可能造成额外费用。429 和 5xx 使用固定短退避，也没有体现供应商返回的 Retry-After。响应头已收到但响应体读取中断的情况则位于现有 fetch 异常处理范围之外，错误分类不一致。",
      "evidence": [
        "postJson() 最多循环三次。",
        "fetch 抛出异常时，首次失败会 sleep(1200) 后重新提交 POST。",
        "429 或 status>=500 时使用 sleep(1200 * (attempt + 1)) 重试。",
        "const text = await response.text() 位于 fetch 的 try/catch 之外。",
        "当前请求构造没有供应商级幂等标识或重试预算记录。"
      ],
      "required_change": "将请求发送、响应体读取和 JSON 解析纳入统一错误分类。429 优先遵循 Retry-After，并使用带随机抖动的有上限指数退避。对于结果未知的超时，明确记录可能重复计费的风险，允许配置是否自动重试；供应商支持幂等键时复用同一请求标识。设置单轮总耗时预算和重试次数上限，避免每次尝试独立消耗完整超时时间。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-007",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "apiFailure(), 工具不支持降级判定",
      "description": "工具能力降级的错误匹配范围过宽，可能把工具参数格式错误、历史消息不合法或工具调用关联错误误判为模型不支持工具。降级为纯文本后，Agent 可能输出看似完整的工作结论，却没有执行任务所需的文件修改或验证。",
      "evidence": [
        "apiFailure() 对 HTTP 400/422 同时匹配 /(tool|function)/i 和包含 unknown、invalid、unrecognized 等词的正则表达式。",
        "invalid tool arguments、invalid tool call 等错误文本可以满足当前降级条件。",
        "用户提供的协议契约明确工具不支持时会降级为纯文本。"
      ],
      "required_change": "优先使用供应商结构化错误代码和参数字段判断能力不支持；对非结构化错误仅匹配明确的 unsupported tools/function calling 表述。工具 schema 错误、消息顺序错误、工具调用 ID 错误必须保留为协议错误。降级结果应显式携带 toolsUnavailable 状态，禁止将需要实际工具执行的任务仅凭文本回复标记为已完成。",
      "category": "compatibility",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-008",
      "severity": "P2",
      "file": "src/desktop.ts",
      "location": "ownsWebviewConnection()",
      "description": "基于 TCP 连接归属、WebView2 进程命令行和祖先进程链的校验，可以作为阻止普通本机 HTTP 客户端领取 cookie 的纵深防御，但不应被定义为同一 Windows 用户下的强安全边界。其兼容性还依赖 WebView2 进程拓扑、连接持有者和进程查询时序，当前证据不足以证明所有合法窗口及渲染进程重建场景均可通过。",
      "evidence": [
        "本次新增机制使用 netstat 查询连接所属进程，并通过 PowerShell 验证进程名称、profile 参数和宿主祖先进程。",
        "提交说明仅提供普通外部 fetch 返回 403 的真机验证。",
        "未进行 WebView2 渲染进程崩溃重建、快速双击启动、多窗口并发或 Windows 10 环境验证。",
        "HttpOnly cookie 与 Origin 检查能够约束常规浏览器请求，但 Origin 本身不是原生本机进程的身份凭证。"
      ],
      "required_change": "保留现有 cookie、Origin 和进程归属校验作为纵深防御，同时增加由宿主生成并通过受控启动通道传递的一次性 bootstrap 凭证，成功交换会话后立即失效。明确同用户恶意进程不属于当前强隔离保证范围。对命令行参数进行精确解析和规范化路径比较，避免依赖模糊字符串包含关系。测试进程查询失败、连接消失、渲染进程重建及并发合法连接。不要在每次快照请求中重复执行昂贵的进程归属检查。",
      "category": "security",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-009",
      "severity": "P2",
      "file": "scripts/Rooms.cs",
      "location": "WebView2 宿主启动、退出、CleanupOldProfiles()",
      "description": "桌面生命周期的正常路径已有一定验证，但异常路径证据不足。连续四次正常启动关闭不能覆盖 Node 在初始化期间提前退出、宿主被强制终止、端口冲突、WebView2 初始化失败及进程仍持有 profile 文件句柄等场景。仅根据 PID 存活判断 profile 是否仍在使用，也不能完整处理 PID 复用和启动竞争。",
      "evidence": [
        "用户报告连续四次正常启动关闭成功，无残留 Node，profile 已清理。",
        "缺失 WebView2 Runtime 的 Edge 回退路径未进行真实环境验证。",
        "WebView2 非预期崩溃自动 reload 未进行故障注入。",
        "快速双击启动和 CleanupOldProfiles 竞态仅进行了代码推断。"
      ],
      "required_change": "明确宿主状态机 Starting、Ready、Stopping、Stopped、Failed，并使退出与清理操作幂等。为 Node readiness、优雅关闭和 WebView2 初始化设置独立期限；Node 提前退出时展示可诊断错误，而不是无限等待。profile 所有权建议结合实例随机标识、PID、进程启动时间或独占锁文件判断。故障注入验证端口占用、Node 提前退出、宿主强杀、WebView2 崩溃和双实例启动。",
      "category": "test_gap",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-010",
      "severity": "P2",
      "file": "web/app.js",
      "location": "api() 响应解析",
      "description": "成功 HTTP 状态下的 JSON 解析失败被转换为空对象并作为成功结果返回，可能导致调用方渲染无效快照、关闭弹窗或错误显示操作成功。该行为掩盖了服务端协议错误，并降低故障诊断能力。",
      "evidence": [
        "新增代码使用 const result = await res.json().catch(() => ({}))。",
        "随后仅检查 !res.ok，HTTP 2xx 时直接 return result。",
        "act() 在 api() 返回后关闭模态框并处理返回状态。"
      ],
      "required_change": "对非成功 HTTP 响应允许容错读取错误正文；对成功响应必须要求合法 JSON，并按操作类型验证最低必要字段。状态快照解析失败时保留最后一次有效快照，显示协议错误，不关闭当前操作弹窗。补充 HTTP 200 空正文、HTML 正文、截断 JSON 和缺少必要字段的测试。",
      "category": "correctness",
      "confidence": "high",
      "blocking": false
    },
    {
      "id": "F-011",
      "severity": "P2",
      "file": "src/api-agent.ts",
      "location": "API 会话历史与协议适配",
      "description": "API 会话持久化与两种协议的工具循环需要补充状态机级别的测试。历史大小限制不能仅以字符数量为正确性标准，还必须保证工具调用与工具结果的关联完整性。当前评审不将历史截断存在具体实现缺陷作为已确认事实，但其属于真实供应商接入前的重要兼容性风险。",
      "evidence": [
        "用户提供的会话契约为 500k 历史截断、协议变更丢弃旧历史、briefOnly 不写历史。",
        "OpenAI 兼容协议和 Anthropic Messages 协议均要求工具调用与对应结果保持合法关联。",
        "DeepSeek reasoning_content 需要在相关工具循环中正确回传。",
        "现有验证仅使用本地 mock，未提供真实供应商对截断后历史及多轮工具消息的接受证据。"
      ],
      "required_change": "将完整用户轮次或工具调用事务作为历史裁剪单位，不允许保留孤立工具结果或缺失结果的工具调用。补充多工具并行调用、截断边界、协议切换、供应商或模型切换、briefOnly 历史不变性及 reasoning_content 回传测试。会话文件采用原子写入，并验证同一会话并发执行时不会发生历史丢失或覆盖。",
      "category": "test_gap",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-012",
      "severity": "P2",
      "file": "src/workbench.ts",
      "location": "运行时注册表、API provider 配置、snapshot",
      "description": "动态运行时、供应商配置、模型目录和高频业务快照之间存在职责耦合风险。模块级可变注册表不利于多 Workbench 实例隔离；若每次快照重复加载配置和检测 CLI，随着适配器数量与模型目录增长，会放大轮询开销。该项属于架构优化建议，尚无实测性能退化证据。",
      "evidence": [
        "评审任务明确指出 configureAgents/configureApis 使用全局运行时注册状态。",
        "界面快照轮询周期约为 1.8 秒。",
        "模型目录可能包含约 400 个模型。",
        "当前证据没有提供 snapshot 序列化耗时、磁盘读取次数、CLI 检测次数、响应体大小及前端渲染耗时的基准数据。"
      ],
      "required_change": "将运行时注册表逐步改为 Workbench 实例持有的 RuntimeRegistry，CLI 适配器保持无状态。供应商和自定义 Agent 清单使用版本号或 mtime 驱动的缓存失效策略。CLI 检测结果使用独立 TTL 缓存。模型目录从高频业务快照拆分为低频能力目录，或者使用 catalogRevision 实现条件更新。先建立空闲轮询和 400 模型压力基准，再进行拆分，不建议在 0.21 修复阶段全面重写 cli.ts。",
      "category": "architecture",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-013",
      "severity": "P2",
      "file": "src/workbench.ts",
      "location": "apiSaveProvider, apiDeleteProvider",
      "description": "供应商占用检查需要覆盖运行中任务与配置变更的完整生命周期，而不仅是静态成员、设计和团队模板引用。删除、协议切换、模型目录替换及密钥更新期间，应保证正在执行的 Agent 使用一致的配置版本。当前证据不足以确认这些并发语义已经得到覆盖。",
      "evidence": [
        "用户报告占用检查覆盖活跃成员、designs 和 team_templates。",
        "API Agent 通过子进程执行，配置与任务生命周期可能不同步。",
        "现有测试说明未单独提供 provider 更新或删除与运行中 API Agent 并发的验证结果。"
      ],
      "required_change": "在任务启动时捕获不可变的 provider 配置快照及 revision。定义删除和更新对运行中任务、排队任务、历史成员及持久化模板的行为。删除必须拒绝仍有有效引用或执行租约的 provider；更新应保证已启动任务不会在工具循环中混用不同协议、地址或密钥。补充运行中删除、协议切换、模型移除和失败保存不破坏原配置的测试。",
      "category": "correctness",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-014",
      "severity": "P3",
      "file": "src/cli.ts",
      "location": "自定义 Agent manifest 与适配器契约",
      "description": "九种内置 CLI 与自定义清单扩展使适配器的参数传递、环境变量合并、输出解析及权限声明成为长期维护重点。当前没有足够真实 CLI 版本矩阵证据支持将所有预留适配器描述为生产级兼容。",
      "evidence": [
        "本次版本新增六种内置 CLI 适配器及 data/agents/*.json 自定义清单。",
        "现有自动化验证主要依赖 mock execute。",
        "受限权限、Git 隔离和最终审查官与 API/外部 Agent 的真实组合尚未进行端到端验证。"
      ],
      "required_change": "为每个适配器建立统一契约测试，覆盖参数边界、Windows .cmd/.bat 启动、Unicode 输出、退出码、取消、会话恢复、权限模式和环境变量覆盖顺序。ROOMS_* 等保留变量应由框架最终注入，不允许普通 manifest 静默覆盖。将 CLI 兼容状态区分为已实测、实验性和自定义，避免把检测到可执行文件等同于完整能力可用。",
      "category": "architecture",
      "confidence": "medium",
      "blocking": false
    },
    {
      "id": "F-015",
      "severity": "P2",
      "file": "src/api.ts",
      "location": "API provider 凭据存储与诊断边界",
      "description": "明文 API Key 存储是当前明确接受的产品边界，而不是本轮新发现的隐藏缺陷。不过，随着 API 直接接入成为正式功能，应建立贯穿配置、进程启动、错误报告和日志的凭据生命周期契约。仅快照脱敏不能证明其他输出通道均不会泄露密钥。",
      "evidence": [
        "用户明确说明 data/api-providers.json 保存明文密钥，页面快照只返回尾号或已保存状态。",
        "api-agent.ts 的 httpError() 对供应商错误正文执行 redact，并对短密钥采用额外处理。",
        "runCommandTool() 会主动剔除部分敏感环境变量。",
        "未提供独立的密钥泄露扫描日志或完整测试日志附件。"
      ],
      "required_change": "确保配置文件具有当前用户限定的访问权限，并排除 Git 提交、诊断导出和桌面分发包。建立统一敏感值脱敏函数，覆盖错误正文、URL 查询参数、子进程 stderr、异常栈及日志。Windows 后续可利用 DPAPI CurrentUser 实现静态凭据加密，无需引入 npm 运行时依赖。补充短密钥、长密钥、特殊字符、供应商回显错误及多 provider 凭据的泄露扫描测试。",
      "category": "security",
      "confidence": "medium",
      "blocking": false
    }
  ],
  "test_assessment": {
    "passed": [
      "独立评审已成功读取实际上传的 rooms-review-021-source.diff，并识别其为带 BOM 的 UTF-16LE、CRLF 编码 unified diff。",
      "已对上传 diff 中的关键新增实现进行静态检查，确认 F-001、F-002、F-003、F-004、F-005、F-006、F-007 和 F-010 所依据的代码行为。",
      "提交方报告 Node 26 全量自动化测试 127/127 通过，0 fail；此结果属于提交方报告，未由本评审独立重跑。",
      "提交方报告 API 与桌面专项测试 7/7 通过。",
      "提交方报告前端 JavaScript 语法检查及 Windows 桌面 ZIP 构建通过。",
      "提交方报告 WebView2 正常启动关闭四次、Node 进程与 profile 清理正常、外部直接 GET 返回 403。"
    ],
    "failed": [
      "静态正确性检查未通过：guardUi 的 150 秒复位与最长 600 秒业务请求存在直接冲突。",
      "静态操作语义检查未通过：客户端 AbortController 超时被错误等同于服务端业务取消。",
      "静态路径安全检查未通过：insidePath 对部分真实路径解析异常采用失败开放策略。",
      "静态响应契约检查发现缺陷：HTTP 成功响应的 JSON 解析错误被转换为空对象。",
      "未观察到实际执行的自动化测试失败；以上为静态评审发现，不是伪造的测试运行结果。"
    ],
    "not_run": [
      "优先级 1：新增前端操作状态机测试，使用 Node 原生测试框架和模拟时钟覆盖 150 秒守护阈值、600 秒合法请求、旧响应返回、弹窗归属、请求超时与重复提交。建议命令：node --test test/ui-lifecycle.test.ts。",
      "优先级 2：扩展 API Agent 安全测试，覆盖悬空符号链接、Windows junction、目录外目标、凭据环境变量、命令超时和多级子进程清理。建议命令：node --test test/api.test.ts test/api-security.test.ts。",
      "优先级 3：扩展协议契约测试，覆盖 OpenAI/Anthropic 多工具循环、历史裁剪边界、DeepSeek reasoning_content、usage、Retry-After、响应体中断和错误降级分类。建议命令：node --test test/api.test.ts test/api-protocol.test.ts。",
      "优先级 4：Windows 桌面故障注入，覆盖端口占用、Node 提前退出、宿主强制退出、WebView2 渲染进程崩溃、双击并发启动和缺失 Runtime 回退。建议新增 scripts/test-desktop-lifecycle.ps1，并在 Windows 10/11 环境分别执行。",
      "优先级 5：运行时配置并发与性能基准，覆盖两个 Workbench 实例、provider 运行中更新删除、400 模型目录及连续快照轮询。建议命令：node --test test/agents.test.ts test/workbench.test.ts test/runtime-registry.test.ts。",
      "真实 OpenAI、DeepSeek、Anthropic 及 Gemini 兼容网关的低预算端到端验证未执行；需要用户明确授权真实凭据及费用后进行。",
      "npm run typecheck 未执行，提交方说明未安装 tsc。建议在开发或 CI 环境增加仅开发期使用的 TypeScript 类型检查，不改变零第三方运行时依赖约束。",
      "上述新增测试文件和脚本名称为建议施工目标，不代表候选仓库中已经存在这些文件。"
    ],
    "insufficient_evidence": [
      "实际可读取的上传附件只有 rooms-review-021-source.diff。未获得独立的 api.ts、api-agent.ts、Rooms.cs 完整文件或 rooms-review-021-test.log。",
      "实际上传文件原始字节 SHA256 为 b20274b2f683297874cc6a1cc9e2bd8bafc6327b349317c7540f726d88f83201，与声明的 DIFF_SHA256 不同。",
      "将上传 diff 从 UTF-16 转为 UTF-8 并移除 CR 字符后，所得 SHA256 为 3bd162968c03bb0744347b307a1c45daada356a930031f89d5eabe4c58452062，仍与声明值不同。该差异可能来自编码、换行或原始 diff 生成方式，不足以证明候选内容被篡改，但当前无法完成证据链闭合。",
      "未取得测试日志原始字节，无法核验 TEST_EVIDENCE_SHA256=fdb7ea68ad68fbe4b64cb7d5de0857d7c3e2a252b0268071902715e4b94547cc。",
      "本评审环境无法直接访问 D:\\Works\\Rcodex\\Rooms\\，因此无法独立确认 Git HEAD、工作树状态、完整上下文或候选构建产物。",
      "本次为基于上传 diff 的定向静态评审，不构成对全部 409KB 变更逐行完成审计的声明。",
      "对于未充分核验完整实现的桌面鉴权、历史持久化、供应商占用检查及注册表问题，已将结论限定为中等置信度的风险或测试缺口，没有将推测升级为已确认 P1 缺陷。",
      "建议下一轮直接使用 Git 原始输出生成评审 diff，明确哈希对应的字节序列，并同时提供测试日志及关键文件完整版本。"
    ]
  },
  "architecture_assessment": {
    "contract_consistency": "fail",
    "lifecycle_correctness": "fail",
    "compatibility": "concern",
    "regression_risk": "high"
  },
  "final_rationale": "Rooms 0.21 的独立 WebView2 宿主、零第三方运行时依赖及统一 Agent 接入方向无需推翻，也不建议在当前版本进行大规模架构重写，但本次自检新增的界面守护机制存在明确的业务并发回归，客户端超时取消语义不成立，文件工具路径检查存在失败开放缺陷，因此要求优先修复 F-001 至 F-003、补齐对应回归测试并重新建立候选与测试证据的哈希一致性后再提交独立评审；其余 P2/P3 项可按风险和实际性能数据分批实施。"
}