import { expandQueryAliases } from './textUtils';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import {
  ANNOUNCE_KINDS,
  AnnounceKind,
  CommunityConfig,
  CommunityGroupConfig,
  ReleaseInfo,
  announcementDue,
  buildBugGuide,
  buildHelpText,
  buildReleaseNotice,
  buildWelcome,
  buildWikiPick,
  modLinks,
  sanitizeCommunityConfig,
  shanghaiNow,
  wikiPickPages,
} from './community';
import { redactAbsolutePaths } from './modIndex';
import {
  ANNOUNCE_USAGE,
  JOIN_USAGE,
  OpsCommand,
  SteamItemInfo,
  buildSteamUpdateNotice,
  parseSteamChangeNote,
  BiliVideo,
  biliTitleMatches,
  buildBiliVideoNotice,
  parseBiliArchives,
  describeWhen,
  joinAnswer,
  joinAnswerOk,
  parseOpsCommand,
  rawTextKeepLines,
  scheduleDue,
  MAX_SCHEDULES,
} from './ops';
import { ModerationEvent, OneBotCaller } from './moderationRuntime';
import { parseRawMessage } from './moderation';
import { BotConfig, BugTicket, GroupBinding, ModEntry } from './types';
import { WikiSection, clip, githubSlug, parseWikiPage, searchWiki, wikiHomeUrl } from './wiki';

const execFileAsync = promisify(execFile);

export interface CommunityDeps {
  config: () => BotConfig;
  mods: () => ModEntry[];
  groups: () => GroupBinding[];
  /** Mods with indexed files; omitted means every mod counts as searchable. */
  searchableModIds?: () => Set<string>;
  /** Moderation's view of a group; staff commands and join review need it. */
  moderation?: {
    isModerator(groupId: string, qq: string): boolean;
    adminGroupOf(groupId: string): string | undefined;
    wasKicked(groupId: string, qq: string): boolean;
  };
}

export interface CommunityPaths {
  configFile: string;
  stateFile: string;
  wikiBaseDir: string;
}

export const DEFAULT_COMMUNITY_PATHS: CommunityPaths = {
  configFile: path.resolve(process.cwd(), 'config', 'community.json'),
  stateFile: path.resolve(process.cwd(), 'data', 'community-state.json'),
  wikiBaseDir: path.resolve(process.cwd(), 'data', 'wikis'),
};

interface PendingJoin {
  groupId: string;
  userQq: string;
  nickname: string;
  flag: string;
  answer: string;
  at: string;
}

interface CommunityState {
  announce: Record<string, { lastDate?: string; index: number }>;
  releases: Record<string, { tag: string; publishedAt: string }>;
  /** "groupId:scheduleId" -> last date it was posted. */
  schedules: Record<string, string>;
  /** Steam Workshop item id -> last seen time_updated (unix seconds). */
  steam: Record<string, number>;
  /** "groupId:uid" -> pubdate (unix seconds) of the newest upload already handled for that group. */
  bili: Record<string, number>;
  joins: { seq: number; pending: Record<string, PendingJoin> };
}

export interface RequestEvent {
  request_type?: string;
  sub_type?: string;
  group_id?: number;
  user_id?: number;
  comment?: string;
  flag?: string;
}

export interface NoticeEvent {
  notice_type?: string;
  group_id?: number;
  user_id?: number;
}

const HELP_COOLDOWN_MS = 60_000;
const WELCOME_BATCH_MS = 60_000;
const RELEASE_POLL_MS = 30 * 60_000;
const WIKI_SYNC_MS = 60 * 60_000;
const MAX_RELEASES_PER_POLL = 2;
const MAX_WELCOME_ATS = 10;
const STEAM_POLL_MS = 30 * 60_000;
const PENDING_JOIN_KEEP_MS = 7 * 86400_000;
const STEAM_DETAILS_URL = 'https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/';
function describeRotation(a: { everyDays: number; time: string; atAll: boolean }): string {
  return `${a.everyDays === 1 ? '每天' : `每 ${a.everyDays} 天`} ${a.time}${a.atAll ? '，@全体成员' : ''}`;
}

const STEAM_CHANGELOG_URL = 'https://steamcommunity.com/sharedfiles/filedetails/changelog/';
// Unsigned endpoint that still answers without WBI signing or cookies (other space-list APIs return 412/-352).
const BILI_ARCHIVES_URL = 'https://api.bilibili.com/x/series/recArchivesByKeywords';
const BILI_ATTEMPTS = 3;
const BILI_RETRY_POLL_MS = 5 * 60_000;
const MAX_BILI_PER_POST = 3;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const emptyState = (): CommunityState => ({ announce: {}, releases: {}, schedules: {}, steam: {}, bili: {}, joins: { seq: 0, pending: {} } });

export class CommunityRuntime {
  cfg: CommunityConfig = { groups: [], issues: { enabled: false, modIds: [] } };
  state: CommunityState = emptyState();
  private wiki = new Map<string, WikiSection[]>();
  private lastHelp = new Map<string, number>();
  private pendingWelcome = new Map<string, { qqs: string[]; timer: ReturnType<typeof setTimeout> }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastReleasePoll = 0;
  private lastSteamPoll = 0;
  private lastBiliPoll = 0;
  private offlineSince = 0;
  /** Pause between retries after Bilibili's intermittent 412 anti-bot replies; tests set it to 0. */
  biliRetryMs = 10_000;
  private lastWikiSync = 0;
  private ticking = false;

