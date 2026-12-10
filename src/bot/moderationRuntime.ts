import fs from 'fs';
import path from 'path';
import {
  AuditAction,
  AuditEntry,
  FloodTracker,
  GroupModerationConfig,
  ParsedCommand,
  RULE_LABELS,
  RuleId,
  STAFF_COMMANDS,
  StrikeKind,
  StrikeRecord,
  Violation,
  detectContentViolation,
  floodMuteSeconds,
  formatDuration,
  ladderAdvice,
  makeExcerpt,
  needsJoinTime,
  parseCommand,
  parseDuration,
  parseRawMessage,
  pruneByAge,
  sanitizeModerationConfig,
} from './moderation';

export interface ModerationEvent {
  group_id: number;
  user_id: number;
  message_id?: number | string;
  raw_message: string;
  sender?: { nickname?: string; card?: string; role?: string };
}

/** The slice of OneBot the moderator needs; rejects when the action fails. */
export interface OneBotCaller {
  callAction(action: string, params: Record<string, unknown>, timeoutMs?: number): Promise<any>;
}

const DEFAULT_CONFIG_FILE = path.resolve(process.cwd(), 'config', 'moderation.json');
const DEFAULT_STATE_FILE = path.resolve(process.cwd(), 'data', 'moderation-state.json');
const MAX_RECORDS = 5000;

interface PersistedState {
  audit: AuditEntry[];
  strikes: StrikeRecord[];
}

export class ModerationStore {
  configs: GroupModerationConfig[] = [];
  state: PersistedState = { audit: [], strikes: [] };

  constructor(
    private readonly configFile = DEFAULT_CONFIG_FILE,
    private readonly stateFile = DEFAULT_STATE_FILE
  ) {}

  load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
      this.configs = Array.isArray(raw)
        ? raw.filter((c) => /^\d{5,12}$/.test(String(c?.groupId))).map((c) => sanitizeModerationConfig(c, String(c.groupId)))
        : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      this.configs = [];
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      this.state = {
        audit: Array.isArray(raw.audit) ? raw.audit : [],
        strikes: Array.isArray(raw.strikes) ? raw.strikes : [],
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    this.prune(Date.now());
  }

  configFor(groupId: string): GroupModerationConfig | undefined {
    return this.configs.find((c) => c.groupId === groupId);
  }

  saveConfigs(): void {
    fs.mkdirSync(path.dirname(this.configFile), { recursive: true });
    fs.writeFileSync(this.configFile, JSON.stringify(this.configs, null, 2) + '\n', 'utf8');
  }

  upsertConfig(raw: unknown, groupId: string): GroupModerationConfig {
    const cfg = sanitizeModerationConfig(raw, groupId);
    const i = this.configs.findIndex((c) => c.groupId === groupId);
    if (i >= 0) this.configs[i] = cfg;
    else this.configs.push(cfg);
    this.saveConfigs();
    return cfg;
  }

  prune(now: number): void {
    this.state.audit = pruneByAge(this.state.audit, now).slice(-MAX_RECORDS);
    this.state.strikes = pruneByAge(this.state.strikes, now).slice(-MAX_RECORDS);
  }

  saveState(): void {
    this.prune(Date.now());
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const tmp = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state) + '\n', 'utf8');
    fs.renameSync(tmp, this.stateFile);
  }

  strikesOf(groupId: string, userQq: string): StrikeRecord[] {
    return this.state.strikes.filter((s) => s.groupId === groupId && s.userQq === userQq);
  }
}

interface PendingKick {
  code: string;
  groupId: string;
  targetQq: string;
  reason: string;
  block: boolean;
  byQq: string;
  expiresAt: number;
}

const REPORT_LIMIT = 2;
const REPORT_WINDOW_MS = 10 * 60_000;
const KICK_CONFIRM_MS = 5 * 60_000;
const JOIN_CACHE_MS = 60 * 60_000;
const NO_PERMISSION_NOTICE_MS = 60 * 60_000;

export class ModerationRuntime {
  private flood = new FloodTracker();
  private reports = new Map<string, number[]>();
  private pendingKicks = new Map<string, PendingKick>();
  private joinCache = new Map<string, { joinedAt: number; fetchedAt: number }>();
  private adminCache = new Map<string, { qqs: string[]; fetchedAt: number }>();
  private lastPermissionNotice = new Map<string, number>();

