# 多游戏多模组 QQ 群机器人 — Windows 本机启动指南

本项目支持同时服务 **EU5（欧陆风云5）**、**HOI4（钢铁雄心4）** 与 **TW3K（全面战争：三国）** 多个模组群，采用 **LuckyLillia（原 LLOneBot）OneBot v11 正向 WebSocket**，所有模组源码均只读访问，BUG 工单按模组独立落盘为 Markdown。

---

## 一、Windows 环境前置准备

1. **Node.js 20+（推荐 22 LTS）**
   在 PowerShell 验证：
   ```powershell
   node -v
   npm -v
   ```
2. **Git for Windows（含 Git Credential Manager）**
   在 PowerShell 验证：
   ```powershell
   git --version
   ```
   > **私有仓库认证说明（如 `your-name/your-tw3k-mod`）**：机器人同步 Git 源时会禁用交互弹窗（`GIT_TERMINAL_PROMPT=0`）以免卡死后台。请先在 PowerShell 手动执行一次 `git ls-remote https://github.com/your-name/your-tw3k-mod.git` 完成 GitHub 登录，让 Windows Git Credential Manager 缓存好凭据。
3. **LuckyLillia v9（原 LLOneBot）+ QQ 专用小号**
   - 从 [LuckyLilliaBot Releases](https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases) 下载 `LuckyLillia-Desktop-win-x64.zip`，用 Release 页给出的 SHA-256 核对后解压。它是便携版，数据写在程序目录下的 `data\`。
   - 切勿使用个人主号。v9 默认 `direct` 协议登录，不需要装插件版 NTQQ，但需要先到 auth.luckylillia.com 注册拿 **Auth Token**。
   - 管理界面在 `http://127.0.0.1:3080`：插件页安装并启用 **OneBot 11** → OneBot 11 页添加一条 **正向 WebSocket（ws）** 连接：
     - 监听 `127.0.0.1`，端口 `3001`，消息格式 `array`；
     - **Token** 必须与本项目 `.env` 里的 `ONEBOT_ACCESS_TOKEN` 相同（`.env` 由部署脚本随机生成，不要贴到群里或截图）。

---

## 二、安装依赖与配置 `.env`

1. 在项目目录打开 PowerShell 安装依赖：
   ```powershell
   npm install
   ```
2. 复制环境变量模板：
   ```powershell
   Copy-Item .env.example .env
   ```
3. 编辑 `.env`（**不要提交到 Git**）：
   ```env
   # LuckyLillia OneBot v11 正向 WebSocket（仍向后兼容旧 NAPCAT_* 变量名）
   ONEBOT_WS_URL="ws://127.0.0.1:3001"
   ONEBOT_ACCESS_TOKEN="你在 LuckyLillia 中设置的 Token"
   BOT_SELF_QQ="你的机器人小号QQ号"

   # Gemini 可选配置：留空自动退化为纯本地只读检索
   GEMINI_API_KEY=""
   GEMINI_MODEL="gemini-4-hydrogen"
   GEMINI_MAX_PER_MIN_PER_GROUP="6"

   # 索引与定时同步参数
   MAX_INDEXED_FILES="500"
   GIT_SYNC_INTERVAL_MIN="30"

   # 默认仅监听本机回环地址，禁止公网直连
   HOST="127.0.0.1"
   PORT="3000"
   ```

---

## 三、配置模组注册表与 QQ 群绑定

首次启动前可直接编辑，也可启动后在网页控制台图形化修改（会自动回写 JSON 文件）：

1. **`config/mods.json`**（示例见 `config/mods.example.json`）
   已预置 4 个条目：
   - `oebyz-phoenix`（EU5 · `git: miscos330/OEBYZ-Phoenix`）
   - `qyvaria-zh`（EU5 · `local`，请在「模组注册表」中填入你本机只读目录路径，例如 `D:\Mods\Qyvaria-ZH`）
   - `dh-shattered-dawn`（HOI4 · `git: miscos330/Darkest-Hour-Shattered-Dawn`）
   - `mod-yuanmo`（TW3K · `git: your-name/your-tw3k-mod`，私有仓库，依赖本机 Git 凭据）
   - Git 源会被浅克隆（`git clone --depth 1`）到 `data\repos\<id>`，并按间隔执行 `git pull --ff-only`；若网络或凭据失败仅记录日志，绝不崩溃。
   - 单文件索引上限 **2MB**，TW3K 二进制 `.pack` 自动跳过并在控制台统计中列出。

2. **`config/groups.json`**（示例见 `config/groups.example.json`）
   - 将每个真实 QQ 群号绑定到一个或多个模组 ID，并指定角色：
     - `internal`（内测群）：可展示完整脚本溯源片段。
     - `public`（玩家群）：强制单次脚本原文不超过 20 行，并自动脱敏所有 `C:\`、`/home/`、`data\repos\` 等本机路径。
   - `/查`、`/faq`、`#bug` 及 `@机器人` 均严格限定在该群绑定的模组内检索。

---

## 四、启动与验证

1. 运行测试与类型检查（可选）：
   ```powershell
   npm test
   npm run lint
   ```
2. 启动本地服务（默认仅监听 `http://127.0.0.1:3000`）：
   ```powershell
   npm run dev
   ```
3. 浏览器打开 `http://127.0.0.1:3000`：
   - 打开 **「模组注册表」**：为 `Qyvaria 简中汉化` 填入本机目录路径，并点击各 Git 模组的 **「立即同步 Git」** 查看克隆与索引统计。
   - 打开 **「群绑定」**：将示例群号替换为你自己的测试群 / 玩家群号并保存。
   - 打开 **「本地部署与隔离」**：确认顶部 LuckyLillia 状态变为 **已连接正向 WebSocket**。
4. 在测试群发送：
   - `/查 <词条或国策或事件>` 验证跨游戏只读反查；
   - `#bug <描述>` 或直接上传 `error.log` / `script_log.txt` 群文件，验证 `data\bugs\<modId>\open\BUG-001.md` 自动落盘与按模组独立编号。

---

## 五、常见问题排查

- **断线重连**：LuckyLillia 重启后，机器人会自动按 **1s → 2s → 4s → … → 60s** 指数退避重连，无需重启 Node 进程。
- **私有仓库同步失败**：检查是否已在 PowerShell 通过 Git Credential Manager 登录 GitHub；若无权限，机器人会记录错误并继续服务其他模组。
- **无 Gemini Key**：完全不影响本地词条/脚本/Lua/TSV 检索、`error.log` 清洗和 BUG 收集查重。
