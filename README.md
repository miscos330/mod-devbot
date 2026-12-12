# Mod DevBot：多游戏模组 QQ 群值守机器人

给模组作者用的 QQ 群机器人和本地控制台。它只读地索引你的模组源码和 GitHub Wiki，在玩家群里回答「这个事件/选项/国策是什么、会发生什么」，把玩家报的 BUG 和上传的 `error.log` 整理成按模组分开的工单（可同步到 GitHub Issues），并负责群管、入群欢迎和定期公告。

支持的游戏：

| 游戏 | 索引内容 |
|---|---|
| 欧陆风云5（EU5） | `localization` 本地化 yml、`in_game` / `main_menu` 下的事件与 common 脚本 |
| 钢铁雄心4（HOI4） | `localisation` yml、事件、`national_focus` 国策、`interface/*.gfx` 图标反查 |
| 全面战争：三国（TW3K） | Lua 脚本、db 导出的 `.tsv`、`.loc.tsv` 本地化；二进制 `.pack` 跳过并计数 |

## 功能

- **按群隔离**：`config/groups.json` 把每个 QQ 群绑定到一个或多个模组，并设为 `internal`（内测群）或 `public`（玩家群）。未绑定的群一律不回复。
- **群内指令**：`/查 <关键词>`、`/wiki <关键词>`、`/帮助`、`/faq`、`#bug <描述>`，或直接 @ 机器人。只在本群绑定的模组里检索。
- **玩家看得懂的回答**（`public` 群）：先找 Wiki 里最相关的小节；问到事件、选项或修正时直接读脚本讲清楚条件和效果；都没有才列游戏内中文名称。不出现脚本 ID、文件路径和代码。`internal` 群保持开发者格式（脚本片段、文件:行）。
- **公开群保护**：单次输出脚本原文不超过 20 行，自动去掉本机绝对路径；拦截常见的提示词注入。
- **日志清洗**：群里上传 `error.log` / `script_log.txt`，按 Paradox 或 Total War 的格式提取报错，去重后写入 `data/bugs/<模组>/open/BUG-xxx.md`，编号按模组独立递增。
- **模组来源**：本地目录（只读）或 GitHub 仓库。Git 源用 `--depth 1 --filter=blob:none` 加 sparse-checkout，只下载 include 规则命中的文本文件，贴图不落盘；定时 `git pull --ff-only`，失败只记日志。
- **Gemini 可选**：配置 `GEMINI_API_KEY` 后用于整理回答和识别报错截图，每群每分钟有调用上限；不配置时完全走本地检索。
- **群管**：刷屏、外链白名单、引流、广告等自动规则，管理员指令和举报/申诉，全部写审计记录。见下文「群管」。
- **社区运营**：入群欢迎、按日程轮换的群内公告、管理员在群里编辑的定时公告、GitHub Release 和 Steam 创意工坊更新播报（可 @全体成员）、按加群问题答案自动审核、BUG 工单同步到 GitHub Issues。见下文「社区运营」。
- **控制台**：`http://127.0.0.1:3000`，可编辑模组注册表、群绑定和群管设置，查看每个模组的索引统计、最近一次 Git 同步结果和群管审计，并有不连 QQ 的对话沙盒。

## `/查` 怎么回答玩家

以玩家问「打开约柜会发生什么」为例，机器人会找到选项所在的事件块，按脚本解释：

```
「打开约柜」是事件「帝国设置」里的一个选项。
条件：仅限拜占庭；需要有「发现约柜」；有在位君主；每局只能选一次
效果：
• 提示：你真的要打开吗？
• 50% 概率：当前君主死亡
• 50% 概率：君主获得「获得圣杯」（永久）：圣杯赐予持有者远超凡人的寿数。
```

- 读得懂的写法：限定国家、需要/禁止的修正、在位君主、「每局一次」变量、`random_list` 概率、`if/else`、君主/继承人作用域、角色死亡、增减国家或角色修正（期限和游戏内说明）、触发后续事件、常见数值效果、`custom_tooltip`。脚本变量形式的数值显示为「小幅/中幅/大幅 增加/减少」。
- 读不懂的条件会显示「另有 N 项条件（游戏内悬停可见）」，不会瞎编。
- 只问事件名时给出事件描述和每个选项的效果概要；问修正名时给出名称和游戏内说明。
- 问句里的「会发生什么」「是什么」「怎么」等先去掉再搜；问「模组有什么特色」这类概览问题回答 Wiki 首页简介。本地化优先用提问语言（中文问题读 `simp_chinese`）。

## 群管

每个群在 `config/moderation.json` 里单独设置（控制台「群管」页可改），模式三选一：

| 模式 | 行为 |
|---|---|
| `off` | 不做群管 |
| `observe` | 只记录、只通知管理员「执行模式下会怎么处理」，不撤回不禁言。新群建议先跑几天 |
| `enforce` | 按规则撤回、禁言、移出（机器人需是群管理员） |

