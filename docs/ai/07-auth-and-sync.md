# 认证、会话与同步

## 统一认证会话

`electron/main.mjs` 使用持久 Electron partition `persist:theia`。用户在统一认证窗口登录后，`SessionClient` 将学校域 Cookie 镜像到请求 session，让 HTTP 抓取与内置浏览器复用同一会话。

认证状态不能只看 URL：通过已认证页面检查。登录页、CAS 页面和教务本地登录页都必须判为未认证。一次 CAS 登录可同时建立教务系统和北化在线THEOL的共享会话，但两个校园域仍需分别打开已认证页面确认；一个域成功不代表另一个域也已连接。启动时可用保存的统一认证凭据自动填充；Cookie 不得序列化到 store。

CAS 跳转期间 iframe 文档可能正在卸载或替换。凭据填充应跳过无法安全查询的文档，并在页面脚本执行失败后释放本轮探测状态，让有限次后续探测继续运行。

教务查询页的脚本可能含有“请重新登录”等通用错误提示。判断会话过期时，应从 HTML 正文排除脚本、样式、模板、注释和标签属性，同时识别实际密码框、认证入口、过期提示页、纯脚本过期弹窗和接口返回的会话错误。

用户登录后分别验证两个来源，重试只检查尚未成功且未限流的来源。紧接着的前台同步可在 10 秒内复用同一适配器刚验证的 THEOL 个人首页解析结果一次，避免重复访问。仅原始验证结果对象可触发复用，状态和日志不包含页面内容。后续同步仍需重新读取，限流冷却继续生效。

## 来源职责

- JWGLXT：课表、成绩、考试、选课、学业、通知、课程信息。
- 北化在线THEOL：课程、作业、在线测试、通知；过期作业要过滤。
- TYGL：体测；仅用户导入/刷新时抓取。
- IMAP：校园邮件。

## 同步实现

- `core/source-client.mjs`：`SessionClient`，封装 page/form/cookie mirror，抛出 `AuthRequiredError`。
- `core/adapters/jwglxt.mjs`、`theol.mjs`：来源访问与解析调度。
- `core/sync-service.mjs`：并发协调、去重、旧数据保护、进度推送、自动同步定时器。
- `electron/main.mjs`：对必须 Chromium 渲染的页面提供队列化 page/form loader。

## 同步顺序与并发边界

- 教务首页和课表索引建立必要上下文后，课表、考试、成绩、学业进度等高优先领域可按适配器策略并发读取；依赖前序结果的领域仍按依赖顺序执行。
- 已选课程旧查询仅在 HTTP 404 时切换至选课系统的只读已选列表，同一轮后续学期沿用备用入口。若备用列表全部为空、响应无效或学期不符，未确认的学期保留原有记录。真实认证失败、无权限及限流时停止继续查询。
- 北化在线THEOL首页与教务主同步并行启动，但所有 THEOL 操作都经过同一独占队列，避免 THEOL 页面请求互相重叠。
- 主同步完成、持久化并发布快照后，`SyncService` 才静默调度北化在线THEOL逐课程 `Course task` 扫描。该扫描不占用主同步的可见进度，并在 THEOL 独占队列与 `syncAssignments()` 的逐课程循环中严格串行；新一轮主同步会取消尚未开始或仍在执行的旧扫描结果。

## 逐领域结果合同

同步必须把业务内容和对应 `sync.domains` provenance 放进同一次 store 提交。每轮在开始时为尚未执行的来源领域记录 `not-attempted`，随后按来源记录 attempted/succeeded/status、completeness、capturedAt、sourceSucceededAt、emptyConfirmed、retainedPrevious 和安全错误码。

这些字段彼此不可互相推导：有记录不代表完整或新鲜；最近失败不代表旧内容消失；最近一次尝试的 `emptyConfirmed` 也不等于当前保留内容的 `contentEmptyConfirmed`。失败保留旧内容时保留上一次成功水位，并把最新失败如实留在 `lastAttempt`。

多来源及派生领域不得在中间提交中被乐观标为 complete。派生领域以全部必要子域中最弱的 completeness 和最老的有效水位为准；缺少必要 provenance 时保持 unknown。

## 调试

看 `%APPDATA%/THEIA/auth-diagnostics.ndjson` 和设置中的活动日志。日志应足以判断来源、阶段、HTTP 状态、耗时、认证状态；补日志时只能加安全元数据。
