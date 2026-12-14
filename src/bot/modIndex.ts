import fs from 'fs';
import path from 'path';
import {
  GameType,
  GroupRole,
  KnowledgeHit,
  LocalizationEntry,
  ModDocKind,
  ModDocSummary,
  ModDocument,
  ModEntry,
  ModIndexStats,
  ScriptBlock,
} from './types';
import { matchesGlobs } from './configLoader';
import { tokenizeQuery } from './textUtils';

export { tokenizeQuery };

// Documents are replaced, never edited in place, so a summary stays valid for its object.
const summaryCache = new WeakMap<ModDocument, ModDocSummary>();

/** A document's listing fields without its text (the full set of texts runs to hundreds of MB). */
export function docSummary(doc: ModDocument): ModDocSummary {
  let summary = summaryCache.get(doc);
  if (!summary) {
    const { content, ...rest } = doc;
    let lineCount = 1;
    for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) lineCount++;
    summary = { ...rest, lineCount };
    summaryCache.set(doc, summary);
  }
  return summary;
}

export function docSummaries(docs: ModDocument[]): ModDocSummary[] {
  return docs.map(docSummary);
}

export const MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024; // 2MB

export const SEED_MOD_DOCUMENTS: ModDocument[] = [
  // --- 1. EU5: OEBYZ-Phoenix ---
  {
    id: 'seed-oebyz-faq',
    modId: 'oebyz-phoenix',
    game: 'eu5',
    path: 'FAQ.md',
    kind: 'faq',
    title: 'OEBYZ-Phoenix 常见问题与安装指南',
    updatedAt: '2026-12-01',
    content: `# OEBYZ-Phoenix (EU5 拜占庭重塑模组) FAQ

## 安装与版本兼容
适配《欧陆风云5》本体 1.0.5+，建议排序放在简中汉化补丁上方。
请勿与修改巴尔干/安纳托利亚地图或拜占庭形势（Situation）的大修模组混用。

## 凤凰涅槃核心机制
本模组通过 EU5 专属形势「凤凰复兴（byz_phoenix_revival）」驱动君士坦丁堡重建与军区制改革，切勿按 EU4 旧任务树思路寻找决议。
触发军区复兴事件（byz_phoenix_events.1）需要：拥有君士坦丁堡、正教团结度与军区兵源达标、且年份 >= 1360。`,
  },
  {
    id: 'seed-oebyz-loc-zh',
    modId: 'oebyz-phoenix',
    game: 'eu5',
    path: 'localization/simp_chinese/byz_phoenix_l_simp_chinese.yml',
    kind: 'localization',
    title: 'OEBYZ-Phoenix 简中本地化',
    updatedAt: '2026-12-01',
    content: `l_simp_chinese:
 byz_phoenix_events.1.t:0 "军区制复兴与凤凰诏书"
 byz_phoenix_events.1.desc:0 "随着安纳托利亚边疆重归帝国掌控，皇室提议恢复古代军区屯田制度。"
 byz_phoenix_events.1.a:0 "颁布凤凰军区敕令"
 byz_phoenix_events.1.b:0 "维持现有普洛尼亚封邑体制"
 byz_reclaim_thessaloniki_decision_title:0 "光复塞萨洛尼基重镇"`,
  },
  {
    id: 'seed-oebyz-loc-en',
    modId: 'oebyz-phoenix',
    game: 'eu5',
    path: 'localization/english/byz_phoenix_l_english.yml',
    kind: 'localization',
    title: 'OEBYZ-Phoenix English Localization',
    updatedAt: '2026-12-01',
    content: `l_english:
 byz_phoenix_events.1.t:0 "Restoration of the Theme System"
 byz_phoenix_events.1.desc:0 "With the Anatolian frontier secured, the imperial court proposes restoring the ancient Themes."`,
  },
  {
    id: 'seed-oebyz-script',
    modId: 'oebyz-phoenix',
    game: 'eu5',
    path: 'events/byz_phoenix_events.txt',
    kind: 'script',
    title: '拜占庭军区制复兴事件脚本',
    updatedAt: '2026-12-01',
    content: `namespace = byz_phoenix_events

country_event = {
  id = byz_phoenix_events.1
  title = byz_phoenix_events.1.t
  desc = byz_phoenix_events.1.desc

  trigger = {
    tag = BYZ
    current_year >= 1360
    owns_location = constantinople
    owns_location = thessaloniki
    has_situation = byz_phoenix_revival
    NOT = { has_country_flag = byz_theme_restored }
  }

  option = {
    name = byz_phoenix_events.1.a
    set_country_flag = byz_theme_restored
    add_country_modifier = {
      modifier = byz_phoenix_theme_modifier
      years = 50
    }
  }

  option = {
    name = byz_phoenix_events.1.b
    add_stability = 5
  }
}`,
  },

  // --- 2. EU5: Qyvaria 简中汉化 ---
  {
    id: 'seed-qyvaria-faq',
    modId: 'qyvaria-zh',
    game: 'eu5',
    path: 'FAQ.md',
    kind: 'faq',
    title: 'Qyvaria 简中汉化说明',
    updatedAt: '2026-12-01',
    content: `# Qyvaria 简中汉化使用说明

## 排序要求
请将「Qyvaria 简中汉化」放在 Qyvaria 本体模组**下方**加载，否则新词条会被原版英文覆盖。

## 缺词条/乱码反馈
如果在游戏内看到带 qyv_ 前缀的未翻译英文 key，请直接在群里发送 #bug 并贴上截图或该 key 名称。`,
  },
  {
    id: 'seed-qyvaria-loc',
    modId: 'qyvaria-zh',
    game: 'eu5',
    path: 'localization/simp_chinese/qyv_core_l_simp_chinese.yml',
    kind: 'localization',
    title: 'Qyvaria 核心汉化词条',
    updatedAt: '2026-12-01',
    content: `l_simp_chinese:
 qyv_trade_guild_reform.1.t:0 "奇瓦里亚商团特许宪章"
 qyv_trade_guild_reform.1.desc:0 "自由港商团联名上书，请求确立自治关税与海事仲裁庭。"`,
  },

  // --- 3. HOI4: Darkest Hour Shattered Dawn ---
  {
    id: 'seed-dh-faq',
    modId: 'dh-shattered-dawn',
    game: 'hoi4',
    path: 'FAQ.md',
    kind: 'faq',
    title: 'Darkest Hour Shattered Dawn FAQ',
    updatedAt: '2026-12-02',
    content: `# Darkest Hour Shattered Dawn (HOI4) 常见问题

## 版本与依赖
适配《钢铁雄心4》1.15.x，本模组自带完整重制国策树与界面图标，无需额外前置扩展包。

## 国策图标缺失排查
若某个国策显示问号图标，请检查 error.log 中的 GFX_focus_dh_* 报错并带日志提交 #bug。`,
  },
  {
    id: 'seed-dh-loc',
    modId: 'dh-shattered-dawn',
    game: 'hoi4',
    path: 'localisation/simp_chinese/dh_focus_l_simp_chinese.yml',
    kind: 'localization',
    title: 'HOI4 国策简中本地化',
    updatedAt: '2026-12-02',
    content: `l_simp_chinese:
 dh_ger_rearm_rhineland:0 "重整莱茵兰防务工业"
 dh_ger_rearm_rhineland_desc:0 "动员莱茵-鲁尔重工业体系，加速陆军装甲与防空产能扩张。"
 dh_sov_shattered_front:0 "重组西线破碎战区"`,
  },
  {
    id: 'seed-dh-focus',
    modId: 'dh-shattered-dawn',
    game: 'hoi4',
    path: 'common/national_focus/dh_germany.txt',
    kind: 'script',
    title: '德国国策树脚本 (national_focus)',
    updatedAt: '2026-12-02',
    content: `focus_tree = {
  id = dh_germany_focus_tree
  country = { factor = 0 modifier = { add = 10 tag = GER } }

  focus = {
    id = dh_ger_rearm_rhineland
    icon = GFX_focus_dh_ger_rearm_rhineland
    cost = 10
    x = 4
    y = 1
    available = {
      has_war = no
      controls_state = 51
      num_of_factories > 65
    }
    completion_reward = {
      add_war_support = 0.05
      51 = { add_building_construction = { type = arms_factory level = 2 instant_build = yes } }
    }
  }
}`,
  },
  {
    id: 'seed-dh-gfx',
    modId: 'dh-shattered-dawn',
    game: 'hoi4',
    path: 'interface/dh_focus_icons.gfx',
    kind: 'gfx',
    title: 'HOI4 国策图标定义 (interface/*.gfx)',
    updatedAt: '2026-12-02',
    content: `spriteTypes = {
  SpriteType = {
    name = "GFX_focus_dh_ger_rearm_rhineland"
    texturefile = "gfx/interface/goals/dh_ger_rearm_rhineland.dds"
  }
  SpriteType = {
    name = "GFX_focus_dh_sov_shattered_front"
    texturefile = "gfx/interface/goals/dh_sov_shattered_front.dds"
  }
}`,
  },

  // --- 4. TW3K: 元末 (Mod-Yuanmo) ---
  {
    id: 'seed-yuanmo-faq',
    modId: 'mod-yuanmo',
    game: 'tw3k',
    path: 'FAQ.md',
    kind: 'faq',
    title: '全战三国《元末》模组 FAQ',
    updatedAt: '2026-12-03',
    content: `# 全面战争：三国《元末》模组常见问题

## 排序与冲突
请将《元末》主 .pack 置于启动器最顶部，禁止同时勾选其他改大地图或派系开局的兵模合集。

## 脚本卡回合 / Lua 报错如何提交
遇到回合切换卡死或事件不弹，请将游戏目录下的 script_log.txt 或 lua_mod_log.txt 通过群文件发出来，或粘贴报错行并加 #bug 反馈。`,
  },
  {
    id: 'seed-yuanmo-loc',
    modId: 'mod-yuanmo',
    game: 'tw3k',
    path: 'text/db/ym_events.loc.tsv',
    kind: 'tsv',
    title: '元末事件本地化 (.loc.tsv)',
    updatedAt: '2026-12-03',
    content: `key\ttext\ttooltip
ym_red_turban_uprising_title\t红巾举义·颍州起兵\tFalse
ym_red_turban_uprising_desc\t至正十一年，韩山童与刘福通于颍州起事，天下群雄并起。\tFalse
ym_zhu_yuanzhang_join_title\t郭子兴招揽朱重八\tFalse`,
  },
  {
    id: 'seed-yuanmo-db',
    modId: 'mod-yuanmo',
    game: 'tw3k',
    path: 'db/main_units_tables/ym_units.tsv',
    kind: 'tsv',
    title: '元末兵种数据表 (db/*.tsv)',
    updatedAt: '2026-12-03',
    content: `unit\tcaste\trecruitment_cost\tupkeep\tmelee_attack\tarmour
ym_ming_heavy_halberdier\tmelee_infantry\t950\t220\t46\t65
ym_yuan_kheshig_cavalry\tshock_cavalry\t1350\t340\t58\t70`,
  },
  {
    id: 'seed-yuanmo-lua',
    modId: 'mod-yuanmo',
    game: 'tw3k',
    path: 'script/campaign/mod/ym_red_turban_events.lua',
    kind: 'lua',
    title: '元末红巾起义 Lua 战役脚本',
    updatedAt: '2026-12-03',
    content: `local function trigger_red_turban_uprising(context)
  local turn = cm:model():turn_number()
  local faction = context:faction()
  if turn >= 12 and faction:name() == "ym_faction_han_song" then
    cm:trigger_incident("ym_faction_han_song", "ym_red_turban_uprising", true)
    out("[ym_] Red Turban uprising triggered on turn " .. tostring(turn))
  end
end

core:add_listener(
  "ym_red_turban_uprising_listener",
  "FactionTurnStart",
  function(context)
    return context:faction():name() == "ym_faction_han_song"
  end,
  trigger_red_turban_uprising,
  true
)`,
  },
];

