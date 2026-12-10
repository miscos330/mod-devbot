// Group moderation rules: pure functions only (no I/O), so every rule is unit-testable.
// The runtime that talks to OneBot lives in moderationRuntime.ts.

export type ModerationMode = 'off' | 'observe' | 'enforce';

export interface GroupModerationConfig {
  groupId: string;
  mode: ModerationMode;
  /** Private admin group that receives reports and auto-action notices; '' = @ the admins in the same group. */
  adminGroupId: string;
  /** Extra QQ numbers allowed to use admin commands besides the group owner/admins. */
  moderatorQqs: string[];
  linkWhitelist: string[];
  /** Operator-maintained words for topic rules ③④: recall and notify only, never an automatic mute. */
  customWords: string[];
  floodMaxMessages: number;
  floodWindowSec: number;
  duplicateMax: number;
  duplicateWindowSec: number;
  /** Members younger than this may not post links or share cards (A6). */
  newMemberHours: number;
  /** Spam-ad senders who joined within this many days are kicked automatically (A4); 0 disables. */
  spamKickMemberDays: number;
}

export const DEFAULT_LINK_WHITELIST = [
  'github.com',
  'githubusercontent.com',
  'steamcommunity.com',
  'steampowered.com',
  'paradoxplaza.com',
  'paradoxinteractive.com',
  'paradoxwikis.com',
  'totalwar.com',
  'bilibili.com',
  'b23.tv',
];

export function defaultModerationConfig(groupId: string): GroupModerationConfig {
  return {
    groupId,
    mode: 'observe',
    adminGroupId: '',
    moderatorQqs: [],
    linkWhitelist: [...DEFAULT_LINK_WHITELIST],
    customWords: [],
    floodMaxMessages: 6,
    floodWindowSec: 10,
    duplicateMax: 3,
    duplicateWindowSec: 60,
    newMemberHours: 24,
    spamKickMemberDays: 3,
  };
}

const QQ_NUMBER = /^\d{5,12}$/;

