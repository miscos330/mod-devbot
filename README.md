# Mod DevBot：多游戏模组 QQ 群值守机器人

给模组作者用的 QQ 群机器人和本地控制台。它只读地索引你的模组源码，在玩家群里回答「这个事件/国策/词条在哪、是什么」，并把玩家报的 BUG 和上传的 `error.log` 整理成按模组分开的 Markdown 工单。

支持的游戏：

| 游戏 | 索引内容 |
|---|---|
| 欧陆风云5（EU5） | `localization` 本地化 yml、`in_game` / `main_menu` 下的事件与 common 脚本 |
| 钢铁雄心4（HOI4） | `localisation` yml、事件、`national_focus` 国策、`interface/*.gfx` 图标反查 |
| 全面战争：三国（TW3K） | Lua 脚本、db 导出的 `.tsv`、`.loc.tsv` 本地化；二进制 `.pack` 跳过并计数 |

## 功能

- **按群隔离**：`config/groups.json` 把每个 QQ 群绑定到一个或多个模组，并设为 `internal`（内测群）或 `public`（玩家群）。未绑定的群一律不回复。
- **群内指令**：`/查 <关键词>`、`/faq`、`#bug <描述>`，或直接 @ 机器人。只在本群绑定的模组里检索。
- **公开群保护**：单次输出脚本原文不超过 20 行，自动去掉本机绝对路径；拦截常见的提示词注入。
- **日志清洗**：群里上传 `error.log` / `script_log.txt`，按 Paradox 或 Total War 的格式提取报错，去重后写入 `data/bugs/<模组>/open/BUG-xxx.md`，编号按模组独立递增。
- **模组来源**：本地目录（只读）或 GitHub 仓库。Git 源用 `--depth 1 --filter=blob:none` 加 sparse-checkout，只下载 include 规则命中的文本文件，贴图不落盘；定时 `git pull --ff-only`，失败只记日志。
- **Gemini 可选**：配置 `GEMINI_API_KEY` 后用于整理回答和识别报错截图，每群每分钟有调用上限；不配置时完全走本地检索。
- **控制台**：`http://127.0.0.1:3000`，可编辑模组注册表、群绑定，查看每个模组的索引统计和最近一次 Git 同步结果，并有不连 QQ 的对话沙盒。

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

`config/mods.json`、`config/groups.json`、`.env` 和 `data/` 都是本机数据，已在 `.gitignore` 中排除。

## 开发

- `npm test`：Node 内置测试运行器，覆盖协议配置、三种游戏的索引器、日志清洗、公开群脱敏、工单编号与限流、Git 参数校验。
- `npx tsc --noEmit`：类型检查。

最初的工作台原型在 Google AI Studio 中生成，之后在本地做了修复和性能优化。

## 许可证

[MIT](LICENSE)