自动规则（群主、管理员和 `moderatorQqs` 不受影响）：

| 规则 | 处理 |
|---|---|
| 刷屏（默认 10 秒 6 条，或 60 秒内同一句 3 次） | 撤回 + 禁言 10 分钟，当天再犯时长翻倍 |
| 白名单外的链接 | 撤回 |
| 引流、留联系方式 | 撤回 + 禁言 1 天 |
| 黄赌诈广告 | 撤回 + 禁言 1 天；入群 3 天内的新号直接移出并拒绝再次加群 |
| 入群 24 小时内发链接或分享卡片 | 撤回 |
| 自定义词表 | 撤回并通知管理员，不自动禁言 |

管理员指令（引用消息使用时会作用于被引用的那条）：`/禁言 3d 原因`、`/解禁`、`/撤回`、`/警告`、`/踢`（需 `/确认 编号` 二次确认）、`/记录`、`/全员禁言 开|关`。所有人可用：`/举报 原因`（须引用消息，每人 10 分钟最多 2 次）、`/申诉 内容`。

- 举报、申诉和处罚通知发到 `adminGroupId` 指定的管理群；没配置时在本群 @ 管理员。玩家群里只出一句简短公示，不复述违规内容。
- 审计记录每条只存 60 字摘要，保留 90 天；操作失败（比如权限不够）也会记录原因。
- 默认外链白名单：GitHub、Steam、P社、Paradox Wiki、Total War、B站。网盘之类按需在控制台添加。
- 政治类词表没有预置：按你所在群的群规自己维护 `customWords`。

## 社区运营

在 `config/community.json` 里按群开启：

```json
{
  "groups": [
    {
      "groupId": "123456789",
      "announce": { "enabled": true, "everyDays": 3, "time": "20:00", "startDate": "2026-12-10" },
      "welcome": true,
      "releaseBroadcast": true,
      "rulesText": "",
      "installText": "",
      "updateAtAll": true,
      "steamItems": ["1234567890"],
      "schedules": [
        { "id": 1, "when": { "type": "weekly", "weekday": 0 }, "time": "20:00", "atAll": false, "text": "群规提醒……", "enabled": true }
      ],
      "joinVerify": { "enabled": true, "keywords": ["模组名", "游戏名"] }
    }
  ],
  "issues": { "enabled": true, "modIds": ["your-mod-id"] }
}
```

- **Wiki**：Git 源的模组如果在 GitHub 上开了 Wiki，会自动浅克隆到 `data/wikis/<modId>`，每小时更新。`/wiki 关键词` 搜小节并回摘录和链接，`/wiki` 只回目录。
- **`/帮助`**：使用说明（查资料、查攻略、报 BUG、举报/申诉），同一群一分钟内只回一次。
- **入群欢迎**：@ 新人并介绍 `/帮助` 和 Wiki 入口，1 分钟内多人入群合并成一条。
- **轮换公告**：从 `startDate` 起每 `everyDays` 天的 `time`（北京时间）发一篇，依次是使用说明、怎么报 BUG、Wiki 推荐阅读（跳过首页、更新日志和版本页）、群规（`rulesText` 非空时）、安装说明（`installText` 非空时）。错过发送时间 2 小时后不补发。
- **定时公告**：`schedules` 里每条按每周某天（`weekday` 0 = 周日）或每 N 天（`"type": "every", "days": 3`）在 `time` 发 `text`，`atAll` 为 true 时 @全体成员。一般不用手写，用下面的 `/公告` 指令编辑。
- **新版本播报**：每 30 分钟查一次 GitHub Release，新版本在绑定该模组的群里发版本号、几条要点和链接。同一次查到多个版本合成一条。首次运行只记下现有版本，不补发历史。
- **创意工坊更新播报**：`steamItems` 里的 Steam 创意工坊物品每 30 分钟用公开接口 `ISteamRemoteStorage/GetPublishedFileDetails` 查一次（不需要 API Key），更新时间变了就发物品名、更新时间和这次的更新说明：从更新说明页取 `<p id="time_updated">` 对应的那一条，中英双语时只取 `<hr>` 前的中文部分，超过 700 字截断并附完整链接；页面读不到时只发链接。同一次查到的多个物品合成一条；首次运行只记下当前时间，不播报。
- **B站新视频播报**：群配置里的 `bili`（`{ "uid": "UP 主 mid", "keywords": ["标题关键词"], "atAll": false }`）每 30 分钟查一次该 UP 主最新 10 个投稿（`x/series/recArchivesByKeywords`，不需要登录或签名）。标题含任一关键词（不分大小写；不填则全部）且比上次记下的更新，就发标题、简介前 120 字和视频链接，一次最多 3 个。B 站对服务器请求时常回 412，每次查询最多试 3 次、间隔 10 秒，都失败就等下一轮。首次运行只记下现有投稿，不播报。
- **@全体成员**：只用在新版本和创意工坊更新播报（`updateAtAll` 为 true 时）以及管理员手动 `/公告 发 全体`。发之前用 `get_group_at_all_remain` 查当天剩余次数，用完或没有权限就改发普通消息。机器人需要是群管理员。
- **入群审核**：`joinVerify.enabled` 为 true 时处理加群申请（OneBot `request.group`，`sub_type` 为 `add`）。QQ 把「问题：…答案：…」放在申请附言里，只看答案部分：含任一 `keywords`（不分大小写）就自动通过；曾被机器人踢出的人自动拒绝；其他申请以 `J编号` 发到群管配置的管理群，由管理员回 `/通过 J编号` 或 `/拒绝 J编号 理由`。没配管理群时不发通知，申请留在 QQ 里给管理员处理。需要群主在 QQ 里把加群方式设为「需要回答问题并由管理员审核」，并关掉「加群自动审批」；LuckyLillia 没有修改这一项的接口。

