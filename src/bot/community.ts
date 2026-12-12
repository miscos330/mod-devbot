// Player-facing text: help, scheduled announcements, release notes, welcome,
// and the plain-language /查 reply for public groups. Pure functions only.

import { BiliWatch, JoinVerifyConfig, ScheduleEntry, sanitizeBiliWatch, sanitizeJoinVerify, sanitizeSchedules } from './ops';
import { dayNumber, shanghaiNow } from './time';
import { GameType, KnowledgeHit, ModEntry } from './types';
import { WikiHit, WikiSection, clip, githubSlug, wikiHomeUrl, wikiPageUrl } from './wiki';

export interface AnnounceConfig {
  enabled: boolean;
  everyDays: number;
  /** "HH:MM", Asia/Shanghai. */
  time: string;
  /** "YYYY-MM-DD"; announcements fire on days where (date - startDate) % everyDays == 0. */
  startDate: string;
  /** Prefix the rotation message with @全体成员 (falls back to a plain message when QQ's daily quota is used up). */
  atAll: boolean;
}

export interface CommunityGroupConfig {
  groupId: string;
  /** Announce new uploads from a Bilibili account; null = off. */
  bili: BiliWatch | null;
  announce: AnnounceConfig;
  welcome: boolean;
  releaseBroadcast: boolean;
  /** Operator-approved rules text; the rules slot is skipped from the rotation while empty. */
  rulesText: string;
  /** Install guide for the rotation; skipped while empty. */
  installText: string;
  /** @全体成员 on GitHub release and Steam Workshop update notices (quota permitting). */
  updateAtAll: boolean;
  /** Steam Workshop item ids whose updates are announced in this group. */
  steamItems: string[];
  schedules: ScheduleEntry[];
  joinVerify: JoinVerifyConfig;
}

export interface CommunityConfig {
  groups: CommunityGroupConfig[];
  issues: { enabled: boolean; modIds: string[] };
}

export const ANNOUNCE_KINDS = ['help', 'bug', 'wiki', 'rules', 'install'] as const;
export type AnnounceKind = (typeof ANNOUNCE_KINDS)[number];

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function sanitizeCommunityConfig(raw: any, today: string): CommunityConfig {
  const groups: CommunityGroupConfig[] = Array.isArray(raw?.groups)
    ? raw.groups
        .filter((g: any) => /^\d{5,12}$/.test(String(g?.groupId)))
        .map((g: any) => ({
          groupId: String(g.groupId),
          announce: {
            enabled: g?.announce?.enabled !== false,
            everyDays: Math.min(30, Math.max(1, Math.floor(Number(g?.announce?.everyDays) || 3))),
            time: TIME_RE.test(String(g?.announce?.time)) ? String(g.announce.time) : '20:00',
            startDate: DATE_RE.test(String(g?.announce?.startDate)) ? String(g.announce.startDate) : today,
            atAll: g?.announce?.atAll === true,
          },
          welcome: g?.welcome !== false,
          releaseBroadcast: g?.releaseBroadcast !== false,
          rulesText: typeof g?.rulesText === 'string' ? g.rulesText.slice(0, 1500) : '',
          installText: typeof g?.installText === 'string' ? g.installText.slice(0, 1500) : '',
          updateAtAll: g?.updateAtAll === true,
          steamItems: Array.isArray(g?.steamItems)
            ? [...new Set<string>(g.steamItems.map(String).filter((id: string) => /^\d{6,12}$/.test(id)))].slice(0, 10)
            : [],
          schedules: sanitizeSchedules(g?.schedules, today),
          joinVerify: sanitizeJoinVerify(g?.joinVerify),
          bili: sanitizeBiliWatch(g?.bili),
        }))
    : [];
  const issueMods = Array.isArray(raw?.issues?.modIds) ? raw.issues.modIds.map(String) : [];
  return { groups, issues: { enabled: raw?.issues?.enabled === true, modIds: issueMods } };
}

export { shanghaiNow } from './time';