function cleanList(value: unknown, max: number, itemMax: number): string[] {
  if (!Array.isArray(value)) return [];
  const out = new Set<string>();
  for (const v of value) {
    const s = String(v ?? '').trim();
    if (s && s.length <= itemMax) out.add(s);
    if (out.size >= max) break;
  }
  return [...out];
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Validates operator input at the API/file boundary; anything malformed falls back to the default. */
export function sanitizeModerationConfig(raw: any, groupId: string): GroupModerationConfig {
  const d = defaultModerationConfig(groupId);
  const mode: ModerationMode = ['off', 'observe', 'enforce'].includes(raw?.mode) ? raw.mode : d.mode;
  const adminGroupId = QQ_NUMBER.test(String(raw?.adminGroupId ?? '')) ? String(raw.adminGroupId) : '';
  return {
    groupId,
    mode,
    adminGroupId,
    moderatorQqs: cleanList(raw?.moderatorQqs, 50, 12).filter((q) => QQ_NUMBER.test(q)),
    linkWhitelist: cleanList(raw?.linkWhitelist ?? d.linkWhitelist, 200, 100).map((h) => h.toLowerCase()),
    customWords: cleanList(raw?.customWords, 500, 40),
    floodMaxMessages: clampInt(raw?.floodMaxMessages, 3, 50, d.floodMaxMessages),
    floodWindowSec: clampInt(raw?.floodWindowSec, 3, 120, d.floodWindowSec),
    duplicateMax: clampInt(raw?.duplicateMax, 2, 20, d.duplicateMax),
    duplicateWindowSec: clampInt(raw?.duplicateWindowSec, 10, 600, d.duplicateWindowSec),
    newMemberHours: clampInt(raw?.newMemberHours, 0, 24 * 30, d.newMemberHours),
    spamKickMemberDays: clampInt(raw?.spamKickMemberDays, 0, 365, d.spamKickMemberDays),
  };
}

// ---------------------------------------------------------------------------
// Message parsing

/** OneBot CQ escaping inside raw_message. */
export function unescapeCq(s: string): string {
  return s.replace(/&#44;/g, ',').replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&amp;/g, '&');
}

export interface ParsedMessage {
  /** Plain text with every CQ code removed. */
  text: string;
  cqTypes: string[];
  replyId?: string;
  atQqs: string[];
  /** URLs carried inside share cards (CQ:json / CQ:xml). */
  cardUrls: string[];
  hasCard: boolean;
}

export function parseRawMessage(raw: string): ParsedMessage {
  const cqTypes: string[] = [];
  const atQqs: string[] = [];
  const cardUrls: string[] = [];
  let replyId: string | undefined;
  const text = raw.replace(/\[CQ:([a-z_]+)((?:,[^\]]*)?)\]/gi, (_m, type: string, params: string) => {
    const t = type.toLowerCase();
    cqTypes.push(t);
    if (t === 'reply') replyId = /(?:^|,)id=([^,\]]+)/.exec(params)?.[1];
    if (t === 'at') {
      const qq = /(?:^|,)qq=([^,\]]+)/.exec(params)?.[1];
      if (qq) atQqs.push(qq);
    }
    if (t === 'json' || t === 'xml') {
      for (const u of unescapeCq(params).match(/https?:\\?\/\\?\/[^\s"'<>\\]+/gi) || []) {
        cardUrls.push(u.replace(/\\\//g, '/'));
      }
    }
    return ' ';
  });
  return {
    text: unescapeCq(text).replace(/\s+/g, ' ').trim(),
    cqTypes,
    replyId,
    atQqs,
    cardUrls,
    hasCard: cqTypes.includes('json') || cqTypes.includes('xml'),
  };
}

// Bare domains like "xx.top/abc" count as links too: spam usually drops the scheme.
const URL_RE =
  /\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:com|cn|net|org|top|xyz|cc|vip|io|me|info|shop|club|site|link|ly|gg|tv|co|app|icu|ink|live|pro|fun|wang|asia|biz|work|xin|ren|cloud|online|store|tech))(?::\d+)?(?:\/[^\s]*)?/gi;

export function extractHosts(text: string, cardUrls: string[] = []): string[] {
  const hosts = new Set<string>();
  for (const m of text.matchAll(URL_RE)) hosts.add(m[1].toLowerCase());
  for (const u of cardUrls) {
    try {
      hosts.add(new URL(u).hostname.toLowerCase());
    } catch {
      // A malformed card URL is still a card; hasCard covers it.
    }
  }
  return [...hosts];
}

export function isWhitelistedHost(host: string, whitelist: string[]): boolean {
  return whitelist.some((d) => host === d || host.endsWith(`.${d}`));
}

// ---------------------------------------------------------------------------
// Rules

export type RuleId = 'A1_flood' | 'A2_link' | 'A3_lure' | 'A4_spam' | 'A6_newbie' | 'A7_custom';

export const RULE_LABELS: Record<RuleId, { label: string; groupRule: string }> = {
  A1_flood: { label: '刷屏', groupRule: '⑥' },
  A2_link: { label: '未允许的外链', groupRule: '⑥' },
  A3_lure: { label: '引流 / 联系方式', groupRule: '②' },
  A4_spam: { label: '黄赌诈广告', groupRule: '①②' },
  A6_newbie: { label: '新成员发链接或卡片', groupRule: '②' },
  A7_custom: { label: '群规话题词', groupRule: '③④' },
};

export interface Violation {
  rule: RuleId;
  /** Which category matched; safe to show (never the matched content itself). */
  detail: string;
}

// Generic spam-ad vocabulary only. Topic rules (③④) are deliberately not
// encoded here: keyword matching on history/religion/military words would
// punish ordinary mod discussion, so those stay with the operator's own list.
const SPAM_PATTERNS: { re: RegExp; detail: string }[] = [
  { re: /博彩|赌场|网赌|百家乐|时时彩|六合彩|菠菜|下注返水|真人荷官/, detail: '赌博' },
  { re: /裸聊|约炮|援交|包养|色情直播|成人视频|黄网|福利姬|看片加/, detail: '色情' },
  { re: /刷单|兼职日结|日结兼职|躺赚|返利群|贷款秒批|秒下款|跑分|套现|代充|低价代充/, detail: '诈骗 / 违规交易' },
];

const LURE_PATTERNS: { re: RegExp; detail: string }[] = [
  { re: /(?:加|➕|\+)\s*(?:v|vx|wx|威信|微信|薇信|卫星|q|qq|扣扣|企鹅)\s*[:：]?\s*[a-z0-9_-]{5,}/i, detail: '私加联系方式' },
  { re: /(?:微信|vx|wx|v信|威信)\s*(?:号)?\s*[:：]\s*[a-z0-9_-]{5,}/i, detail: '私加联系方式' },
  { re: /(?:群号|加群|进群|q群)\s*[:：]?\s*\d{6,11}/i, detail: '拉人进其他群' },
  { re: /(?:私聊|私信|进群|扫码|加我)\s*(?:免费)?\s*领取/, detail: '领取类引流' },
];

export interface DetectContext {
  /** Hours since the sender joined; undefined when unknown (treated as an established member). */
  joinedHoursAgo?: number;
}

/** True when the rule outcome may depend on the sender's join time, so the caller should look it up first. */
export function needsJoinTime(parsed: ParsedMessage): boolean {
  return (
    parsed.hasCard ||
    extractHosts(parsed.text, parsed.cardUrls).length > 0 ||
    SPAM_PATTERNS.some((p) => p.re.test(parsed.text))
  );
}

export function detectContentViolation(
  parsed: ParsedMessage,
  cfg: GroupModerationConfig,
  ctx: DetectContext = {}
): Violation | null {
  const text = parsed.text;
  for (const p of SPAM_PATTERNS) if (p.re.test(text)) return { rule: 'A4_spam', detail: p.detail };
  for (const p of LURE_PATTERNS) if (p.re.test(text)) return { rule: 'A3_lure', detail: p.detail };

  const lower = text.toLowerCase();
  const word = cfg.customWords.find((w) => lower.includes(w.toLowerCase()));
  if (word) return { rule: 'A7_custom', detail: '命中自定义词表' };

  const hosts = extractHosts(text, parsed.cardUrls);
  const isNew = ctx.joinedHoursAgo !== undefined && ctx.joinedHoursAgo < cfg.newMemberHours;
  if (isNew && (hosts.length > 0 || parsed.hasCard)) {
    return { rule: 'A6_newbie', detail: parsed.hasCard ? '分享卡片' : '链接' };
  }
  const foreign = hosts.filter((h) => !isWhitelistedHost(h, cfg.linkWhitelist));
  if (foreign.length > 0) return { rule: 'A2_link', detail: foreign.slice(0, 3).join('、') };
  return null;
}

// ---------------------------------------------------------------------------
// Flood tracking (in memory: a restart forgiving a burst is acceptable)

export class FloodTracker {
  private recent = new Map<string, { at: number; norm: string }[]>();

  /** Records the message and reports whether it pushes the sender over a flood or duplicate limit. */
  hit(groupId: string, userQq: string, text: string, now: number, cfg: GroupModerationConfig): string | null {
    const key = `${groupId}:${userQq}`;
    const horizon = now - Math.max(cfg.floodWindowSec, cfg.duplicateWindowSec) * 1000;
    const list = (this.recent.get(key) || []).filter((e) => e.at >= horizon);
    const norm = text.replace(/\s+/g, '').toLowerCase();
    list.push({ at: now, norm });
    this.recent.set(key, list);

    const inFlood = list.filter((e) => e.at >= now - cfg.floodWindowSec * 1000).length;
    if (inFlood >= cfg.floodMaxMessages) return `${cfg.floodWindowSec} 秒内 ${inFlood} 条`;
    if (norm) {
      const dup = list.filter((e) => e.at >= now - cfg.duplicateWindowSec * 1000 && e.norm === norm).length;
      if (dup >= cfg.duplicateMax) return `重复发送同一内容 ${dup} 次`;
    }
    if (this.recent.size > 5000) this.compact(horizon);
    return null;
  }

  /** Forget a sender's burst once punished, so the next message does not re-trigger immediately. */
  reset(groupId: string, userQq: string): void {
    this.recent.delete(`${groupId}:${userQq}`);
  }

  private compact(horizon: number): void {
    for (const [k, v] of this.recent) if (!v.some((e) => e.at >= horizon)) this.recent.delete(k);
  }
}

// ---------------------------------------------------------------------------
// Penalties, strikes and audit

export const MAX_MUTE_SEC = 30 * 24 * 3600; // QQ's own upper bound
export const RETENTION_DAYS = 90;

export function floodMuteSeconds(priorFloodsIn24h: number): number {
  return Math.min(24 * 3600, 600 * 2 ** Math.max(0, priorFloodsIn24h));
}

/** "10m" / "2小时" / "3d" / "3天" -> seconds, clamped to QQ's 1 minute .. 30 days. */
export function parseDuration(s: string): number | null {
  const m = /^(\d{1,4})\s*(s|秒|m|min|分|分钟|h|时|小时|d|天)?$/i.exec(s.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] || 'm').toLowerCase();
  const mult = /^(s|秒)$/.test(unit) ? 1 : /^(m|min|分|分钟)$/.test(unit) ? 60 : /^(h|时|小时)$/.test(unit) ? 3600 : 86400;
  return Math.min(MAX_MUTE_SEC, Math.max(60, n * mult));
}