  constructor(
    private readonly bot: OneBotCaller,
    readonly store: ModerationStore,
    private readonly botSelfQq: () => string
  ) {}

  /** Returns true when moderation consumed the message (a command, or a violation), so the Q&A pipeline must skip it. */
  async handleGroupMessage(ev: ModerationEvent): Promise<boolean> {
    const groupId = String(ev.group_id);
    const userQq = String(ev.user_id);
    const cfg = this.store.configFor(groupId);
    if (!cfg || cfg.mode === 'off' || userQq === this.botSelfQq()) return false;

    const isStaff = ev.sender?.role === 'owner' || ev.sender?.role === 'admin' || cfg.moderatorQqs.includes(userQq);
    const cmd = parseCommand(ev.raw_message, this.botSelfQq());
    if (cmd) {
      await this.handleCommand(cmd, ev, cfg, isStaff);
      return true;
    }
    if (isStaff) return false;

    const parsed = parseRawMessage(ev.raw_message);
    const floodDetail = this.flood.hit(groupId, userQq, parsed.text || ev.raw_message, Date.now(), cfg);
    let violation: Violation | null = floodDetail ? { rule: 'A1_flood', detail: floodDetail } : null;
    let joinedHoursAgo: number | undefined;
    if (!violation) {
      if (needsJoinTime(parsed)) joinedHoursAgo = await this.joinedHoursAgo(groupId, userQq);
      violation = detectContentViolation(parsed, cfg, { joinedHoursAgo });
    }
    if (!violation) return false;
    if (violation.rule === 'A1_flood') this.flood.reset(groupId, userQq);
    await this.applyAuto(violation, ev, cfg, parsed.text, joinedHoursAgo);
    return true;
  }

  // -------------------------------------------------------------------------
  // Automatic rules

  private async applyAuto(
    v: Violation,
    ev: ModerationEvent,
    cfg: GroupModerationConfig,
    text: string,
    joinedHoursAgo: number | undefined
  ): Promise<void> {
    const groupId = String(ev.group_id);
    const userQq = String(ev.user_id);
    const { label, groupRule } = RULE_LABELS[v.rule];
    const name = displayName(ev);
    const ruleText = `${label}（群规${groupRule}）`;

    let muteSec = 0;
    let kick = false;
    if (v.rule === 'A1_flood') {
      const floodsToday = this.store
        .strikesOf(groupId, userQq)
        .filter((s) => s.rule === 'A1_flood' && Date.parse(s.at) > Date.now() - 86400_000).length;
      muteSec = floodMuteSeconds(floodsToday);
    } else if (v.rule === 'A3_lure') {
      muteSec = 86400;
    } else if (v.rule === 'A4_spam') {
      const newcomer =
        cfg.spamKickMemberDays > 0 && joinedHoursAgo !== undefined && joinedHoursAgo < cfg.spamKickMemberDays * 24;
      if (newcomer) kick = true;
      else muteSec = 86400;
    }

    const planned = [
      '撤回',
      kick ? '移出并拒绝再入群' : '',
      muteSec ? `禁言 ${formatDuration(muteSec)}` : '',
    ]
      .filter(Boolean)
      .join(' + ');

    if (cfg.mode === 'observe') {
      this.audit(groupId, userQq, 'observe', v.rule, 'bot', cfg, text, true, undefined, muteSec || undefined);
      this.store.saveState();
      await this.notifyAdmins(
        cfg,
        `【观察模式】群 ${groupId}：${name}(${userQq}) 触发「${ruleText}」，命中：${v.detail}。执行模式下会：${planned}。`
      );
      return;
    }

    if (ev.message_id !== undefined) {
      await this.act(groupId, userQq, 'recall', v.rule, 'bot', cfg, text, () =>
        this.bot.callAction('delete_msg', { message_id: ev.message_id })
      );
    }
    if (kick) {
      await this.act(groupId, userQq, 'kick', v.rule, 'bot', cfg, text, () =>
        this.bot.callAction('set_group_kick', { group_id: ev.group_id, user_id: ev.user_id, reject_add_request: true })
      );
    } else if (muteSec) {
      await this.act(groupId, userQq, 'mute', v.rule, 'bot', cfg, text, () =>
        this.bot.callAction('set_group_ban', { group_id: ev.group_id, user_id: ev.user_id, duration: muteSec }),
        muteSec
      );
    }
    if (v.rule === 'A1_flood' || v.rule === 'A3_lure' || v.rule === 'A4_spam') {
      this.strike(groupId, userQq, kick ? 'kick' : 'auto', v.rule, muteSec || undefined);
      this.store.saveState();
    }

    // Public notice names the rule, never the offending content.
    const publicLine =
      v.rule === 'A2_link'
        ? `已撤回 ${at(userQq)} 的一条消息：外链请先找管理员确认（群规⑥）。`
        : v.rule === 'A6_newbie'
          ? `已撤回 ${at(userQq)} 的一条消息：入群 ${cfg.newMemberHours} 小时内不能发链接或分享卡片（群规②）。`
          : v.rule === 'A7_custom'
            ? `已撤回 ${at(userQq)} 的一条消息（群规③④），管理员会复核。`
            : kick
              ? `已移出 ${name}：${ruleText}。`
              : `已撤回 ${at(userQq)} 的消息并禁言 ${formatDuration(muteSec)}：${ruleText}。`;
    await this.sendGroup(ev.group_id, publicLine);

    if (v.rule === 'A3_lure' || v.rule === 'A4_spam' || v.rule === 'A7_custom') {
      const advice = v.rule === 'A7_custom' ? '请复核后决定是否 /禁言。' : kick ? '' : '如属广告号，可发 /踢 处理。';
      await this.notifyAdmins(
        cfg,
        `【群管】群 ${groupId}：${name}(${userQq}) 触发「${ruleText}」，命中：${v.detail}。已执行：${planned}。${advice}`
      );
    }
  }

