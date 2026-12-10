import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  FloodTracker,
  defaultModerationConfig,
  detectContentViolation,
  extractHosts,
  floodMuteSeconds,
  parseCommand,
  parseDuration,
  parseRawMessage,
  pruneByAge,
  sanitizeModerationConfig,
} from './moderation';
import { ModerationRuntime, ModerationStore } from './moderationRuntime';

const GROUP = '100000002';
const BOT = '10086001';

function cfg(over: Partial<ReturnType<typeof defaultModerationConfig>> = {}) {
  return { ...defaultModerationConfig(GROUP), ...over };
}

function detect(raw: string, over = {}, joinedHoursAgo?: number) {
  return detectContentViolation(parseRawMessage(raw), cfg(over), { joinedHoursAgo });
}

test('ordinary mod discussion with history, religion and army words passes', () => {
  for (const msg of [
    '明朝开局怎么改宗教？EU5 的天主教机制好复杂',
    '/查 戈林 四年计划',
    '陆军模板 7步2炮 好用吗',
    '看 https://github.com/miscos330/mod-devbot 的 README',
    '[CQ:reply,id=123]这个 error.log 是啥意思',
    'B站视频 https://www.bilibili.com/video/BV1xx 讲得很清楚',
  ]) {
    assert.equal(detect(msg), null, msg);
  }
});

test('spam, lure and foreign links are classified by rule', () => {
  assert.equal(detect('澳门网赌 真人荷官在线')?.rule, 'A4_spam');
  assert.equal(detect('兼职日结 躺赚 私聊')?.rule, 'A4_spam');
  assert.equal(detect('加v: abc12345 送资源')?.rule, 'A3_lure');
  assert.equal(detect('新群号 123456789 快来')?.rule, 'A3_lure');
  assert.equal(detect('私聊领取 全套模组')?.rule, 'A3_lure');
  const link = detect('资源在这 pan.xx-share.top/abc');
  assert.equal(link?.rule, 'A2_link');
  assert.match(link!.detail, /xx-share\.top/);
});

test('whitelist matches subdomains but not look-alike hosts', () => {
  assert.equal(detect('https://gist.github.com/x'), null);
  assert.equal(detect('https://github.com.evil.top/x')?.rule, 'A2_link');
  assert.equal(detect('https://notgithub.com/x')?.rule, 'A2_link');
});

test('new members may not post links or cards; established members may post whitelisted links', () => {
  const card = '[CQ:json,data={"url":"https:\\/\\/www.bilibili.com\\/video\\/1"}]';
  assert.equal(detect(card, {}, 2)?.rule, 'A6_newbie');
  assert.equal(detect('https://github.com/x', {}, 2)?.rule, 'A6_newbie');
  assert.equal(detect('https://github.com/x', {}, 48), null);
  assert.equal(detect(card, {}, 48), null);
  assert.deepEqual(extractHosts('', parseRawMessage(card).cardUrls), ['www.bilibili.com']);
});

test('custom topic words are operator-supplied and case-insensitive', () => {
  assert.equal(detect('聊聊某某话题', { customWords: [] }), null);
  assert.equal(detect('聊聊某某话题', { customWords: ['某某话题'] })?.rule, 'A7_custom');
  assert.equal(detect('ABC topic', { customWords: ['abc'] })?.rule, 'A7_custom');
});

test('flood tracker trips on bursts and duplicates, then forgets after reset', () => {
  const f = new FloodTracker();
  const c = cfg();
  let t = 1_000_000;
  for (let i = 0; i < 5; i++) assert.equal(f.hit(GROUP, '1', `m${i}`, (t += 500), c), null);
  assert.match(f.hit(GROUP, '1', 'm5', (t += 500), c)!, /秒内 6 条/);
  f.reset(GROUP, '1');
  assert.equal(f.hit(GROUP, '1', 'x', (t += 500), c), null);

  const g = new FloodTracker();
  t = 2_000_000;
  assert.equal(g.hit(GROUP, '2', '同一句', (t += 15_000), c), null);
  assert.equal(g.hit(GROUP, '2', '同一句', (t += 15_000), c), null);
  assert.match(g.hit(GROUP, '2', '同 一句', (t += 15_000), c)!, /重复/);
});

