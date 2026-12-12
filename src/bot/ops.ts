// Group operations: staff-edited scheduled announcements, join-request verification and Steam
// Workshop update notices. Pure functions only; I/O lives in communityRuntime.ts.

import { dayNumber, shanghaiNow } from './time';

// ---------------------------------------------------------------------------
// Scheduled announcements

export type ScheduleWhen = { type: 'weekly'; weekday: number } | { type: 'every'; days: number; startDate: string };

export interface ScheduleEntry {
  id: number;
  when: ScheduleWhen;
  /** "HH:MM", Asia/Shanghai. */
  time: string;
  atAll: boolean;
  text: string;
  enabled: boolean;
}

export const MAX_SCHEDULES = 20;
export const MAX_ANNOUNCE_TEXT = 1500;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

export function sanitizeSchedules(raw: unknown, today: string): ScheduleEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ScheduleEntry[] = [];
  for (const s of raw.slice(0, MAX_SCHEDULES) as any[]) {
    const id = Math.floor(Number(s?.id));
    const text = typeof s?.text === 'string' ? s.text.trim().slice(0, MAX_ANNOUNCE_TEXT) : '';
    if (!(id > 0) || !text || !TIME_RE.test(String(s?.time))) continue;
    let when: ScheduleWhen | null = null;
    if (s?.when?.type === 'weekly' && Number.isInteger(s.when.weekday) && s.when.weekday >= 0 && s.when.weekday <= 6) {
      when = { type: 'weekly', weekday: s.when.weekday };
    } else if (s?.when?.type === 'every') {
      const days = Math.floor(Number(s.when.days));
      if (days >= 1 && days <= 30) {
        when = { type: 'every', days, startDate: DATE_RE.test(String(s.when.startDate)) ? String(s.when.startDate) : today };
      }
    }
    if (!when || out.some((x) => x.id === id)) continue;
    out.push({ id, when, time: String(s.time), atAll: s?.atAll === true, text, enabled: s?.enabled !== false });
  }
  return out;
}

/** Same two-hour window as the rotation: a restart soon after the slot still posts, a long outage does not. */
export function scheduleDue(s: ScheduleEntry, now: Date, lastSentDate: string | undefined): boolean {
  if (!s.enabled) return false;
  const { date, minutes } = shanghaiNow(now);
  if (lastSentDate === date) return false;
  if (s.when.type === 'weekly') {
    if (new Date(`${date}T00:00:00Z`).getUTCDay() !== s.when.weekday) return false;
  } else {
    const diff = dayNumber(date) - dayNumber(s.when.startDate);
    if (diff < 0 || diff % s.when.days !== 0) return false;
  }
  const [h, m] = s.time.split(':').map(Number);
  return minutes >= h * 60 + m && minutes < h * 60 + m + 120;
}

export function describeWhen(w: ScheduleWhen): string {
  if (w.type === 'weekly') return `每周${WEEKDAYS[w.weekday]}`;
  return w.days === 1 ? '每天' : `每 ${w.days} 天`;
}

/** "周日" / "星期三" / "每天" / "每3天" -> schedule; null when it is not a schedule word. */
export function parseWhen(word: string, today: string): ScheduleWhen | null {
  const weekly = /^(?:每)?(?:周|星期|礼拜)([日天一二三四五六])$/.exec(word);
  if (weekly) return { type: 'weekly', weekday: weekly[1] === '天' ? 0 : WEEKDAYS.indexOf(weekly[1]) };
  if (word === '每天' || word === '每日') return { type: 'every', days: 1, startDate: today };
  const every = /^每\s*(\d{1,2})\s*天$/.exec(word);
  if (every && Number(every[1]) >= 1 && Number(every[1]) <= 30) return { type: 'every', days: Number(every[1]), startDate: today };
  return null;
}

// ---------------------------------------------------------------------------
// Staff commands