  constructor(
    private readonly bot: OneBotCaller,
    private readonly deps: CommunityDeps,
    private readonly paths: CommunityPaths = DEFAULT_COMMUNITY_PATHS,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  load(): void {
    const today = shanghaiNow(new Date()).date;
    try {
      this.cfg = sanitizeCommunityConfig(JSON.parse(fs.readFileSync(this.paths.configFile, 'utf8')), today);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.paths.stateFile, 'utf8'));
      this.state = { ...emptyState(), ...raw, joins: { seq: Number(raw?.joins?.seq) || 0, pending: raw?.joins?.pending || {} } };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  private saveState(): void {
    fs.mkdirSync(path.dirname(this.paths.stateFile), { recursive: true });
    const tmp = `${this.paths.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, this.paths.stateFile);
  }

  groupCfg(groupId: string): CommunityGroupConfig | undefined {
    return this.cfg.groups.find((g) => g.groupId === groupId);
  }

  /** Staff edits persist to community.json, the same file an operator edits by hand. */
  saveConfig(): void {
    fs.mkdirSync(path.dirname(this.paths.configFile), { recursive: true });
    const tmp = `${this.paths.configFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.cfg, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, this.paths.configFile);
  }

  private ensureGroupCfg(groupId: string): CommunityGroupConfig {
    let g = this.groupCfg(groupId);
    if (!g) {
      const today = shanghaiNow(new Date()).date;
      g = sanitizeCommunityConfig({ groups: [{ groupId, announce: { enabled: false }, welcome: false, releaseBroadcast: false }] }, today).groups[0];
      this.cfg.groups.push(g);
    }
    return g;
  }

  start(): void {
    void this.syncWikis();
    this.timer = setInterval(() => void this.tick(new Date()), 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    for (const p of this.pendingWelcome.values()) clearTimeout(p.timer);
  }

  // -------------------------------------------------------------------------
  // Wiki

  setWikiSections(modId: string, sections: WikiSection[]): void {
    this.wiki.set(modId, sections);
  }

  wikiSections(modIds: string[]): WikiSection[] {
    return modIds.flatMap((id) => this.wiki.get(id) || []);
  }

  private links(mods: ModEntry[]) {
    return modLinks(mods, this.wikiModIds(), this.deps.searchableModIds?.());
  }

  wikiModIds(): Set<string> {
    return new Set([...this.wiki.entries()].filter(([, s]) => s.length > 0).map(([id]) => id));
  }

  async syncWikis(): Promise<void> {
    this.lastWikiSync = Date.now();
    for (const mod of this.deps.mods()) {
      const slug = mod.source.type === 'git' ? githubSlug(mod.source.repo) : null;
      if (!slug) continue;
      const dir = path.join(this.paths.wikiBaseDir, mod.id);
      try {
        if (fs.existsSync(path.join(dir, '.git'))) {
          await execFileAsync('git', ['-C', dir, 'fetch', '--depth', '1', 'origin'], { timeout: 60_000 });
          await execFileAsync('git', ['-C', dir, 'reset', '--hard', 'FETCH_HEAD'], { timeout: 30_000 });
        } else {
          fs.mkdirSync(this.paths.wikiBaseDir, { recursive: true });
          await execFileAsync('git', ['clone', '--depth', '1', `https://github.com/${slug}.wiki.git`, dir], {
            timeout: 120_000,
            env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
          });
        }
        this.wiki.set(mod.id, readWikiDir(dir, mod.id, slug));
      } catch {
        // No wiki for this repo, or GitHub unreachable. A fetch that fails right after a restart
        // must not leave the bot wiki-less for an hour: fall back to the checkout already on disk.
        if (!this.wiki.get(mod.id)?.length) this.wiki.set(mod.id, readWikiDirSafe(dir, mod.id, slug));
      }
    }
  }

  // -------------------------------------------------------------------------
  // Commands: /帮助, /wiki

  /** Returns true when the message was a community command and has been answered. */
  async handleGroupMessage(ev: ModerationEvent): Promise<boolean> {
    const groupId = String(ev.group_id);
    const binding = this.deps.groups().find((g) => g.groupId === groupId);
    if (!binding) return false;
    const ops = parseOpsCommand(rawTextKeepLines(ev.raw_message), shanghaiNow(new Date()).date);
    if (ops) {
      if (this.isStaff(ev)) await this.handleOps(ev, ops);
      return true;
    }
    const text = parseRawMessage(ev.raw_message).text;
    const m = /^[\/／](帮助|help|菜单|wiki|Wiki|WIKI)(?=\s|$)\s*(.*)$/s.exec(text);
    if (!m) return false;
    const mods = this.deps.mods().filter((x) => binding.modIds.includes(x.id));
    const links = this.links(mods);

    if (/^(帮助|help|菜单)$/.test(m[1])) {
      const last = this.lastHelp.get(groupId) || 0;
      if (Date.now() - last < HELP_COOLDOWN_MS) return true; // just posted; don't flood
      this.lastHelp.set(groupId, Date.now());
      await this.send(ev.group_id, buildHelpText(this.deps.config().botName, links));
      return true;
    }

    const query = m[2].trim();
    const withWiki = links.filter((l) => l.hasWiki);
    if (withWiki.length === 0) {
      await this.reply(ev, '当前群绑定的模组还没有 Wiki。');
      return true;
    }
    if (!query) {
      await this.reply(ev, ['Wiki 目录：', ...withWiki.map((l) => `${l.mod.name}：${wikiHomeUrl(l.slug!)}`)].join('\n'));
      return true;
    }
    const hits = searchWiki(expandQueryAliases(query), this.wikiSections(binding.modIds), 3);
    if (hits.length === 0) {
      await this.reply(
        ev,
        [`Wiki 里没找到「${clip(query, 20)}」，换个关键词试试，或直接看目录：`, ...withWiki.map((l) => wikiHomeUrl(l.slug!))].join('\n')
      );
      return true;
    }
    const lines: string[] = [];
    hits.forEach((h, i) => {
      const s = h.section;
      const where = s.heading === s.pageTitle ? s.pageTitle : `${s.pageTitle} › ${s.heading}`;
      if (i === 0) {
        lines.push(`【${where}】`, ...h.excerpt.slice(0, 3).map((l) => clip(l, 110)), s.url);
      } else {
        if (i === 1) lines.push('', '其他相关：');
        lines.push(`• ${where}：${s.url}`);
      }
    });
    await this.reply(ev, lines.join('\n'));
    return true;
  }

  // -------------------------------------------------------------------------
  // Welcome

  handleNotice(n: NoticeEvent): void {
    if (n.notice_type !== 'group_increase' || !n.group_id || !n.user_id) return;
    const groupId = String(n.group_id);
    const userQq = String(n.user_id);
    if (userQq === this.deps.config().botSelfQq) return;
    if (!this.deps.groups().some((g) => g.groupId === groupId)) return;
    if (!this.groupCfg(groupId)?.welcome) return;

    const pending = this.pendingWelcome.get(groupId);
    if (pending) {
      pending.qqs.push(userQq);
      return;
    }
    const entry = {
      qqs: [userQq],
      timer: setTimeout(() => void this.flushWelcome(groupId), WELCOME_BATCH_MS),
    };
    this.pendingWelcome.set(groupId, entry);
  }

  async flushWelcome(groupId: string): Promise<void> {
    const pending = this.pendingWelcome.get(groupId);
    this.pendingWelcome.delete(groupId);
    if (!pending) return;
    clearTimeout(pending.timer);
    const binding = this.deps.groups().find((g) => g.groupId === groupId);
    if (!binding) return;
    const qqs = [...new Set(pending.qqs)];
    const ats = qqs.slice(0, MAX_WELCOME_ATS).map((q) => `[CQ:at,qq=${q}]`);
    const links = this.links(this.deps.mods().filter((m) => binding.modIds.includes(m.id)));
    await this.send(Number(groupId), buildWelcome(this.deps.config().botName, ats, qqs.length - ats.length, links));
  }

  // -------------------------------------------------------------------------
  // Scheduler

  async tick(now: Date): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      // While the QQ account is logged out every send fails; hold scheduled posts and new-item
      // checks until it is back instead of marking them done.
      if (!(await this.qqOnline())) {
        if (!this.offlineSince) console.warn('[community] QQ account offline; scheduled posts wait for login');
        this.offlineSince ||= now.getTime();
        if (now.getTime() - this.lastWikiSync >= WIKI_SYNC_MS) await this.syncWikis();
        return;
      }
      if (this.offlineSince) console.log('[community] QQ account back online');
      this.offlineSince = 0;
      await this.runAnnouncements(now);
      await this.runSchedules(now);
      if (now.getTime() - this.lastSteamPoll >= STEAM_POLL_MS) {
        this.lastSteamPoll = now.getTime();
        await this.pollSteam();
      }
      if (now.getTime() - this.lastBiliPoll >= STEAM_POLL_MS) {
        // A refused check is retried after BILI_RETRY_POLL_MS rather than a full interval.
        this.lastBiliPoll = (await this.pollBili()) ? now.getTime() : now.getTime() - STEAM_POLL_MS + BILI_RETRY_POLL_MS;
      }
      if (now.getTime() - this.lastReleasePoll >= RELEASE_POLL_MS) {
        this.lastReleasePoll = now.getTime();
        await this.pollReleases();
      }
      if (now.getTime() - this.lastWikiSync >= WIKI_SYNC_MS) await this.syncWikis();
    } finally {
      this.ticking = false;
    }
  }

