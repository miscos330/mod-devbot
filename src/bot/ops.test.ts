import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CommunityRuntime } from './communityRuntime';
import { joinAnswerOk, parseOpsCommand, rawTextKeepLines, sanitizeSchedules, scheduleDue } from './ops';
import { ModEntry } from './types';
import { shanghaiNow } from './time';

const TODAY = '2026-12-11'; // a Friday
const PLAYER = '700000001';
const ADMIN = '700000002';

const MOD: ModEntry = {
  id: 'demo-mod',
  game: 'tw3k',
  name: 'Demo Mod',
  source: { type: 'local', path: '/nowhere' },
  include: [],
  exclude: [],
  namespacePrefix: '',
  faqPath: 'README.md',
} as ModEntry;

test('parseOpsCommand reads announcement, join and review commands', () => {
  assert.deepEqual(parseOpsCommand('/公告 发 全体 今晚 8 点更新\n记得重开存档', TODAY), {
    kind: 'announce',
    target: undefined,
    action: 'send',
    atAll: true,
    text: '今晚 8 点更新\n记得重开存档',
  });
  assert.deepEqual(parseOpsCommand('/公告 宋元明 定时 周日 8:00 群规提醒', TODAY), {
    kind: 'announce',
    target: '宋元明',
    action: 'schedule',
    when: { type: 'weekly', weekday: 0 },
    time: '08:00',
    atAll: false,
    text: '群规提醒',
  });
  const every = parseOpsCommand('/公告 定时 每3天 20:00 全体 安装说明', TODAY);
  assert.equal(every?.kind === 'announce' && every.action === 'schedule' && every.atAll, true);
  assert.deepEqual(every?.kind === 'announce' && every.action === 'schedule' && every.when, {
    type: 'every',
    days: 3,
    startDate: TODAY,
  });
  assert.deepEqual(parseOpsCommand('/公告 删 2', TODAY), { kind: 'announce', target: undefined, action: 'delete', id: 2 });
  assert.equal(parseOpsCommand('/公告 定时 明天 20:00 x', TODAY)?.kind, 'invalid');
  assert.equal(parseOpsCommand('/公告 发', TODAY)?.kind, 'invalid');
  assert.deepEqual(parseOpsCommand('/入群 关键词 宋元明，元末 全战', TODAY), {
    kind: 'join',
    target: undefined,
    action: 'keywords',
    keywords: ['宋元明', '元末', '全战'],
  });
  assert.deepEqual(parseOpsCommand('/拒绝 J12 广告号', TODAY), { kind: 'review', approve: false, ref: '12', reason: '广告号' });
  assert.equal(parseOpsCommand('/公告栏', TODAY), null);
  assert.equal(parseOpsCommand('今晚 /公告 发 x', TODAY), null);
});

test('rawTextKeepLines keeps line breaks and drops CQ codes', () => {
  assert.equal(rawTextKeepLines('[CQ:reply,id=5]/公告 发 第一行 \r\n第二行 &#91;重要&#93;'), '/公告 发 第一行\n第二行 [重要]');
});

test('scheduleDue honours weekday, interval and the two-hour window', () => {
  const [weekly, every] = sanitizeSchedules(
    [
      { id: 1, when: { type: 'weekly', weekday: 0 }, time: '20:00', text: 'a' },
      { id: 2, when: { type: 'every', days: 3, startDate: TODAY }, time: '20:00', text: 'b' },
      { id: 3, when: { type: 'weekly', weekday: 9 }, time: '20:00', text: 'bad weekday' },
    ],
    TODAY
  );
  const at = (iso: string) => new Date(iso);
  assert.equal(scheduleDue(weekly, at('2026-12-13T12:05:00Z'), undefined), true); // Sunday 20:05 CST
  assert.equal(scheduleDue(weekly, at('2026-12-13T12:05:00Z'), '2026-12-13'), false);
  assert.equal(scheduleDue(weekly, at('2026-12-12T12:05:00Z'), undefined), false); // Saturday
  assert.equal(scheduleDue(weekly, at('2026-12-13T14:30:00Z'), undefined), false); // 22:30, window over
  assert.equal(scheduleDue(every, at('2026-12-14T12:00:00Z'), undefined), true);
  assert.equal(scheduleDue(every, at('2026-12-15T12:00:00Z'), undefined), false);
});

