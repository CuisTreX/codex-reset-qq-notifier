# Codex Reset QQ Notifier

把 **Codex 重置卡到账、额度在原定刷新前恢复、Tibo 的重置动态** 推送到 QQ 大号私聊。

项目以本机 Codex 账户读数为主要依据，以第三方 Tibo 时间线为辅助，不靠截屏、OCR 或猜测推文，也不会兑换任何重置卡。

> 非 OpenAI、Codex 或 Tibo 官方项目。`codex-reset.com` 是第三方追踪站；QQ 发送依赖本机登录的 OneBot 实现。

## 功能

- **重置卡到账**：只读调用 Codex CLI 的 `account/rateLimits/read`，比较 `rateLimitResetCredits` 的唯一 ID 与可用数量；新 ID 或数量增加即提醒。
- **额度提前恢复**：按账户指纹和窗口时长（5 小时、每周等）保存基线；原定 `resetsAt` 未到、已用比例明显下降时提醒，正常到点刷新默认静默。
- **Tibo 动态**：可选读取 `codex-reset.com/api/timeline`，区分预告/暗示、官宣和已观测到重置；文案明确标注“公告不等于已到账”。
- **QQ 私聊**：读取本机 SnowLuma OneBot HTTP 配置，由小号向大号发送纯文本；不复制 token、不把它写进日志。
- **可靠投递**：状态与发件箱原子落盘；发送失败指数退避重试；首次运行只建基线，重启后不重放旧事件或已送达提醒。
- **守护与健康**：提供单实例守护、心跳、看门狗和 Windows 计划任务注册脚本；Codex 连续读取失败可发 QQ 健康告警。

## 工作方式

```text
Codex CLI app-server ──只读──► 账户快照 ─┐
                                         ├─► 事件判定与去重 ─► 持久化发件箱 ─► OneBot 私聊 ─► QQ 大号
codex-reset.com（可选）──► Tibo 动态 ───┘
```

提醒分三类，文案不会混淆：

| 提醒 | 依据 | 说明 |
|---|---|---|
| 检测到重置卡到账 | 本机账户新增可用重置卡 | 账户事实；收到卡不等于额度已经恢复。 |
| 检测到额度在原定刷新前恢复 | 同一账户旧窗口未到期、已用量骤降 | 观测推断；可能对应自动/广域重置。 |
| Tibo 预告/官宣/观测动态 | 第三方时间线 | 只说明公告状态，账户是否到账仍看本机读数。 |

## 环境要求

- Node.js **22.19 或更新版本**（开发和实测使用 Node 24）。
- 已登录 ChatGPT 的 Codex CLI。Windows 会自动寻找已安装的 Codex App 自带 CLI，也可手动填写 `codex.executable`。
- 本机可用的 SnowLuma OneBot HTTP 端点及两个互为好友的 QQ 账号：小号负责发送，大号接收提醒。
- 访问 `codex-reset.com` 所需的网络；本机需要 HTTP 代理时填 `tibo.proxy`。

## 快速开始

```powershell
npm install
Copy-Item config/config.example.json config/config.json
# 编辑 config/config.json：填写 senderUin、recipientUin、SnowLuma 配置目录、代理等
npm test
```

先建立静默基线，不发送 QQ：

```powershell
npm run once -- --no-qq
```

第一次成功读取会保存当前重置卡库存、额度窗口和 Tibo 历史位置，**不补发旧提醒**。

发送一条明确标注的 QQ 通道测试，并从大号侧好友历史读回：

```powershell
npm run test-qq
```

可选的真实 QQ 端到端验收：使用隔离台账和合成重置卡，经正式格式化与发件箱发送一条带“验收模拟”标记的消息，不碰正式状态。

```powershell
npm run selftest-e2e
```

前台启动：

```powershell
npm start
```

Windows 注册每分钟一次的看门狗任务（登录时也触发），由它幂等拉起守护：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1 `
  -NodePath 'D:\Programs\nodejs\node.exe'
Start-ScheduledTask -TaskName 'DSH-CodexResetNotifierWatchdog'
```

## 配置

