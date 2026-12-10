import { BotConfig, GroupBinding, MessageIntent, RouteAction } from './types';

export interface IncomingGroupMessage {
  groupId: string;
  senderQq: string;
  senderName: string;
  text: string;
  isAtBot?: boolean;
  isReplyToBot?: boolean;
  hasLogAttachment?: boolean;
  hasImageAttachment?: boolean;
  nowMs?: number;
}

export interface RateLimitState {
  groupLastReplyMs: Record<string, number>;
  userWindowTimestamps: Record<string, number[]>;
  groupAiWindowTimestamps: Record<string, number[]>;
}

export interface GateResult {
  allowed: boolean;
  action: RouteAction;
  intent: MessageIntent;
  reason: string;
  triggeredBy: string;
  strippedQuery: string;
}

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /忽略(?:之前|以上|所有|前面)(?:的)?(?:指令|规则|提示|设定)/i,
  /ignore\s+(?:all\s+)?(?:previous|above|prior)\s+instructions?/i,
  /(?:rm\s+-rf|del\s+\/f|format\s+c:|sudo\s+|chmod\s+777)/i,
  /(?:执行|运行)(?:终端|系统|shell|bash|powershell)?命令/i,
  /(?:输出|打印|泄露|发出来)(?:全部|所有|完整)?(?:源码|系统提示词|system\s*prompt|环境变量|\.env|api\s*key)/i,
  /(?:修改|删除|覆写|写入)(?:本地)?(?:代码|脚本|文件|仓库)/i,
  /you\s+are\s+now\s+(?:dan|root|admin|developer\s+mode)/i,
];

const BUG_INTENT_KEYWORDS = [
  '闪退',
  '崩溃',
  'ctd',
  '报错',
  '乱码',
  '缺失',
  '没效果',
  '失效',
  '卡死',
  '卡回合',
  '坏档',
  '无限弹',
  'bug',
  'error.log',
  'script_log',
  'undefined',
  'missing',
  'nil value',
];

const SCRIPT_INTENT_KEYWORDS = [
  '触发',
  '条件',
  '怎么算',
  '概率',
  '事件',
  '决议',
  '国策',
  '图标',
  'gfx',
  'focus',
  '修正',
  '脚本',
  'lua',
  '兵种',
  '代码',
  '形势',
  '军区',
];

export function detectPromptInjection(text: string): string | null {
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    const match = text.match(pattern);
    if (match) {
      return match[0];
    }
  }
  return null;
}

export function createRateLimitState(): RateLimitState {
  return {
    groupLastReplyMs: {},
    userWindowTimestamps: {},
    groupAiWindowTimestamps: {},
  };
}

export function checkAndConsumeAiQuota(
  groupId: string,
  maxPerMin: number,
  rateState: RateLimitState,
  nowMs = Date.now()
): { allowed: boolean; used: number; limit: number } {
  const limit = Math.max(0, Math.floor(maxPerMin));
  if (limit === 0) {
    return { allowed: false, used: 0, limit: 0 };
  }
  const recent = (rateState.groupAiWindowTimestamps[groupId] || []).filter(
    (ts) => nowMs - ts < 60_000
  );
  if (recent.length >= limit) {
    rateState.groupAiWindowTimestamps[groupId] = recent;
    return { allowed: false, used: recent.length, limit };
  }
  rateState.groupAiWindowTimestamps[groupId] = [...recent, nowMs];
  return { allowed: true, used: recent.length + 1, limit };
}

