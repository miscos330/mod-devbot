import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  announcementDue,
  buildPlayerReply,
  buildReleaseNotice,
  cleanLocText,
  modLinks,
  releaseHighlights,
  sanitizeCommunityConfig,
  shanghaiNow,
  wikiPickPages,
} from './community';
import { CommunityRuntime, buildIssueBody } from './communityRuntime';
import { githubSlug, headingAnchor, parseWikiPage, searchWiki, stripInlineMarkdown, wikiPageUrl } from './wiki';
import { BugTicket, KnowledgeHit, ModEntry } from './types';

const SLUG = 'miscos330/OEBYZ-Phoenix';
const MOD: ModEntry = {
  id: 'oebyz-phoenix',
  game: 'eu5',
  name: 'OEBYZ-Phoenix',
  source: { type: 'git', repo: SLUG },
  include: [],
  exclude: [],
  namespacePrefix: 'byz_',
  faqPath: 'README.md',
};

const INSTALL_PAGE = `> 本页适用版本：**v139.5**

## 安装

手动安装：

1. 从 [GitHub Releases](https://example.com) 下载压缩包。
2. 解压到 \`文档\\Paradox Interactive\\Europa Universalis V\\mod\\\`。
3. 在启动器里启用。

![图](images/a.png)

## 加载顺序

| 顺序 | 模组 |
|---|---|
| 1 | **主模组** |
`;

const ROME_PAGE = `第四罗马是 1444 开局的拜占庭可选路线，见 [[东罗马玩法]]。

## 1444.11.11 开局（推荐）

在 1444 开局扮演拜占庭，开局第 2 天会弹出事件。
\`\`\`
code that must not be indexed
\`\`\`
`;

function sections() {
  return [
    ...parseWikiPage(INSTALL_PAGE, '安装与加载顺序', MOD.id, SLUG),
    ...parseWikiPage(ROME_PAGE, '第四罗马', MOD.id, SLUG),
    ...parseWikiPage('# Fourth Rome\n\nPlay Byzantium in 1444.', 'Fourth-Rome-en', MOD.id, SLUG),
    ...parseWikiPage('- [[首页|Home]]', '_Sidebar', MOD.id, SLUG),
  ];
}

test('github slugs parse from short names and URLs only', () => {
  assert.equal(githubSlug('miscos330/OEBYZ-Phoenix'), SLUG);
  assert.equal(githubSlug('https://github.com/miscos330/OEBYZ-Phoenix.git'), SLUG);
  assert.equal(githubSlug('/local/path'), null);
  assert.equal(githubSlug('https://gitlab.com/a/b'), null);
});

test('markdown is reduced to readable text; fences, images and the sidebar are dropped', () => {
  const s = sections();
  assert.ok(!s.some((x) => x.page === '_Sidebar'));
  assert.ok(!s.some((x) => x.lines.some((l) => l.includes('code that must not'))));
  const install = s.find((x) => x.heading === '安装')!;
  assert.deepEqual(install.lines, [
    '手动安装：',
    '1. 从 GitHub Releases 下载压缩包。',
    '2. 解压到 文档\\Paradox Interactive\\Europa Universalis V\\mod\\。',
    '3. 在启动器里启用。',
  ]);
  assert.deepEqual(s.find((x) => x.heading === '加载顺序')!.lines, ['顺序 | 模组', '1 | 主模组']);
  assert.equal(stripInlineMarkdown('见 [[首页|Home]] 和 **粗体**'), '见 首页 和 粗体');
  assert.equal(s.find((x) => x.page === 'Fourth-Rome-en')!.lang, 'en');
});