  /** Next announcement text for a group, advancing its rotation; null when nothing applies. */
  nextAnnouncement(groupId: string): string | null {
    const g = this.groupCfg(groupId);
    const binding = this.deps.groups().find((b) => b.groupId === groupId);
    if (!g || !binding) return null;
    const mods = this.deps.mods().filter((m) => binding.modIds.includes(m.id));
    const links = this.links(mods);
    const botName = this.deps.config().botName;
    const slot = (this.state.announce[groupId] ||= { index: 0 });

    for (let attempt = 0; attempt < ANNOUNCE_KINDS.length; attempt++) {
      const kind: AnnounceKind = ANNOUNCE_KINDS[slot.index % ANNOUNCE_KINDS.length];
      slot.index += 1;
      if (kind === 'help') return buildHelpText(botName, links);
      if (kind === 'bug') return buildBugGuide(botName, links);
      if (kind === 'rules' && g.rulesText.trim()) return `【群规提醒】\n${g.rulesText.trim()}`;
      if (kind === 'install' && g.installText.trim()) return `【安装说明】\n${g.installText.trim()}`;
      if (kind === 'wiki') {
        const picks = wikiPickPages(this.wikiSections(binding.modIds));
        if (picks.length === 0) continue;
        const pick = picks[Math.floor(slot.index / ANNOUNCE_KINDS.length) % picks.length];
        const link = links.find((l) => l.mod.id === pick.modId);
        if (!link?.slug) continue;
        return buildWikiPick(pick, link.slug, link.mod.name);
      }
    }
    return null;
  }

