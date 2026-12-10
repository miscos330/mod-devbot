import fs from 'fs';
import path from 'path';
import { GameType, GroupBinding, ModEntry } from './types';

export const CONFIG_DIR = path.resolve(process.cwd(), 'config');
export const MODS_CONFIG_FILE = path.join(CONFIG_DIR, 'mods.json');
export const MODS_EXAMPLE_FILE = path.join(CONFIG_DIR, 'mods.example.json');
export const GROUPS_CONFIG_FILE = path.join(CONFIG_DIR, 'groups.json');
export const GROUPS_EXAMPLE_FILE = path.join(CONFIG_DIR, 'groups.example.json');

export const GAME_LABELS: Record<GameType, string> = {
  eu5: '欧陆风云5 (EU5)',
  hoi4: '钢铁雄心4 (HOI4)',
  tw3k: '全面战争：三国 (TW3K)',
};

const VALID_GAMES: GameType[] = ['eu5', 'hoi4', 'tw3k'];

export function isValidModId(id: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{1,63}$/i.test(id);
}

export function isValidGitRepo(repo: string): boolean {
  // Strictly allow owner/name or https://... without option flags or whitespace
  if (!repo || repo.startsWith('-') || /\s/.test(repo)) return false;
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) return true;
  if (/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._/-]+(?:\.git)?$/.test(repo)) return true;
  return false;
}

export function isValidGitBranch(branch?: string): boolean {
  if (!branch) return true;
  if (branch.startsWith('-') || /\s|\.\./.test(branch)) return false;
  return /^[A-Za-z0-9._/-]{1,80}$/.test(branch);
}

export function resolveInsideDir(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    throw new Error(`路径越界：拒绝访问目录之外的路径 (${resolvedTarget})`);
  }
  return resolvedTarget;
}

export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').trim();
  let regexStr = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
        } else {
          regexStr += '.*';
          i += 2;
        }
      } else {
        regexStr += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      regexStr += '\\' + ch;
      i += 1;
    } else {
      regexStr += ch;
      i += 1;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr, 'i');
}

export function matchesGlobs(
  relPath: string,
  include: string[],
  exclude: string[]
): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (exclude.some((p) => globToRegExp(p).test(normalized))) {
    return false;
  }
  if (!include || include.length === 0) return true;
  return include.some((p) => globToRegExp(p).test(normalized));
}

export const DEFAULT_MOD_ENTRIES: ModEntry[] = [
  {
    id: 'oebyz-phoenix',
    game: 'eu5',
    name: 'OEBYZ-Phoenix',
    source: { type: 'git', repo: 'miscos330/OEBYZ-Phoenix' },
    include: [
      'FAQ.md',
      'CHANGELOG.md',
      'README.md',
      'localization/**/*_l_simp_chinese.yml',
      'localization/**/*_l_english.yml',
      'events/**/*.txt',
      'common/**/*.txt',
      'history/**/*.txt',
      'decisions/**/*.txt',
    ],
    exclude: ['**/.git/**', '**/gfx/**', '**/*.dds', '**/*.png'],
    namespacePrefix: 'byz_',
    faqPath: 'FAQ.md',
  },
  {
    id: 'qyvaria-zh',
    game: 'eu5',
    name: 'Qyvaria 简中汉化',
    source: { type: 'local', path: '' },
    include: [
      'FAQ.md',
      'CHANGELOG.md',
      'localization/**/*_l_simp_chinese.yml',
      'localization/**/*_l_english.yml',
      'events/**/*.txt',
      'common/**/*.txt',
    ],
    exclude: ['**/.git/**', '**/*.dds'],
    namespacePrefix: 'qyv_',
    faqPath: 'FAQ.md',
  },
  {
    id: 'dh-shattered-dawn',
    game: 'hoi4',
    name: 'Darkest Hour Shattered Dawn',
    source: { type: 'git', repo: 'miscos330/Darkest-Hour-Shattered-Dawn' },
    include: [
      'FAQ.md',
      'CHANGELOG.md',
      'localization/**/*_l_simp_chinese.yml',
      'localization/**/*_l_english.yml',
      'localisation/**/*_l_simp_chinese.yml',
      'localisation/**/*_l_english.yml',
      'events/**/*.txt',
      'common/**/*.txt',
      'history/**/*.txt',
      'interface/**/*.gfx',
    ],
    exclude: ['**/.git/**', '**/gfx/**', '**/*.dds', '**/*.tga'],
    namespacePrefix: 'dh_',
    faqPath: 'FAQ.md',
  },
  {
    id: 'mod-yuanmo',
    game: 'tw3k',
    name: '元末',
    source: { type: 'git', repo: 'your-name/your-tw3k-mod' },
    include: [
      'FAQ.md',
      'CHANGELOG.md',
      'script/**/*.lua',
      'db/**/*.tsv',
      'text/**/*.loc.tsv',
      'text/**/*.tsv',
    ],
    exclude: ['**/.git/**', '**/*.pack'],
    namespacePrefix: 'ym_',
    faqPath: 'FAQ.md',
  },
];