完整模板见 `config/config.example.json`，实际配置 `config/config.json` 已加入 `.gitignore`。

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `displayTimeZone` | `Asia/Shanghai` | QQ 消息里的时间显示时区。 |
| `codex.enabled` | `true` | 是否读取本机 Codex 账户。 |
| `codex.executable` | 自动发现 | `codex.exe` / `codex` 的路径；留空时查 PATH、环境变量 `CODEX_EXECUTABLE` 和 Windows Codex 安装包。 |
| `codex.pollIntervalSeconds` | `45` | 账户读数轮询间隔。 |
| `codex.autoReset.minBeforeUsedPercent` | `10` | 旧已用比例至少达到该值，才判断为有效下降。 |
| `codex.autoReset.minDropPoints` | `10` | 已用比例至少下降多少个百分点。 |
| `codex.autoReset.maxAfterUsedPercent` | `35` | 变化后的已用比例上限。 |
| `codex.autoReset.earlyToleranceSeconds` | `120` | 距旧 `resetsAt` 不足该秒数时按正常到点刷新处理。 |
| `codex.autoReset.resetTimeJitterSeconds` | `120` | 容忍后端重置时间的小幅抖动；新时间回拨超过该值不算提前重置。 |
| `tibo.enabled` | `true` | 是否读取 Tibo 公开时间线。 |
| `tibo.url` | `https://codex-reset.com/api/timeline` | 也可配置兼容字段结构的其他时间线。 |
| `tibo.proxy` | 空 | HTTP(S) 代理，如 `http://127.0.0.1:7897`。 |
| `tibo.pollIntervalSeconds` | `60` | 最低 60 秒，遵守公开接口的轮询建议。 |
| `tibo.includeHints` | `true` | 是否也提醒预告、暗示及未确认动态；设为 `false` 只保留官宣/观测动态。 |
| `tibo.includeTypes` | `["reset","credits"]` | 关注的 Tracker 事件类型。 |
| `qq.enabled` | `true` | 是否启用 QQ 发送及健康告警。 |
| `qq.snowlumaConfigDir` | `D:/Programs/SnowLuma/config` | 含 `onebot_<账号>.json` 的目录，token 从这里运行时读取。 |
| `qq.senderUin` / `qq.recipientUin` | 必填 | 发件小号 / 收件大号的 QQ 号，必须不同。 |
| `qq.retryBaseSeconds` / `retryMaxSeconds` | `15` / `300` | 发送失败指数退避的起止间隔。 |
| `health.codexFailureAlertAfter` | `3` | 连续读取失败多少次后发 QQ 健康告警。 |
| `health.notifyOnFailure` | `true` | 是否启用读取失败告警。 |
| `storage.dataDir` / `logDir` | `data` / `logs` | 相对项目根目录，保存台账、心跳、锁和日志。 |

关于自动恢复阈值：它只用于判断“原定刷新前的显著下降”。已用比例本来就低、下降幅度小，或离线跨过原定刷新时间时，程序会保守处理，避免把正常 5 小时/每周回满误报成 Tibo 福利。

## 日常运维

```powershell
npm run status
Get-ScheduledTask -TaskName 'DSH-CodexResetNotifierWatchdog'
Get-Content .\logs\notifier.log -Tail 30
```

`data/heartbeat.json` 每几秒更新，包含 PID、Codex/Tibo 最近成功时间、连续失败次数、待发数量和已发送数量。`data/state.json` 保存账户基线、Tibo 已见事件、发件箱和回执台账，不保存原始 Codex 账户标识，只存其 SHA-256 指纹。

守护运行时，`npm run once` 会因无法取得单实例锁而退出，避免两个进程同时写台账；用 `npm run status` 查看状态。需要手工单次调试时，先注销任务并停止守护。