  async runAnnouncements(now: Date): Promise<void> {
    const today = shanghaiNow(now).date;
    for (const g of this.cfg.groups) {
      if (!this.deps.groups().some((b) => b.groupId === g.groupId)) continue;
      if (!announcementDue(g.announce, now, this.state.announce[g.groupId]?.lastDate)) continue;
      const text = this.nextAnnouncement(g.groupId);
      (this.state.announce[g.groupId] ||= { index: 0 }).lastDate = today;
      this.saveState();
      if (text) await this.sendAnnouncement(Number(g.groupId), text, g.announce.atAll);
    }
  }

  // -------------------------------------------------------------------------
  // GitHub releases

  async fetchReleases(slug: string): Promise<ReleaseInfo[]> {
    const res = await this.fetchImpl(`https://api.github.com/repos/${slug}/releases?per_page=5`, {
      headers: this.githubHeaders(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const list = (await res.json()) as any[];
    return list
      .filter((r) => !r.draft && r.published_at)
      .map((r) => ({
        tag: String(r.tag_name),
        name: String(r.name || ''),
        body: String(r.body || ''),
        url: String(r.html_url),
        publishedAt: String(r.published_at),
        prerelease: Boolean(r.prerelease),
      }))
      .sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  }

  async pollReleases(): Promise<void> {
    const watching = new Map<string, string[]>(); // modId -> groupIds
    for (const g of this.cfg.groups.filter((x) => x.releaseBroadcast)) {
      const binding = this.deps.groups().find((b) => b.groupId === g.groupId);
      for (const modId of binding?.modIds || []) watching.set(modId, [...(watching.get(modId) || []), g.groupId]);
    }
    for (const [modId, groupIds] of watching) {
      const mod = this.deps.mods().find((m) => m.id === modId);
      const slug = mod?.source.type === 'git' ? githubSlug(mod.source.repo) : null;
      if (!mod || !slug) continue;
      let releases: ReleaseInfo[];
      try {
        releases = await this.fetchReleases(slug);
      } catch {
        continue; // retried on the next poll
      }
      if (releases.length === 0) continue;
      const seen = this.state.releases[modId];
      const latest = releases[releases.length - 1];
      if (!seen) {
        // First sight of this repo: remember the newest release instead of announcing history.
        this.state.releases[modId] = { tag: latest.tag, publishedAt: latest.publishedAt };
        this.saveState();
        continue;
      }
      const fresh = releases.filter((r) => r.publishedAt > seen.publishedAt).slice(-MAX_RELEASES_PER_POLL);
      if (fresh.length === 0) continue;
      this.state.releases[modId] = { tag: latest.tag, publishedAt: latest.publishedAt };
      this.saveState();
      // One message per group, so two releases in one poll spend one @全体成员.
      const text = fresh.map((r) => buildReleaseNotice(mod.name, r)).join('\n\n');
      for (const gid of groupIds) await this.sendAnnouncement(Number(gid), text, Boolean(this.groupCfg(gid)?.updateAtAll));
    }
  }

  // -------------------------------------------------------------------------
  // Scheduled announcements, Steam Workshop updates

  async runSchedules(now: Date): Promise<void> {
    const today = shanghaiNow(now).date;
    for (const g of this.cfg.groups) {
      if (!this.deps.groups().some((b) => b.groupId === g.groupId)) continue;
      for (const s of g.schedules) {
        const key = `${g.groupId}:${s.id}`;
        if (!scheduleDue(s, now, this.state.schedules[key])) continue;
        this.state.schedules[key] = today;
        this.saveState();
        await this.sendAnnouncement(Number(g.groupId), s.text, s.atAll);
      }
    }
  }

  async pollSteam(): Promise<void> {
    const watchers = new Map<string, string[]>(); // item id -> group ids
    for (const g of this.cfg.groups) {
      if (!this.deps.groups().some((b) => b.groupId === g.groupId)) continue;
      for (const id of g.steamItems) watchers.set(id, [...(watchers.get(id) || []), g.groupId]);
    }
    if (watchers.size === 0) return;
    const ids = [...watchers.keys()];
    const body = new URLSearchParams({ itemcount: String(ids.length) });
    ids.forEach((id, i) => body.set(`publishedfileids[${i}]`, id));
    let details: any[];
    try {
      const res = await this.fetchImpl(STEAM_DETAILS_URL, { method: 'POST', body, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return;
      details = ((await res.json()) as any)?.response?.publishedfiledetails || [];
    } catch {
      return; // retried on the next poll
    }
    const perGroup = new Map<string, SteamItemInfo[]>();
    let changed = false;
    for (const d of details) {
      const id = String(d?.publishedfileid || '');
      const t = Number(d?.time_updated);
      if (d?.result !== 1 || !watchers.has(id) || !(t > 0)) continue;
      const seen = this.state.steam[id];
      if (seen !== undefined && t <= seen) continue;
      this.state.steam[id] = t;
      changed = true;
      // First sight: remember the current version instead of announcing it.
      if (seen === undefined) continue;
      const info: SteamItemInfo = { id, title: clip(String(d.title || id), 80), timeUpdated: t };
      info.notes = await this.steamChangeNote(id, t);
      for (const gid of watchers.get(id)!) perGroup.set(gid, [...(perGroup.get(gid) || []), info]);
    }
    if (changed) this.saveState();
    for (const [gid, items] of perGroup) {
      await this.sendAnnouncement(Number(gid), buildSteamUpdateNotice(items), Boolean(this.groupCfg(gid)?.updateAtAll));
    }
  }

  /** Newest uploads of a Bilibili account; null when every attempt was refused (retried on the next poll). */
  async fetchBiliUploads(uid: string): Promise<BiliVideo[] | null> {
    const url = `${BILI_ARCHIVES_URL}?mid=${uid}&keywords=&ps=10&pn=1`;
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < BILI_ATTEMPTS; attempt++) {
      if (attempt > 0 && this.biliRetryMs > 0) await new Promise((r) => setTimeout(r, this.biliRetryMs));
      try {
        const res = await this.fetchImpl(url, {
          headers: { 'User-Agent': BROWSER_UA, Referer: `https://space.bilibili.com/${uid}/video` },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          outcomes.push(String(res.status)); // 412 = anti-bot throttle; usually clears within seconds
          continue;
        }
        const json = (await res.json()) as any;
        if (json?.code === 0) return parseBiliArchives(json);
        outcomes.push(`code ${json?.code}`);
      } catch (err) {
        outcomes.push(err instanceof Error ? err.name : 'error');
      }
    }
    console.warn(`[bili] uploads of ${uid} unavailable (${outcomes.join(', ')}); retrying later`);
    return null;
  }

  /** False when some watched account couldn't be read, so the caller retries sooner. */
  async pollBili(): Promise<boolean> {
    let complete = true;
    const watches = this.cfg.groups.filter((g) => g.bili && this.deps.groups().some((b) => b.groupId === g.groupId));
    const uploads = new Map<string, BiliVideo[] | null>();
    for (const g of watches) {
      const w = g.bili!;
      if (!uploads.has(w.uid)) uploads.set(w.uid, await this.fetchBiliUploads(w.uid));
      const list = uploads.get(w.uid);
      if (!list) {
        complete = false;
        continue;
      }
      const key = `${g.groupId}:${w.uid}`;
      const matching = list.filter((v) => biliTitleMatches(v.title, w.keywords));
      const newest = Math.max(0, ...matching.map((v) => v.pubdate));
      const seen = this.state.bili[key];
      if (seen === undefined) {
        // First sight: remember what is already up instead of announcing the back catalogue.
        this.state.bili[key] = newest;
        this.saveState();
        continue;
      }
      const fresh = matching.filter((v) => v.pubdate > seen).sort((a, b) => a.pubdate - b.pubdate).slice(-MAX_BILI_PER_POST);
      if (fresh.length === 0) continue;
      this.state.bili[key] = Math.max(seen, newest);
      this.saveState();
      const sent = await this.sendAnnouncement(Number(g.groupId), buildBiliVideoNotice(fresh), w.atAll);
      console.log(`[bili] ${fresh.map((v) => v.bvid).join(',')} -> group ${g.groupId}: ${sent}`);
      if (sent === 'failed') {
        // Not delivered: keep the videos new so the next check posts them.
        this.state.bili[key] = seen;
        this.saveState();
        complete = false;
      }
    }
    return complete;
  }

  /** Chinese change note for one update; empty when the page can't be read, so the notice still goes out. */
  private async steamChangeNote(id: string, timeUpdated: number): Promise<string> {
    try {
      const res = await this.fetchImpl(`${STEAM_CHANGELOG_URL}${id}`, {
        headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' },
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok ? parseSteamChangeNote(await res.text(), timeUpdated) : '';
    } catch {
      return '';
    }
  }

  /** Sends with @全体成员 only while QQ still allows it today; otherwise the same text without it. */
  async sendAnnouncement(groupId: number, text: string, atAll: boolean): Promise<'all' | 'plain' | 'failed'> {
    const useAll = atAll && (await this.canAtAll(groupId));
    try {
      await this.bot.callAction('send_group_msg', { group_id: groupId, message: `${useAll ? '[CQ:at,qq=all] ' : ''}${text}` });
      return useAll ? 'all' : 'plain';
    } catch {
      return 'failed';
    }
  }

  /** False only when OneBot reports the QQ account itself as offline (kicked, logged out). */
  private async qqOnline(): Promise<boolean> {
    try {
      const res = await this.bot.callAction('get_status', {});
      return (res?.data ?? res)?.online !== false;
    } catch {
      return false;
    }
  }

  private async canAtAll(groupId: number): Promise<boolean> {
    try {
      const res = await this.bot.callAction('get_group_at_all_remain', { group_id: groupId });
      const d = res?.data ?? res;
      return d?.can_at_all === true && Number(d?.remain_at_all_count_for_uin) > 0 && Number(d?.remain_at_all_count_for_group) > 0;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Join requests

  async handleRequest(r: RequestEvent): Promise<void> {
    if (r.request_type !== 'group' || r.sub_type !== 'add' || !r.group_id || !r.user_id || !r.flag) return;
    const groupId = String(r.group_id);
    const binding = this.deps.groups().find((b) => b.groupId === groupId);
    const g = this.groupCfg(groupId);
    if (!binding || !g?.joinVerify.enabled) return;
    const userQq = String(r.user_id);
    const answer = joinAnswer(r.comment || '');
    this.prunePendingJoins(Date.now());

    if (this.deps.moderation?.wasKicked(groupId, userQq)) {
      await this.resolveJoin(r.flag, false, '曾因违反群规被移出');
      return;
    }
    if (joinAnswerOk(r.comment || '', g.joinVerify.keywords)) {
      await this.resolveJoin(r.flag, true);
      return;
    }
    const adminGroup = this.deps.moderation?.adminGroupOf(groupId);
    if (!adminGroup) return; // QQ still shows the request to the group's admins
    const nickname = await this.nicknameOf(userQq);
    const ref = String(++this.state.joins.seq);
    this.state.joins.pending[ref] = { groupId, userQq, nickname, flag: r.flag, answer: clip(answer, 120), at: new Date().toISOString() };
    this.saveState();
    await this.send(
      Number(adminGroup),
      [
        `【入群待审 J${ref}】${binding.name}（${groupId}）`,
        `申请人：${nickname || '（未知昵称）'}（${userQq}）`,
        `回答：${answer ? clip(answer, 120) : '（空）'}`,
        `回复 /通过 J${ref} 或 /拒绝 J${ref} 理由`,
      ].join('\n')
    );
  }

  private prunePendingJoins(now: number): void {
    for (const [ref, p] of Object.entries(this.state.joins.pending)) {
      if (now - Date.parse(p.at) > PENDING_JOIN_KEEP_MS) delete this.state.joins.pending[ref];
    }
  }

  private async resolveJoin(flag: string, approve: boolean, reason = ''): Promise<boolean> {
    try {
      await this.bot.callAction('set_group_add_request', { flag, sub_type: 'add', approve, ...(approve ? {} : { reason }) });
      return true;
    } catch {
      return false;
    }
  }

  private async nicknameOf(qq: string): Promise<string> {
    try {
      const res = await this.bot.callAction('get_stranger_info', { user_id: Number(qq) });
      return clip(String((res?.data ?? res)?.nickname || ''), 30);
    } catch {
      return '';
    }
  }

  // -------------------------------------------------------------------------
  // Staff commands: /公告 /入群 /通过 /拒绝

  private isAdminGroup(groupId: string): boolean {
    return this.deps.groups().some((b) => this.deps.moderation?.adminGroupOf(b.groupId) === groupId);
  }

  /** Group owner/admins, configured moderators, and every member of an admin group. */
  private isStaff(ev: ModerationEvent): boolean {
    const groupId = String(ev.group_id);
    const role = ev.sender?.role;
    return (
      role === 'owner' ||
      role === 'admin' ||
      this.isAdminGroup(groupId) ||
      Boolean(this.deps.moderation?.isModerator(groupId, String(ev.user_id)))
    );
  }

  /** The group a command acts on: itself, or a named group when sent from an admin group. */
  private targetOf(ev: ModerationEvent, target: string | undefined): GroupBinding | string {
    const here = String(ev.group_id);
    const groups = this.deps.groups();
    if (!target) {
      if (this.isAdminGroup(here)) return '在机器人管理群里请写目标群，例如：/公告 宋元明 列表';
      return groups.find((b) => b.groupId === here)!;
    }
    if (!this.isAdminGroup(here)) return '只有在机器人管理群里才能指定其他群。';
    const hits = groups.filter((b) => b.groupId !== here && (b.groupId === target || b.name.includes(target)));
    if (hits.length === 1) return hits[0];
    if (hits.length === 0) return `没有找到群「${clip(target, 20)}」。`;
    return `「${clip(target, 20)}」对应多个群：${hits.map((b) => b.name).join('、')}，请写得更具体或用群号。`;
  }

  private async handleOps(ev: ModerationEvent, cmd: OpsCommand): Promise<void> {
    if (cmd.kind === 'invalid') return this.reply(ev, `格式不对。\n${cmd.usage}`);
    if (cmd.kind === 'review') return this.handleReview(ev, cmd.approve, cmd.ref, cmd.reason);
    if (cmd.kind === 'announce' && cmd.action === 'help') return this.reply(ev, ANNOUNCE_USAGE);

    const target = this.targetOf(ev, cmd.target);
    if (typeof target === 'string') return this.reply(ev, target);
    const gid = target.groupId;
    const remote = gid !== String(ev.group_id);
    const where = remote ? `「${target.name}」` : '本群';

    if (cmd.kind === 'join') {
      const g = this.ensureGroupCfg(gid);
      if (cmd.action === 'on' || cmd.action === 'off') {
        g.joinVerify.enabled = cmd.action === 'on';
        this.saveConfig();
      } else if (cmd.action === 'keywords') {
        g.joinVerify.keywords = cmd.keywords;
        this.saveConfig();
      }
      const note =
        g.joinVerify.enabled && g.joinVerify.keywords.length === 0 ? '\n注意：还没有关键词，所有申请都会转人工。' : '';
      return this.reply(
        ev,
        `${where}入群审核：${g.joinVerify.enabled ? '开' : '关'}\n关键词：${g.joinVerify.keywords.join(' / ') || '（无）'}${note}`
      );
    }

    if (cmd.action === 'send') {
      const r = await this.sendAnnouncement(Number(gid), cmd.text, cmd.atAll);
      if (r === 'failed') return this.reply(ev, `发送到${where}失败，请检查机器人是否还在群里。`);
      if (cmd.atAll && r === 'plain') return this.reply(ev, `已发到${where}，但今天 @全体成员 的次数已用完或没有权限，这次没有 @全体。`);
      if (remote) return this.reply(ev, `已发到${where}${r === 'all' ? '（@全体成员）' : ''}。`);
      return;
    }
    if (cmd.action === 'notice') {
      try {
        await this.bot.callAction('_send_group_notice', { group_id: Number(gid), content: cmd.text });
        return this.reply(ev, `已在${where}发布正式群公告。`);
      } catch (err) {
        return this.reply(ev, `正式群公告发布失败：${err instanceof Error ? clip(err.message, 60) : '未知错误'}`);
      }
    }

    const g = this.ensureGroupCfg(gid);
    if (cmd.action === 'list') return this.reply(ev, this.describeGroupOps(target.name, g));
    if (cmd.action === 'rotation') {
      const a = g.announce;
      if (cmd.everyDays !== undefined && cmd.everyDays !== a.everyDays) {
        a.everyDays = cmd.everyDays;
        a.startDate = shanghaiNow(new Date()).date;
      }
      if (cmd.time !== undefined) a.time = cmd.time;
      if (cmd.atAll !== undefined) a.atAll = cmd.atAll;
      // Changing the schedule implies the rotation should run; only an explicit 关 turns it off.
      a.enabled = cmd.on ?? true;
      this.saveConfig();
      return this.reply(ev, `${where}轮播公告已${a.enabled ? `开启（${describeRotation(a)}）` : '关闭'}。`);
    }
    if (cmd.action === 'schedule') {
      if (g.schedules.length >= MAX_SCHEDULES) return this.reply(ev, `每个群最多 ${MAX_SCHEDULES} 条定时公告，请先删掉不用的。`);
      const id = Math.max(0, ...g.schedules.map((s) => s.id)) + 1;
      g.schedules.push({ id, when: cmd.when, time: cmd.time, atAll: cmd.atAll, text: cmd.text, enabled: true });
      this.saveConfig();
      return this.reply(
        ev,
        `已添加${where}定时公告 #${id}：${describeWhen(cmd.when)} ${cmd.time}${cmd.atAll ? '，@全体成员' : ''}\n${clip(cmd.text, 60)}`
      );
    }
    const s = g.schedules.find((x) => x.id === cmd.id);
    if (!s) return this.reply(ev, `${where}没有编号 #${cmd.id} 的定时公告，发 /公告 列表 查看。`);
    if (cmd.action === 'delete') g.schedules = g.schedules.filter((x) => x.id !== cmd.id);
    else s.enabled = cmd.action === 'enable';
    this.saveConfig();
    const done = cmd.action === 'delete' ? '已删除' : cmd.action === 'enable' ? '已开启' : '已停用';
    return this.reply(ev, `${where}定时公告 #${cmd.id} ${done}。`);
  }

  private describeGroupOps(name: string, g: CommunityGroupConfig): string {
    const a = g.announce;
    const lines = [
      `【${name} 公告设置】`,
      `轮播：${a.enabled ? `开，${describeRotation(a)}` : '关'}`,
    ];
    if (g.schedules.length === 0) lines.push('定时公告：无');
    else {
      lines.push('定时公告：');
      for (const s of g.schedules) {
        lines.push(
          `#${s.id} ${describeWhen(s.when)} ${s.time}${s.atAll ? ' @全体' : ''}${s.enabled ? '' : '（已停）'}：${clip(s.text.replace(/\s+/g, ' '), 40)}`
        );
      }
    }
    lines.push(
      `更新播报：GitHub ${g.releaseBroadcast ? '开' : '关'}，创意工坊 ${g.steamItems.length ? `${g.steamItems.length} 个物品` : '无'}${g.updateAtAll ? '，@全体成员' : ''}`,
      `B站新视频：${g.bili ? `UP 主 ${g.bili.uid}${g.bili.keywords.length ? `，标题含 ${g.bili.keywords.join(' / ')}` : ''}${g.bili.atAll ? '，@全体成员' : ''}` : '关'}`,
      `入群审核：${g.joinVerify.enabled ? `开（关键词 ${g.joinVerify.keywords.join(' / ') || '无'}）` : '关'}`
    );
    return lines.join('\n');
  }

  private async handleReview(ev: ModerationEvent, approve: boolean, ref: string, reason: string): Promise<void> {
    const p = this.state.joins.pending[ref];
    if (!p) return this.reply(ev, `没有待审的 J${ref}（可能已处理或已过期）。`);
    const here = String(ev.group_id);
    if (here !== p.groupId && !this.isAdminGroup(here)) return;
    delete this.state.joins.pending[ref];
    this.saveState();
    const ok = await this.resolveJoin(p.flag, approve, reason || '回答不符合要求');
    const who = `${p.nickname || p.userQq}（${p.userQq}）`;
    if (!ok) return this.reply(ev, `J${ref} 处理失败：申请可能已被其他管理员处理或已过期。`);
    return this.reply(ev, approve ? `已通过 J${ref}：${who}` : `已拒绝 J${ref}：${who}${reason ? `，理由：${reason}` : ''}`);
  }

  // -------------------------------------------------------------------------
  // BUG -> GitHub Issues

  issuesEnabledFor(modId: string): boolean {
    return this.cfg.issues.enabled && this.cfg.issues.modIds.includes(modId) && Boolean(issuesToken());
  }

  /** Opens a public issue for a new ticket. Never includes the reporter's QQ number or name. */
  async createIssue(ticket: BugTicket, mod: ModEntry): Promise<string | null> {
    const slug = mod.source.type === 'git' ? githubSlug(mod.source.repo) : null;
    if (!slug || !this.issuesEnabledFor(mod.id)) return null;
    const res = await this.fetchImpl(`https://api.github.com/repos/${slug}/issues`, {
      method: 'POST',
      headers: { ...this.githubHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: `[QQ反馈] ${clip(ticket.title, 80)}`, body: buildIssueBody(ticket) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const json = (await res.json()) as { html_url?: string };
    return json.html_url || null;
  }

  private githubHeaders(): Record<string, string> {
    const h: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'mod-devbot',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const token = issuesToken();
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }

  // -------------------------------------------------------------------------

  private async reply(ev: ModerationEvent, text: string): Promise<void> {
    const quote = ev.message_id !== undefined ? `[CQ:reply,id=${ev.message_id}]` : '';
    await this.send(ev.group_id, `${quote}${text}`);
  }

  private async send(groupId: number, text: string): Promise<void> {
    try {
      await this.bot.callAction('send_group_msg', { group_id: groupId, message: text });
    } catch {
      // Delivery failures are retried by nobody; an announcement missed is not worth a crash.
    }
  }
}

function issuesToken(): string {
  return process.env.GITHUB_ISSUES_TOKEN?.trim() || '';
}

function readWikiDirSafe(dir: string, modId: string, slug: string): WikiSection[] {
  try {
    return fs.existsSync(dir) ? readWikiDir(dir, modId, slug) : [];
  } catch {
    return [];
  }
}

export function readWikiDir(dir: string, modId: string, slug: string): WikiSection[] {
  const out: WikiSection[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.toLowerCase().endsWith('.md')) {
        out.push(...parseWikiPage(fs.readFileSync(p, 'utf8'), e.name.slice(0, -3), modId, slug));
      }
    }
  };
  walk(dir);
  return out;
}

export function buildIssueBody(t: BugTicket): string {
  const parts = [
    `**来源**：QQ 群反馈，工单 ${t.id}（${t.reportsCount} 人反馈）`,
    `**模组版本**：${t.modVersion}　**游戏版本**：${t.gameVersion}`,
    t.countryOrYear ? `**开局 / 国家**：${t.countryOrYear}` : '',
    '',
    '### 描述',
    t.description || '（无）',
  ];
  if (t.reproSteps && t.reproSteps !== t.description) parts.push('', '### 复现步骤', t.reproSteps);
  if (t.logExcerpt) {
    const log = redactAbsolutePaths(t.logExcerpt).split(/\r?\n/).slice(0, 80).join('\n');
    parts.push('', '### 日志摘录', '```', log.replace(/```/g, "'''"), '```');
  }
  if (t.screenshotSummary) parts.push('', '### 截图识别', t.screenshotSummary);
  parts.push('', '---', '由 mod-devbot 根据 QQ 群反馈自动创建，不含反馈者身份信息。');
  return parts.filter((p, i, a) => !(p === '' && a[i - 1] === '')).join('\n');
}