export const DEFAULT_GROUP_BINDINGS: GroupBinding[] = [
  {
    groupId: '789123456',
    name: 'EU5 模组内测开发群',
    modIds: ['oebyz-phoenix', 'qyvaria-zh'],
    role: 'internal',
    aiMaxPerMin: 12,
  },
  {
    groupId: '789123457',
    name: 'OEBYZ-Phoenix 玩家交流群',
    modIds: ['oebyz-phoenix'],
    role: 'public',
    aiMaxPerMin: 6,
  },
  {
    groupId: '789123458',
    name: 'HOI4 Darkest Hour 玩家群',
    modIds: ['dh-shattered-dawn'],
    role: 'public',
    aiMaxPerMin: 6,
  },
  {
    groupId: '789123459',
    name: '全战三国《元末》内测群',
    modIds: ['mod-yuanmo'],
    role: 'internal',
    aiMaxPerMin: 10,
  },
];

export function sanitizeModEntry(raw: Partial<ModEntry>): ModEntry {
  const id = String(raw.id || '').trim();
  if (!isValidModId(id)) {
    throw new Error(`无效的模组 ID（仅允许字母/数字/短横线/下划线）：${id}`);
  }
  const game = VALID_GAMES.includes(raw.game as GameType) ? (raw.game as GameType) : 'eu5';
  const name = String(raw.name || id).trim();
  const src = raw.source;
  let source: ModEntry['source'];

  if (src?.type === 'git') {
    const repo = String(src.repo || '').trim();
    if (!isValidGitRepo(repo)) {
      throw new Error(`无效的 Git 仓库地址（需为 owner/name 或 https URL）：${repo}`);
    }
    const branch = src.branch ? String(src.branch).trim() : undefined;
    if (!isValidGitBranch(branch)) {
      throw new Error(`无效的 Git 分支名：${branch}`);
    }
    source = branch ? { type: 'git', repo, branch } : { type: 'git', repo };
  } else {
    source = { type: 'local', path: String(src?.type === 'local' ? src.path || '' : '').trim() };
  }

  return {
    id,
    game,
    name,
    source,
    include: Array.isArray(raw.include)
      ? raw.include.map((s) => String(s).trim()).filter(Boolean)
      : ['FAQ.md'],
    exclude: Array.isArray(raw.exclude)
      ? raw.exclude.map((s) => String(s).trim()).filter(Boolean)
      : ['**/.git/**'],
    namespacePrefix: String(raw.namespacePrefix || '').trim(),
    faqPath: String(raw.faqPath || 'FAQ.md').trim(),
  };
}

export function sanitizeGroupBinding(raw: Partial<GroupBinding>): GroupBinding {
  const groupId = String(raw.groupId || '').trim();
  if (!/^\d{5,15}$/.test(groupId)) {
    throw new Error(`无效的 QQ 群号（需为 5~15 位数字）：${groupId}`);
  }
  const role = raw.role === 'internal' ? 'internal' : 'public';
  const modIds = Array.isArray(raw.modIds)
    ? Array.from(new Set(raw.modIds.map((m) => String(m).trim()).filter(Boolean)))
    : [];
  const aiMaxPerMin =
    typeof raw.aiMaxPerMin === 'number' && Number.isFinite(raw.aiMaxPerMin)
      ? Math.max(0, Math.min(60, Math.floor(raw.aiMaxPerMin)))
      : 6;

  return {
    groupId,
    name: String(raw.name || `QQ群 ${groupId}`).trim(),
    modIds,
    role,
    aiMaxPerMin,
  };
}

export function loadModsConfig(): ModEntry[] {
  const candidates = [MODS_CONFIG_FILE, MODS_EXAMPLE_FILE];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((item) => sanitizeModEntry(item));
        }
      } catch {
        // Fall through
      }
    }
  }
  return [...DEFAULT_MOD_ENTRIES];
}

export function saveModsConfig(mods: ModEntry[]): void {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
  fs.writeFileSync(MODS_CONFIG_FILE, JSON.stringify(mods, null, 2) + '\n', 'utf8');
}

export function loadGroupsConfig(): GroupBinding[] {
  const candidates = [GROUPS_CONFIG_FILE, GROUPS_EXAMPLE_FILE];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((item) => sanitizeGroupBinding(item));
        }
      } catch {
        // Fall through
      }
    }
  }
  return [...DEFAULT_GROUP_BINDINGS];
}

export function saveGroupsConfig(groups: GroupBinding[]): void {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
  fs.writeFileSync(GROUPS_CONFIG_FILE, JSON.stringify(groups, null, 2) + '\n', 'utf8');
}