  // -------------------------------------------------------------------------
  // Commands

  private async handleCommand(cmd: ParsedCommand, ev: ModerationEvent, cfg: GroupModerationConfig, isStaff: boolean) {
    const groupId = String(ev.group_id);
    const byQq = String(ev.user_id);
    if (STAFF_COMMANDS.includes(cmd.name) && !isStaff) {
      await this.reply(ev, `/${cmd.name} 只有管理员可以用。看到违规请引用消息发 /举报。`);
      return;
    }

    switch (cmd.name) {
      case '举报':
        return this.cmdReport(cmd, ev, cfg);
      case '申诉': {
        const content = makeExcerpt(cmd.args.join(' '), 100);
        if (!content) return this.reply(ev, '请在 /申诉 后面写上申诉内容。');
        this.audit(groupId, byQq, 'appeal', '申诉', byQq, cfg, content, true);
        this.store.saveState();
        await this.notifyAdmins(cfg, `【申诉】群 ${groupId}：${displayName(ev)}(${byQq})：${safeForRepost(content, cfg)}`);
        return this.reply(ev, '已转达管理员。');
      }
      case '禁言':
        return this.cmdMute(cmd, ev, cfg);
      case '解禁': {
        const target = await this.resolveTarget(cmd);
        if (!target) return this.reply(ev, '用法：/解禁 @某人，或引用他的消息发 /解禁。');
        const ok = await this.act(groupId, target.qq, 'unmute', '管理员解禁', byQq, cfg, '', () =>
          this.bot.callAction('set_group_ban', { group_id: ev.group_id, user_id: Number(target.qq), duration: 0 })
        );
        return this.reply(ev, ok ? `已解除 ${at(target.qq)} 的禁言。` : '解禁失败：机器人可能不是管理员。');
      }
      case '撤回': {
        if (!cmd.replyId) return this.reply(ev, '请引用要撤回的消息再发 /撤回。');
        const target = await this.resolveTarget(cmd);
        const ok = await this.act(groupId, target?.qq || '', 'recall', '管理员撤回', byQq, cfg, target?.text || '', () =>
          this.bot.callAction('delete_msg', { message_id: Number(cmd.replyId) })
        );
        if (!ok) await this.reply(ev, '撤回失败：消息可能已过期，或机器人不是管理员。');
        return;
      }
      case '警告': {
        const target = await this.resolveTarget(cmd);
        if (!target) return this.reply(ev, '用法：/警告 @某人 原因，或引用他的消息发 /警告 原因。');
        const reason = makeExcerpt(cmd.args.join(' ') || '违反群规', 40);
        const prior = this.store.strikesOf(groupId, target.qq).length;
        this.strike(groupId, target.qq, 'warn', reason);
        this.audit(groupId, target.qq, 'warn', reason, byQq, cfg, target.text, true);
        this.store.saveState();
        return this.sendGroup(ev.group_id, `⚠️ 警告 ${at(target.qq)}：${reason}（90 天内第 ${prior + 1} 次记录）`);
      }
      case '踢': {
        const target = await this.resolveTarget(cmd);
        if (!target) return this.reply(ev, '用法：/踢 @某人 原因（原因里写“拉黑”则拒绝其再入群）。');
        const reason = makeExcerpt(cmd.args.filter((a) => a !== '拉黑').join(' ') || '违反群规', 40);
        const code = String(Math.floor(1000 + Math.random() * 9000));
        this.pendingKicks.set(`${groupId}:${code}`, {
          code,
          groupId,
          targetQq: target.qq,
          reason,
          block: cmd.args.includes('拉黑'),
          byQq,
          expiresAt: Date.now() + KICK_CONFIRM_MS,
        });
        return this.reply(ev, `确认移出 ${target.qq}（${reason}）？请在 5 分钟内发 /确认 ${code}`);
      }
      case '确认': {
        const key = `${groupId}:${cmd.args[0] || ''}`;
        const pending = this.pendingKicks.get(key);
        this.pendingKicks.delete(key);
        if (!pending || pending.expiresAt < Date.now()) return this.reply(ev, '确认码无效或已过期。');
        const ok = await this.act(groupId, pending.targetQq, 'kick', pending.reason, byQq, cfg, '', () =>
          this.bot.callAction('set_group_kick', {
            group_id: ev.group_id,
            user_id: Number(pending.targetQq),
            reject_add_request: pending.block,
          })
        );
        if (ok) this.strike(groupId, pending.targetQq, 'kick', pending.reason);
        this.store.saveState();
        return this.sendGroup(
          ev.group_id,
          ok ? `已移出 ${pending.targetQq}：${pending.reason}${pending.block ? '（已拒绝再入群）' : ''}。` : '移出失败：机器人可能不是管理员，或对方是管理员。'
        );
      }
      case '记录': {
        const target = await this.resolveTarget(cmd);
        if (!target) return this.reply(ev, '用法：/记录 @某人');
        const list = this.store.strikesOf(groupId, target.qq);
        if (list.length === 0) return this.reply(ev, `${target.qq} 90 天内没有违规记录。`);
        const lines = list
          .slice(-5)
          .map((s) => `${s.at.slice(5, 10)} ${kindLabel(s.kind)} ${s.rule.startsWith('A') ? RULE_LABELS[s.rule as RuleId]?.label ?? s.rule : s.rule}${s.durationSec ? ` ${formatDuration(s.durationSec)}` : ''}`);
        return this.reply(ev, `${target.qq} 90 天内 ${list.length} 次记录（最近 5 条）：\n${lines.join('\n')}\n建议：${ladderAdvice(list.length)}`);
      }
      case '全员禁言': {
        const on = cmd.args[0] === '开';
        const off = cmd.args[0] === '关';
        if (!on && !off) return this.reply(ev, '用法：/全员禁言 开，或 /全员禁言 关');
        const ok = await this.act(groupId, '', 'whole_ban', on ? '开启' : '关闭', byQq, cfg, '', () =>
          this.bot.callAction('set_group_whole_ban', { group_id: ev.group_id, enable: on })
        );
        return this.reply(ev, ok ? `已${on ? '开启' : '关闭'}全员禁言。` : '操作失败：机器人可能不是管理员。');
      }
    }
  }

