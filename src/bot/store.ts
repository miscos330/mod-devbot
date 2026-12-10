import fs from 'fs';
import path from 'path';
import {
  BotConfig,
  BugTicket,
  GroupBinding,
  ModDocument,
  ModEntry,
  ModIndexStats,
  SimulatedMessage,
} from './types';
import {
  SEED_MOD_DOCUMENTS,
  computeModIndexStats,
  scanModDirectory,
} from './modIndex';
import { SEED_BUG_TICKETS, formatBugMarkdown } from './bugTracker';
import { DEFAULT_BOT_CONFIG } from './deployBundle';
import {
  isValidModId,
  loadGroupsConfig,
  loadModsConfig,
  resolveInsideDir,
  saveGroupsConfig,
  saveModsConfig,
} from './configLoader';
import { getModRepoDir } from './gitSync';

export interface WorkbenchState {
  config: BotConfig;
  mods: ModEntry[];
  groups: GroupBinding[];
  docs: ModDocument[];
  modStats: Record<string, ModIndexStats>;
  bugs: BugTicket[];
  messages: SimulatedMessage[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const BUGS_BASE_DIR = path.join(DATA_DIR, 'bugs');
const STATE_FILE = path.join(DATA_DIR, 'workbench-state.json');

const SEED_MESSAGES: SimulatedMessage[] = [
  {
    id: 'msg-seed-1',
    groupId: '789123456',
    role: 'player',
    senderName: '紫衣贵族',
    senderQq: '204819201',
    text: '@天命史官 拜占庭军区制复兴事件怎么触发？',
    timestamp: '20:14',
  },
  {
    id: 'msg-seed-2',
    groupId: '789123456',
    role: 'bot',
    senderName: '天命史官',
    senderQq: '10086001',
    text: `[OEBYZ-Phoenix] 已通过本地化反查到脚本「byz_phoenix_events.1」（events/byz_phoenix_events.txt:3-30）：
• 对应词条：byz_phoenix_events.1.t → 军区制复兴与凤凰诏书
\`\`\`
country_event = {
  id = byz_phoenix_events.1
  trigger = {
    tag = BYZ
    current_year >= 1360
    owns_location = constantinople
    owns_location = thessaloniki
    has_situation = byz_phoenix_revival
    NOT = { has_country_flag = byz_theme_restored }
  }
}
\`\`\`
参考来源：[OEBYZ-Phoenix] localization/simp_chinese/byz_phoenix_l_simp_chinese.yml:2 / [OEBYZ-Phoenix] events/byz_phoenix_events.txt:3`,
    timestamp: '20:14',
    usedAi: false,
    routing: {
      action: 'reply_qa',
      intent: 'qa_script',
      reason: '识别为模组机制/脚本反查问题，仅在当前群绑定的模组只读索引中检索。',
      triggeredBy: 'mention',
      strippedQuery: '拜占庭军区制复兴事件怎么触发？',
      groupId: '789123456',
      groupRole: 'internal',
      scopedModIds: ['oebyz-phoenix', 'qyvaria-zh'],
      matchedHits: [
        {
          modId: 'oebyz-phoenix',
          modName: 'OEBYZ-Phoenix',
          game: 'eu5',
          sourceType: 'localization',
          filePath: 'localization/simp_chinese/byz_phoenix_l_simp_chinese.yml',
          line: 2,
          title: 'byz_phoenix_events.1.t → 军区制复兴与凤凰诏书',
          snippet: 'byz_phoenix_events.1.t:0 "军区制复兴与凤凰诏书"',
          score: 12,
          matchedKey: 'byz_phoenix_events.1.t',
          relatedScript: {
            id: 'byz_phoenix_events.1',
            filePath: 'events/byz_phoenix_events.txt',
            startLine: 3,
            endLine: 30,
            kind: 'event',
            code: `country_event = {\n  id = byz_phoenix_events.1\n  trigger = {\n    tag = BYZ\n    current_year >= 1360\n    owns_location = constantinople\n    owns_location = thessaloniki\n    has_situation = byz_phoenix_revival\n    NOT = { has_country_flag = byz_theme_restored }\n  }\n}`,
          },
        },
      ],
    },
  },
];

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function getBugFilePath(bug: Pick<BugTicket, 'modId' | 'status' | 'id'>): string {
  const safeModId = isValidModId(bug.modId) ? bug.modId : 'default';
  return resolveInsideDir(BUGS_BASE_DIR, safeModId, bug.status, `${bug.id}.md`);
}

export function syncBugMarkdownFiles(bugs: BugTicket[], mods: ModEntry[]): void {
  ensureDir(BUGS_BASE_DIR);

  const allModIds = new Set<string>(mods.map((m) => m.id));
  for (const bug of bugs) {
    if (isValidModId(bug.modId)) allModIds.add(bug.modId);
  }

  for (const modId of allModIds) {
    for (const status of ['open', 'known', 'fixed'] as const) {
      const dir = resolveInsideDir(BUGS_BASE_DIR, modId, status);
      ensureDir(dir);
      for (const file of fs.readdirSync(dir)) {
        if (file.endsWith('.md')) {
          fs.unlinkSync(path.join(dir, file));
        }
      }
    }
  }

  for (const bug of bugs) {
    const target = getBugFilePath(bug);
    ensureDir(path.dirname(target));
    fs.writeFileSync(target, formatBugMarkdown(bug), 'utf8');
  }
}

export function rebuildSingleModIndex(
  mod: ModEntry,
  maxFilesLimit: number,
  manualDocs: ModDocument[] = []
): { docs: ModDocument[]; stats: ModIndexStats } {
  const rootDir =
    mod.source.type === 'git' ? getModRepoDir(mod.id) : mod.source.path.trim();

  if (rootDir && fs.existsSync(rootDir)) {
    const scanned = scanModDirectory(mod, rootDir, maxFilesLimit);
    const mergedDocs = [...scanned.docs, ...manualDocs.filter((d) => d.modId === mod.id)];
    return {
      docs: mergedDocs,
      stats: scanned.stats,
    };
  }

  // Fallback to built-in seed docs + user-added manual docs for this mod
  const seedDocs = SEED_MOD_DOCUMENTS.filter((d) => d.modId === mod.id);
  const combined = [...seedDocs, ...manualDocs.filter((d) => d.modId === mod.id)];
  const warning =
    mod.source.type === 'local' && !mod.source.path
      ? '本地路径尚未填写，当前使用内置示例索引（请在「模组注册表」填写本机目录后重建索引）。'
      : '尚未执行 Git 克隆，当前使用内置示例索引（点击「立即同步 Git」即可拉取真实仓库）。';

  return {
    docs: combined,
    stats: computeModIndexStats(mod, combined, {
      sourceMode: 'seed',
      maxFilesLimit,
      warning,
    }),
  };
}

export function rebuildAllModIndexes(
  mods: ModEntry[],
  maxFilesLimit: number,
  existingManualDocs: ModDocument[] = []
): { docs: ModDocument[]; modStats: Record<string, ModIndexStats> } {
  const allDocs: ModDocument[] = [];
  const modStats: Record<string, ModIndexStats> = {};

  for (const mod of mods) {
    const result = rebuildSingleModIndex(mod, maxFilesLimit, existingManualDocs);
    allDocs.push(...result.docs);
    modStats[mod.id] = result.stats;
  }

  return { docs: allDocs, modStats };
}

function readPositiveIntEnv(env: Record<string, string | undefined>, name: string): number | undefined {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

// .env is the operator's deployment config, so it wins over values persisted
// in data/workbench-state.json (which ships with demo values from AI Studio).
export function applyEnvOverrides(
  config: BotConfig,
  env: Record<string, string | undefined> = process.env
): BotConfig {
  const botSelfQq = env.BOT_SELF_QQ?.trim();
  const maxIndexedFiles = readPositiveIntEnv(env, 'MAX_INDEXED_FILES');
  const gitSyncIntervalMin = readPositiveIntEnv(env, 'GIT_SYNC_INTERVAL_MIN');
  const geminiMaxPerMinPerGroup = readPositiveIntEnv(env, 'GEMINI_MAX_PER_MIN_PER_GROUP');
  return {
    ...config,
    ...(botSelfQq && /^\d{5,12}$/.test(botSelfQq) ? { botSelfQq } : {}),
    ...(maxIndexedFiles !== undefined ? { maxIndexedFiles: Math.max(20, Math.min(20000, maxIndexedFiles)) } : {}),
    ...(gitSyncIntervalMin !== undefined ? { gitSyncIntervalMin: Math.min(1440, gitSyncIntervalMin) } : {}),
    ...(geminiMaxPerMinPerGroup !== undefined ? { geminiMaxPerMinPerGroup } : {}),
  };
}

export function loadState(): WorkbenchState {
  ensureDir(DATA_DIR);
  const mods = loadModsConfig();
  const groups = loadGroupsConfig();

  let config: BotConfig = { ...DEFAULT_BOT_CONFIG };
  let bugs: BugTicket[] = [...SEED_BUG_TICKETS];
  let messages: SimulatedMessage[] = [...SEED_MESSAGES];
  let manualDocs: ModDocument[] = [];

  if (fs.existsSync(STATE_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (parsed.config) {
        config = {
          ...DEFAULT_BOT_CONFIG,
          ...parsed.config,
          geminiModel: process.env.GEMINI_MODEL?.trim() || parsed.config.geminiModel || DEFAULT_BOT_CONFIG.geminiModel,
        };
      }
      if (Array.isArray(parsed.bugs) && parsed.bugs.length > 0 && parsed.bugs[0]?.modId) {
        bugs = parsed.bugs;
      }
      if (Array.isArray(parsed.messages) && parsed.messages.every((m: any) => typeof m.groupId === 'string')) {
        messages = parsed.messages;
      }
      if (Array.isArray(parsed.manualDocs)) {
        manualDocs = parsed.manualDocs;
      }
    } catch {
      // Fallback to clean seed state
    }
  }

  config = applyEnvOverrides(config);

  const { docs, modStats } = rebuildAllModIndexes(mods, config.maxIndexedFiles, manualDocs);
  const state: WorkbenchState = {
    config,
    mods,
    groups,
    docs,
    modStats,
    bugs,
    messages,
  };

  syncBugMarkdownFiles(state.bugs, state.mods);
  return state;
}

export function saveState(state: WorkbenchState): void {
  ensureDir(DATA_DIR);
  const manualDocs = state.docs.filter((d) => d.id.startsWith('manual-'));
  const persisted = {
    config: state.config,
    bugs: state.bugs,
    messages: state.messages,
    manualDocs,
  };
  fs.writeFileSync(STATE_FILE, JSON.stringify(persisted, null, 2), 'utf8');
  saveModsConfig(state.mods);
  saveGroupsConfig(state.groups);
  syncBugMarkdownFiles(state.bugs, state.mods);
}
