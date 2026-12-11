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

interface CommunityState {
  announce: Record<string, { lastDate?: string; index: number }>;
  releases: Record<string, { tag: string; publishedAt: string }>;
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

export class CommunityRuntime {
  cfg: CommunityConfig = { groups: [], issues: { enabled: false, modIds: [] } };
  state: CommunityState = { announce: {}, releases: {} };
  private wiki = new Map<string, WikiSection[]>();
  private lastHelp = new Map<string, number>();
  private pendingWelcome = new Map<string, { qqs: string[]; timer: ReturnType<typeof setTimeout> }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastReleasePoll = 0;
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
      this.state = { announce: raw.announce || {}, releases: raw.releases || {} };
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
    const hits = searchWiki(query, this.wikiSections(binding.modIds), 3);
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
      await this.runAnnouncements(now);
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
      if (text) await this.send(Number(g.groupId), text);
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
      for (const r of fresh) {
        for (const gid of groupIds) await this.send(Number(gid), buildReleaseNotice(mod.name, r));
      }
    }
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