  private async cmdReport(cmd: ParsedCommand, ev: ModerationEvent, cfg: GroupModerationConfig) {
    const groupId = String(ev.group_id);
    const byQq = String(ev.user_id);
    if (!cmd.replyId) return this.reply(ev, '请先引用要举报的那条消息，再发 /举报 原因。');

    const key = `${groupId}:${byQq}`;
    const now = Date.now();
    const recent = (this.reports.get(key) || []).filter((t) => t > now - REPORT_WINDOW_MS);
    if (recent.length >= REPORT_LIMIT) return this.reply(ev, '举报太频繁了，请 10 分钟后再试。');
    recent.push(now);
    this.reports.set(key, recent);

    const target = await this.resolveTarget(cmd);
    const reason = makeExcerpt(cmd.args.join(' ') || '未写原因', 40);
    this.audit(groupId, target?.qq || '', 'report', reason, byQq, cfg, target?.text || '', true);
    this.store.saveState();
    await this.notifyAdmins(
      cfg,
      `【举报】群 ${groupId}：${displayName(ev)}(${byQq}) 举报 ${target ? target.qq : '一条消息'}，原因：${safeForRepost(reason, cfg)}。被举报消息未转发，请到群里查看，或在后台群管页看摘要。`
    );
    return this.reply(ev, '已收到举报，管理员会处理。');
  }