test('durations parse with units and clamp to QQ limits', () => {
  assert.equal(parseDuration('10m'), 600);
  assert.equal(parseDuration('3d'), 3 * 86400);
  assert.equal(parseDuration('2小时'), 7200);
  assert.equal(parseDuration('30'), 1800);
  assert.equal(parseDuration('5s'), 60);
  assert.equal(parseDuration('99d'), 30 * 86400);
  assert.equal(parseDuration('abc'), null);
  assert.equal(floodMuteSeconds(0), 600);
  assert.equal(floodMuteSeconds(2), 2400);
  assert.equal(floodMuteSeconds(20), 86400);
});

test('commands parse reply, @ target and args; the bot @ is ignored', () => {
  const c = parseCommand(`[CQ:reply,id=987][CQ:at,qq=${BOT}] /禁言 3d 吵架`, BOT)!;
  assert.equal(c.name, '禁言');
  assert.equal(c.replyId, '987');
  assert.equal(c.targetQq, undefined);
  assert.deepEqual(c.args, ['3d', '吵架']);
  const k = parseCommand('/踢 [CQ:at,qq=12345678] 广告 拉黑', BOT)!;
  assert.equal(k.targetQq, '12345678');
  assert.deepEqual(k.args, ['广告', '拉黑']);
  assert.equal(parseCommand('/禁言王 你好', BOT), null);
  assert.equal(parseCommand('/查 戈林', BOT), null);
});

test('config sanitising clamps numbers and drops malformed values', () => {
  const s = sanitizeModerationConfig(
    { mode: 'nuke', adminGroupId: 'abc', moderatorQqs: ['123', '12345678', 'x'], floodMaxMessages: 9999 },
    GROUP
  );
  assert.equal(s.mode, 'observe');
  assert.equal(s.adminGroupId, '');
  assert.deepEqual(s.moderatorQqs, ['12345678']);
  assert.equal(s.floodMaxMessages, 50);
});

test('records older than the retention window are pruned', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const kept = pruneByAge(
    [{ at: '2026-12-01T00:00:00Z' }, { at: '2026-08-01T00:00:00Z' }],
    now
  );
  assert.deepEqual(kept, [{ at: '2026-12-01T00:00:00Z' }]);
});

// ---------------------------------------------------------------------------
// Runtime with a fake OneBot

class FakeBot {
  calls: { action: string; params: Record<string, unknown> }[] = [];
  members: Record<string, { join_time: number; role: string }> = {};
  messages: Record<string, { user_id: number; raw_message: string }> = {};
  failActions = new Set<string>();

  async callAction(action: string, params: Record<string, unknown>) {
    this.calls.push({ action, params });
    if (this.failActions.has(action)) throw new Error('no permission');
    if (action === 'get_group_member_info') {
      const m = this.members[String(params.user_id)];
      return { data: m ? { join_time: m.join_time } : {} };
    }
    if (action === 'get_group_member_list') {
      return { data: Object.entries(this.members).map(([user_id, m]) => ({ user_id, role: m.role })) };
    }
    if (action === 'get_msg') {
      const m = this.messages[String(params.message_id)];
      return { data: m ? { sender: { user_id: m.user_id }, raw_message: m.raw_message } : null };
    }
    return { status: 'ok', retcode: 0 };
  }

  actions(name: string) {
    return this.calls.filter((c) => c.action === name);
  }

  sent() {
    return this.actions('send_group_msg').map((c) => ({ group: c.params.group_id, text: String(c.params.message) }));
  }
}

