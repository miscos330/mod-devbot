import { ErrorCategory, ErrorLogEntry, ErrorSeverity, GameType, ParsedErrorLog } from './types';

const PARADOX_NOISE_PATTERNS: RegExp[] = [
  /failed to load texture/i,
  /gui\s+warning/i,
  /music\s+track/i,
  /checksum\s+mismatch/i,
  /dx12|vulkan|shader\s+cache/i,
  /portrait\s+modifier\s+warning/i,
  /audio\s+bank\s+not\s+found/i,
  /dlc\s+signature/i,
  /bitmapfont/i,
];

const TOTAL_WAR_NOISE_PATTERNS: RegExp[] = [
  /^\s*(?:\[[\d:. -]+\]\s*)?(?:out|info|debug)\s*[:>]/i,
  /loading\s+script\s+file/i,
  /campaign\s+script\s+initialised/i,
  /listener\s+added/i,
  /faction\s+turn\s+start\s+log/i,
  /mod\s+loaded\s+successfully/i,
];

function classifyParadoxEntry(line: string): { severity: ErrorSeverity; category: ErrorCategory } {
  if (/crash|ctd|fatal|exception|access violation|segmentation fault/i.test(line)) {
    return { severity: 'critical', category: 'crash' };
  }
  if (/missing localization|missing localisation|loc key|unlocalized/i.test(line)) {
    return { severity: 'warning', category: 'missing_loc' };
  }
  if (/spriteType|GFX_|texturefile|interface\/.*\.gfx/i.test(line)) {
    return { severity: 'error', category: 'gfx_error' };
  }
  if (/unexpected token|syntax error|missing closing brace|unclosed/i.test(line)) {
    return { severity: 'error', category: 'syntax' };
  }
  if (
    /script error|undefined effect|undefined trigger|invalid modifier|unknown event|database error|unknown focus|invalid focus/i.test(
      line
    )
  ) {
    return { severity: 'error', category: 'script_error' };
  }
  return { severity: 'warning', category: 'other' };
}

function classifyTotalWarEntry(line: string): { severity: ErrorSeverity; category: ErrorCategory } {
  if (/crash|ctd|fatal|access violation|minidump/i.test(line)) {
    return { severity: 'critical', category: 'crash' };
  }
  if (
    /attempt to (?:index|call|perform arithmetic|concatenate)|nil value|stack traceback|script_error|lua\s+error|\bsyntax error\b|\.lua:\d+:/i.test(
      line
    )
  ) {
    return { severity: 'error', category: 'lua_error' };
  }
  if (/db\/|table\s+error|invalid\s+key|foreign\s+key|missing\s+column/i.test(line)) {
    return { severity: 'error', category: 'db_error' };
  }
  if (/missing\s+loc|loc\.tsv|unlocalized/i.test(line)) {
    return { severity: 'warning', category: 'missing_loc' };
  }
  return { severity: 'warning', category: 'other' };
}

function extractParadoxLocation(line: string): { filePath?: string; fileLine?: number } {
  const colonMatch = line.match(/([A-Za-z0-9_/-]+\.(?:txt|yml|gui|gfx|info)):(\d+)/i);
  if (colonMatch) {
    return {
      filePath: colonMatch[1],
      fileLine: Number(colonMatch[2]),
    };
  }

  const fileLineMatch = line.match(
    /file:\s*['"]?([A-Za-z0-9_/-]+\.(?:txt|yml|gui|gfx))['"]?\s+line:\s*(\d+)/i
  );
  if (fileLineMatch) {
    return {
      filePath: fileLineMatch[1],
      fileLine: Number(fileLineMatch[2]),
    };
  }

  const pathOnlyMatch = line.match(
    /((?:events|common|localization|localisation|interface|history|decisions|in_game|map_data)\/[A-Za-z0-9_/-]+\.(?:txt|yml|gfx))/i
  );
  if (pathOnlyMatch) {
    return { filePath: pathOnlyMatch[1] };
  }

  return {};
}

function extractTotalWarLocation(line: string): { filePath?: string; fileLine?: number } {
  // Matches Lua stack traces like script/campaign/mod/ym_events.lua:42: or ...ym_events.lua:42
  const luaMatch = line.match(/((?:script|db|text)[\\/][A-Za-z0-9_\\/-]+\.(?:lua|tsv)):(\d+)/i);
  if (luaMatch) {
    return {
      filePath: luaMatch[1].replace(/\\/g, '/'),
      fileLine: Number(luaMatch[2]),
    };
  }

  const shortLuaMatch = line.match(/([A-Za-z0-9_-]+\.(?:lua|tsv)):(\d+)/i);
  if (shortLuaMatch) {
    return {
      filePath: shortLuaMatch[1],
      fileLine: Number(shortLuaMatch[2]),
    };
  }

  const pathOnly = line.match(/((?:script|db|text)[\\/][A-Za-z0-9_\\/-]+\.(?:lua|tsv))/i);
  if (pathOnly) {
    return { filePath: pathOnly[1].replace(/\\/g, '/') };
  }

  return {};
}

export function parseParadoxErrorLog(
  rawLog: string,
  modNamespace = '',
  game: 'eu5' | 'hoi4' = 'eu5'
): ParsedErrorLog {
  const lines = rawLog.split(/\r?\n/);
  let noiseLinesStripped = 0;
  const actionableEntries: ErrorLogEntry[] = [];
  const seenSignatures = new Set<string>();
  const suspectedFilesSet = new Set<string>();

  const nsLower = modNamespace.trim().toLowerCase();

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    const isNoise = PARADOX_NOISE_PATTERNS.some((re) => re.test(trimmed));
    const mentionsNamespace = nsLower.length > 0 && trimmed.toLowerCase().includes(nsLower);

    if (isNoise && !mentionsNamespace) {
      noiseLinesStripped++;
      continue;
    }

    const { severity, category } = classifyParadoxEntry(trimmed);
    const isActionable =
      mentionsNamespace ||
      severity === 'critical' ||
      category === 'script_error' ||
      category === 'gfx_error' ||
      category === 'syntax' ||
      category === 'missing_loc';

    if (!isActionable) {
      noiseLinesStripped++;
      continue;
    }

    const { filePath, fileLine } = extractParadoxLocation(trimmed);
    const cleanedMessage = trimmed
      .replace(/^\[[\d:. -]+\]/, '')
      .replace(/^\[(?:error|script|pdx|warning|gfx)\]\s*/i, '')
      .trim();

    const sig = `${category}::${filePath || ''}::${fileLine || ''}::${cleanedMessage.slice(0, 80)}`;
    if (seenSignatures.has(sig)) {
      noiseLinesStripped++;
      continue;
    }
    seenSignatures.add(sig);

    if (filePath) {
      suspectedFilesSet.add(fileLine ? `${filePath}:${fileLine}` : filePath);
    }

    actionableEntries.push({
      lineNumber: i + 1,
      severity,
      category,
      message: cleanedMessage,
      filePath,
      fileLine,
      raw: trimmed,
    });
  }

  const suspectedFiles = Array.from(suspectedFilesSet);
  const criticalCount = actionableEntries.filter((e) => e.severity === 'critical').length;
  const errorCount = actionableEntries.filter((e) => e.severity === 'error').length;
  const warningCount = actionableEntries.filter((e) => e.severity === 'warning').length;

  let summary = `未检测到可定位的 ${game.toUpperCase()} Paradox 脚本或崩溃报错。`;
  if (actionableEntries.length > 0) {
    summary = `[${game.toUpperCase()} Paradox 日志] 共清洗 ${lines.length} 行，过滤 ${noiseLinesStripped} 行无害/重复告警，提取 ${actionableEntries.length} 条线索（崩溃 ${criticalCount} / 脚本或 GFX 错误 ${errorCount} / 本地化或告警 ${warningCount}）。`;
  }

  return {
    game,
    totalLines: lines.length,
    noiseLinesStripped,
    actionableEntries,
    suspectedFiles,
    summary,
  };
}

