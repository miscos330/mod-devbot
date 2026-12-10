export type GameType = 'eu5' | 'hoi4' | 'tw3k';

export type ModSource =
  | { type: 'local'; path: string }
  | { type: 'git'; repo: string; branch?: string };

export interface ModEntry {
  id: string;
  game: GameType;
  name: string;
  source: ModSource;
  include: string[];
  exclude: string[];
  namespacePrefix: string;
  faqPath: string;
}

export interface ModGitSyncStatus {
  modId: string;
  status: 'idle' | 'syncing' | 'ok' | 'error' | 'not_git';
  lastSyncAt: string | null;
  commitHash: string | null;
  branch: string | null;
  message: string;
  repoDir: string | null;
}

export interface ModIndexStats {
  modId: string;
  game: GameType;
  sourceMode: 'disk' | 'seed';
  indexedAt: string;
  totalFiles: number;
  maxFilesLimit: number;
  limitReached: boolean;
  localizationEntries: number;
  scriptBlocks: number;
  gfxEntries: number;
  tsvRows: number;
  skippedOversizedFiles: string[];
  skippedPackFiles: string[];
  skippedPackCount: number;
  warning?: string;
}

export type GroupRole = 'internal' | 'public';

export interface GroupBinding {
  groupId: string;
  name: string;
  modIds: string[];
  role: GroupRole;
  aiMaxPerMin: number;
}

export type ModDocKind =
  | 'faq'
  | 'localization'
  | 'script'
  | 'changelog'
  | 'gfx'
  | 'lua'
  | 'tsv';

export interface ModDocument {
  id: string;
  modId: string;
  game: GameType;
  path: string;
  kind: ModDocKind;
  title: string;
  content: string;
  updatedAt: string;
}

/** A document without its text, for listing; fetch the text from /api/docs/content. */
export interface ModDocSummary extends Omit<ModDocument, 'content'> {
  lineCount: number;
}

export interface LocalizationEntry {
  key: string;
  text: string;
  filePath: string;
  line: number;
  lang?: string;
}

export interface ScriptBlock {
  id: string;
  filePath: string;
  startLine: number;
  endLine: number;
  kind: 'event' | 'decision' | 'modifier' | 'focus' | 'gfx' | 'lua_fn' | 'tsv_row' | 'block';
  code: string;
}

export interface KnowledgeHit {
  modId: string;
  modName: string;
  game: GameType;
  sourceType: ModDocKind;
  filePath: string;
  line?: number;
  title: string;
  snippet: string;
  score: number;
  matchedKey?: string;
  relatedScript?: ScriptBlock;
  relatedGfx?: ScriptBlock;
}

export type ErrorSeverity = 'critical' | 'error' | 'warning';
export type ErrorCategory =
  | 'script_error'
  | 'missing_loc'
  | 'crash'
  | 'syntax'
  | 'lua_error'
  | 'gfx_error'
  | 'db_error'
  | 'other';

export interface ErrorLogEntry {
  lineNumber: number;
  severity: ErrorSeverity;
  category: ErrorCategory;
  message: string;
  filePath?: string;
  fileLine?: number;
  raw: string;
}

export interface ParsedErrorLog {
  game: GameType;
  totalLines: number;
  noiseLinesStripped: number;
  actionableEntries: ErrorLogEntry[];
  suspectedFiles: string[];
  summary: string;
}

export type BugStatus = 'open' | 'known' | 'fixed';
export type BugSeverity = 'critical' | 'high' | 'normal';

export interface BugTicket {
  id: string;
  modId: string;
  game: GameType;
  title: string;
  status: BugStatus;
  severity: BugSeverity;
  reportsCount: number;
  modVersion: string;
  gameVersion: string;
  countryOrYear: string;
  reproSteps: string;
  description: string;
  workaround?: string;
  suspectedFiles: string[];
  logExcerpt?: string;
  screenshotSummary?: string;
  /** Public GitHub issue opened for this ticket, when issue sync is enabled. */
  githubIssueUrl?: string;
  reporterQq: string;
  reporterName: string;
  createdAt: string;
  updatedAt: string;
}

export interface BotConfig {
  botName: string;
  botSelfQq: string;
  onebotWsUrl: string;
  triggerPrefixes: string[];
  groupCooldownSec: number;
  userMaxPerMin: number;
  geminiModel: string;
  geminiMaxPerMinPerGroup: number;
  maxIndexedFiles: number;
  gitSyncIntervalMin: number;
  bugsOutputDir: string;
  useAiSynthesis: boolean;
  blockPromptInjection: boolean;
}

export type RouteAction =
  | 'reply_qa'
  | 'collect_bug'
  | 'dedup_bug'
  | 'need_more_info'
  | 'ignored'
  | 'blocked_injection'
  | 'rate_limited'
  | 'unbound_group';

export type MessageIntent =
  | 'qa_faq'
  | 'qa_script'
  | 'bug_report'
  | 'ignored'
  | 'blocked_injection'
  | 'rate_limited'
  | 'unbound_group';

export interface RoutingDecision {
  action: RouteAction;
  intent: MessageIntent;
  reason: string;
  triggeredBy: string;
  strippedQuery: string;
  groupId: string;
  groupRole?: GroupRole;
  scopedModIds: string[];
  matchedHits: KnowledgeHit[];
  parsedLog?: ParsedErrorLog;
  affectedBugId?: string;
  affectedModId?: string;
  missingFields?: string[];
  publicRedacted?: boolean;
}

export interface SimulatedMessage {
  id: string;
  groupId: string;
  role: 'player' | 'bot' | 'system';
  senderName: string;
  senderQq: string;
  text: string;
  timestamp: string;
  attachmentLog?: string;
  attachmentImageName?: string;
  routing?: RoutingDecision;
  usedAi?: boolean;
  aiError?: string;
}

export interface OneBotConnectionStatus {
  protocol: 'LuckyLillia (OneBot v11)';
  configured: boolean;
  connected: boolean;
  wsUrl: string;
  envSource: 'ONEBOT_WS_URL' | 'NAPCAT_WS_URL' | 'default';
  reconnectAttempt: number;
  nextReconnectMs: number | null;
  lastEventAt: string | null;
  lastError: string | null;
  handledMessages: number;
  downloadedLogFiles: number;
}