  private async cmdMute(cmd: ParsedCommand, ev: ModerationEvent, cfg: GroupModerationConfig) {
    const groupId = String(ev.group_id);
    const byQq = String(ev.user_id);
    const target = await this.resolveTarget(cmd);
    const durArg = cmd.args.find((a) => parseDuration(a) !== null);
    const sec = durArg ? parseDuration(durArg)! : null;
    if (!target || !sec) return this.reply(ev, '用法：引用违规消息发 /禁言 3d 原因，或 /禁言 @某人 1d 原因（单位 m/h/d）。');

    const reason = makeExcerpt(cmd.args.filter((a) => a !== durArg).join(' ') || '违反群规', 40);
    const prior = this.store.strikesOf(groupId, target.qq).length;
    if (cmd.replyId) {
      await this.act(groupId, target.qq, 'recall', reason, byQq, cfg, target.text, () =>
        this.bot.callAction('delete_msg', { message_id: Number(cmd.replyId) })
      );
    }
    const ok = await this.act(groupId, target.qq, 'mute', reason, byQq, cfg, target.text, () =>
      this.bot.callAction('set_group_ban', { group_id: ev.group_id, user_id: Number(target.qq), duration: sec }),
      sec
    );
    if (!ok) return this.reply(ev, '禁言失败：机器人可能不是管理员，或对方是管理员。');
    this.strike(groupId, target.qq, 'mute', reason, sec);
    this.store.saveState();
    const hint = prior >= 1 ? ` 90 天内第 ${prior + 1} 次，${ladderAdvice(prior + 1)}。` : '';
    return this.sendGroup(ev.group_id, `已禁言 ${at(target.qq)} ${formatDuration(sec)}：${reason}。${hint}`);
  }

  // -------------------------------------------------------------------------
  // Helpers

  /** Target of a command: the quoted message's sender (and its text), else the first @. */
  private async resolveTarget(cmd: ParsedCommand): Promise<{ qq: string; text: string } | null> {
    if (cmd.replyId) {
      try {
        const res = await this.bot.callAction('get_msg', { message_id: Number(cmd.replyId) });
        const d = res?.data ?? res;
        const qq = String(d?.sender?.user_id ?? d?.user_id ?? '');
        if (/^\d{5,12}$/.test(qq)) return { qq, text: parseRawMessage(String(d?.raw_message ?? '')).text };
      } catch {
        // Quoted message no longer retrievable: fall back to an explicit @.
      }
    }
    if (cmd.targetQq && /^\d{5,12}$/.test(cmd.targetQq)) return { qq: cmd.targetQq, text: '' };
    return null;
  }

  private async joinedHoursAgo(groupId: string, userQq: string): Promise<number | undefined> {
    const key = `${groupId}:${userQq}`;
    const cached = this.joinCache.get(key);
    const now = Date.now();
    if (!cached || now - cached.fetchedAt > JOIN_CACHE_MS) {
      try {
        const res = await this.bot.callAction('get_group_member_info', {
          group_id: Number(groupId),
          user_id: Number(userQq),
          no_cache: false,
        });
        const joinTime = Number((res?.data ?? res)?.join_time);
        if (!joinTime) return undefined;
        this.joinCache.set(key, { joinedAt: joinTime * 1000, fetchedAt: now });
      } catch {
        return undefined;
      }
    }
    return (now - this.joinCache.get(key)!.joinedAt) / 3600_000;
  }