export function classifyDocKind(relPath: string, game: GameType): ModDocKind {
  const lower = relPath.replace(/\\/g, '/').toLowerCase();
  if (lower.endsWith('changelog.md')) return 'changelog';
  if (lower.endsWith('.md')) return 'faq';
  if (game === 'tw3k') {
    if (lower.endsWith('.lua')) return 'lua';
    if (lower.endsWith('.tsv')) return 'tsv';
  }
  if (game === 'hoi4' && lower.endsWith('.gfx')) return 'gfx';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'localization';
  return 'script';
}

export function parseLocalizationYml(content: string, filePath: string): LocalizationEntry[] {
  const entries: LocalizationEntry[] = [];
  const lines = content.split(/\r?\n/);
  const pattern = /^\s*([A-Za-z0-9_.-]+):\d*\s+"([^"]*)"/;
  let currentLang = filePath.toLowerCase().includes('english') ? 'english' : 'simp_chinese';

  for (let i = 0; i < lines.length; i++) {
    const langHeader = lines[i].match(/^\s*l_([a-z_]+):/i);
    if (langHeader) {
      currentLang = langHeader[1].toLowerCase();
      continue;
    }
    const match = lines[i].match(pattern);
    if (match) {
      entries.push({
        key: match[1],
        text: match[2],
        filePath,
        line: i + 1,
        lang: currentLang,
      });
    }
  }
  return entries;
}