test('joinAnswerOk reads only the answer part of the request comment', () => {
  assert.equal(joinAnswerOk('问题：本群讨论的模组叫什么名字？\n答案：宋元明风云', ['宋元明']), true);
  assert.equal(joinAnswerOk('问题：本群讨论的模组叫什么名字？\n答案：不知道', ['模组']), false);
  assert.equal(joinAnswerOk('答案：eu5 凤凰', ['EU5']), true);
  assert.equal(joinAnswerOk('', ['x']), false);
});

// ---------------------------------------------------------------------------
// Runtime

const GROUP = '600000001';
const ADMIN_GROUP = '600000009';

class FakeBot {
  calls: { action: string; params: Record<string, any> }[] = [];
  atAllLeft = 10;
  failRequest = false;
  online = true;
  failSend = false;
  async callAction(action: string, params: Record<string, any>) {
    this.calls.push({ action, params });
    if (action === 'get_status') return { data: { online: this.online, good: true } };
    if (action === 'send_group_msg' && this.failSend) throw new Error('Direct client not logged in');
    if (action === 'get_group_at_all_remain') {
      return { data: { can_at_all: true, remain_at_all_count_for_group: 20, remain_at_all_count_for_uin: this.atAllLeft } };
    }
    if (action === 'get_stranger_info') return { data: { nickname: '路人甲' } };
    if (action === 'set_group_add_request' && this.failRequest) throw new Error('expired');
    return { status: 'ok', retcode: 0 };
  }
  sent(group?: string) {
    return this.calls.filter((c) => c.action === 'send_group_msg' && (!group || String(c.params.group_id) === group)).map((c) => String(c.params.message));
  }
  of(action: string) {
    return this.calls.filter((c) => c.action === action).map((c) => c.params);
  }
}