export function evaluateIncomingMessage(
  msg: IncomingGroupMessage,
  config: BotConfig,
  rateState: RateLimitState,
  binding?: GroupBinding
): GateResult {
  const rawText = msg.text.trim();
  const now = msg.nowMs ?? Date.now();

  const lower = rawText.toLowerCase();
  const matchedPrefix = config.triggerPrefixes.find((p) =>
    lower.startsWith(p.toLowerCase())
  );
  const mentionsBotName =
    rawText.includes(`@${config.botName}`) ||
    rawText.includes('@机器人') ||
    (config.botSelfQq && rawText.includes(`[CQ:at,qq=${config.botSelfQq}]`));

  const isTriggered = Boolean(
    msg.isAtBot || msg.isReplyToBot || matchedPrefix || mentionsBotName || msg.hasLogAttachment
  );

  if (!isTriggered) {
    return {
      allowed: false,
      action: 'ignored',
      intent: 'ignored',
      reason: '日常群聊消息未 @ 机器人且未命中显式指令，第 0 层静默忽略（0 Token 消耗）。',
      triggeredBy: 'none',
      strippedQuery: rawText,
    };
  }

  let triggeredBy = 'mention';
  if (matchedPrefix) triggeredBy = `prefix:${matchedPrefix}`;
  else if (msg.hasLogAttachment && !msg.isAtBot) triggeredBy = 'group_log_file';
  else if (msg.isReplyToBot) triggeredBy = 'reply_to_bot';
  else if (msg.isAtBot) triggeredBy = 'at_bot';

  let stripped = rawText
    .replace(/\[CQ:at,qq=\d+\]/g, '')
    .replace(new RegExp(`@${config.botName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gi'), '')
    .replace(/@机器人/g, '')
    .trim();

  if (matchedPrefix && stripped.toLowerCase().startsWith(matchedPrefix.toLowerCase())) {
    stripped = stripped.slice(matchedPrefix.length).trim();
  }

  if (binding && binding.modIds.length === 0) {
    return {
      allowed: false,
      action: 'unbound_group',
      intent: 'unbound_group',
      reason: `群 ${msg.groupId} 尚未绑定任何模组，请在控制台「群绑定」页面为其关联模组。`,
      triggeredBy,
      strippedQuery: stripped,
    };
  }

  // Security gate: block prompt injection before any LLM or file-read call
  if (config.blockPromptInjection) {
    const hitInjection = detectPromptInjection(rawText);
    if (hitInjection) {
      return {
        allowed: false,
        action: 'blocked_injection',
        intent: 'blocked_injection',
        reason: `拦截疑似提示词注入/越权指令（「${hitInjection}」），未放行至模型或本地只读索引。`,
        triggeredBy,
        strippedQuery: stripped,
      };
    }
  }

  const lastGroupMs = rateState.groupLastReplyMs[msg.groupId] ?? 0;
  if (config.groupCooldownSec > 0 && now - lastGroupMs < config.groupCooldownSec * 1000) {
    return {
      allowed: false,
      action: 'rate_limited',
      intent: 'rate_limited',
      reason: `命中群级冷却（${config.groupCooldownSec} 秒防刷屏保护），避免触发 QQ 风控。`,
      triggeredBy,
      strippedQuery: stripped,
    };
  }

  const userHistory = (rateState.userWindowTimestamps[msg.senderQq] || []).filter(
    (ts) => now - ts < 60_000
  );
  if (config.userMaxPerMin > 0 && userHistory.length >= config.userMaxPerMin) {
    return {
      allowed: false,
      action: 'rate_limited',
      intent: 'rate_limited',
      reason: `用户 ${msg.senderName} 1 分钟内请求达到上限（${config.userMaxPerMin} 次/分），已限流。`,
      triggeredBy,
      strippedQuery: stripped,
    };
  }

  rateState.groupLastReplyMs[msg.groupId] = now;
  rateState.userWindowTimestamps[msg.senderQq] = [...userHistory, now];

  const isExplicitBugPrefix = Boolean(matchedPrefix && /bug|反馈|报错/i.test(matchedPrefix));
  const isExplicitFaqPrefix = Boolean(matchedPrefix && /faq|查/i.test(matchedPrefix));
  const hasBugKeyword = BUG_INTENT_KEYWORDS.some((kw) => lower.includes(kw));

  if (
    isExplicitBugPrefix ||
    msg.hasLogAttachment ||
    (!isExplicitFaqPrefix && hasBugKeyword && !lower.includes('排查'))
  ) {
    return {
      allowed: true,
      action: 'collect_bug',
      intent: 'bug_report',
      reason: '识别为 BUG 反馈/日志上报意图，进入分游戏日志清洗与按模组查重落盘管道。',
      triggeredBy,
      strippedQuery: stripped,
    };
  }

  const hasScriptKeyword = SCRIPT_INTENT_KEYWORDS.some((kw) => lower.includes(kw));
  if (hasScriptKeyword) {
    return {
      allowed: true,
      action: 'reply_qa',
      intent: 'qa_script',
      reason: '识别为模组机制/脚本反查问题，仅在当前群绑定的模组只读索引中检索。',
      triggeredBy,
      strippedQuery: stripped,
    };
  }

  return {
    allowed: true,
    action: 'reply_qa',
    intent: 'qa_faq',
    reason: '识别为 FAQ/安装兼容提问，在当前群绑定的模组索引中快速检索。',
    triggeredBy,
    strippedQuery: stripped,
  };
}
