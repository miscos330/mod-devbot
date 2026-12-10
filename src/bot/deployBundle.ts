import { BotConfig } from './types';

export const DEFAULT_BOT_CONFIG: BotConfig = {
  botName: '天命史官',
  botSelfQq: process.env.BOT_SELF_QQ?.trim() || '',
  onebotWsUrl: 'ws://127.0.0.1:3001',
  triggerPrefixes: ['#bug', '/bug', '/反馈', '/查', '/faq'],
  groupCooldownSec: 3,
  userMaxPerMin: 4,
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen',
  geminiMaxPerMinPerGroup: Number(process.env.GEMINI_MAX_PER_MIN_PER_GROUP || 6),
  maxIndexedFiles: Number(process.env.MAX_INDEXED_FILES || 500),
  gitSyncIntervalMin: Number(process.env.GIT_SYNC_INTERVAL_MIN || 30),
  bugsOutputDir: 'data/bugs',
  useAiSynthesis: true,
  blockPromptInjection: true,
};

export interface DeploymentArtifact {
  filename: string;
  language: string;
  description: string;
  content: string;
}

export function buildReadOnlyClaudeCommand(modRepoDir: string, sampleQuery: string): string {
  const safeQuery = sampleQuery.replace(/"/g, '\\"');
  return [
    `claude -p "${safeQuery}" \``,
    `  --cwd "${modRepoDir}" \``,
    `  --allowedTools "Read,Grep,Glob" \``,
    `  --disallowedTools "Bash,Write,Edit,MultiEdit,WebFetch" \``,
    `  --max-turns 4 \``,
    `  --output-format text`,
  ].join('\n');
}

export function generateDeploymentArtifacts(config: BotConfig): DeploymentArtifact[] {
  const envTemplate = `# 多游戏多模组 QQ 群机器人本地环境变量（Windows）
# --- 1. LuckyLillia（原 LLOneBot）OneBot v11 正向 WebSocket ---
ONEBOT_WS_URL="${config.onebotWsUrl}"
ONEBOT_ACCESS_TOKEN="YOUR_ONEBOT_TOKEN"
BOT_SELF_QQ="${config.botSelfQq}"

# --- 2. Gemini（可选：留空时自动退化为纯本地检索，不影响问答与收 BUG） ---
GEMINI_API_KEY=""
GEMINI_MODEL="${config.geminiModel}"
GEMINI_MAX_PER_MIN_PER_GROUP="${config.geminiMaxPerMinPerGroup}"

# --- 3. 索引与 Git 同步限制 ---
MAX_INDEXED_FILES="${config.maxIndexedFiles}"
GIT_SYNC_INTERVAL_MIN="${config.gitSyncIntervalMin}"

# --- 4. 本地服务监听地址（默认仅监听本机回环，禁止公网直连） ---
HOST="127.0.0.1"
PORT="3000"`;

  const luckyLilliaGuide = `{
  "protocol": "LuckyLillia (LLOneBot) OneBot v11",
  "steps": [
    "1. 在 Windows 安装并启动带 LuckyLillia 插件的 NTQQ（使用机器人专用小号登录）",
    "2. 打开 QQ 设置 -> LuckyLillia -> OneBot 11 配置",
    "3. 启用「正向 WebSocket 服务 (WS Server)」：监听地址 127.0.0.1，端口 3001",
    "4. 设置 Access Token，并与本项目 .env 中的 ONEBOT_ACCESS_TOKEN 保持一致",
    "5. 确认开启「群文件事件 / get_group_file_url / get_file」权限，以便自动拉取 error.log",
    "6. 保存后无需 Docker，直接在本项目目录执行 npm run dev 即可连接"
  ],
  "recommended_onebot11_ws": {
    "enableWs": true,
    "wsHost": "127.0.0.1",
    "wsPort": 3001,
    "heartInterval": 30000,
    "messagePostFormat": "string"
  }
}`;

  const startPs1 = `# Windows PowerShell 一键检查与启动脚本（无 bash 依赖）
$ErrorActionPreference = "Stop"

Write-Host "1. 检查 Node.js 与 Git 版本..." -ForegroundColor Cyan
node -v
git --version

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  Write-Host "已生成 .env，请先填入 ONEBOT_WS_URL 与 ONEBOT_ACCESS_TOKEN 后重新运行。" -ForegroundColor Yellow
  exit 0
}

Write-Host "2. 启动多游戏模组机器人工作台（默认监听 127.0.0.1:3000）..." -ForegroundColor Green
npm run dev`;

  const claudePs1 = buildReadOnlyClaudeCommand(
    'data\\repos\\oebyz-phoenix',
    '请仅在当前只读模组目录中检索 byz_phoenix_events.1 的触发条件并用中文简明解释，严禁混用 EU4 语法。'
  );

  return [
    {
      filename: 'luckylillia-onebot-config.json',
      language: 'json',
      description: 'LuckyLillia（原 LLOneBot）Windows 正向 WebSocket 配置要点（无需 Docker）',
      content: luckyLilliaGuide,
    },
    {
      filename: '.env.local.example',
      language: 'dotenv',
      description: 'Windows 本机运行环境变量模板（兼容 ONEBOT_* 与旧 NAPCAT_* 变量）',
      content: envTemplate,
    },
    {
      filename: 'start-local.ps1',
      language: 'powershell',
      description: 'Windows PowerShell 启动脚本（默认仅监听 127.0.0.1:3000）',
      content: startPs1,
    },
    {
      filename: 'claude-readonly-sample.ps1',
      language: 'powershell',
      description: '本机 Claude CLI 严格只读调用示例（禁用 Bash/Write/Edit，仅读 data\\repos 副本）',
      content: claudePs1,
    },
  ];
}