  private async act(
    groupId: string,
    userQq: string,
    action: AuditAction,
    rule: string,
    by: string,
    cfg: GroupModerationConfig,
    text: string,
    fn: () => Promise<unknown>,
    durationSec?: number
  ): Promise<boolean> {
    try {
      await fn();
      this.audit(groupId, userQq, action, rule, by, cfg, text, true, undefined, durationSec);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.audit(groupId, userQq, action, rule, by, cfg, text, false, msg, durationSec);
      await this.warnNoPermission(cfg, msg);
      return false;
    } finally {
      this.store.saveState();
    }
  }

  private async warnNoPermission(cfg: GroupModerationConfig, error: string): Promise<void> {
    const last = this.lastPermissionNotice.get(cfg.groupId) || 0;
    if (Date.now() - last < NO_PERMISSION_NOTICE_MS) return;
    this.lastPermissionNotice.set(cfg.groupId, Date.now());
    await this.notifyAdmins(cfg, `【群管】群 ${cfg.groupId} 的操作失败（${makeExcerpt(error, 40)}）。请确认机器人是该群管理员。`);
  }

  private audit(
    groupId: string,
    userQq: string,
    action: AuditAction,
    rule: string,
    by: string,
    cfg: GroupModerationConfig,
    text: string,
    ok: boolean,
    error?: string,
    durationSec?: number
  ): void {
    this.store.state.audit.push({
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      at: new Date().toISOString(),
      groupId,
      userQq,
      action,
      rule,
      by,
      mode: cfg.mode,
      excerpt: makeExcerpt(text),
      durationSec,
      ok,
      error,
    });
  }

  private strike(groupId: string, userQq: string, kind: StrikeKind, rule: string, durationSec?: number): void {
    this.store.state.strikes.push({ at: new Date().toISOString(), groupId, userQq, kind, rule, durationSec });
  }

  private async notifyAdmins(cfg: GroupModerationConfig, text: string): Promise<void> {
    if (cfg.adminGroupId) {
      await this.sendGroup(Number(cfg.adminGroupId), text);
      return;
    }
    const admins = await this.groupAdmins(cfg.groupId);
    await this.sendGroup(Number(cfg.groupId), `${admins.map(at).join(' ')} ${text}`.trim());
  }

  private async groupAdmins(groupId: string): Promise<string[]> {
    const cached = this.adminCache.get(groupId);
    if (cached && Date.now() - cached.fetchedAt < 10 * 60_000) return cached.qqs;
    try {
      const res = await this.bot.callAction('get_group_member_list', { group_id: Number(groupId) }, 20_000);
      const list: any[] = (res?.data ?? res) || [];
      const qqs = list
        .filter((m) => m?.role === 'owner' || m?.role === 'admin')
        .map((m) => String(m.user_id))
        .filter((q) => q !== this.botSelfQq())
        .slice(0, 5);
      this.adminCache.set(groupId, { qqs, fetchedAt: Date.now() });
      return qqs;
    } catch {
      return [];
    }
  }

  private async reply(ev: ModerationEvent, text: string): Promise<void> {
    const quote = ev.message_id !== undefined ? `[CQ:reply,id=${ev.message_id}]` : '';
    await this.sendGroup(ev.group_id, `${quote}${text}`);
  }

  private async sendGroup(groupId: number, text: string): Promise<void> {
    try {
      await this.bot.callAction('send_group_msg', { group_id: groupId, message: text });
    } catch {
      // A failed notice must not abort the moderation action that already happened.
    }
  }
}

function at(qq: string): string {
  return `[CQ:at,qq=${qq}]`;
}

function displayName(ev: ModerationEvent): string {
  return (ev.sender?.card || ev.sender?.nickname || String(ev.user_id)).replace(/[\[\]]/g, '');
}

function kindLabel(kind: StrikeKind): string {
  return { warn: '警告', mute: '禁言', kick: '移出', auto: '自动处理' }[kind];
}

/** Text written by members is re-posted to admins only if it does not itself trip a content rule. */
function safeForRepost(text: string, cfg: GroupModerationConfig): string {
  return detectContentViolation(parseRawMessage(text), cfg) ? '（内容含违规词，已隐藏）' : text;
}