function setup(over: Partial<ReturnType<typeof defaultModerationConfig>> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbot-mod-'));
  const store = new ModerationStore(path.join(dir, 'moderation.json'), path.join(dir, 'state.json'));
  store.upsertConfig({ ...cfg(), mode: 'enforce', adminGroupId: '99887766', ...over }, GROUP);
  const bot = new FakeBot();
  const rt = new ModerationRuntime(bot, store, () => BOT);
  return { dir, store, bot, rt };
}

let nextId = 1000;
function msg(user: number, raw: string, role = 'member') {
  return { group_id: Number(GROUP), user_id: user, message_id: nextId++, raw_message: raw, sender: { nickname: `u${user}`, role } };
}

test('enforce: lure ad is recalled, muted 1 day, publicly noted without content, admins notified', async () => {
  const { bot, rt, store } = setup();
  assert.equal(await rt.handleGroupMessage(msg(111111, '加v: abc12345 送资源')), true);
  assert.equal(bot.actions('delete_msg').length, 1);
  assert.deepEqual(bot.actions('set_group_ban')[0].params, { group_id: Number(GROUP), user_id: 111111, duration: 86400 });
  const sent = bot.sent();
  const pub = sent.find((s) => s.group === Number(GROUP))!;
  assert.match(pub.text, /禁言 1 天/);
  assert.doesNotMatch(pub.text, /abc12345/);
  assert.ok(sent.some((s) => s.group === 99887766 && /引流/.test(s.text)));
  assert.equal(store.strikesOf(GROUP, '111111').length, 1);
  assert.ok(store.state.audit.every((a) => a.excerpt.length <= 61));
});

test('enforce: spam from a member who joined within 3 days is kicked and blocked', async () => {
  const { bot, rt } = setup();
  bot.members['222222'] = { join_time: Math.floor(Date.now() / 1000) - 3600, role: 'member' };
  await rt.handleGroupMessage(msg(222222, '网赌 真人荷官 稳赚'));
  assert.deepEqual(bot.actions('set_group_kick')[0].params, { group_id: Number(GROUP), user_id: 222222, reject_add_request: true });
  assert.equal(bot.actions('set_group_ban').length, 0);
});

test('enforce: spam from an old member is muted, not kicked', async () => {
  const { bot, rt } = setup();
  bot.members['333333'] = { join_time: Math.floor(Date.now() / 1000) - 30 * 86400, role: 'member' };
  await rt.handleGroupMessage(msg(333333, '网赌 真人荷官 稳赚'));
  assert.equal(bot.actions('set_group_kick').length, 0);
  assert.equal(bot.actions('set_group_ban')[0].params.duration, 86400);
});

test('observe mode only records and notifies, never acts', async () => {
  const { bot, rt, store } = setup({ mode: 'observe' });
  await rt.handleGroupMessage(msg(444444, '加v: abc12345'));
  assert.equal(bot.actions('delete_msg').length, 0);
  assert.equal(bot.actions('set_group_ban').length, 0);
  assert.ok(bot.sent().every((s) => s.group === 99887766));
  assert.match(bot.sent()[0].text, /观察模式/);
  assert.equal(store.state.audit[0].action, 'observe');
});

test('owner/admin messages and unconfigured groups are never moderated', async () => {
  const { bot, rt } = setup();
  assert.equal(await rt.handleGroupMessage(msg(555555, '加v: abc12345', 'admin')), false);
  assert.equal(await rt.handleGroupMessage({ ...msg(555556, '加v: abc12345'), group_id: 123456 }), false);
  assert.equal(bot.calls.length, 0);
});

test('normal messages fall through to the Q&A bot', async () => {
  const { rt, bot } = setup();
  assert.equal(await rt.handleGroupMessage(msg(666666, '/查 戈林 四年计划')), false);
  assert.equal(bot.calls.length, 0);
});