/** True when an announcement is due now and has not been sent today. */
export function announcementDue(cfg: AnnounceConfig, now: Date, lastSentDate: string | undefined): boolean {
  if (!cfg.enabled) return false;
  const { date, minutes } = shanghaiNow(now);
  if (lastSentDate === date) return false;
  const diff = dayNumber(date) - dayNumber(cfg.startDate);
  if (diff < 0 || diff % cfg.everyDays !== 0) return false;
  const [h, m] = cfg.time.split(':').map(Number);
  // A two-hour window: a restart shortly after the slot still sends, a long outage does not post stale news at 3 a.m.
  return minutes >= h * 60 + m && minutes < h * 60 + m + 120;
}

// ---------------------------------------------------------------------------
// Mod links

export interface ModLinks {
  mod: ModEntry;
  slug: string | null;
  hasWiki: boolean;
  /** False when nothing of this mod is indexed, so /查 has nothing to answer from. */
  searchable: boolean;
}

export function modLinks(mods: ModEntry[], wikiModIds: Set<string>, searchableModIds?: Set<string>): ModLinks[] {
  return mods.map((mod) => {
    const slug = mod.source.type === 'git' ? githubSlug(mod.source.repo) : null;
    return {
      mod,
      slug,
      hasWiki: Boolean(slug && wikiModIds.has(mod.id)),
      searchable: searchableModIds ? searchableModIds.has(mod.id) : true,
    };
  });
}

const LOG_PATH: Record<GameType, string> = {
  eu5: '文档\\Paradox Interactive\\Europa Universalis V\\logs\\error.log',
  hoi4: '文档\\Paradox Interactive\\Hearts of Iron IV\\logs\\error.log',
  tw3k: '游戏目录下的 script_log.txt',
};

// ---------------------------------------------------------------------------
// Texts

export function buildHelpText(botName: string, links: ModLinks[]): string {
  // Only list commands that can answer in this group: a /查 with nothing indexed just disappoints.
  const lines = [
    `【${botName} · 使用说明】`,
    ...(links.some((l) => l.searchable) ? ['查资料：/查 关键词（国家、事件、使命、机制名都行）'] : []),
    ...(links.some((l) => l.hasWiki) ? ['查攻略：/wiki 关键词（安装、开局、玩法、常见问题）'] : []),
    '报 BUG：#bug 一句话描述（写上版本号、开局、做了什么）',
    links.some((l) => l.mod.game !== 'tw3k')
      ? '　　　　有报错就把 error.log 直接传到群文件'
      : '　　　　有报错请附截图，或把 script_log.txt 传到群文件',
    '群务：引用违规消息发 /举报 原因；对处理有异议发 /申诉 内容',
  ];
  for (const l of links.filter((x) => x.slug)) {
    if (l.hasWiki) lines.push(`${l.mod.name} Wiki：${wikiHomeUrl(l.slug!)}`);
  }
  return lines.join('\n');
}

export function buildBugGuide(botName: string, links: ModLinks[]): string {
  const games = [...new Set(links.map((l) => l.mod.game))];
  const lines = [
    `【${botName} · 怎么报 BUG】`,
    '1. 发 #bug 加一句话：哪个版本、哪个开局 / 国家、做了什么、出了什么问题',
    '　 例：#bug v139.5 1444 拜占庭，完成使命后游戏闪退',
    '2. 有报错就把日志传到群文件，机器人会自动读：',
    ...games.map((g) => `　 ${LOG_PATH[g]}`),
    '3. 机器人会回复工单号；同一个问题多人反馈会自动合并，不用重复发',
  ];
  return lines.join('\n');
}

/** Chinese, player-facing pages worth recommending (skips changelog, credits and the home page). */
export function wikiPickPages(sections: WikiSection[]): { modId: string; page: string; pageTitle: string; intro: string[] }[] {
  const byPage = new Map<string, { modId: string; page: string; pageTitle: string; intro: string[] }>();
  for (const s of sections) {
    // Version-note pages ("v139.2新机制…") are changelogs, not reading recommendations.
    if (s.lang !== 'zh' || /^(Home|更新日志|致谢与许可)$/.test(s.page) || /^v\d/i.test(s.page)) continue;
    const key = `${s.modId}::${s.page}`;
    const usable = s.lines.filter((l) => !/^本页适用版本/.test(l));
    const cur = byPage.get(key);
    if (!cur) byPage.set(key, { modId: s.modId, page: s.page, pageTitle: s.pageTitle, intro: usable });
    else if (cur.intro.length < 3) cur.intro.push(...usable.slice(0, 3 - cur.intro.length));
  }
  return [...byPage.values()].filter((p) => p.intro.length > 0);
}