### 管理员指令

群主、管理员、群管配置里的 `moderatorQqs`，以及群管配置的管理群（`adminGroupId`）里的所有成员可用；其他人发这些指令会被忽略，不回复。修改会写回 `config/community.json`。

| 指令 | 作用 |
|---|---|
| `/公告 列表` | 本群的轮播、定时公告、更新播报和入群审核设置 |
| `/公告 发 [全体] 内容` | 立即发；带「全体」会 @全体成员（额度用完时改发普通消息并提示）。内容可以多行 |
| `/公告 正式 内容` | 发 QQ 正式群公告（`_send_group_notice`） |
| `/公告 定时 周日 20:00 [全体] 内容` | 新增定时公告；日期也可写 `每天`、`每3天`、`星期三` |
| `/公告 停 编号` · `/公告 开 编号` · `/公告 删 编号` | 停用、启用、删除定时公告 |
| `/公告 轮播 开` · `/公告 轮播 关` | 开关轮换公告 |
| `/公告 轮播 每天 20:00 全体` | 改轮换公告的频率（`每天`、`每3天`）和时间；带 `全体` 会 @全体成员，`不@` 取消 |
| `/入群 查看` · `/入群 开` · `/入群 关` | 查看或开关入群审核 |
| `/入群 关键词 词1 词2 …` | 替换答案关键词（空格、逗号、顿号或 `/` 分隔，最多 20 个） |
| `/通过 J编号` · `/拒绝 J编号 [理由]` | 处理转人工的加群申请；拒绝理由会发给申请人 |

在管理群里用 `/公告` 和 `/入群` 时，要在指令名后面先写目标群的群号或群名片段，例如 `/公告 交流群 发 全体 今晚更新`；在普通群里只能管本群。
- **BUG 同步到 Issues**：在 `.env` 里设 `GITHUB_ISSUES_TOKEN`（fine-grained token，只授权相关仓库的 Issues 读写），新工单会自动开 Issue。正文不含反馈者的 QQ 号和昵称，日志里的本机路径会被隐去。

## 架构

```
QQ 群 ⇄ LuckyLillia（OneBot v11 正向 WebSocket，127.0.0.1:3001）⇄ 本服务（Node / Express，127.0.0.1:3000）
                                                                    ├─ 只读索引：本地目录 / data/repos/<id>（sparse 克隆）
                                                                    ├─ BUG 工单：data/bugs/<modId>/{open,known,fixed}/
                                                                    └─ 可选：Gemini API
```

QQ 侧使用 [LuckyLilliaBot](https://github.com/LuckyLilliaDev/LuckyLilliaBot)（原 LLOneBot）。请用专用小号，第三方协议端有封号风险。

## 快速开始（Windows）

```powershell
npm install --legacy-peer-deps
Copy-Item .env.example .env          # 填 ONEBOT_ACCESS_TOKEN、BOT_SELF_QQ，可选 GEMINI_API_KEY
Copy-Item config\mods.example.json config\mods.json
Copy-Item config\groups.example.json config\groups.json
npm test
npm run dev
```

详细步骤（LuckyLillia 配置、私有仓库凭据、排查）见 [README_LOCAL.md](README_LOCAL.md)。

`config/mods.json`、`config/groups.json`、`config/moderation.json`、`config/community.json`、`.env` 和 `data/` 都是本机数据，已在 `.gitignore` 中排除。

## 开发

- `npm test`：Node 内置测试运行器，覆盖协议配置、三种游戏的索引器、日志清洗、公开群脱敏、工单编号与限流、Git 参数校验，以及群管规则与指令、Wiki 搜索、公告日程、管理员公告指令与定时公告、@全体额度回退、创意工坊更新播报、入群审核、版本播报、Issue 正文脱敏和事件脚本解读。
- `npx tsc --noEmit`：类型检查。

最初的工作台原型在 Google AI Studio 中生成，之后在本地做了修复和性能优化。

## 许可证

[MIT](LICENSE)