test('custom topic word: recall and notify only, no mute', async () => {
  const { bot, rt } = setup({ customWords: ['禁聊话题'] });
  await rt.handleGroupMessage(msg(777777, '我们来聊禁聊话题吧'));
  assert.equal(bot.actions('delete_msg').length, 1);
  assert.equal(bot.actions('set_group_ban').length, 0);
  assert.ok(bot.sent().some((s) => s.group === 99887766 && /复核/.test(s.text)));
});

test('members cannot use staff commands; staff mute via quoted message recalls it and logs a strike', async () => {
  const { bot, rt, store } = setup();
  await rt.handleGroupMessage(msg(888888, '/禁言 [CQ:at,qq=12345678] 1d'));
  assert.equal(bot.actions('set_group_ban').length, 0);
  assert.match(bot.sent()[0].text, /只有管理员/);

  bot.messages['5555'] = { user_id: 12345678, raw_message: '吵架的话' };
  await rt.handleGroupMessage(msg(900000, '[CQ:reply,id=5555]/禁言 3d 吵架', 'admin'));
  assert.deepEqual(bot.actions('delete_msg').at(-1)!.params, { message_id: 5555 });
  assert.deepEqual(bot.actions('set_group_ban').at(-1)!.params, { group_id: Number(GROUP), user_id: 12345678, duration: 3 * 86400 });
  assert.equal(store.strikesOf(GROUP, '12345678')[0].rule, '吵架');
});

test('kick needs a confirmation code from staff', async () => {
  const { bot, rt } = setup();
  await rt.handleGroupMessage(msg(900000, '/踢 [CQ:at,qq=12345678] 广告 拉黑', 'owner'));
  assert.equal(bot.actions('set_group_kick').length, 0);
  const code = /确认 (\d{4})/.exec(bot.sent().at(-1)!.text)![1];
  await rt.handleGroupMessage(msg(900000, '/确认 0000', 'owner'));
  assert.equal(bot.actions('set_group_kick').length, 0);
  // The wrong code consumed nothing; issue the right one.
  await rt.handleGroupMessage(msg(900000, `/确认 ${code}`, 'owner'));
  assert.deepEqual(bot.actions('set_group_kick')[0].params, { group_id: Number(GROUP), user_id: 12345678, reject_add_request: true });
});

test('reports require a quote, are rate limited, and do not repost offending text', async () => {
  const { bot, rt } = setup();
  await rt.handleGroupMessage(msg(123123, '/举报 他骂人'));
  assert.match(bot.sent().at(-1)!.text, /引用/);
  bot.messages['7001'] = { user_id: 12345678, raw_message: '加v: zzz99999' };
  for (let i = 0; i < 3; i++) await rt.handleGroupMessage(msg(123123, '[CQ:reply,id=7001]/举报 引流'));
  const adminMsgs = bot.sent().filter((s) => s.group === 99887766);
  assert.equal(adminMsgs.length, 2);
  assert.ok(adminMsgs.every((s) => !s.text.includes('zzz99999')));
  assert.match(bot.sent().at(-1)!.text, /太频繁/);
});

test('failed actions are audited as failures and warn admins once', async () => {
  const { bot, rt, store } = setup();
  bot.failActions.add('delete_msg');
  bot.failActions.add('set_group_ban');
  await rt.handleGroupMessage(msg(321321, '加v: abc12345'));
  await rt.handleGroupMessage(msg(321322, '加v: abc12346'));
  assert.ok(store.state.audit.some((a) => !a.ok && a.error === 'no permission'));
  const warnings = bot.sent().filter((s) => /确认机器人是该群管理员/.test(s.text));
  assert.equal(warnings.length, 1);
});

test('state persists and reloads', async () => {
  const { dir, rt } = setup();
  await rt.handleGroupMessage(msg(135791, '加v: abc12345'));
  const again = new ModerationStore(path.join(dir, 'moderation.json'), path.join(dir, 'state.json'));
  again.load();
  assert.equal(again.configFor(GROUP)?.mode, 'enforce');
  assert.equal(again.strikesOf(GROUP, '135791').length, 1);
});