export function parseTotalWarLocTsv(content: string, filePath: string): LocalizationEntry[] {
  const entries: LocalizationEntry[] = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const cols = line.split('\t');
    if (cols.length < 2) continue;
    if (i === 0 && cols[0].toLowerCase() === 'key') continue;
    entries.push({
      key: cols[0].trim(),
      text: cols[1].trim(),
      filePath,
      line: i + 1,
      lang: 'tw3k_tsv',
    });
  }
  return entries;
}

export function parseTotalWarDbTsv(content: string, filePath: string): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  const lines = content.split(/\r?\n/);
  let headers: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const cols = line.split('\t');
    if (headers.length === 0) {
      headers = cols.map((c) => c.trim());
      continue;
    }
    const rowId = cols[0]?.trim();
    if (!rowId) continue;
    const formatted = headers
      .map((h, idx) => `${h}: ${cols[idx]?.trim() ?? ''}`)
      .join(' | ');
    blocks.push({
      id: rowId,
      filePath,
      startLine: i + 1,
      endLine: i + 1,
      kind: 'tsv_row',
      code: formatted,
    });
  }
  return blocks;
}

export function parseTotalWarLuaBlocks(content: string, filePath: string): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const fnMatch = lines[i].match(/^\s*(?:local\s+)?function\s+([A-Za-z0-9_.:]+)\s*\(/);
    if (fnMatch) {
      const start = i;
      let end = Math.min(lines.length - 1, i + 40);
      for (let j = i + 1; j < Math.min(lines.length, i + 80); j++) {
        if (/^end\b/.test(lines[j])) {
          end = j;
          break;
        }
      }
      blocks.push({
        id: fnMatch[1],
        filePath,
        startLine: start + 1,
        endLine: end + 1,
        kind: 'lua_fn',
        code: lines.slice(start, end + 1).join('\n'),
      });
      continue;
    }

    if (/core:add_listener\s*\(/.test(lines[i])) {
      const start = i;
      let end = Math.min(lines.length - 1, i + 25);
      for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
        if (/^\)\s*$/.test(lines[j].trim())) {
          end = j;
          break;
        }
      }
      const snippet = lines.slice(start, end + 1).join('\n');
      const nameMatch = snippet.match(/core:add_listener\s*\(\s*["']([^"']+)["']/);
      blocks.push({
        id: nameMatch ? nameMatch[1] : `listener_L${start + 1}`,
        filePath,
        startLine: start + 1,
        endLine: end + 1,
        kind: 'lua_fn',
        code: snippet,
      });
    }
  }

  return blocks;
}