export function formatDuration(sec: number): string {
  if (sec % 86400 === 0) return `${sec / 86400} 天`;
  if (sec % 3600 === 0) return `${sec / 3600} 小时`;
  return `${Math.round(sec / 60)} 分钟`;
}

export type StrikeKind = 'warn' | 'mute' | 'kick' | 'auto';

export interface StrikeRecord {
  at: string;
  groupId: string;
  userQq: string;
  kind: StrikeKind;
  rule: string;
  durationSec?: number;
}

export type AuditAction =
  | 'recall'
  | 'mute'
  | 'unmute'
  | 'kick'
  | 'warn'
  | 'report'
  | 'appeal'
  | 'whole_ban'
  | 'observe';

export interface AuditEntry {
  id: string;
  at: string;
  groupId: string;
  userQq: string;
  action: AuditAction;
  rule: string;
  by: string; // 'bot' or the staff QQ
  mode: ModerationMode;
  excerpt: string;
  durationSec?: number;
  ok: boolean;
  error?: string;
}

/** Stored excerpts are capped: enough for an admin to recognise the message, no full transcript (PIPL minimisation). */
export function makeExcerpt(text: string, max = 60): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export function pruneByAge<T extends { at: string }>(items: T[], now: number, days = RETENTION_DAYS): T[] {
  const cutoff = now - days * 86400_000;
  return items.filter((i) => Date.parse(i.at) >= cutoff);
}