export function parseTotalWarErrorLog(
  rawLog: string,
  modNamespace = 'ym_'
): ParsedErrorLog {
  const lines = rawLog.split(/\r?\n/);
  let noiseLinesStripped = 0;
  const actionableEntries: ErrorLogEntry[] = [];
  const seenSignatures = new Set<string>();
  const suspectedFilesSet = new Set<string>();

  const nsLower = modNamespace.trim().toLowerCase();

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    const { severity, category } = classifyTotalWarEntry(trimmed);
    const mentionsNamespace = nsLower.length > 0 && trimmed.toLowerCase().includes(nsLower);
    const isNoise = TOTAL_WAR_NOISE_PATTERNS.some((re) => re.test(trimmed));

    if (isNoise && category === 'other' && severity !== 'critical') {
      noiseLinesStripped++;
      continue;
    }

    const isActionable =
      severity === 'critical' ||
      category === 'lua_error' ||
      category === 'db_error' ||
      category === 'missing_loc' ||
      (mentionsNamespace && /error|fail|nil|exception|warning/i.test(trimmed));

    if (!isActionable) {
      noiseLinesStripped++;
      continue;
    }

    const { filePath, fileLine } = extractTotalWarLocation(trimmed);
    const cleanedMessage = trimmed
      .replace(/^\[[\d:. -]+\]/, '')
      .replace(/^\[(?:lua|script|error|warning)\]\s*/i, '')
      .trim();

    const sig = `${category}::${filePath || ''}::${fileLine || ''}::${cleanedMessage.slice(0, 80)}`;
    if (seenSignatures.has(sig)) {
      noiseLinesStripped++;
      continue;
    }
    seenSignatures.add(sig);

    if (filePath) {
      suspectedFilesSet.add(fileLine ? `${filePath}:${fileLine}` : filePath);
    }

    actionableEntries.push({
      lineNumber: i + 1,
      severity,
      category,
      message: cleanedMessage,
      filePath,
      fileLine,
      raw: trimmed,
    });
  }

  const suspectedFiles = Array.from(suspectedFilesSet);
  const criticalCount = actionableEntries.filter((e) => e.severity === 'critical').length;
  const luaCount = actionableEntries.filter((e) => e.category === 'lua_error').length;
  const otherCount = actionableEntries.length - criticalCount - luaCount;

  let summary = '未检测到可定位的 Total War Lua 或脚本报错。';
  if (actionableEntries.length > 0) {
    summary = `[TW3K Total War 脚本日志] 共清洗 ${lines.length} 行，过滤 ${noiseLinesStripped} 行普通输出，提取 ${actionableEntries.length} 条线索（崩溃 ${criticalCount} / Lua 错误 ${luaCount} / 数据表或告警 ${otherCount}）。`;
  }

  return {
    game: 'tw3k',
    totalLines: lines.length,
    noiseLinesStripped,
    actionableEntries,
    suspectedFiles,
    summary,
  };
}

export function parseErrorLog(
  rawLog: string,
  game: GameType,
  modNamespace = ''
): ParsedErrorLog {
  if (game === 'tw3k') {
    return parseTotalWarErrorLog(rawLog, modNamespace);
  }
  return parseParadoxErrorLog(rawLog, modNamespace, game);
}