export function parseHoi4GfxSprites(content: string, filePath: string): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  const lines = content.split(/\r?\n/);
  let inSprite = false;
  let depth = 0;
  let start = -1;

  for (let i = 0; i < lines.length; i++) {
    const clean = lines[i].replace(/#.*$/, '');
    const openCount = (clean.match(/\{/g) || []).length;
    const closeCount = (clean.match(/\}/g) || []).length;

    if (!inSprite && /spriteType\s*=\s*\{/i.test(clean)) {
      inSprite = true;
      start = i;
      depth = openCount - closeCount;
      if (depth <= 0) {
        const code = lines[i];
        const nameMatch = code.match(/name\s*=\s*"?([A-Za-z0-9_.-]+)"?/i);
        if (nameMatch) {
          blocks.push({
            id: nameMatch[1],
            filePath,
            startLine: start + 1,
            endLine: i + 1,
            kind: 'gfx',
            code,
          });
        }
        inSprite = false;
      }
      continue;
    }

    if (inSprite) {
      depth += openCount - closeCount;
      if (depth <= 0) {
        const code = lines.slice(start, i + 1).join('\n');
        const nameMatch = code.match(/name\s*=\s*"?([A-Za-z0-9_.-]+)"?/i);
        if (nameMatch) {
          blocks.push({
            id: nameMatch[1],
            filePath,
            startLine: start + 1,
            endLine: i + 1,
            kind: 'gfx',
            code,
          });
        }
        inSprite = false;
        start = -1;
        depth = 0;
      }
    }
  }
  return blocks;
}

export function parseScriptBlocks(
  content: string,
  filePath: string,
  game: GameType = 'eu5'
): ScriptBlock[] {
  if (game === 'tw3k') {
    if (filePath.toLowerCase().endsWith('.lua')) {
      return parseTotalWarLuaBlocks(content, filePath);
    }
    if (filePath.toLowerCase().endsWith('.tsv')) {
      return parseTotalWarDbTsv(content, filePath);
    }
  }

  if (game === 'hoi4' && filePath.toLowerCase().endsWith('.gfx')) {
    return parseHoi4GfxSprites(content, filePath);
  }

  const blocks: ScriptBlock[] = [];
  const lines = content.split(/\r?\n/);

  // HOI4 national_focus: extract nested `focus = { id = ... }` blocks directly
  if (
    game === 'hoi4' &&
    (filePath.toLowerCase().includes('national_focus') || /\bfocus_tree\s*=/.test(content))
  ) {
    let inFocus = false;
    let fDepth = 0;
    let fStart = -1;
    for (let i = 0; i < lines.length; i++) {
      const clean = lines[i].replace(/#.*$/, '');
      const opens = (clean.match(/\{/g) || []).length;
      const closes = (clean.match(/\}/g) || []).length;
      if (!inFocus && /^\s*focus\s*=\s*\{/.test(clean)) {
        inFocus = true;
        fStart = i;
        fDepth = opens - closes;
        continue;
      }
      if (inFocus) {
        fDepth += opens - closes;
        if (fDepth <= 0) {
          const code = lines.slice(fStart, i + 1).join('\n');
          const idMatch = code.match(/\bid\s*=\s*([A-Za-z0-9_.-]+)/);
          blocks.push({
            id: idMatch ? idMatch[1] : `focus_L${fStart + 1}`,
            filePath,
            startLine: fStart + 1,
            endLine: i + 1,
            kind: 'focus',
            code,
          });
          inFocus = false;
          fStart = -1;
          fDepth = 0;
        }
      }
    }
    if (blocks.length > 0) return blocks;
  }

  // Standard Paradox top-level blocks (events, decisions, modifiers, history)
  let depth = 0;
  let blockStart = -1;
  let blockHeader = '';

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const cleanLine = rawLine.replace(/#.*$/, '');
    const openCount = (cleanLine.match(/\{/g) || []).length;
    const closeCount = (cleanLine.match(/\}/g) || []).length;

    if (depth === 0 && openCount > 0) {
      blockStart = i;
      blockHeader = cleanLine.split('=')[0]?.trim() || 'block';
    }

    depth += openCount - closeCount;

    if (depth <= 0 && blockStart >= 0) {
      const code = lines.slice(blockStart, i + 1).join('\n');
      const idMatch = code.match(/\bid\s*=\s*([A-Za-z0-9_.-]+)/);
      const id = idMatch ? idMatch[1] : blockHeader;
      let kind: ScriptBlock['kind'] = 'block';
      if (blockHeader.includes('event') || filePath.includes('events/')) {
        kind = 'event';
      } else if (filePath.includes('decisions/') || blockHeader.includes('decision')) {
        kind = 'decision';
      } else if (filePath.includes('modifiers/')) {
        kind = 'modifier';
      }

      blocks.push({
        id,
        filePath,
        startLine: blockStart + 1,
        endLine: i + 1,
        kind,
        code,
      });
      blockStart = -1;
      blockHeader = '';
      depth = 0;
    }
  }

  return blocks;
}

export function computeModIndexStats(
  mod: ModEntry,
  docs: ModDocument[],
  options: {
    sourceMode: 'disk' | 'seed';
    maxFilesLimit: number;
    limitReached?: boolean;
    skippedOversizedFiles?: string[];
    skippedPackFiles?: string[];
    warning?: string;
  }
): ModIndexStats {
  let localizationEntries = 0;
  let scriptBlocks = 0;
  let gfxEntries = 0;
  let tsvRows = 0;

  for (const doc of docs) {
    // Uses the search cache so indexing also pre-warms the first query.
    if (doc.kind === 'localization') {
      localizationEntries += cachedLocEntries(doc).length;
    } else if (doc.kind === 'gfx') {
      gfxEntries += cachedBlocks(doc).length;
    } else if (doc.kind === 'tsv') {
      if (doc.path.toLowerCase().includes('text/') || doc.path.toLowerCase().endsWith('.loc.tsv')) {
        localizationEntries += parseTotalWarLocTsv(doc.content, doc.path).length;
      } else {
        tsvRows += parseTotalWarDbTsv(doc.content, doc.path).length;
      }
    } else if (doc.kind === 'script' || doc.kind === 'lua') {
      scriptBlocks += cachedBlocks(doc).length;
    }
  }

  const skippedPackFiles = options.skippedPackFiles || [];
  return {
    modId: mod.id,
    game: mod.game,
    sourceMode: options.sourceMode,
    indexedAt: new Date().toISOString(),
    totalFiles: docs.length,
    maxFilesLimit: options.maxFilesLimit,
    limitReached: Boolean(options.limitReached),
    localizationEntries,
    scriptBlocks,
    gfxEntries,
    tsvRows,
    skippedOversizedFiles: options.skippedOversizedFiles || [],
    skippedPackFiles,
    skippedPackCount: skippedPackFiles.length,
    warning: options.warning,
  };
}

export function scanModDirectory(
  mod: ModEntry,
  rootDir: string,
  maxFilesLimit = 500
): { docs: ModDocument[]; stats: ModIndexStats } {
  const docs: ModDocument[] = [];
  const skippedOversizedFiles: string[] = [];
  const skippedPackFiles: string[] = [];
  let limitReached = false;

  if (!rootDir || !fs.existsSync(rootDir)) {
    const warning =
      mod.source.type === 'local' && !mod.source.path
        ? '本地路径尚未配置，当前使用内置演示索引。'
        : '目录尚未同步或不存在，当前使用内置演示索引。';
    const seedDocs = SEED_MOD_DOCUMENTS.filter((d) => d.modId === mod.id);
    return {
      docs: seedDocs,
      stats: computeModIndexStats(mod, seedDocs, {
        sourceMode: 'seed',
        maxFilesLimit,
        warning,
      }),
    };
  }

  const resolvedRoot = path.resolve(rootDir);

  const walk = (currentDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(resolvedRoot, fullPath).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;

      // Always record and skip binary .pack files (especially TW3K)
      if (relPath.toLowerCase().endsWith('.pack')) {
        skippedPackFiles.push(relPath);
        continue;
      }

      if (!matchesGlobs(relPath, mod.include, mod.exclude)) {
        continue;
      }

      if (docs.length >= maxFilesLimit) {
        limitReached = true;
        continue;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }

      if (stat.size > MAX_SINGLE_FILE_BYTES) {
        skippedOversizedFiles.push(
          `${relPath} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`
        );
        continue;
      }

      let content = '';
      try {
        content = fs.readFileSync(fullPath, 'utf8');
      } catch {
        continue;
      }

      const kind = classifyDocKind(relPath, mod.game);
      docs.push({
        id: `${mod.id}::${relPath}`,
        modId: mod.id,
        game: mod.game,
        path: relPath,
        kind,
        title: path.basename(relPath),
        content,
        updatedAt: stat.mtime.toISOString().slice(0, 10),
      });
    }
  };

  walk(resolvedRoot);

  return {
    docs,
    stats: computeModIndexStats(mod, docs, {
      sourceMode: 'disk',
      maxFilesLimit,
      limitReached,
      skippedOversizedFiles,
      skippedPackFiles,
      warning:
        docs.length === 0
          ? '目录已扫描，但未命中 include 规则中的文本文件。'
          : undefined,
    }),
  };
}


function deriveBaseScriptKey(locKey: string): string {
  return locKey
    .replace(/\.(t|desc|a|b|c|d|title|tooltip)$/i, '')
    .replace(/_(title|desc|tooltip)$/i, '');
}

function scoreText(text: string, tokens: string[]): number {
  if (!tokens.length) return 0;
  return scoreLower(text.toLowerCase(), tokens);
}

// A short Latin token ("roc", "chi") is a tag or an abbreviation, not a word fragment:
// it must stand alone, or "roc" finds every English event that says "process".
// Longer ones must start a word ("phoen" still finds "byz_phoenix", not "xphoenix").
const tokenPatterns = new Map<string, RegExp | null>();
function tokenPattern(token: string): RegExp | null {
  let re = tokenPatterns.get(token);
  if (re === undefined) {
    if (!/^[a-z0-9]+$/.test(token)) re = null;
    else if (token.length <= 3) re = new RegExp(`(?:^|[^a-z0-9])${token}(?![a-z0-9])`);
    else re = new RegExp(`(?:^|[^a-z0-9])${token}`);
    if (tokenPatterns.size > 5000) tokenPatterns.clear();
    tokenPatterns.set(token, re);
  }
  return re;
}

function tokenIn(lowerHay: string, token: string): boolean {
  if (!lowerHay.includes(token)) return false;
  const re = tokenPattern(token);
  return re ? re.test(lowerHay) : true;
}

// Parsed views of a document, cached on the document object itself. Docs are
// immutable once scanned and are replaced wholesale on reindex, so a WeakMap
// keyed by identity never serves stale data and frees itself with the doc.
interface ParsedDoc {
  loc?: { entry: LocalizationEntry; hay: string }[];
  blocks?: { block: ScriptBlock; hay: string }[];
}
const parsedCache = new WeakMap<ModDocument, ParsedDoc>();

function parsedFor(doc: ModDocument): ParsedDoc {
  let p = parsedCache.get(doc);
  if (!p) {
    p = {};
    parsedCache.set(doc, p);
  }
  return p;
}

function cachedLocEntries(doc: ModDocument) {
  const p = parsedFor(doc);
  if (!p.loc) {
    p.loc = parseLocalizationYml(doc.content, doc.path).map((entry) => ({
      entry,
      hay: `${entry.key} ${entry.text}`.toLowerCase(),
    }));
  }
  return p.loc;
}

function cachedBlocks(doc: ModDocument) {
  const p = parsedFor(doc);
  if (!p.blocks) {
    const raw =
      doc.kind === 'gfx'
        ? parseHoi4GfxSprites(doc.content, doc.path)
        : parseScriptBlocks(doc.content, doc.path, doc.game);
    p.blocks = raw.map((block) => ({ block, hay: `${block.id} ${block.code}`.toLowerCase() }));
  }
  return p.blocks;
}

function scoreLower(lowerHay: string, tokens: string[]): number {
  let score = 0;
  for (const token of tokens) {
    if (tokenIn(lowerHay, token)) {
      score += token.length >= 4 ? 3 : token.length === 3 ? 2 : 1;
    }
  }
  return score;
}

interface ModRefIndex {
  scripts: ScriptBlock[];
  scriptById: Map<string, ScriptBlock>;
  gfxById: Map<string, ScriptBlock>;
  gfx: ScriptBlock[];
}

function buildModRefIndex(docs: ModDocument[]): Map<string, ModRefIndex> {
  const out = new Map<string, ModRefIndex>();
  const get = (modId: string) => {
    let r = out.get(modId);
    if (!r) {
      r = { scripts: [], scriptById: new Map(), gfxById: new Map(), gfx: [] };
      out.set(modId, r);
    }
    return r;
  };
  for (const doc of docs) {
    if (doc.kind === 'script' || doc.kind === 'lua') {
      const r = get(doc.modId);
      for (const { block } of cachedBlocks(doc)) {
        r.scripts.push(block);
        if (!r.scriptById.has(block.id)) r.scriptById.set(block.id, block);
      }
    } else if (doc.kind === 'gfx') {
      const r = get(doc.modId);
      for (const { block } of cachedBlocks(doc)) {
        r.gfx.push(block);
        const k = block.id.toLowerCase();
        if (!r.gfxById.has(k)) r.gfxById.set(k, block);
      }
    }
  }
  return out;
}

// Exact id lookup first; the full-text scan over every block is only paid for
// the handful of candidates that can still make the final result list.
function findRelatedScript(ref: ModRefIndex | undefined, key: string, baseKey: string): ScriptBlock | undefined {
  if (!ref) return undefined;
  return (
    ref.scriptById.get(baseKey) ||
    ref.scriptById.get(key) ||
    ref.scripts.find((b) => b.id.includes(baseKey) || b.code.includes(key))
  );
}

/**
 * key -> text over the localisation files in `docs`; first definition wins, as in game.
 * Files whose path mentions `preferLang` (e.g. "simp_chinese") are read first, so a
 * Chinese question is answered from the Chinese text even when English files are indexed.
 */
export function buildLocLookup(docs: ModDocument[], preferLang?: string): (key: string) => string | undefined {
  const map = new Map<string, string>();
  const ordered = preferLang
    ? [...docs].sort((a, b) => Number(b.path.includes(preferLang)) - Number(a.path.includes(preferLang)))
    : docs;
  for (const doc of ordered) {
    if (doc.kind !== 'localization') continue;
    for (const { entry } of cachedLocEntries(doc)) if (!map.has(entry.key)) map.set(entry.key, entry.text);
  }
  return (key) => map.get(key);
}

export function searchModKnowledge(
  query: string,
  docs: ModDocument[],
  limit = 5,
  modMap?: Map<string, ModEntry>
): KnowledgeHit[] {
  const tokens = tokenizeQuery(query).map((t) => t.toLowerCase());
  if (tokens.length === 0) return [];

  const refs = buildModRefIndex(docs);
  const hits: KnowledgeHit[] = [];
  // Localization hits get their script/gfx cross-reference resolved later,
  // only for the top candidates.
  const pendingLoc: { hit: KnowledgeHit; key: string }[] = [];

  for (const doc of docs) {
    const modName = modMap?.get(doc.modId)?.name || doc.modId;
    const modRef = refs.get(doc.modId);
    const modScripts = modRef?.scripts || [];

    if (doc.kind === 'localization') {
      for (const { entry, hay } of cachedLocEntries(doc)) {
        const sc = scoreLower(hay, tokens);
        if (sc > 0) {
          pendingLoc.push({
            key: entry.key,
            hit: {
              modId: doc.modId,
              modName,
              game: doc.game,
              sourceType: 'localization',
              filePath: entry.filePath,
              line: entry.line,
              title: `${entry.key} → ${entry.text}`,
              snippet: `${entry.key}:0 "${entry.text}"`,
              score: sc,
              matchedKey: entry.key,
            },
          });
        }
      }
    } else if (doc.kind === 'tsv') {
      const isLocTsv =
        doc.path.toLowerCase().includes('text/') ||
        doc.path.toLowerCase().endsWith('.loc.tsv');
      if (isLocTsv) {
        const entries = parseTotalWarLocTsv(doc.content, doc.path);
        for (const entry of entries) {
          const sc = scoreText(`${entry.key} ${entry.text}`, tokens);
          if (sc > 0) {
            const baseKey = deriveBaseScriptKey(entry.key);
            const relatedScript = modScripts.find(
              (b) => b.code.includes(baseKey) || b.id.includes(baseKey)
            );
            hits.push({
              modId: doc.modId,
              modName,
              game: doc.game,
              sourceType: 'tsv',
              filePath: entry.filePath,
              line: entry.line,
              title: `${entry.key} → ${entry.text}`,
              snippet: `${entry.key}\t${entry.text}`,
              score: sc + (relatedScript ? 3 : 0),
              matchedKey: entry.key,
              relatedScript,
            });
          }
        }
      } else {
        const rows = parseTotalWarDbTsv(doc.content, doc.path);
        for (const row of rows) {
          const sc = scoreText(`${row.id} ${row.code}`, tokens);
          if (sc > 0) {
            hits.push({
              modId: doc.modId,
              modName,
              game: doc.game,
              sourceType: 'tsv',
              filePath: row.filePath,
              line: row.startLine,
              title: `数据表记录 ${row.id} (L${row.startLine})`,
              snippet: row.code,
              score: sc,
              matchedKey: row.id,
            });
          }
        }
      }
    } else if (doc.kind === 'gfx') {
      for (const { block: sp, hay } of cachedBlocks(doc)) {
        const sc = scoreLower(hay, tokens);
        if (sc > 0) {
          const relatedScript = modScripts.find((b) => b.code.includes(sp.id));
          hits.push({
            modId: doc.modId,
            modName,
            game: doc.game,
            sourceType: 'gfx',
            filePath: sp.filePath,
            line: sp.startLine,
            title: `HOI4 图标 ${sp.id} (L${sp.startLine})`,
            snippet: sp.code,
            score: sc + (relatedScript ? 2 : 0),
            matchedKey: sp.id,
            relatedScript,
            relatedGfx: sp,
          });
        }
      }
    } else if (doc.kind === 'script' || doc.kind === 'lua') {
      for (const { block, hay } of cachedBlocks(doc)) {
        const sc = scoreLower(hay, tokens);
        if (sc > 0) {
          let relatedGfx: ScriptBlock | undefined;
          if (doc.game === 'hoi4') {
            const iconMatch = block.code.match(/\bicon\s*=\s*([A-Za-z0-9_.-]+)/);
            if (iconMatch) {
              relatedGfx = modRef?.gfxById.get(iconMatch[1].toLowerCase());
            }
          }
          hits.push({
            modId: doc.modId,
            modName,
            game: doc.game,
            sourceType: doc.kind,
            filePath: block.filePath,
            line: block.startLine,
            title: `${doc.game === 'tw3k' ? 'Lua 块' : '脚本块'} ${block.id} (L${block.startLine}-L${block.endLine})`,
            snippet: block.code,
            score: sc,
            matchedKey: block.id,
            relatedScript: block,
            relatedGfx,
          });
        }
      }
    } else {
      const sections = doc.content.split(/\n(?=##\s)/);
      for (const sec of sections) {
        const trimmed = sec.trim();
        if (!trimmed) continue;
        const firstLine = trimmed.split('\n')[0].replace(/^#+\s*/, '');
        const sc = scoreText(trimmed, tokens);
        if (sc > 0) {
          hits.push({
            modId: doc.modId,
            modName,
            game: doc.game,
            sourceType: doc.kind,
            filePath: doc.path,
            title: firstLine || doc.title,
            snippet: trimmed,
            score: sc + (doc.kind === 'faq' ? 1 : 0),
          });
        }
      }
    }
  }

  // Resolve cross-references only for the best-scoring localization
  // candidates; the rest cannot reach the final top `limit` in practice.
  pendingLoc.sort((a, b) => b.hit.score - a.hit.score);
  const candidates = pendingLoc.slice(0, Math.max(limit * 4, 20));
  for (const { hit, key } of candidates) {
    const modRef = refs.get(hit.modId);
    const baseKey = deriveBaseScriptKey(key);
    const relatedScript = findRelatedScript(modRef, key, baseKey);
    let relatedGfx: ScriptBlock | undefined;
    if (hit.game === 'hoi4' && modRef) {
      const iconMatch = relatedScript?.code.match(/\bicon\s*=\s*([A-Za-z0-9_.-]+)/);
      const targetGfx = (iconMatch ? iconMatch[1] : `GFX_focus_${baseKey}`).toLowerCase();
      relatedGfx =
        modRef.gfxById.get(targetGfx) ||
        modRef.gfx.find((g) => g.id.toLowerCase().includes(baseKey.toLowerCase()));
    }
    hits.push({
      ...hit,
      score:
        hit.score +
        (relatedScript ? 3 : 0) +
        (relatedGfx ? 2 : 0) +
        (isNameLocKey(key) ? NAME_KEY_BONUS : 0),
      relatedScript,
      relatedGfx,
    });
  }

  const seen = new Map<string, KnowledgeHit>();
  for (const hit of hits) {
    const dedupKey = `${hit.modId}::${hit.filePath}::${hit.title}`;
    const existing = seen.get(dedupKey);
    if (!existing || hit.score > existing.score) {
      seen.set(dedupKey, hit);
    }
  }

  // Players read Chinese: when a mod has the text in Chinese, its English copy is a duplicate.
  const zhMods = new Set(
    [...seen.values()].filter((h) => h.sourceType === 'localization' && isChineseLocPath(h.filePath)).map((h) => h.modId)
  );
  const ranked = Array.from(seen.values())
    .filter((h) => !(h.sourceType === 'localization' && zhMods.has(h.modId) && isEnglishLocPath(h.filePath)))
    .sort(compareHits);
  return pickOnePerScript(ranked, limit);
}

const isChineseLocPath = (p: string) => /simp_chinese|schinese|zh[-_]?cn/i.test(p);
const isEnglishLocPath = (p: string) => /(^|[\\/_])english([\\/_.]|$)/i.test(p);

// A name entry ("戈林四年计划全权统制") is what players search for; the matching
// _desc / _tt entries are long prose that contains the same words by accident
// as often as on purpose, so on equal token score the name must win.
const NAME_KEY_BONUS = 2;

export function isNameLocKey(key: string): boolean {
  return !/(?:_desc|_tt|_tooltip|_tooltip_\w+|\.desc|\.tt|\.tooltip)$/i.test(key);
}

function hitText(hit: KnowledgeHit): string {
  const arrow = hit.title.indexOf(' → ');
  return arrow >= 0 ? hit.title.slice(arrow + 3) : hit.snippet;
}

// Equal scores are common because n-gram tokens saturate: every text that
// contains the whole query scores the same. The shorter text is the more
// specific match, and the key keeps the order stable across runs.
export function compareHits(a: KnowledgeHit, b: KnowledgeHit): number {
  return (
    b.score - a.score ||
    hitText(a).length - hitText(b).length ||
    (a.matchedKey || a.title).localeCompare(b.matchedKey || b.title)
  );
}

// Name, description and tooltip of one focus/event resolve to the same script;
// they are one answer, so only the best-ranked of them takes a result slot.
export function pickOnePerScript(ranked: KnowledgeHit[], limit: number): KnowledgeHit[] {
  const out: KnowledgeHit[] = [];
  const usedScripts = new Set<string>();
  for (const hit of ranked) {
    const s = hit.relatedScript;
    if (s) {
      const sid = `${hit.modId}::${s.filePath}::${s.id}`;
      if (usedScripts.has(sid)) continue;
      usedScripts.add(sid);
    }
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

export function redactAbsolutePaths(text: string): string {
  return (
    text
      // Strip data/repos/<id>/ prefix down to repo-relative path
      .replace(/(?:[A-Za-z]:\\[^\s"'`]*?\\|\/[^\s"'`]*?\/)?data[\\/]repos[\\/][A-Za-z0-9_-]+[\\/]/gi, '')
      // Windows drive paths e.g. C:\Users\foo\mod\events\a.txt -> <本地目录>/a.txt or redacted
      .replace(/[A-Za-z]:\\[^\s"'`，。；！？）】]+/g, (matched) => {
        const normalized = matched.replace(/\\/g, '/');
        const modSub = normalized.match(
          /((?:events|common|localization|localisation|interface|history|decisions|script|db|text)\/[^\s"'`]+|FAQ\.md|CHANGELOG\.md)/i
        );
        return modSub ? modSub[1] : '[已隐藏本地路径]';
      })
      // UNC Windows paths \\server\share\...
      .replace(/\\\\[^\s"'`，。；！？）】]+/g, '[已隐藏本地路径]')
      // POSIX absolute paths /home/..., /Users/..., /app/...
      .replace(
        /(?<![A-Za-z0-9_])\/(?:Users|home|app|opt|var|mnt|etc|root|Volumes)\/[^\s"'`，。；！？）】]+/g,
        (matched) => {
          const modSub = matched.match(
            /((?:events|common|localization|localisation|interface|history|decisions|script|db|text)\/[^\s"'`]+|FAQ\.md|CHANGELOG\.md)/i
          );
          return modSub ? modSub[1] : '[已隐藏本地路径]';
        }
      )
  );
}

export function truncateScriptForPublic(code: string, maxLines = 20): { text: string; truncated: boolean } {
  const lines = code.split(/\r?\n/);
  if (lines.length <= maxLines) {
    return { text: code, truncated: false };
  }
  return {
    text: `${lines.slice(0, maxLines).join('\n')}\n...（公开玩家群仅展示前 ${maxLines} 行脚本，完整源码请在内测群查阅）`,
    truncated: true,
  };
}

export function sanitizeReplyForGroupRole(
  reply: string,
  role: GroupRole
): { text: string; redacted: boolean } {
  if (role === 'internal') {
    return { text: reply, redacted: false };
  }

  let redacted = false;
  let output = redactAbsolutePaths(reply);
  if (output !== reply) {
    redacted = true;
  }

  // Enforce <= 20 lines inside any fenced code block or raw script excerpt
  output = output.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_match, lang: string, body: string) => {
    const res = truncateScriptForPublic(body.trimEnd(), 20);
    if (res.truncated) redacted = true;
    return `\`\`\`${lang}\n${res.text}\n\`\`\``;
  });

  // Also cap raw multi-line script blocks outside fences (>20 contiguous indented/code lines)
  const rawLines = output.split(/\r?\n/);
  const codeLikeIndices: number[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (/^\s*(?:[a-z_]+\s*=|\{|\}|local\s+function|if\s+.*\bthen\b|cm:|core:)/i.test(rawLines[i])) {
      codeLikeIndices.push(i);
    }
  }
  if (codeLikeIndices.length > 20) {
    const kept: string[] = [];
    let codeCount = 0;
    let addedNotice = false;
    for (const line of rawLines) {
      const isCode = /^\s*(?:[a-z_]+\s*=|\{|\}|local\s+function|if\s+.*\bthen\b|cm:|core:)/i.test(line);
      if (isCode) {
        codeCount += 1;
        if (codeCount <= 20) {
          kept.push(line);
        } else if (!addedNotice) {
          kept.push('...（公开玩家群单次最多展示 20 行脚本原文）');
          addedNotice = true;
          redacted = true;
        }
      } else {
        kept.push(line);
      }
    }
    output = kept.join('\n');
  }

  return { text: output, redacted };
}

export function buildDeterministicQaReply(
  query: string,
  hits: KnowledgeHit[],
  scopeLabel: string,
  role: GroupRole = 'internal'
): string {
  if (hits.length === 0) {
    return `在当前群绑定的模组（${scopeLabel}）本地索引中未找到与「${query}」直接匹配的内容。为避免跨游戏或旧版机制瞎编，我不会凭空猜测；如确认是新问题，请发送 #bug + 现象与日志提交工单。`;
  }

  const top = hits[0];
  const lines: string[] = [];
  // A QQ message past ~25 lines folds behind "展开"; keep the answer above the fold.
  const maxScriptLines = role === 'public' ? 12 : 15;

  if ((top.sourceType === 'localization' || top.sourceType === 'tsv') && top.relatedScript) {
    lines.push(
      `[${top.modName}] 已通过本地化反查到脚本「${top.relatedScript.id}」（${top.relatedScript.filePath}:${top.relatedScript.startLine}-${top.relatedScript.endLine}）：`
    );
    lines.push(`• 对应词条：${top.title}`);
    if (top.relatedGfx) {
      lines.push(`• 关联图标定义：${top.relatedGfx.id}（${top.relatedGfx.filePath}:${top.relatedGfx.startLine}）`);
    }
    const snippetLines = top.relatedScript.code.split('\n');
    const preview =
      snippetLines.length > maxScriptLines
        ? `${snippetLines.slice(0, maxScriptLines).join('\n')}\n...（已截断，最多展示 ${maxScriptLines} 行）`
        : top.relatedScript.code;
    lines.push(`\`\`\`\n${preview}\n\`\`\``);
  } else if (top.sourceType === 'script' || top.sourceType === 'lua' || top.sourceType === 'gfx') {
    lines.push(`[${top.modName}] 在 ${top.filePath}:${top.line} 中检索到「${top.matchedKey}」：`);
    if (top.relatedGfx && top.sourceType !== 'gfx') {
      lines.push(`• 关联 GFX 图标：${top.relatedGfx.id}（${top.relatedGfx.filePath}:${top.relatedGfx.startLine}）`);
    }
    const snippetLines = top.snippet.split('\n');
    const preview =
      snippetLines.length > maxScriptLines
        ? `${snippetLines.slice(0, maxScriptLines).join('\n')}\n...（已截断，最多展示 ${maxScriptLines} 行）`
        : top.snippet;
    lines.push(`\`\`\`\n${preview}\n\`\`\``);
  } else {
    lines.push(`[${top.modName}] 根据文档（${top.filePath} · ${top.title}）：`);
    const body = top.snippet.replace(/^#+\s*.*\n?/, '').trim();
    lines.push(body);
  }

  if (top.sourceType === 'localization' || top.sourceType === 'tsv') {
    lines.push(`来源：${top.filePath}${top.line ? `:${top.line}` : ''}`);
  }

  const others = hits.slice(1, 4);
  if (others.length > 0) {
    lines.push('\n其他相关（换个关键词可直接查）：');
    for (const h of others) lines.push(`• ${describeAlternative(h)}`);
  }

  return sanitizeReplyForGroupRole(lines.join('\n'), role).text;
}

function describeAlternative(hit: KnowledgeHit): string {
  const id = hit.relatedScript?.id || hit.matchedKey || hit.title;
  const where = hit.relatedScript
    ? `${hit.relatedScript.filePath}:${hit.relatedScript.startLine}`
    : `${hit.filePath}${hit.line ? `:${hit.line}` : ''}`;
  // Strip Paradox colour codes (§Y…§!) and escaped newlines so the label reads as plain text.
  const text =
    hit.sourceType === 'localization' || hit.sourceType === 'tsv'
      ? hitText(hit).replace(/§[A-Za-z!]/g, '').replace(/\\n|\s+/g, ' ').trim()
      : '';
  const label = text.length > 24 ? `${text.slice(0, 24)}…` : text;
  return `${label ? `${label} — ` : ''}${id}（${where}）`;
}