export type OpsCommand =
  | { kind: 'announce'; target?: string; action: 'list' }
  | { kind: 'announce'; target?: string; action: 'help' }
  | { kind: 'announce'; target?: string; action: 'send'; atAll: boolean; text: string }
  | { kind: 'announce'; target?: string; action: 'notice'; text: string }
  | { kind: 'announce'; target?: string; action: 'schedule'; when: ScheduleWhen; time: string; atAll: boolean; text: string }
  | { kind: 'announce'; target?: string; action: 'enable' | 'disable' | 'delete'; id: number }
  | { kind: 'announce'; target?: string; action: 'rotation'; on?: boolean; everyDays?: number; time?: string; atAll?: boolean }
  | { kind: 'join'; target?: string; action: 'show' | 'on' | 'off' }
  | { kind: 'join'; target?: string; action: 'keywords'; keywords: string[] }
  | { kind: 'review'; approve: boolean; ref: string; reason: string }
  | { kind: 'invalid'; usage: string };

export const ANNOUNCE_USAGE = [
  '公告指令（群主、管理员可用）：',
  '/公告 列表',
  '/公告 发 [全体] 内容 —— 立即发，带「全体」会 @全体成员',
  '/公告 正式 内容 —— 发 QQ 正式群公告',
  '/公告 定时 周日 20:00 [全体] 内容',
  '/公告 定时 每3天 20:00 内容（也可写 每天）',
  '/公告 停 编号 · /公告 开 编号 · /公告 删 编号',
  '/公告 轮播 开 · /公告 轮播 关',
  '/公告 轮播 每天 20:00 全体 —— 改轮播的频率、时间，带「全体」会 @全体成员，「不@」取消',
  '在机器人管理群里用时，在「公告」后面加群号或群名：/公告 宋元明 发 全体 今晚更新',
].join('\n');

export const JOIN_USAGE = [
  '入群审核指令（群主、管理员可用）：',
  '/入群 查看 · /入群 开 · /入群 关',
  '/入群 关键词 词1 词2 词3 —— 答案里含任意一个就自动通过',
  '/通过 J编号 · /拒绝 J编号 [理由]',
].join('\n');

const ANNOUNCE_ACTIONS = new Set(['列表', '帮助', '发', '正式', '定时', '停', '开', '删', '轮播']);
const JOIN_ACTIONS = new Set(['查看', '开', '关', '关键词']);

/**
 * `text` keeps its line breaks (announcement bodies are multi-line). The first word after the
 * command is a target group when it is not an action word; the runtime decides whether a target
 * is allowed (only in an admin group).
 */