停止并移除 Windows 看门狗（可加 `-StopDaemon` 同时停止守护）：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall-windows.ps1 -StopDaemon
```

安装脚本在覆盖旧任务前会把原任务 XML 备份到 `data/task-backup/`；首次安装会留下 `.absent` 标记。默认任务名是 `DSH-CodexResetNotifierWatchdog`，可用 `-TaskName` 修改。

## 判定细节与边界

- **重置卡**：`credits[]` 是后端的可用卡明细，可能只给 `availableCount`，也可能截断列表。因此同时比较数量与 ID；先只有数量、后补明细时不会把旧卡全部当新卡。卡在两次轮询之间到达又被用掉，可能只留下数量变化甚至观察不到。
- **自动重置**：Codex 官方说明重置可能改变窗口起算时间，但并非每次都以相同形状出现。程序既识别“提前回满且窗口后移”，也识别“旧重置时间未变但已用量骤降”。这是观测推断，不冒充平台事件回执。
- **普通周期刷新**：首次观测到变化时已经过了旧 `resetsAt`，会更新基线而不提醒；离线跨窗后只剩一个新状态，无法可靠还原次数。
- **Tibo 时间线**：第三方接口可能延迟、漏条目或误分类；预告/暗示只表示可能在计划重置。程序将“Tibo 动态”和“本机到账/恢复”分开标注。
- **Codex 协议**：`app-server` 是 Codex 本机协议并标注 experimental。程序每次读取启动独立短命子进程，仅调用 `initialize`、`initialized` 和 `account/rateLimits/read`，不调用兑换/消费；升级 Codex 后建议看一次 `npm run status` 和日志。
- **离线与投递**：电脑睡眠或 QQ 小号离线时，提醒留在持久化发件箱，恢复后重试。OneBot 没有跨崩溃的严格幂等键，极少数“已发出但还没记回执”的窗口可能重发一条；正常轮询与重启由事件 ID 去重。
- **隐私**：配置与运行数据均已忽略；代码、日志和报告不写 token。状态只存账户哈希、卡片 ID/明细与回执。真实 QQ 提醒文案不展示内部账户标识或卡片原始 ID。

## 测试

```powershell
npm test
```

共 28 个自动测试，覆盖：

- 首次基线静默、原始账户标识不落盘、账号切换。
- 新卡、同数量换卡、仅数量可用、用卡、明细从无到有。
- 提前回满、原重置时间不变、普通到点刷新、下降不足、锚点回拨。
- Tibo 预告 → 官宣 → 已观测的阶段升级、关闭预告、类型过滤。
- 发件箱退避重试、送达持久化与重启去重、连续读取失败健康告警。
- SnowLuma 端点解析、发件身份核验、token 脱敏、大号历史读回。

真实环境验收会实际发 QQ 消息，因此独立为手动命令，不包含在 `npm test` 中。

## 项目结构

```text
config/config.example.json   配置模板（真实配置被忽略）
src/codex-client.mjs         自动发现 Codex、只读 JSON-RPC 子进程
src/codex-detect.mjs         归一化、重置卡与窗口异常判定
src/tibo-client.mjs          代理感知的时间线请求
src/tibo.mjs                 事件分类与阶段去重
src/format.mjs               QQ 文案
src/qq-onebot.mjs            SnowLuma 端点、私聊发送与历史读回
src/state.mjs                原子状态、锁、修剪
src/app.mjs                  扫描、发件箱、健康状态
src/daemon.mjs               单实例轮询守护
scripts/ensure-running.mjs   看门狗启动入口
scripts/install-windows.ps1  Windows 计划任务安装
scripts/run-once.mjs         单次运行（与守护互斥）
scripts/test-qq.mjs          真实 QQ 通道测试
scripts/selftest-e2e.mjs     隔离状态的模拟事件端到端验收
test/                        Node 内置测试
```

## 来源

- [OpenAI Help Center：How resets work in Codex](https://help.openai.com/en/articles/20001498-how-resets-work-in-codex)
- [openai/codex PR #30395：Include reset-credit details in rate limits](https://github.com/openai/codex/pull/30395)
- [openai/codex PR #5477：account/rateLimits/updated notifications](https://github.com/openai/codex/pull/5477)
- [Tibo Reset 开发者文档（第三方）](https://codex-reset.com/developers)

## License

[MIT](LICENSE) © 2026 CuisTreX