test('anchors follow GitHub rules and long CJK anchors are dropped from links', () => {
  assert.equal(headingAnchor('1444.11.11 开局（推荐）'), '14441111-开局推荐');
  assert.match(wikiPageUrl(SLUG, '第四罗马', '短'), /#%E7%9F%AD$/);
  assert.doesNotMatch(wikiPageUrl(SLUG, 'x', '这是一个非常非常非常长的中文标题会让链接变得很长很长'), /#/);
});

test('wiki search ignores question filler and keeps the list under a bare label', () => {
  const hits = searchWiki('请问怎么安装？', sections());
  assert.equal(hits[0].section.heading, '安装');
  assert.equal(hits[0].excerpt[0], '手动安装：');
  assert.equal(hits[0].excerpt.length, 4);
  assert.equal(searchWiki('1444 拜占庭怎么玩', sections())[0].section.page, '第四罗马');
  assert.equal(searchWiki('Fourth Rome', sections())[0].section.lang, 'en');
  assert.deepEqual(searchWiki('哪些 如何', sections()), []);
});

test('player reply: wiki first, then cleaned in-game text, never script or paths', () => {
  const links = modLinks([MOD], new Set([MOD.id]));
  const wiki = buildPlayerReply('安装', searchWiki('安装', sections()), [], links);
  assert.match(wiki, /^【安装与加载顺序 › 安装】/);
  assert.match(wiki, /详细：https:\/\/github\.com\/miscos330\/OEBYZ-Phoenix\/wiki\//);

  const hit: KnowledgeHit = {
    modId: MOD.id,
    modName: MOD.name,
    game: 'eu5',
    sourceType: 'localization',
    filePath: 'main_menu/localization/simp_chinese/oe_plat_l_simp_chinese.yml',
    line: 128,
    title: 'oe_plat.8.d → §Y克里特§!与塞浦路斯 #T 东地中海#! 的 [Root.GetName] 明珠$VAL$',
    snippet: '',
    score: 5,
    matchedKey: 'oe_plat.8.d',
    relatedScript: { id: 'oe_plat.8', filePath: 'in_game/events/oe_plat_events.txt', startLine: 230, endLine: 254, code: 'oe_plat.8 = {' } as any,
  };
  const loc = buildPlayerReply('塞浦路斯', [], [hit], links);
  assert.match(loc, /• \[事件\] 克里特与塞浦路斯 东地中海 的 明珠/);
  assert.doesNotMatch(loc, /oe_plat|\.txt|\.yml|=/);

  const none = buildPlayerReply('不存在', [], [], links);
  assert.match(none, /没找到「不存在」/);
  assert.match(none, /#bug/);
});

test('Paradox markup is stripped from localisation text', () => {
  assert.equal(cleanLocText('§G涨§!了 #Y 金币#! $amount$ [ROOT.GetName]\\n下一行'), '涨了 金币 下一行');
});

test('announcements fire once per slot day inside a two-hour window (Shanghai time)', () => {
  const cfg = { enabled: true, everyDays: 3, time: '20:00', startDate: '2026-12-10', atAll: false };
  const at = (iso: string) => new Date(iso);
  assert.equal(shanghaiNow(at('2026-12-10T12:05:00Z')).date, '2026-12-10');
  assert.equal(announcementDue(cfg, at('2026-12-10T11:59:00Z'), undefined), false); // 19:59
  assert.equal(announcementDue(cfg, at('2026-12-10T12:00:00Z'), undefined), true); // 20:00
  assert.equal(announcementDue(cfg, at('2026-12-10T12:30:00Z'), '2026-12-10'), false);
  assert.equal(announcementDue(cfg, at('2026-12-10T14:30:00Z'), undefined), false); // 22:30, too late
  assert.equal(announcementDue(cfg, at('2026-12-11T12:00:00Z'), '2026-12-10'), false);
  assert.equal(announcementDue(cfg, at('2026-12-13T12:00:00Z'), '2026-12-10'), true);
  assert.equal(announcementDue({ ...cfg, enabled: false }, at('2026-12-10T12:00:00Z'), undefined), false);
});

test('config sanitising defaults and clamps', () => {
  const c = sanitizeCommunityConfig(
    { groups: [{ groupId: '100000001', announce: { everyDays: 99, time: '25:00' } }, { groupId: 'x' }], issues: { enabled: true, modIds: ['a'] } },
    '2026-12-10'
  );
  assert.equal(c.groups.length, 1);
  assert.deepEqual(c.groups[0].announce, { enabled: true, everyDays: 30, time: '20:00', startDate: '2026-12-10', atAll: false });
  assert.equal(c.groups[0].welcome, true);
  assert.deepEqual(c.issues, { enabled: true, modIds: ['a'] });
});

test('release notes keep bullets, drop markdown, and link the release', () => {
  const body = '## 改动\n- **法国大革命**加强\n- 修复 [链接](http://x) 问题\n\n其他说明';
  assert.deepEqual(releaseHighlights(body), ['法国大革命加强', '修复 链接 问题']);
  const text = buildReleaseNotice('OEBYZ-Phoenix', {
    tag: 'v139.6',
    name: '凤凰计划测试版 Phoenix Beta v139.6',
    body,
    url: 'https://github.com/x/y/releases/tag/v139.6',
    publishedAt: '2026-12-11T08:00:00Z',
    prerelease: true,
  });
  assert.match(text, /^【OEBYZ-Phoenix 新版本】v139\.6 凤凰计划测试版/);
  assert.match(text, /2026-12-11，测试版/);
  assert.match(text, /详情：https:\/\/github\.com\/x\/y\/releases\/tag\/v139\.6$/);
});

test('wiki picks skip changelog-style pages', () => {
  const picks = wikiPickPages([
    ...sections(),
    ...parseWikiPage('改了很多', 'v139.2新机制：瘦身', MOD.id, SLUG),
    ...parseWikiPage('历史', '更新日志', MOD.id, SLUG),
  ]);
  assert.deepEqual(picks.map((p) => p.page).sort(), ['安装与加载顺序', '第四罗马']);
});

test('issue body carries the report but no reporter identity', () => {
  const t: BugTicket = {
    id: 'BUG-007',
    modId: MOD.id,
    game: 'eu5',
    title: '完成使命后闪退',
    status: 'open',
    severity: 'critical',
    reportsCount: 1,
    modVersion: 'v139.5',
    gameVersion: 'EU5 1.4.9',
    countryOrYear: '1444 拜占庭',
    reproSteps: '完成使命',
    description: '完成使命后闪退',
    suspectedFiles: [],
    logExcerpt: '[error] C:\\Users\\alice\\Documents\\Paradox Interactive\\x.txt line 3',
    reporterQq: '20000001',
    reporterName: '你猜',
    createdAt: '',
    updatedAt: '',
  };
  const body = buildIssueBody(t);
  assert.doesNotMatch(body, /20000001|你猜|alice/);
  assert.match(body, /工单 BUG-007/);
  assert.match(body, /### 日志摘录/);
});

// ---------------------------------------------------------------------------
// Runtime

class FakeBot {
  sent: { group: unknown; text: string }[] = [];
  async callAction(action: string, params: Record<string, unknown>) {
    if (action === 'send_group_msg') this.sent.push({ group: params.group_id, text: String(params.message) });
    return { status: 'ok', retcode: 0 };
  }
}

function runtime(fetchImpl?: typeof fetch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbot-community-'));
  fs.writeFileSync(
    path.join(dir, 'community.json'),
    JSON.stringify({ groups: [{ groupId: '100000001', announce: { startDate: '2026-12-10' } }] })
  );
  const bot = new FakeBot();
  const rt = new CommunityRuntime(
    bot,
    {
      config: () => ({ botName: '天命史官', botSelfQq: '10086001' }) as any,
      mods: () => [MOD],
      groups: () => [{ groupId: '100000001', name: '凤凰计划', modIds: [MOD.id], role: 'public', aiMaxPerMin: 6 }],
    },
    { configFile: path.join(dir, 'community.json'), stateFile: path.join(dir, 'state.json'), wikiBaseDir: path.join(dir, 'wikis') },
    fetchImpl
  );
  rt.load();
  rt.setWikiSections(MOD.id, sections());
  return { rt, bot, dir };
}

const ev = (raw: string) => ({ group_id: 100000001, user_id: 111111, message_id: 42, raw_message: raw });

test('/帮助 posts the guide once per minute; /wiki searches; other text falls through', async () => {
  const { rt, bot } = runtime();
  assert.equal(await rt.handleGroupMessage(ev('/帮助')), true);
  assert.equal(await rt.handleGroupMessage(ev('/帮助')), true);
  assert.equal(bot.sent.length, 1);
  assert.match(bot.sent[0].text, /使用说明[\s\S]*\/wiki 关键词[\s\S]*OEBYZ-Phoenix Wiki：https:\/\/github\.com\/miscos330\/OEBYZ-Phoenix\/wiki/);

  await rt.handleGroupMessage(ev('/wiki 安装'));
  assert.match(bot.sent[1].text, /^\[CQ:reply,id=42\]【安装与加载顺序 › 安装】/);
  await rt.handleGroupMessage(ev('/wiki'));
  assert.match(bot.sent[2].text, /Wiki 目录/);
  assert.equal(await rt.handleGroupMessage(ev('/查 安装')), false);
  assert.equal(await rt.handleGroupMessage({ ...ev('/帮助'), group_id: 123456 }), false);
});

test('welcome batches joins in a group into one message', async () => {
  const { rt, bot } = runtime();
  rt.handleNotice({ notice_type: 'group_increase', group_id: 100000001, user_id: 1001 });
  rt.handleNotice({ notice_type: 'group_increase', group_id: 100000001, user_id: 1002 });
  rt.handleNotice({ notice_type: 'group_increase', group_id: 100000001, user_id: 10086001 });
  rt.handleNotice({ notice_type: 'group_increase', group_id: 123456, user_id: 1003 });
  await rt.flushWelcome('100000001');
  rt.stop();
  assert.equal(bot.sent.length, 1);
  assert.match(bot.sent[0].text, /\[CQ:at,qq=1001\] \[CQ:at,qq=1002\]/);
  assert.doesNotMatch(bot.sent[0].text, /10086001/);
  assert.match(bot.sent[0].text, /\/帮助/);
});

test('scheduled announcements rotate help -> bug guide -> wiki pick and persist', async () => {
  const { rt, bot, dir } = runtime();
  await rt.runAnnouncements(new Date('2026-12-10T12:01:00Z'));
  await rt.runAnnouncements(new Date('2026-12-10T12:30:00Z')); // same day: nothing
  await rt.runAnnouncements(new Date('2026-12-13T12:01:00Z'));
  await rt.runAnnouncements(new Date('2026-12-16T12:01:00Z'));
  assert.equal(bot.sent.length, 3);
  assert.match(bot.sent[0].text, /使用说明/);
  assert.match(bot.sent[1].text, /怎么报 BUG/);
  assert.match(bot.sent[2].text, /Wiki 推荐阅读/);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(saved.announce['100000001'].lastDate, '2026-12-16');
});

test('release poll remembers the first release silently, then announces new ones', async () => {
  let releases = [{ tag_name: 'v1', name: '', body: '- a', html_url: 'u1', published_at: '2026-12-01T00:00:00Z', draft: false, prerelease: false }];
  const fakeFetch = (async () => ({ ok: true, status: 200, json: async () => releases })) as unknown as typeof fetch;
  const { rt, bot } = runtime(fakeFetch);
  await rt.pollReleases();
  assert.equal(bot.sent.length, 0);
  releases = [
    ...releases,
    { tag_name: 'v2', name: '', body: '- 新内容', html_url: 'u2', published_at: '2026-12-02T00:00:00Z', draft: false, prerelease: false },
    { tag_name: 'v3-draft', name: '', body: '', html_url: 'u3', published_at: '2026-12-03T00:00:00Z', draft: true, prerelease: false },
  ];
  await rt.pollReleases();
  await rt.pollReleases();
  assert.equal(bot.sent.length, 1);
  assert.match(bot.sent[0].text, /新版本】v2/);
  assert.match(bot.sent[0].text, /• 新内容/);
});

test('issue sync is off without both config and token', () => {
  const { rt } = runtime();
  assert.equal(rt.issuesEnabledFor(MOD.id), false);
});

test('a single short bigram in a heading is not a wiki match', () => {
  const s = parseWikiPage('## 凤凰计划 · 历代交响原声\n\n官方音乐子模组。', '音乐', MOD.id, SLUG);
  assert.deepEqual(searchWiki('戈林 四年计划', s), []);
  assert.equal(searchWiki('凤凰计划 音乐', s).length, 1);
});

test('within a matching page, the section whose heading adds the asked-for word wins', () => {
  const s = parseWikiPage(
    '# 架空剧本\n\n架空剧本有两种玩法，独立架空剧本和架空线。\n\n## 怎样开启独立架空剧本\n\n1. 书签界面选 IF 一栏。\n\n## 四个独立架空剧本\n\n| 剧本 | 日期 |',
    '架空剧本',
    MOD.id,
    SLUG
  );
  assert.equal(searchWiki('目前都有哪些架空剧本，如何开启?', s)[0].section.heading, '怎样开启独立架空剧本');
});

test('overview questions get the wiki home intro; the licence page is never an answer', () => {
  const s = [
    ...parseWikiPage('> 本页适用版本：**v139.5**\n\n# 凤凰计划 Wiki\n\n《凤凰计划》是东罗马全时代重制模组。\n\n## 当前版本\n\n- v139.5', 'Home', MOD.id, SLUG),
    ...parseWikiPage('## 许可\n\n- 未经许可不得把模组内容用于其他作品。', '致谢与许可', MOD.id, SLUG),
    ...parseWikiPage('剧本说明。', '剧本与纪元', MOD.id, SLUG),
  ];
  const hits = searchWiki('目前我们模组都有哪些特色内容啊?', s);
  assert.equal(hits[0].section.page, 'Home');
  assert.deepEqual(hits[0].excerpt, ['《凤凰计划》是东罗马全时代重制模组。']);
  assert.equal(hits[1].section.page, '剧本与纪元');
  assert.deepEqual(searchWiki('许可', s), []);
  assert.equal(searchWiki('东罗马玩法有什么', s)[0]?.section.page ?? 'none', 'Home'); // topical word left -> normal search
});

// ---------------------------------------------------------------------------
// Event / option explanations

import { describeLocKey, explainEvent, parsePdx } from './scriptExplain';

const ARK_EVENT = `oe_pillars_settings.1 = {
    type = country_event
    title = oe_pillars_settings.1.t
    desc = oe_pillars_settings.1.d
    option = {
        name = oe_pillars_settings.1.food_on
        add_country_modifier = { modifier = oe_settings_food_support years = -1 mode = replace }
    }
    option = {
        name = oe_pillars_settings.1.open_ark
        ai_chance = { base = 0 }
        trigger = {
            tag = BYZ
            has_country_modifier = oe_discovery_of_the_ark
            has_ruler = yes
            NOT = { has_variable = oe_ark_opened }
        }
        custom_tooltip = OE_SETTINGS_OPEN_ARK_TT
        hidden_effect = {
            if = {
                limit = { tag = BYZ }
                set_variable = oe_ark_opened # once per game
                ruler = { save_scope_as = oe_ark_current_ruler }
                random_list = {
                    50 = { kill_character = scope:oe_ark_current_ruler }
                    50 = { scope:oe_ark_current_ruler = { add_character_modifier = { modifier = oe_obtained_holy_grail years = -1 } } }
                }
            }
        }
    }
}`;
const ARK_LOC: Record<string, string> = {
  'oe_pillars_settings.1.t': '帝国设置',
  'oe_pillars_settings.1.d': '此处用于调整本局游戏的功能开关。',
  'oe_pillars_settings.1.food_on': '获得食物修正',
  'oe_pillars_settings.1.open_ark': '打开约柜',
  OE_SETTINGS_OPEN_ARK_TT: '你真的要打开吗？',
  STATIC_MODIFIER_NAME_oe_discovery_of_the_ark: '发现约柜',
  STATIC_MODIFIER_NAME_oe_obtained_holy_grail: '获得圣杯',
  STATIC_MODIFIER_DESC_oe_obtained_holy_grail: '圣杯赐予持有者远超凡人的寿数。',
  STATIC_MODIFIER_NAME_oe_settings_food_support: '食物保障',
  STATIC_MODIFIER_DESC_oe_settings_food_support: '食物产出提高§G33%§!。',
};
const arkLoc = (k: string) => ARK_LOC[k];

test('Paradox script parses into nested key/op/value nodes, comments dropped', () => {
  const n = parsePdx('a = { b = 1 c >= "x y" # note\n d = { e } }');
  assert.deepEqual(n, [
    { key: 'a', op: '=', children: [
      { key: 'b', op: '=', value: '1' },
      { key: 'c', op: '>=', value: 'x y' },
      { key: 'd', op: '=', children: [{ key: 'e', op: '' }] },
    ] },
  ]);
});

test('an option is explained with its conditions and odds', () => {
  const text = explainEvent('oe_pillars_settings.1', ARK_EVENT, 'oe_pillars_settings.1.open_ark', arkLoc)!;
  assert.match(text, /^「打开约柜」是事件「帝国设置」里的一个选项。/);
  assert.match(text, /条件：仅限拜占庭；需要有「发现约柜」；有在位君主；每局只能选一次/);
  assert.match(text, /• 50% 概率：当前君主死亡/);
  assert.match(text, /• 50% 概率：君主获得「获得圣杯」（永久）：圣杯赐予持有者远超凡人的寿数。/);
  assert.doesNotMatch(text, /oe_|scope:|set_variable/);
});

test('an event title gets the description and every option summarised', () => {
  const text = explainEvent('oe_pillars_settings.1', ARK_EVENT, 'oe_pillars_settings.1.t', arkLoc)!;
  assert.match(text, /^事件「帝国设置」\n此处用于调整/);
  assert.match(text, /• 获得食物修正：国家获得「食物保障」（永久）：食物产出提高33%。/);
  assert.match(text, /• 打开约柜：50% 概率：当前君主死亡/);
});

test('named things get name plus in-game description', () => {
  assert.equal(describeLocKey('STATIC_MODIFIER_NAME_oe_settings_food_support', arkLoc), '「食物保障」（修正）：食物产出提高33%。');
  assert.equal(describeLocKey('oe_pillars_settings.1.food_on', arkLoc), null);
});

test('player reply reads the script when the question names it, and ignores passing words', () => {
  const links = modLinks([MOD], new Set([MOD.id]));
  const hit = (key: string, text: string, score: number): KnowledgeHit => ({
    modId: MOD.id, modName: MOD.name, game: 'eu5', sourceType: 'localization', filePath: 'x.yml', line: 1,
    title: `${key} → ${text}`, snippet: '', score, matchedKey: key,
    relatedScript: { id: 'oe_pillars_settings.1', filePath: 'in_game/events/x.txt', startLine: 1, endLine: 40, kind: 'event', code: ARK_EVENT },
  });
  const explain = (h: KnowledgeHit) => explainEvent('oe_pillars_settings.1', ARK_EVENT, h.matchedKey ?? "", arkLoc);
  const reply = buildPlayerReply('打开约柜会发生什么', [], [hit('oe_pillars_settings.1.open_ark', '打开约柜', 9), hit('noise', '帝国正当中兴，这段历史不会发生。', 2)], links, explain, '打开约柜');
  assert.match(reply, /50% 概率：当前君主死亡/);
  assert.doesNotMatch(reply, /中兴/);

  const passing = buildPlayerReply('架空剧本如何开启', [], [hit('oe_pillars_settings.1.food_on', '开启', 3)], links, explain, '架空剧本 开启');
  assert.doesNotMatch(passing, /是事件/);
});

test('script-value amounts read as plain words', async () => {
  const { amount } = await import('./scriptExplain');
  assert.equal(amount('220'), '+220');
  assert.equal(amount('-5'), '-5');
  assert.equal(amount('navy_tradition_mild_bonus'), '小幅增加');
  assert.equal(amount('prestige_large_penalty'), '大幅减少');
  assert.equal(amount('some_value'), '增加');
});

test('a rare name beats a common one, and a subsection counts its parent heading', () => {
  const s = [
    ...parseWikiPage(
      '## 1444：瓦尔纳次日\n\n### 东欧与草原\n\n| 国家 | 开局君主 |\n| 喀山汗国 | 兀鲁·穆罕默德汗 |\n| 大帐汗国 | 曲出·穆罕默德汗 |',
      '中世开局',
      MOD.id,
      SLUG
    ),
    ...parseWikiPage(
      '## 1644：甲申鼎革\n\n开局日期 1644 年 4 月 18 日。\n\n### 波斯与印度\n\n北方布哈拉汗国扼守丝路。\n\n| 国家 | 开局君主 |\n| 布哈拉汗国 | 纳兹尔·穆罕默德汗 |\n| 比贾布尔 | 穆罕默德·阿迪尔·沙阿 |\n\n### 东亚与中原\n\n| 大清 | 多尔衮 |',
      '近世开局',
      MOD.id,
      SLUG
    ),
    ...parseWikiPage('## 1644 开局\n\n开局时先进行甲申鼎革。', '局势总览', MOD.id, SLUG),
  ];
  const persia = s.find((x) => x.heading === '波斯与印度')!;
  assert.equal(persia.parent, '1644：甲申鼎革');
  assert.equal(s.find((x) => x.heading === '1644：甲申鼎革')!.parent, undefined);

  const byName = searchWiki('纳兹尔·穆罕默德汗', s);
  assert.equal(byName[0].section.heading, '波斯与印度');
  assert.ok(byName[0].excerpt.some((l) => l.includes('纳兹尔')));

  const byQuestion = searchWiki('1644开局布哈拉的君主是谁', s);
  assert.equal(byQuestion[0].section.page, '近世开局');
  assert.equal(byQuestion[0].section.heading, '波斯与印度');
});

test('a name answers with the table that lists it, not with pages that mention it in passing', () => {
  const s = [
    ...parseWikiPage(
      '## 中世至近世\n\n| 纪元 | 书签 | 看点 |\n| 1644 | 甲申鼎革 | 李自成兵临北京，清军在山海关外待机，吴三桂与南明诸镇各自抉择。 |',
      '剧本与纪元',
      MOD.id,
      SLUG
    ),
    ...parseWikiPage('## v70.0\n\n- 新增甲申鼎革事件链，吴三桂、李自成等人物登场。', '更新日志', MOD.id, SLUG),
    ...parseWikiPage(
      '## 1644：甲申鼎革\n\n### 东亚与中原\n\n| 国家 | 开局君主 | 开局看点 |\n| 大顺政权（CSH） | 大顺闯王·李自成 | 闯王定都西安。 |\n| 关宁军（WPX） | 关宁总兵·吴三桂 | 吴三桂手握关宁铁骑。 |\n\n### 西欧与中欧\n\n| 法兰西王国（FRA） | 路易十四 | 幼主在位。 |',
      '近世开局',
      MOD.id,
      SLUG
    ),
    ...parseWikiPage('## 军区\n\n军区是拜占庭的地方军政单位。', '东罗马玩法', MOD.id, SLUG),
  ];
  const hit = searchWiki('吴三桂', s)[0];
  assert.equal(hit.section.heading, '东亚与中原');
  assert.ok(hit.excerpt.some((l) => l.includes('关宁总兵·吴三桂')));
  assert.equal(searchWiki('李自成', s)[0].section.heading, '东亚与中原');
  // A word that names the page still answers with that page.
  assert.equal(searchWiki('军区', s)[0].section.page, '东罗马玩法');
});

test('a wiki table row for the name answers first; the matching event becomes a pointer', () => {
  const links = modLinks([MOD], new Set([MOD.id]));
  const s = parseWikiPage(
    '## 1644：甲申鼎革\n\n### 东亚与中原\n\n| 国家 | 开局君主 | 开局看点 |\n| 大顺政权（CSH） | 大顺闯王·李自成 | 闯王定都西安。 |',
    '近世开局',
    MOD.id,
    SLUG
  );
  const wikiHits = searchWiki('李自成', s);
  assert.equal(wikiHits[0].entry, true);
  const eventHit: KnowledgeHit = {
    modId: MOD.id, modName: MOD.name, game: 'eu5', sourceType: 'localization', filePath: 'x.yml', line: 1,
    title: 'oe_li_zicheng.1.t → 闯王李自成', snippet: '', score: 9, matchedKey: 'oe_li_zicheng.1.t',
  };
  const explain = () => '事件「闯王李自成」\n李自成打出均田免赋旗号。\n选项：…';
  const reply = buildPlayerReply('李自成', wikiHits, [eventHit], links, explain, '李自成');
  assert.match(reply, /^【近世开局 › 东亚与中原】/);
  assert.match(reply, /大顺闯王·李自成/);
  assert.match(reply, /游戏里还有相关事件「闯王李自成」，发 \/查 闯王李自成/);

  // Without an entry row the event explanation still answers.
  const prose = parseWikiPage('## 甲申\n\n李自成兵临北京，清军在山海关外待机。', '剧本与纪元', MOD.id, SLUG);
  const proseHits = searchWiki('李自成', prose);
  assert.notEqual(proseHits[0]?.entry, true);
  assert.match(buildPlayerReply('李自成', proseHits, [eventHit], links, explain, '李自成'), /^事件「闯王李自成」/);
});

test('effect clauses never read as "。；"', async () => {
  const { joinClauses } = await import('./scriptExplain');
  assert.equal(
    joinClauses(['国家获得「康熙平藩」（25 年）：大清步入盛世高峰。', '人力 +40', '金钱 +400']),
    '国家获得「康熙平藩」（25 年）：大清步入盛世高峰；人力 +40；金钱 +400'
  );
  assert.equal(joinClauses(['威望 -25']), '威望 -25');
  assert.equal(joinClauses(['人力 +40', '获得圣杯：寿数长。']), '人力 +40；获得圣杯：寿数长。');
});

test('a failed wiki sync after a restart falls back to the checkout on disk', async () => {
  const { rt, dir } = runtime();
  rt.setWikiSections(MOD.id, []);
  const wikiDir = path.join(dir, 'wikis', MOD.id);
  // An empty .git makes `git fetch` fail at once, like an unreachable GitHub, without touching the network.
  fs.mkdirSync(path.join(wikiDir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(wikiDir, 'Home.md'), '# 首页\n\n## 当前版本\n\n适配 EU5 1.4.10。\n');
  await rt.syncWikis();
  assert.ok(rt.wikiSections([MOD.id]).some((s) => s.page === 'Home'));
});

test('/帮助 lists only commands that can answer in the group', async () => {
  const { buildHelpText, modLinks } = await import('./community');
  const tw3k = { ...MOD, id: 'song-yuan-ming', name: '宋元明风云', game: 'tw3k', source: { type: 'local', path: '/x' } } as ModEntry;
  const bare = buildHelpText('天命史官', modLinks([tw3k], new Set(), new Set()));
  assert.doesNotMatch(bare, /\/查|\/wiki/);
  assert.match(bare, /#bug[\s\S]*script_log\.txt/);
  const full = buildHelpText('天命史官', modLinks([MOD], new Set([MOD.id])));
  assert.match(full, /\/查 关键词[\s\S]*\/wiki 关键词[\s\S]*error\.log/);
});