export function parseOpsCommand(text: string, today: string): OpsCommand | null {
  const m = /^[\/／](公告|入群|通过|拒绝)(?=\s|$)[ \t]*([\s\S]*)$/.exec(text.trim());
  if (!m) return null;
  const rest = m[2];

  if (m[1] === '通过' || m[1] === '拒绝') {
    const r = /^[Jj]?(\d{1,6})(?:\s+([\s\S]*))?$/.exec(rest.trim());
    if (!r) return { kind: 'invalid', usage: JOIN_USAGE };
    return { kind: 'review', approve: m[1] === '通过', ref: r[1], reason: (r[2] || '').trim().slice(0, 50) };
  }

  const words = splitHead(rest);
  const actions = m[1] === '公告' ? ANNOUNCE_ACTIONS : JOIN_ACTIONS;
  let target: string | undefined;
  if (words.head && !actions.has(words.head)) {
    target = words.head;
    Object.assign(words, splitHead(words.tail));
  }
  const action = words.head;
  const tail = words.tail;

  if (m[1] === '入群') {
    if (!action || action === '查看') return { kind: 'join', target, action: 'show' };
    if (action === '开') return { kind: 'join', target, action: 'on' };
    if (action === '关') return { kind: 'join', target, action: 'off' };
    const keywords = [...new Set(tail.split(/[\s,，、/|]+/).map((k) => k.trim()).filter(Boolean))].slice(0, 20);
    if (keywords.length === 0) return { kind: 'invalid', usage: JOIN_USAGE };
    return { kind: 'join', target, action: 'keywords', keywords: keywords.map((k) => k.slice(0, 20)) };
  }

  if (!action || action === '帮助') return { kind: 'announce', target, action: 'help' };
  if (action === '列表') return { kind: 'announce', target, action: 'list' };
  if (action === '轮播') {
    const cmd: Extract<OpsCommand, { action: 'rotation' }> = { kind: 'announce', target, action: 'rotation' };
    for (const w of tail.trim().split(/\s+/).filter(Boolean)) {
      const when = parseWhen(w, today);
      if (w === '开' || w === '关') cmd.on = w === '开';
      else if (w === '全体' || w === '@全体成员' || w === '@全体') cmd.atAll = true;
      else if (w === '不@' || w === '不艾特' || w === '不@全体') cmd.atAll = false;
      else if (TIME_RE.test(w)) cmd.time = w;
      else if (when?.type === 'every') cmd.everyDays = when.days;
      else return { kind: 'invalid', usage: ANNOUNCE_USAGE };
    }
    if (cmd.on === undefined && cmd.everyDays === undefined && cmd.time === undefined && cmd.atAll === undefined) {
      return { kind: 'invalid', usage: ANNOUNCE_USAGE };
    }
    return cmd;
  }
  if (action === '停' || action === '开' || action === '删') {
    const id = Math.floor(Number(tail.trim()));
    if (!(id > 0)) return { kind: 'invalid', usage: ANNOUNCE_USAGE };
    return { kind: 'announce', target, action: action === '停' ? 'disable' : action === '开' ? 'enable' : 'delete', id };
  }
  if (action === '正式') {
    const body = tail.trim();
    if (!body) return { kind: 'invalid', usage: ANNOUNCE_USAGE };
    return { kind: 'announce', target, action: 'notice', text: body.slice(0, MAX_ANNOUNCE_TEXT) };
  }
  if (action === '发') {
    const { atAll, body } = takeAtAll(tail);
    if (!body) return { kind: 'invalid', usage: ANNOUNCE_USAGE };
    return { kind: 'announce', target, action: 'send', atAll, text: body.slice(0, MAX_ANNOUNCE_TEXT) };
  }
  // 定时
  const w = splitHead(tail);
  const when = parseWhen(w.head, today);
  const t = splitHead(w.tail);
  const time = /^(\d{1,2})[:：](\d{2})$/.exec(t.head);
  const hhmm = time ? `${time[1].padStart(2, '0')}:${time[2]}` : '';
  if (!when || !TIME_RE.test(hhmm)) return { kind: 'invalid', usage: ANNOUNCE_USAGE };
  const { atAll, body } = takeAtAll(t.tail);
  if (!body) return { kind: 'invalid', usage: ANNOUNCE_USAGE };
  return { kind: 'announce', target, action: 'schedule', when, time: hhmm, atAll, text: body.slice(0, MAX_ANNOUNCE_TEXT) };
}

function splitHead(s: string): { head: string; tail: string } {
  const m = /^[ \t]*(\S*)[ \t]*([\s\S]*)$/.exec(s) || ['', '', ''];
  return { head: m[1], tail: m[2] };
}

function takeAtAll(s: string): { atAll: boolean; body: string } {
  const m = /^[ \t]*(全体|@全体成员|@全体)(?=\s)([\s\S]*)$/.exec(s);
  return m ? { atAll: true, body: m[2].trim() } : { atAll: false, body: s.trim() };
}

/** CQ codes out, entities decoded, line breaks kept (parseRawMessage collapses them). */
export function rawTextKeepLines(raw: string): string {
  return raw
    .replace(/\[CQ:[^\]]*\]/g, '')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#44;/g, ',')
    .replace(/&amp;/g, '&')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

// ---------------------------------------------------------------------------
// Join verification

export interface JoinVerifyConfig {
  enabled: boolean;
  keywords: string[];
}

export function sanitizeJoinVerify(raw: any): JoinVerifyConfig {
  const keywords = Array.isArray(raw?.keywords)
    ? [...new Set(raw.keywords.map((k: unknown) => String(k).trim().slice(0, 20)).filter(Boolean))].slice(0, 20)
    : [];
  return { enabled: raw?.enabled === true, keywords: keywords as string[] };
}

/** QQ puts "问题：…\n答案：…" in the request comment; only the answer counts. */
export function joinAnswer(comment: string): string {
  const m = /答案[:：]\s*([\s\S]*)$/.exec(comment || '');
  return (m ? m[1] : comment || '').trim();
}

export function joinAnswerOk(comment: string, keywords: string[]): boolean {
  const answer = joinAnswer(comment).toLowerCase();
  return answer.length > 0 && keywords.some((k) => answer.includes(k.toLowerCase()));
}

// ---------------------------------------------------------------------------
// Steam Workshop

export interface SteamItemInfo {
  id: string;
  title: string;
  timeUpdated: number;
  /** Plain-text change note for this exact update, when the changelog page had one. */
  notes?: string;
}