export function buildWikiPick(
  pick: { modId: string; page: string; pageTitle: string; intro: string[] },
  slug: string,
  modName: string
): string {
  const intro = pick.intro.slice(0, 3).map((l) => clip(l, 90));
  return [`【${modName} Wiki 推荐阅读 · ${pick.pageTitle}】`, ...intro, `全文：${wikiPageUrl(slug, pick.page)}`].join('\n');
}

export function buildWelcome(botName: string, atCodes: string[], extraCount: number, links: ModLinks[]): string {
  const wiki = links.find((l) => l.hasWiki);
  const who = `${atCodes.join(' ')}${extraCount > 0 ? ` 等 ${atCodes.length + extraCount} 位新朋友` : ''}`;
  return [
    `欢迎 ${who} 加入！`,
    `我是答疑机器人${botName}：发 /帮助 看用法${wiki ? `，攻略在 Wiki：${wikiHomeUrl(wiki.slug!)}` : ''}。`,
    '发言前请先看一眼群公告。',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Releases

export interface ReleaseInfo {
  tag: string;
  name: string;
  body: string;
  url: string;
  publishedAt: string;
  prerelease: boolean;
}

export function releaseHighlights(body: string, max = 6): string[] {
  const lines = body.split(/\r?\n/).map((l) => l.trim());
  const bullets = lines
    .filter((l) => /^([-*+]|\d+\.)\s+/.test(l))
    .map((l) => l.replace(/^([-*+]|\d+\.)\s+/, ''));
  const source = bullets.length > 0 ? bullets : lines.filter((l) => l && !/^#/.test(l));
  return source
    .map((l) =>
      l
        .replace(/\[\[([^\]|]+)(\|[^\]]+)?\]\]/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__|`)/g, '')
        .trim()
    )
    .filter(Boolean)
    .slice(0, max)
    .map((l) => clip(l, 70));
}

export function buildReleaseNotice(modName: string, r: ReleaseInfo): string {
  const date = r.publishedAt.slice(0, 10);
  const title = r.name && r.name !== r.tag ? `${r.tag} ${clip(r.name, 30)}` : r.tag;
  const lines = [`【${modName} 新版本】${title}（${date}${r.prerelease ? '，测试版' : ''}）`];
  for (const h of releaseHighlights(r.body)) lines.push(`• ${h}`);
  lines.push(`详情：${r.url}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Player-facing /查 reply

/** Paradox localisation markup -> plain text. */
export function cleanLocText(s: string): string {
  return s
    .replace(/\\n/g, ' ')
    .replace(/§[A-Za-z!]/g, '')
    .replace(/#[A-Za-z_]+\s?|#!/g, '')
    .replace(/\$[^$]*\$/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/@\w+!?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const CATEGORY_BY_PATH: [RegExp, string][] = [
  [/events?\//i, '事件'],
  [/missions?\//i, '使命'],
  [/situations?\//i, '局势'],
  [/decisions?\//i, '决议'],
  [/national_focus\//i, '国策'],
  [/ideas\//i, '精神'],
  [/laws?\//i, '法律'],
  [/religions?\//i, '宗教'],
  [/cultures?\//i, '文化'],
  [/on_actions?\//i, '机制'],
  [/scripted_effects?|scripted_triggers?/i, '机制'],
];

function categoryOf(hit: KnowledgeHit): string {
  const p = hit.relatedScript?.filePath || hit.filePath;
  return CATEGORY_BY_PATH.find(([re]) => re.test(p))?.[1] || '游戏内容';
}

function locText(hit: KnowledgeHit): string {
  const i = hit.title.indexOf(' → ');
  return cleanLocText(i >= 0 ? hit.title.slice(i + 3) : hit.title);
}

/** "事件「闯王李自成」…" → a pointer the player can follow with /查. */
function eventFollowUp(explanation: string): string | null {
  const m = /事件「([^」]+)」/.exec(explanation);
  return m ? `游戏里还有相关事件「${m[1]}」，发 /查 ${m[1]} 看它的选项和效果` : null;
}

/** True when the in-game name of `hit` is what the player asked about, not a passing word match. */
function namesTheQuery(hit: KnowledgeHit, core: string): boolean {
  // Compare without spaces, punctuation and "的", which the query side has already lost.
  const norm = (x: string) => x.replace(/[\s的:：,，。.、!！?？“”"'《》()（）]/g, '');
  const name = norm(locText(hit));
  const q = norm(core);
  if (name.length < 2 || q.length < 2) return false;
  // A short name inside a long question ("开启" in "架空剧本如何开启") is a passing word, not the topic.
  return (q.includes(name) && name.length >= Math.max(3, q.length * 0.4)) || (name.includes(q) && q.length >= name.length / 2);
}

export function buildPlayerReply(
  query: string,
  wikiHits: WikiHit[],
  hits: KnowledgeHit[],
  links: ModLinks[],
  explain?: (hit: KnowledgeHit) => string | null,
  core: string = query
): string {
  const wikiHome = links.find((l) => l.hasWiki);

  // "打开约柜会发生什么": the player names an event or option; read its script and answer.
  // When the wiki has a table row for the name (a ruler in a bookmark table), that row is the
  // answer and the event is offered as a follow-up.
  const wikiEntry = wikiHits[0]?.entry === true;
  let eventNote: string | null = null;
  if (explain) {
    for (const h of hits) {
      if (h.sourceType !== 'localization' || !namesTheQuery(h, core)) continue;
      const text = explain(h);
      if (!text) continue;
      if (wikiEntry) {
        eventNote = eventFollowUp(text);
        break;
      }
      const lines = [text];
      if (wikiHits.length > 0) lines.push(`相关攻略：${wikiHits[0].section.url}`);
      return lines.join('\n');
    }
  }

  if (wikiHits.length > 0) {
    const top = wikiHits[0];
    const s = top.section;
    const where = s.heading === s.pageTitle ? s.pageTitle : `${s.pageTitle} › ${s.heading}`;
    const lines = [`【${where}】`, ...top.excerpt.map((l) => clip(l, 160)), `详细：${s.url}`];
    if (eventNote) lines.push(eventNote);
    const more = wikiHits.slice(1).map((h) => h.section.pageTitle);
    if (more.length > 0) lines.push(`还可以看：${more.join('、')}（/wiki 关键词 继续查）`);
    return lines.join('\n');
  }

  // Weak partial matches ("发生" in an unrelated sentence) are noise next to a real hit.
  const topScore = hits[0]?.score ?? 0;
  const items = hits
    .filter((h) => h.sourceType === 'localization' || h.sourceType === 'tsv')
    .filter((h) => h.score >= topScore * 0.6)
    .map((h) => ({ cat: categoryOf(h), text: locText(h) }))
    .filter((x, i, all) => x.text.length >= 2 && all.findIndex((y) => y.text === x.text) === i)
    .slice(0, 4);
  if (items.length > 0) {
    const lines = [`游戏里和「${clip(query, 20)}」相关的内容：`, ...items.map((x) => `• [${x.cat}] ${clip(x.text, 60)}`)];
    if (wikiHome) lines.push(`想看完整攻略：${wikiHomeUrl(wikiHome.slug!)}`);
    return lines.join('\n');
  }

  return [
    `没找到「${clip(query, 20)}」的相关内容。可以换个更具体的关键词，比如国家、事件或机制名。`,
    wikiHome ? `攻略目录：${wikiHomeUrl(wikiHome.slug!)}` : '',
    '如果是游戏里出了问题，发 #bug 描述一下。',
  ]
    .filter(Boolean)
    .join('\n');
}

/** One line pointing developers at the matching wiki section, prepended in internal groups. */
export function wikiLineForInternal(wikiHits: WikiHit[]): string {
  if (wikiHits.length === 0) return '';
  const s = wikiHits[0].section;
  return `Wiki：${s.pageTitle}${s.heading !== s.pageTitle ? ` › ${s.heading}` : ''} ${s.url}`;
}