function runtime(groupCfg: Record<string, unknown> = {}, fetchImpl?: typeof fetch, kicked: string[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbot-ops-'));
  const configFile = path.join(dir, 'community.json');
  fs.writeFileSync(configFile, JSON.stringify({ groups: [{ groupId: GROUP, announce: { enabled: false }, ...groupCfg }] }));
  const bot = new FakeBot();
  const rt = new CommunityRuntime(
    bot,
    {
      config: () => ({ botName: '天命史官', botSelfQq: '700000099' }) as any,
      mods: () => [MOD],
      groups: () => [
        { groupId: GROUP, name: '宋元明风云交流群', modIds: [MOD.id], role: 'public', aiMaxPerMin: 6 },
        { groupId: ADMIN_GROUP, name: '机器人管理群', modIds: [MOD.id], role: 'internal', aiMaxPerMin: 6 },
      ],
      moderation: {
        isModerator: () => false,
        adminGroupOf: (g) => (g === GROUP ? ADMIN_GROUP : undefined),
        wasKicked: (_g, qq) => kicked.includes(qq),
      },
    },
    { configFile, stateFile: path.join(dir, 'state.json'), wikiBaseDir: path.join(dir, 'wikis') },
    fetchImpl
  );
  rt.load();
  return { rt, bot, configFile };
}

const msg = (raw: string, role = 'member', group = GROUP, user = PLAYER) => ({
  group_id: Number(group),
  user_id: Number(user),
  message_id: 7,
  raw_message: raw,
  sender: { role },
});

test('staff schedule announcements; players cannot; edits persist to community.json', async () => {
  const { rt, bot, configFile } = runtime();
  assert.equal(await rt.handleGroupMessage(msg('/公告 定时 周日 20:00 群规提醒')), true);
  assert.equal(bot.sent().length, 0); // a player's command is swallowed silently

  await rt.handleGroupMessage(msg('/公告 定时 周日 20:00 群规提醒\n第二行', 'admin', GROUP, ADMIN));
  assert.match(bot.sent()[0], /已添加本群定时公告 #1：每周日 20:00/);
  const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.equal(saved.groups[0].schedules[0].text, '群规提醒\n第二行');

  await rt.handleGroupMessage(msg('/公告 停 1', 'owner', GROUP, ADMIN));
  await rt.handleGroupMessage(msg('/公告 列表', 'owner', GROUP, ADMIN));
  assert.match(bot.sent().at(-1)!, /#1 每周日 20:00（已停）：群规提醒 第二行/);

  await rt.handleGroupMessage(msg('/公告 开 1', 'owner', GROUP, ADMIN));
  await rt.runSchedules(new Date('2026-12-13T12:01:00Z'));
  await rt.runSchedules(new Date('2026-12-13T12:30:00Z'));
  assert.equal(bot.sent().filter((t) => t === '群规提醒\n第二行').length, 1);
});

test('the admin group targets a group by name; @全体 falls back to plain when the quota is gone', async () => {
  const { rt, bot } = runtime();
  await rt.handleGroupMessage(msg('/公告 列表', 'member', ADMIN_GROUP, ADMIN));
  assert.match(bot.sent(ADMIN_GROUP)[0], /请写目标群/);

  await rt.handleGroupMessage(msg('/公告 宋元明 发 全体 今晚更新', 'member', ADMIN_GROUP, ADMIN));
  assert.equal(bot.sent(GROUP)[0], '[CQ:at,qq=all] 今晚更新');
  assert.match(bot.sent(ADMIN_GROUP).at(-1)!, /已发到「宋元明风云交流群」（@全体成员）/);

  bot.atAllLeft = 0;
  await rt.handleGroupMessage(msg('/公告 宋元明 发 全体 再次更新', 'member', ADMIN_GROUP, ADMIN));
  assert.equal(bot.sent(GROUP)[1], '再次更新');
  assert.match(bot.sent(ADMIN_GROUP).at(-1)!, /次数已用完/);

  // A normal group cannot reach into another group.
  await rt.handleGroupMessage(msg('/公告 机器人 发 hi', 'admin', GROUP, ADMIN));
  assert.match(bot.sent(GROUP).at(-1)!, /只有在机器人管理群里/);
});

test('join requests: right answer approves, wrong answer goes to review, kicked users are refused', async () => {
  const { rt, bot } = runtime({ joinVerify: { enabled: true, keywords: ['宋元明', '全战'] } }, undefined, ['700000666']);
  const req = (user: string, comment: string, flag: string) => ({
    post_type: 'request',
    request_type: 'group',
    sub_type: 'add',
    group_id: Number(GROUP),
    user_id: Number(user),
    comment,
    flag,
  });
  await rt.handleRequest(req('700000011', '问题：模组叫什么？\n答案：宋元明风云', 'f1'));
  assert.deepEqual(bot.of('set_group_add_request')[0], { flag: 'f1', sub_type: 'add', approve: true });

  await rt.handleRequest(req('700000666', '答案：宋元明', 'f2'));
  assert.equal(bot.of('set_group_add_request')[1].approve, false);

  await rt.handleRequest(req('700000012', '答案：随便', 'f3'));
  assert.equal(bot.of('set_group_add_request').length, 2);
  const notice = bot.sent(ADMIN_GROUP)[0];
  assert.match(notice, /【入群待审 J1】宋元明风云交流群/);
  assert.match(notice, /路人甲（700000012）/);
  assert.match(notice, /回答：随便/);

  await rt.handleGroupMessage(msg('/拒绝 J1 回答无关', 'member', ADMIN_GROUP, ADMIN));
  assert.deepEqual(bot.of('set_group_add_request')[2], { flag: 'f3', sub_type: 'add', approve: false, reason: '回答无关' });
  assert.match(bot.sent(ADMIN_GROUP).at(-1)!, /已拒绝 J1：路人甲（700000012），理由：回答无关/);
  await rt.handleGroupMessage(msg('/通过 J1', 'member', ADMIN_GROUP, ADMIN));
  assert.match(bot.sent(ADMIN_GROUP).at(-1)!, /没有待审的 J1/);

  // Verification off: requests are left to QQ.
  await rt.handleGroupMessage(msg('/入群 关', 'owner', GROUP, ADMIN));
  await rt.handleRequest(req('700000013', '答案：宋元明', 'f4'));
  assert.equal(bot.of('set_group_add_request').length, 3);
});

test('Steam updates: first sight is remembered, later updates post once with @全体', async () => {
  let updated = 1000;
  const fetchImpl = (async (url: string, init: any) => {
    if (String(url).includes('/changelog/')) {
      return new Response(
        `<p id="1700000000">旧说明</p><p id="${updated}">【v2 更新】<br><ul class="bb_ul"><li><b>新增</b>剧本 &amp; 势力<br></li></ul><hr></hr><br><b>v2</b> English</p>`
      );
    }
    assert.equal(String(init.body.get('publishedfileids[0]')), '1234567890');
    return new Response(
      JSON.stringify({
        response: { publishedfiledetails: [{ publishedfileid: '1234567890', result: 1, title: 'Demo Mod', time_updated: updated }] },
      })
    );
  }) as unknown as typeof fetch;
  const { rt, bot } = runtime({ steamItems: ['1234567890', 'not-an-id'], updateAtAll: true }, fetchImpl);
  await rt.pollSteam();
  assert.equal(bot.sent().length, 0);
  await rt.pollSteam();
  assert.equal(bot.sent().length, 0);
  updated = 1800000000;
  await rt.pollSteam();
  assert.equal(bot.sent().length, 1);
  assert.match(bot.sent()[0], /^\[CQ:at,qq=all\] 【创意工坊更新】\nDemo Mod（2027\/01\/15 16:00）/);
  assert.match(bot.sent()[0], /filedetails\/changelog\/1234567890/);
  assert.match(bot.sent()[0], /【v2 更新】\n• 新增剧本 & 势力\n原文：/);
  assert.doesNotMatch(bot.sent()[0], /English|旧说明/);
});

test('Steam change notes: matched by update time, Chinese half only, long notes clipped', async () => {
  const { parseSteamChangeNote, buildSteamUpdateNotice, MAX_CHANGE_NOTE } = await import('./ops');
  const html = '<p id="111">old</p><p id="222">【标题】<br>第一段<br><br><ul class="bb_ul"><li><b>甲</b>：一 &lt;二&gt;<br></li><li>乙</li></ul><b>已知</b>：无<br><br><hr></hr><br>English part</p>';
  assert.equal(parseSteamChangeNote(html, 222), '【标题】\n第一段\n• 甲：一 <二>\n• 乙\n已知：无');
  assert.equal(parseSteamChangeNote(html, 333), '');
  assert.equal(parseSteamChangeNote('<p id="9"><hr></hr>only english</p>', 9), 'only english');
  const long = buildSteamUpdateNotice([{ id: '1234567890', title: 'Demo Mod', timeUpdated: 1800000000, notes: '字'.repeat(MAX_CHANGE_NOTE + 50) }]);
  assert.match(long, new RegExp(`字{${MAX_CHANGE_NOTE}}…\n完整说明：https://steamcommunity.com/sharedfiles/filedetails/changelog/1234567890`));
  const bare = buildSteamUpdateNotice([{ id: '1234567890', title: 'Demo Mod', timeUpdated: 1800000000 }]);
  assert.match(bare, /\n更新说明：https:/);
});

test('rotation: staff set interval, time and @全体; the timed message then @全体成员', async () => {
  const TODAY = shanghaiNow(new Date()).date;
  assert.deepEqual(parseOpsCommand('/公告 轮播 每天 20:00 全体', TODAY), { kind: 'announce', target: undefined, action: 'rotation', everyDays: 1, time: '20:00', atAll: true });
  assert.deepEqual(parseOpsCommand('/公告 宋元明 轮播 不@', TODAY), { kind: 'announce', target: '宋元明', action: 'rotation', atAll: false });
  assert.deepEqual(parseOpsCommand('/公告 轮播 关', TODAY), { kind: 'announce', target: undefined, action: 'rotation', on: false });
  assert.equal(parseOpsCommand('/公告 轮播', TODAY)?.kind, 'invalid');
  assert.equal(parseOpsCommand('/公告 轮播 周日', TODAY)?.kind, 'invalid'); // rotation runs every N days, not weekly

  const { rt, bot, configFile } = runtime();
  await rt.handleGroupMessage(msg('/公告 轮播 每天 20:00 全体', 'admin', GROUP, ADMIN));
  assert.match(bot.sent(GROUP).at(-1)!, /轮播公告已开启（每天 20:00，@全体成员）/);
  const saved = JSON.parse(fs.readFileSync(configFile, 'utf8')).groups[0].announce;
  assert.deepEqual({ enabled: saved.enabled, everyDays: saved.everyDays, time: saved.time, atAll: saved.atAll, startDate: saved.startDate }, { enabled: true, everyDays: 1, time: '20:00', atAll: true, startDate: TODAY });

  const before = bot.sent(GROUP).length;
  await rt.runAnnouncements(new Date(`${TODAY}T12:00:00Z`)); // 20:00 Shanghai
  const posted = bot.sent(GROUP).slice(before);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /^\[CQ:at,qq=all\] /);
});

test('Bilibili uploads: first sight is remembered, retries 412, posts only new matching titles', async () => {
  const { parseBiliArchives, biliTitleMatches, buildBiliVideoNotice, sanitizeBiliWatch } = await import('./ops');
  assert.equal(sanitizeBiliWatch({ uid: 'abc' }), null);
  assert.deepEqual(sanitizeBiliWatch({ uid: 12345, keywords: ['EU5', ' ', 'EU5', '欧陆风云5'], atAll: 1 }), { uid: '12345', keywords: ['EU5', '欧陆风云5'], atAll: false });
  assert.equal(biliTitleMatches('【欧陆风云5】凤凰计划', ['eu5', '欧陆风云5']), true);
  assert.equal(biliTitleMatches('【钢铁雄心4】破碎黎明', ['eu5', '欧陆风云5']), false);
  assert.deepEqual(parseBiliArchives({ code: -412 }), []);

  const archives = [
    { bvid: 'BV1aaaaaaaaa', title: '【钢铁雄心4】新视频', pubdate: 300, desc: '' },
    { bvid: 'BV1bbbbbbbbb', title: '【欧陆风云5】旧视频', pubdate: 100, desc: '旧' },
  ];
  let refusals = 0;
  const fetchImpl = (async (url: string, init: any) => {
    assert.match(String(url), /recArchivesByKeywords\?mid=12345&/);
    assert.match(init.headers.Referer, /space\.bilibili\.com\/12345/);
    if (refusals > 0) {
      refusals--;
      return new Response('<html>412</html>', { status: 412 });
    }
    return new Response(JSON.stringify({ code: 0, data: { archives } }));
  }) as unknown as typeof fetch;
  const { rt, bot } = runtime({ bili: { uid: '12345', keywords: ['欧陆风云5'], atAll: false } }, fetchImpl);
  rt.biliRetryMs = 0;

  await rt.pollBili(); // first sight
  assert.equal(bot.sent(GROUP).length, 0);

  archives.unshift({ bvid: 'BV1ccccccccc', title: '【欧陆风云5】凤凰计划｜新剧本', pubdate: 400, desc: '第一行\n\n第二行' });
  refusals = 2; // two 412s, third attempt succeeds
  await rt.pollBili();
  const sent = bot.sent(GROUP);
  assert.equal(sent.length, 1);
  assert.equal(sent[0], '【B站新视频】\n【欧陆风云5】凤凰计划｜新剧本\n第一行\n第二行\nhttps://www.bilibili.com/video/BV1ccccccccc');

  await rt.pollBili(); // nothing new
  refusals = 3; // every attempt refused: no post, and the caller is told to retry sooner
  assert.equal(await rt.pollBili(), false);
  assert.equal(await rt.pollBili(), true);
  assert.equal(bot.sent(GROUP).length, 1);

  assert.match(buildBiliVideoNotice([{ bvid: 'BV1ddddddddd', title: 't', pubdate: 1, desc: '字'.repeat(200) }]), /字{120}…\nhttps/);
});

test('QQ account offline: scheduled posts wait; a failed video post is retried', async () => {
  const archives = [{ bvid: 'BV1aaaaaaaaa', title: '【欧陆风云5】旧', pubdate: 100, desc: '' }];
  const fetchImpl = (async () => new Response(JSON.stringify({ code: 0, data: { archives } }))) as unknown as typeof fetch;
  const { rt, bot } = runtime({ bili: { uid: '12345', keywords: [], atAll: false } }, fetchImpl);
  rt.biliRetryMs = 0;
  await rt.pollBili(); // first sight

  archives.unshift({ bvid: 'BV1bbbbbbbbb', title: '【欧陆风云5】新', pubdate: 200, desc: '' });
  bot.failSend = true;
  assert.equal(await rt.pollBili(), false, 'a post that was not delivered is not done');
  bot.failSend = false;
  const tries = bot.sent(GROUP).length;
  await rt.pollBili();
  await rt.pollBili();
  assert.equal(bot.sent(GROUP).slice(tries).filter((m) => m.includes('BV1bbbbbbbbb')).length, 1, 'retried and delivered once');

  bot.online = false;
  const before = bot.calls.length;
  await rt.tick(new Date());
  assert.ok(bot.calls.slice(before).every((c) => c.action === 'get_status'), 'nothing is sent or polled while offline');
});