export const MAX_CHANGE_NOTE = 700;

const HTML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/**
 * Change note for the update published at `timeUpdated`, from a Workshop changelog page.
 * Steam renders each entry as `<p id="<time_updated>">…</p>`, so the id ties the note to the
 * update being announced; an older entry is never shown in its place. Bilingual notes are split
 * by `<hr>`; the first non-empty part (the Chinese one on these items) is kept.
 */
export function parseSteamChangeNote(html: string, timeUpdated: number): string {
  const m = new RegExp(`<p id="${timeUpdated}">([\\s\\S]*?)</p>`).exec(html);
  if (!m) return '';
  const part = m[1].split(/<hr\b[^>]*>(?:\s*<\/hr>)?/i).find((p) => p.replace(/<[^>]*>|\s/g, '') !== '') || '';
  const text = part
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<br\s*\/?>|<\/(?:p|ul|ol|li|div)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#39|[a-z]+);/gi, (all, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? all);
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

export function buildSteamUpdateNotice(items: SteamItemInfo[]): string {
  const lines = ['【创意工坊更新】'];
  for (const [i, it] of items.entries()) {
    if (i > 0) lines.push('');
    const when = new Date(it.timeUpdated * 1000).toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    const url = `https://steamcommunity.com/sharedfiles/filedetails/changelog/${it.id}`;
    lines.push(`${it.title}（${when}）`);
    const notes = (it.notes || '').trim();
    if (!notes) {
      lines.push(`更新说明：${url}`);
    } else if (notes.length > MAX_CHANGE_NOTE) {
      lines.push(`${notes.slice(0, MAX_CHANGE_NOTE).trimEnd()}…`, `完整说明：${url}`);
    } else {
      lines.push(notes, `原文：${url}`);
    }
  }
  lines.push('Steam 会自动下载更新；建议重启游戏后新开一局。遇到问题发 #bug 描述。');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Bilibili uploads

export interface BiliVideo {
  bvid: string;
  title: string;
  /** Unix seconds. */
  pubdate: number;
  desc: string;
}

export interface BiliWatch {
  /** Bilibili user id (mid) whose uploads are announced. */
  uid: string;
  /** Only titles containing one of these (case-insensitive) are announced; empty = every upload. */
  keywords: string[];
  atAll: boolean;
}

export function sanitizeBiliWatch(raw: any): BiliWatch | null {
  const uid = String(raw?.uid ?? '').trim();
  if (!/^\d{1,12}$/.test(uid)) return null;
  const keywords = Array.isArray(raw?.keywords)
    ? [...new Set<string>(raw.keywords.map((k: unknown) => String(k).trim()).filter(Boolean))].slice(0, 10).map((k) => k.slice(0, 20))
    : [];
  return { uid, keywords, atAll: raw?.atAll === true };
}

/** Videos from `x/series/recArchivesByKeywords`; anything malformed is dropped. */
export function parseBiliArchives(json: any): BiliVideo[] {
  if (json?.code !== 0 || !Array.isArray(json?.data?.archives)) return [];
  return json.data.archives
    .filter((a: any) => /^BV[0-9A-Za-z]{10}$/.test(String(a?.bvid)) && Number(a?.pubdate) > 0 && typeof a?.title === 'string')
    .map((a: any) => ({ bvid: String(a.bvid), title: a.title, pubdate: Number(a.pubdate), desc: typeof a.desc === 'string' ? a.desc : '' }));
}

export function biliTitleMatches(title: string, keywords: string[]): boolean {
  const t = title.toLowerCase();
  return keywords.length === 0 || keywords.some((k) => t.includes(k.toLowerCase()));
}

export const MAX_BILI_DESC = 120;

export function buildBiliVideoNotice(videos: BiliVideo[]): string {
  const lines = ['【B站新视频】'];
  for (const [i, v] of videos.entries()) {
    if (i > 0) lines.push('');
    lines.push(v.title);
    const desc = v.desc
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n');
    if (desc && desc !== '-') lines.push(desc.length > MAX_BILI_DESC ? `${desc.slice(0, MAX_BILI_DESC).trimEnd()}…` : desc);
    lines.push(`https://www.bilibili.com/video/${v.bvid}`);
  }
  return lines.join('\n');
}