/** Next step on the general ladder (warn -> 1 day -> 3 days -> remove), given strikes in the last 90 days. */
export function ladderAdvice(priorStrikes: number): string {
  if (priorStrikes <= 0) return '一般违规首次：警告';
  if (priorStrikes === 1) return '一般违规第 2 次：禁言 1 天';
  if (priorStrikes === 2) return '一般违规第 3 次：禁言 3 天';
  return '已累计 4 次及以上：按群规移出（/踢）';
}

// ---------------------------------------------------------------------------
// Commands

export type CommandName = '举报' | '禁言' | '解禁' | '撤回' | '警告' | '踢' | '确认' | '记录' | '全员禁言' | '申诉';

export const STAFF_COMMANDS: CommandName[] = ['禁言', '解禁', '撤回', '警告', '踢', '确认', '记录', '全员禁言'];

export interface ParsedCommand {
  name: CommandName;
  replyId?: string;
  /** First @ that is not the bot itself. */
  targetQq?: string;
  args: string[];
}

const COMMAND_RE = /^[\/／](举报|禁言|解禁|撤回|警告|踢|确认|记录|全员禁言|申诉)(?=\s|$)\s*(.*)$/s;

export function parseCommand(raw: string, botSelfQq: string): ParsedCommand | null {
  const p = parseRawMessage(raw);
  const m = COMMAND_RE.exec(p.text);
  if (!m) return null;
  return {
    name: m[1] as CommandName,
    replyId: p.replyId,
    targetQq: p.atQqs.find((q) => q !== botSelfQq && q !== 'all'),
    args: m[2].trim() ? m[2].trim().split(/\s+/) : [],
  };
}
