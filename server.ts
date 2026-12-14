import 'dotenv/config';
import express from 'express';
import path from 'path';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import {
  loadState,
  rebuildAllModIndexes,
  rebuildSingleModIndex,
  saveState,
} from './src/bot/store';
import {
  buildDeterministicQaReply,
  sanitizeReplyForGroupRole,
  searchModKnowledge,
  buildLocLookup,
  docSummaries,
  docSummary,
} from './src/bot/modIndex';
import { parseErrorLog } from './src/bot/errorLogParser';
import {
  checkAndConsumeAiQuota,
  createRateLimitState,
  evaluateIncomingMessage,
} from './src/bot/router';
import {
  extractStructuredBug,
  findSimilarBug,
  formatBugMarkdown,
  generateDevHandoffPrompt,
  getMissingBugFields,
  nextBugIdForMod,
} from './src/bot/bugTracker';
import { generateDeploymentArtifacts } from './src/bot/deployBundle';
import { OneBotClient } from './src/bot/onebot';
import { GitSyncManager } from './src/bot/gitSync';
import { sanitizeGroupBinding, sanitizeModEntry } from './src/bot/configLoader';
import { ModerationRuntime, ModerationStore } from './src/bot/moderationRuntime';
import { CommunityRuntime } from './src/bot/communityRuntime';
import { buildPlayerReply, modLinks, wikiLineForInternal } from './src/bot/community';
import { searchWiki, stripQuestionWords } from './src/bot/wiki';
import { expandQueryAliases } from './src/bot/textUtils';
import { describeLocKey, explainEvent } from './src/bot/scriptExplain';
import {
  BotConfig,
  BugStatus,
  BugTicket,
  GroupBinding,
  GroupRole,
  ModDocKind,
  ModDocument,
  ModEntry,
  RoutingDecision,
  SimulatedMessage,
} from './src/bot/types';

const PORT = Number(process.env.PORT || 3000);
// Windows/local default strictly binds 127.0.0.1; Cloud Run preview sets K_SERVICE
const HOST = process.env.HOST?.trim() || (process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1');
const isProduction = process.env.NODE_ENV === 'production';

let state = loadState();
const rateLimitState = createRateLimitState();

const gitSyncManager = new GitSyncManager(state.mods, (modId) => {
  const mod = state.mods.find((m) => m.id === modId);
  if (!mod) return;
  const manualDocs = state.docs.filter((d) => d.id.startsWith('manual-'));
  const rebuilt = rebuildSingleModIndex(mod, state.config.maxIndexedFiles, manualDocs);
  state.docs = [...state.docs.filter((d) => d.modId !== modId), ...rebuilt.docs];
  state.modStats[modId] = rebuilt.stats;
});

function getGeminiModelName(): string {
  return process.env.GEMINI_MODEL?.trim() || state.config.geminiModel || 'gemini-4-hydrogen';
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function synthesizeQaWithGemini(
  query: string,
  contextSnippets: string,
  scopeLabel: string,
  role: GroupRole,
  config: BotConfig
): Promise<string> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('未配置 GEMINI_API_KEY，已退化为纯本地检索。');
  }

  const publicGuard =
    role === 'public'
      ? '\n4. 当前为公开玩家群：严禁输出超过 20 行原始脚本代码，严禁提及任何本机磁盘绝对路径（如 C:\\ 或 /home/）。'
      : '';

  const response = await ai.models.generateContent({
    model: getGeminiModelName(),
    contents: `玩家提问：${query}\n\n已检索到的本地模组只读片段（限定范围：${scopeLabel}）：\n${contextSnippets}`,
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      systemInstruction: `你是多游戏模组 QQ 群值守机器人「${config.botName}」，当前仅服务于本群绑定的模组：${scopeLabel}。
严格遵守以下规则：
1. 只能依据上方提供的模组本地只读片段作答，注明模组名与相对文件名/行号。
2. 严禁跨游戏或拿旧版本经验凭空猜测（例如绝不能拿 EU4 机制套 EU5，不能瞎编 HOI4 国策或 TW3K Lua 接口）。检索不到就直接说明未查到，并引导玩家发送 #bug 反馈。
3. 回复风格简洁专业，不超过 220 字，不要输出 Markdown 标题符号 #。${publicGuard}`,
    },
  });

  const text = response.text?.trim();
  if (!text) {
    throw new Error('模型未返回有效文本回复。');
  }
  return text;
}

async function analyzeScreenshotWithGemini(
  imageBase64: string,
  mimeType: string,
  scopeLabel: string
): Promise<string> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('未配置 GEMINI_API_KEY，跳过截图识图。');
  }

  const response = await ai.models.generateContent({
    model: getGeminiModelName(),
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: imageBase64,
          },
        },
        {
          text: `这是一张玩家在 QQ 群发送的模组报错截图（所属模组范围：${scopeLabel}）。请用 2~3 句简短中文提取：1) 弹窗文字、未翻译本地化 key 或 Lua/GFX 报错；2) 可见的国家/派系/年份或回合数；3) 疑似故障类型。`,
        },
      ],
    },
    config: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  return response.text?.trim() || '未能从截图中识别出明确报错文本。';
}

function formatGeminiFallbackError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.toLowerCase().includes('quota')) {
    return 'Gemini API 触发额度/速率限制（429），已自动降级为纯本地只读检索。';
  }
  if (raw.includes('401') || raw.includes('403') || raw.includes('API_KEY_INVALID')) {
    return 'Gemini API Key 无效或无权限，已自动降级为纯本地只读检索。';
  }
  const singleLine = raw.replace(/\s+/g, ' ').trim();
  const compact = singleLine.length > 90 ? `${singleLine.slice(0, 90)}…` : singleLine;
  return `Gemini 暂不可用（${compact}），已自动降级为纯本地只读检索。`;
}

function nowTimeString(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function nowFullTimestamp(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${nowTimeString()}`;
}

function pickTargetModForBug(
  text: string,
  rawLog: string,
  scopedMods: ModEntry[]
): ModEntry {
  if (scopedMods.length === 1) return scopedMods[0];
  const combined = `${text} ${rawLog}`.toLowerCase();
  for (const mod of scopedMods) {
    if (
      combined.includes(mod.id.toLowerCase()) ||
      combined.includes(mod.name.toLowerCase()) ||
      (mod.namespacePrefix && combined.includes(mod.namespacePrefix.toLowerCase()))
    ) {
      return mod;
    }
  }
  // If log looks like Lua, prefer tw3k mod if bound
  if (/\.lua:|attempt to index|script_log/i.test(combined)) {
    const tw = scopedMods.find((m) => m.game === 'tw3k');
    if (tw) return tw;
  }
  return scopedMods[0];
}

interface ProcessMessageOptions {
  groupId: string;
  senderQq: string;
  senderName: string;
  text: string;
  isAtBot?: boolean;
  isReplyToBot?: boolean;
  attachmentLog?: string;
  imageBase64?: string;
  imageMimeType?: string;
  imageName?: string;
  bypassCooldown?: boolean;
  useAiOverride?: boolean;
}

// Set in startServer once the OneBot client exists; null in tests and before startup.
let community: CommunityRuntime | null = null;

async function processIncomingGroupMessage(opts: ProcessMessageOptions): Promise<{
  playerMessage: SimulatedMessage;
  botMessage: SimulatedMessage | null;
  routing: RoutingDecision;
  createdOrUpdatedBug?: BugTicket;
}> {
  const binding = state.groups.find((g) => g.groupId === opts.groupId);
  const scopedMods = binding
    ? state.mods.filter((m) => binding.modIds.includes(m.id))
    : [];
  const scopedModIds = scopedMods.map((m) => m.id);
  const scopeLabel = scopedMods.map((m) => m.name).join(' / ') || '未绑定模组';
  const groupRole: GroupRole = binding?.role || 'public';

  const effectiveConfig: BotConfig = {
    ...state.config,
    groupCooldownSec: opts.bypassCooldown ? 0 : state.config.groupCooldownSec,
    useAiSynthesis:
      typeof opts.useAiOverride === 'boolean'
        ? opts.useAiOverride
        : state.config.useAiSynthesis,
  };

  const gate = evaluateIncomingMessage(
    {
      groupId: opts.groupId,
      senderQq: opts.senderQq,
      senderName: opts.senderName,
      text: opts.text,
      isAtBot: opts.isAtBot,
      isReplyToBot: opts.isReplyToBot,
      hasLogAttachment: Boolean(opts.attachmentLog?.trim()),
      hasImageAttachment: Boolean(opts.imageBase64),
    },
    effectiveConfig,
    rateLimitState,
    binding
  );

  const playerMessage: SimulatedMessage = {
    id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    groupId: opts.groupId,
    role: 'player',
    senderName: opts.senderName,
    senderQq: opts.senderQq,
    text: opts.text,
    timestamp: nowTimeString(),
    attachmentLog: opts.attachmentLog?.trim() || undefined,
    attachmentImageName: opts.imageName || undefined,
  };

  if (!binding) {
    const routing: RoutingDecision = {
      action: 'unbound_group',
      intent: 'unbound_group',
      reason: `群 ${opts.groupId} 未在 config/groups.json 中登记绑定，已静默忽略。`,
      triggeredBy: gate.triggeredBy,
      strippedQuery: gate.strippedQuery,
      groupId: opts.groupId,
      scopedModIds: [],
      matchedHits: [],
    };
    playerMessage.routing = routing;
    return { playerMessage, botMessage: null, routing };
  }

  if (!gate.allowed || scopedMods.length === 0) {
    const action = scopedMods.length === 0 ? 'unbound_group' : gate.action;
    const routing: RoutingDecision = {
      action,
      intent: scopedMods.length === 0 ? 'unbound_group' : gate.intent,
      reason:
        scopedMods.length === 0
          ? `群 ${binding.name}（${opts.groupId}）尚未绑定有效模组。`
          : gate.reason,
      triggeredBy: gate.triggeredBy,
      strippedQuery: gate.strippedQuery,
      groupId: opts.groupId,
      groupRole,
      scopedModIds,
      matchedHits: [],
    };
    playerMessage.routing = routing;

    if (action === 'blocked_injection') {
      const botMessage: SimulatedMessage = {
        id: `msg-${Date.now() + 1}-${Math.random().toString(36).slice(2, 6)}`,
        groupId: opts.groupId,
        role: 'bot',
        senderName: state.config.botName,
        senderQq: state.config.botSelfQq,
        text: '已拦截越权或提示词注入请求。本机器人仅提供绑定模组的只读知识问答与 BUG 工单收集，不执行任何命令，也无法写入仓库。',
        timestamp: nowTimeString(),
        routing,
        usedAi: false,
      };
      return { playerMessage, botMessage, routing };
    }

    if (action === 'rate_limited' || action === 'unbound_group') {
      const botMessage: SimulatedMessage = {
        id: `msg-${Date.now() + 1}-${Math.random().toString(36).slice(2, 6)}`,
        groupId: opts.groupId,
        role: 'system',
        senderName: action === 'unbound_group' ? '群绑定网关' : '风控限流器',
        senderQq: '0',
        text: routing.reason,
        timestamp: nowTimeString(),
        routing,
      };
      return { playerMessage, botMessage, routing };
    }

    return { playerMessage, botMessage: null, routing };
  }

  const aiLimitForGroup =
    typeof binding.aiMaxPerMin === 'number'
      ? binding.aiMaxPerMin
      : state.config.geminiMaxPerMinPerGroup;

  // --- BUG Collection Pipeline (scoped to bound mods) ---
  if (gate.intent === 'bug_report') {
    const targetMod = pickTargetModForBug(
      gate.strippedQuery || opts.text,
      opts.attachmentLog || '',
      scopedMods
    );

    const parsedLog = opts.attachmentLog?.trim()
      ? parseErrorLog(opts.attachmentLog, targetMod.game, targetMod.namespacePrefix)
      : undefined;

    let screenshotSummary: string | undefined;
    let aiError: string | undefined;
    let usedAi = false;

    if (opts.imageBase64 && opts.imageMimeType) {
      if (!getGeminiClient()) {
        aiError = '未配置 GEMINI_API_KEY，已跳过截图识图并按文本建单。';
      } else {
        const quota = checkAndConsumeAiQuota(opts.groupId, aiLimitForGroup, rateLimitState);
        if (!quota.allowed) {
          aiError = `本群每分钟 Gemini 调用已达上限（${quota.limit} 次/分），已降级为纯本地处理。`;
        } else {
          try {
            screenshotSummary = await analyzeScreenshotWithGemini(
              opts.imageBase64,
              opts.imageMimeType,
              targetMod.name
            );
            usedAi = true;
          } catch (err) {
            aiError = formatGeminiFallbackError(err);
          }
        }
      }
    }

    const draft = extractStructuredBug(
      gate.strippedQuery || opts.text,
      parsedLog,
      targetMod,
      screenshotSummary
    );

    const dup = findSimilarBug(draft, state.bugs, targetMod.id);
    if (dup) {
      const targetBug = state.bugs.find(
        (b) => b.modId === targetMod.id && b.id === dup.ticket.id
      )!;
      targetBug.reportsCount += 1;
      targetBug.updatedAt = nowFullTimestamp();
      if (draft.logExcerpt && !targetBug.logExcerpt) {
        targetBug.logExcerpt = draft.logExcerpt;
      }
      saveState(state);

      const statusLabel =
        targetBug.status === 'known' ? '已知问题（已定位）' : '待修复（已收录）';
      const replyLines = [
        `[${targetMod.name}] 命中已有工单 ${targetBug.id}「${targetBug.title}」，当前状态：${statusLabel}，反馈热度 +1（累计 ${targetBug.reportsCount} 人）。`,
      ];
      if (targetBug.workaround) {
        replyLines.push(`临时说明：${targetBug.workaround}`);
      }
      if (groupRole === 'internal' && targetBug.suspectedFiles.length > 0) {
        replyLines.push(`线索文件：${targetBug.suspectedFiles.join(' / ')}`);
      }
      if (targetBug.githubIssueUrl) {
        replyLines.push(`GitHub：${targetBug.githubIssueUrl}`);
      }

      const sanitized = sanitizeReplyForGroupRole(replyLines.join('\n'), groupRole);
      const routing: RoutingDecision = {
        action: 'dedup_bug',
        intent: 'bug_report',
        reason: `在模组 ${targetMod.name} 中命中相似工单 ${targetBug.id}（相似度 ${Math.round(dup.score * 100)}%），已自动合并计数。`,
        triggeredBy: gate.triggeredBy,
        strippedQuery: gate.strippedQuery,
        groupId: opts.groupId,
        groupRole,
        scopedModIds,
        matchedHits: [],
        parsedLog,
        affectedBugId: targetBug.id,
        affectedModId: targetMod.id,
        publicRedacted: sanitized.redacted,
      };

      const botMessage: SimulatedMessage = {
        id: `msg-${Date.now() + 1}-${Math.random().toString(36).slice(2, 6)}`,
        groupId: opts.groupId,
        role: 'bot',
        senderName: state.config.botName,
        senderQq: state.config.botSelfQq,
        text: sanitized.text,
        timestamp: nowTimeString(),
        routing,
        usedAi,
        aiError,
      };
      return { playerMessage, botMessage, routing, createdOrUpdatedBug: targetBug };
    }

    const missingFields = getMissingBugFields(draft, targetMod.game);
    if (missingFields.length >= 2) {
      const logHint =
        targetMod.game === 'tw3k'
          ? '请附带 script_log.txt / lua 报错日志或截图。'
          : targetMod.game === 'hoi4'
          ? '日志参考路径：Documents/Paradox Interactive/Hearts of Iron IV/logs/error.log'
          : '日志参考路径：Documents/Paradox Interactive/Europa Universalis V/logs/error.log';

      const routing: RoutingDecision = {
        action: 'need_more_info',
        intent: 'bug_report',
        reason: `反馈信息不足，缺少：${missingFields.join('、')}，已礼貌追问。`,
        triggeredBy: gate.triggeredBy,
        strippedQuery: gate.strippedQuery,
        groupId: opts.groupId,
        groupRole,
        scopedModIds,
        matchedHits: [],
        parsedLog,
        missingFields,
      };

      const botMessage: SimulatedMessage = {
        id: `msg-${Date.now() + 1}-${Math.random().toString(36).slice(2, 6)}`,
        groupId: opts.groupId,
        role: 'bot',
        senderName: state.config.botName,
        senderQq: state.config.botSelfQq,
        text: `[${targetMod.name}] 收到反馈！为了帮作者快速定位，麻烦补充以下信息后再回复我：\n• ${missingFields.join('\n• ')}\n${logHint}`,
        timestamp: nowTimeString(),
        routing,
        usedAi,
        aiError,
      };
      return { playerMessage, botMessage, routing };
    }

    const newTicket: BugTicket = {
      id: nextBugIdForMod(targetMod.id, state.bugs),
      modId: targetMod.id,
      game: targetMod.game,
      title: draft.title,
      status: 'open',
      severity: draft.severity,
      reportsCount: 1,
      modVersion: draft.modVersion || 'latest',
      gameVersion: draft.gameVersion || targetMod.game.toUpperCase(),
      countryOrYear: draft.countryOrYear,
      reproSteps: draft.reproSteps || draft.description,
      description: draft.description,
      suspectedFiles: draft.suspectedFiles,
      logExcerpt: draft.logExcerpt,
      screenshotSummary: draft.screenshotSummary,
      reporterQq: opts.senderQq,
      reporterName: opts.senderName,
      createdAt: nowFullTimestamp(),
      updatedAt: nowFullTimestamp(),
    };

    state.bugs = [newTicket, ...state.bugs];
    saveState(state);

    let issueError: string | undefined;
    if (community?.issuesEnabledFor(targetMod.id)) {
      try {
        const url = await community.createIssue(newTicket, targetMod);
        if (url) {
          newTicket.githubIssueUrl = url;
          saveState(state);
        }
      } catch (err) {
        issueError = err instanceof Error ? err.message : String(err);
      }
    }

    const severityLabel =
      newTicket.severity === 'critical' ? '严重崩溃' : newTicket.severity === 'high' ? '高优报错' : '一般异常';
    const replyParts = [
      groupRole === 'public'
        ? `[${targetMod.name}] 收到！已记为工单 ${newTicket.id}（${severityLabel}），作者会尽快处理。`
        : `[${targetMod.name}] 已收录新工单 ${newTicket.id}（级别：${severityLabel}），已落盘至 data/bugs/${targetMod.id}/open/${newTicket.id}.md。`,
    ];
    if (newTicket.githubIssueUrl) {
      replyParts.push(`GitHub：${newTicket.githubIssueUrl}`);
    } else if (issueError && groupRole === 'internal') {
      replyParts.push(`同步 GitHub Issue 失败：${issueError}`);
    }
    if (parsedLog && parsedLog.actionableEntries.length > 0) {
      replyParts.push(parsedLog.summary);
    }
    if (screenshotSummary) {
      replyParts.push(`截图识别：${screenshotSummary}`);
    }

    const sanitized = sanitizeReplyForGroupRole(replyParts.join('\n'), groupRole);
    const routing: RoutingDecision = {
      action: 'collect_bug',
      intent: 'bug_report',
      reason: `已创建工单 ${targetMod.id}/${newTicket.id} 并写入 data/bugs/${targetMod.id}/open/${newTicket.id}.md。`,
      triggeredBy: gate.triggeredBy,
      strippedQuery: gate.strippedQuery,
      groupId: opts.groupId,
      groupRole,
      scopedModIds,
      matchedHits: [],
      parsedLog,
      affectedBugId: newTicket.id,
      affectedModId: targetMod.id,
      publicRedacted: sanitized.redacted,
    };

    const botMessage: SimulatedMessage = {
      id: `msg-${Date.now() + 1}-${Math.random().toString(36).slice(2, 6)}`,
      groupId: opts.groupId,
      role: 'bot',
      senderName: state.config.botName,
      senderQq: state.config.botSelfQq,
      text: sanitized.text,
      timestamp: nowTimeString(),
      routing,
      usedAi,
      aiError,
    };
    return { playerMessage, botMessage, routing, createdOrUpdatedBug: newTicket };
  }

  // --- QA Pipeline (strictly scoped to bound mods of this group) ---
  const scopedDocs = state.docs.filter((d) => scopedModIds.includes(d.modId));
  const modMap = new Map(scopedMods.map((m) => [m.id, m]));
  const query = gate.strippedQuery || opts.text;
  // Question filler ("会发生什么") matches unrelated sentences; search game text on the topic words.
  const core = stripQuestionWords(query) || query;
  // "ROC" is how players write the country the game text calls by its Chinese name.
  const hits = searchModKnowledge(expandQueryAliases(core), scopedDocs, 5, modMap);
  const wikiHits = community ? searchWiki(expandQueryAliases(query), community.wikiSections(scopedModIds), 3) : [];

  // Players get wiki prose and in-game names; script source and file paths stay in internal groups.
  const nothingIndexed = scopedDocs.length === 0 && !community?.wikiSections(scopedModIds).length;
  let replyText = nothingIndexed
    ? '本群暂未开放资料查询。报 BUG 请发 #bug 加一句话描述（版本、时代、势力、做了什么）。'
    : groupRole === 'public'
      ? buildPlayerReply(
          query,
          wikiHits,
          hits,
          modLinks(scopedMods, community?.wikiModIds() ?? new Set()),
          (hit) => {
            const lang = /simp_chinese/.test(hit.filePath) || /[\u4e00-\u9fff]/.test(query) ? 'simp_chinese' : 'english';
            const loc = buildLocLookup(scopedDocs.filter((d) => d.modId === hit.modId), lang);
            const s = hit.relatedScript;
            const fromEvent = s?.kind === 'event' ? explainEvent(s.id, s.code, hit.matchedKey ?? '', loc) : null;
            return fromEvent ?? describeLocKey(hit.matchedKey ?? '', loc);
          },
          core
        )
      : [wikiLineForInternal(wikiHits), buildDeterministicQaReply(query, hits, scopeLabel, groupRole)]
          .filter(Boolean)
          .join('\n');
  let usedAi = false;
  let aiError: string | undefined;

  if (effectiveConfig.useAiSynthesis && (hits.length > 0 || wikiHits.length > 0)) {
    if (!getGeminiClient()) {
      // Clean degradation without error spam when no API key is configured
      usedAi = false;
    } else {
      const quota = checkAndConsumeAiQuota(opts.groupId, aiLimitForGroup, rateLimitState);
      if (!quota.allowed) {
        aiError = `本群每分钟 Gemini 额度已达上限（${quota.limit} 次/分），已自动降级为本地只读检索回复。`;
      } else {
        const contextSnippets = hits
          .map((h, idx) => {
            const scriptPart = h.relatedScript
              ? `\n关联脚本 ${h.relatedScript.filePath}:${h.relatedScript.startLine}-${h.relatedScript.endLine}:\n${h.relatedScript.code}`
              : '';
            const gfxPart = h.relatedGfx
              ? `\n关联 GFX 图标 ${h.relatedGfx.filePath}:${h.relatedGfx.startLine}:\n${h.relatedGfx.code}`
              : '';
            return `[片段 ${idx + 1}] 模组：${h.modName}（${h.game.toUpperCase()}） 来源：${h.filePath}${h.line ? `:${h.line}` : ''}\n${h.snippet}${scriptPart}${gfxPart}`;
          })
          .join('\n\n');
        const wikiContext = wikiHits
          .map((h, idx) => `[Wiki ${idx + 1}] ${h.section.pageTitle} › ${h.section.heading}（${h.section.url}）\n${h.section.lines.slice(0, 20).join('\n')}`)
          .join('\n\n');

        try {
          replyText = await synthesizeQaWithGemini(
            gate.strippedQuery || opts.text,
            [wikiContext, contextSnippets].filter(Boolean).join('\n\n'),
            scopeLabel,
            groupRole,
            state.config
          );
          usedAi = true;
        } catch (err) {
          aiError = formatGeminiFallbackError(err);
        }
      }
    }
  }

  // Final hard security filter for public groups (<=20 script lines & zero absolute paths)
  const finalSanitized = sanitizeReplyForGroupRole(replyText, groupRole);

  const routing: RoutingDecision = {
    action: 'reply_qa',
    intent: gate.intent,
    reason:
      hits.length > 0
        ? `${gate.reason} 在 [${scopeLabel}] 中命中 ${hits.length} 条${
            usedAi ? `，已由 ${getGeminiModelName()} 润色` : '，以本地只读检索直接作答'
          }${finalSanitized.redacted ? '（已执行公开群安全脱敏）' : ''}。`
        : `在当前群绑定模组 [${scopeLabel}] 中未检索到匹配条目，已拒答防幻觉。`,
    triggeredBy: gate.triggeredBy,
    strippedQuery: gate.strippedQuery,
    groupId: opts.groupId,
    groupRole,
    scopedModIds,
    matchedHits: hits,
    publicRedacted: finalSanitized.redacted,
  };

  const botMessage: SimulatedMessage = {
    id: `msg-${Date.now() + 1}-${Math.random().toString(36).slice(2, 6)}`,
    groupId: opts.groupId,
    role: 'bot',
    senderName: state.config.botName,
    senderQq: state.config.botSelfQq,
    text: finalSanitized.text,
    timestamp: nowTimeString(),
    routing,
    usedAi,
    aiError,
  };

  return { playerMessage, botMessage, routing };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '8mb' }));

  const onebot = new OneBotClient(
    () => state.config,
    () => state.groups,
    async (event) => {
      const result = await processIncomingGroupMessage({
        groupId: String(event.group_id),
        senderQq: String(event.user_id),
        senderName: event.sender?.card || event.sender?.nickname || String(event.user_id),
        text: event.raw_message,
        isAtBot: event.raw_message.includes(`[CQ:at,qq=${state.config.botSelfQq}]`),
        attachmentLog: event.downloadedLogText,
      });
      state.messages = [...state.messages, result.playerMessage];
      if (result.botMessage) {
        state.messages.push(result.botMessage);
      }
      saveState(state);
      return result.botMessage?.text || null;
    }
  );
  const moderationStore = new ModerationStore();
  moderationStore.load();
  const moderation = new ModerationRuntime(onebot, moderationStore, () => state.config.botSelfQq);
  community = new CommunityRuntime(onebot, {
    config: () => state.config,
    mods: () => state.mods,
    groups: () => state.groups,
    searchableModIds: () => new Set(state.docs.map((d) => d.modId)),
    moderation: {
      isModerator: (groupId, qq) => Boolean(moderationStore.configFor(groupId)?.moderatorQqs.includes(qq)),
      adminGroupOf: (groupId) => moderationStore.configFor(groupId)?.adminGroupId || undefined,
      wasKicked: (groupId, qq) => moderationStore.strikesOf(groupId, qq).some((s) => s.kind === 'kick'),
    },
  });
  community.load();
  const communityRef = community;
  onebot.setModerator(
    async (ev) => (await moderation.handleGroupMessage(ev)) || (await communityRef.handleGroupMessage(ev))
  );
  onebot.setNoticeHandler((notice) => communityRef.handleNotice(notice));
  onebot.setRequestHandler((request) => communityRef.handleRequest(request));
  onebot.start();
  if (!process.env.K_SERVICE) communityRef.start();

  // Start periodic git pull --ff-only only when local (skip noisy network attempts in cloud sandbox unless triggered)
  if (!process.env.K_SERVICE) {
    gitSyncManager.startPeriodicSync(() => state.mods, state.config.gitSyncIntervalMin);
    // First sync right away instead of waiting a full interval; failures are
    // recorded per mod by GitSyncManager and never reject.
    void gitSyncManager.syncAll(state.mods);
  }

  // --- API Routes ---
  app.get('/api/state', (_req, res) => {
    res.json({
      config: {
        ...state.config,
        geminiModel: getGeminiModelName(),
      },
      mods: state.mods,
      groups: state.groups,
      modStats: state.modStats,
      gitStatuses: gitSyncManager.getAllStatuses(),
      docs: docSummaries(state.docs),
      bugs: state.bugs,
      messages: state.messages,
      onebot: onebot.getStatus(),
      geminiConfigured: Boolean(getGeminiClient()),
      handoffPrompt: generateDevHandoffPrompt(state.bugs, state.mods),
      deploymentArtifacts: generateDeploymentArtifacts(state.config),
      listenAddress: `${HOST}:${PORT}`,
    });
  });

  // --- Mods Registry API ---
  app.post('/api/mods', (req, res) => {
    try {
      const entry = sanitizeModEntry(req.body || {});
      if (state.mods.some((m) => m.id === entry.id)) {
        res.status(409).json({ error: `模组 ID「${entry.id}」已存在。` });
        return;
      }
      state.mods = [...state.mods, entry];
      gitSyncManager.registerMods(state.mods);
      const manualDocs = state.docs.filter((d) => d.id.startsWith('manual-'));
      const rebuilt = rebuildSingleModIndex(entry, state.config.maxIndexedFiles, manualDocs);
      state.docs = [...state.docs, ...rebuilt.docs];
      state.modStats[entry.id] = rebuilt.stats;
      saveState(state);
      res.status(201).json({
        mod: entry,
        mods: state.mods,
        modStats: state.modStats,
        gitStatuses: gitSyncManager.getAllStatuses(),
        docs: docSummaries(state.docs),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '新增模组失败' });
    }
  });

  app.put('/api/mods/:id', (req, res) => {
    const idx = state.mods.findIndex((m) => m.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: `未找到模组 ${req.params.id}` });
      return;
    }
    try {
      const updated = sanitizeModEntry({ ...state.mods[idx], ...req.body, id: req.params.id });
      state.mods[idx] = updated;
      gitSyncManager.registerMods(state.mods);
      const manualDocs = state.docs.filter((d) => d.id.startsWith('manual-'));
      const rebuilt = rebuildSingleModIndex(updated, state.config.maxIndexedFiles, manualDocs);
      state.docs = [...state.docs.filter((d) => d.modId !== updated.id), ...rebuilt.docs];
      state.modStats[updated.id] = rebuilt.stats;
      saveState(state);
      res.json({
        mod: updated,
        mods: state.mods,
        modStats: state.modStats,
        gitStatuses: gitSyncManager.getAllStatuses(),
        docs: docSummaries(state.docs),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新模组失败' });
    }
  });

  app.delete('/api/mods/:id', (req, res) => {
    const idx = state.mods.findIndex((m) => m.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: `未找到模组 ${req.params.id}` });
      return;
    }
    const removedId = state.mods[idx].id;
    state.mods.splice(idx, 1);
    state.docs = state.docs.filter((d) => d.modId !== removedId);
    delete state.modStats[removedId];
    state.groups = state.groups.map((g) => ({
      ...g,
      modIds: g.modIds.filter((id) => id !== removedId),
    }));
    saveState(state);
    res.json({
      mods: state.mods,
      groups: state.groups,
      modStats: state.modStats,
      docs: docSummaries(state.docs),
    });
  });

  app.post('/api/mods/:id/sync', async (req, res) => {
    const mod = state.mods.find((m) => m.id === req.params.id);
    if (!mod) {
      res.status(404).json({ error: `未找到模组 ${req.params.id}` });
      return;
    }
    const syncStatus = await gitSyncManager.syncMod(mod);
    const manualDocs = state.docs.filter((d) => d.id.startsWith('manual-'));
    const rebuilt = rebuildSingleModIndex(mod, state.config.maxIndexedFiles, manualDocs);
    state.docs = [...state.docs.filter((d) => d.modId !== mod.id), ...rebuilt.docs];
    state.modStats[mod.id] = rebuilt.stats;
    res.json({
      syncStatus,
      gitStatuses: gitSyncManager.getAllStatuses(),
      modStats: state.modStats,
      docs: docSummaries(state.docs),
    });
  });

  app.post('/api/mods/:id/reindex', (req, res) => {
    const mod = state.mods.find((m) => m.id === req.params.id);
    if (!mod) {
      res.status(404).json({ error: `未找到模组 ${req.params.id}` });
      return;
    }
    const manualDocs = state.docs.filter((d) => d.id.startsWith('manual-'));
    const rebuilt = rebuildSingleModIndex(mod, state.config.maxIndexedFiles, manualDocs);
    state.docs = [...state.docs.filter((d) => d.modId !== mod.id), ...rebuilt.docs];
    state.modStats[mod.id] = rebuilt.stats;
    res.json({
      stats: rebuilt.stats,
      modStats: state.modStats,
      docs: docSummaries(state.docs),
    });
  });

  // --- Group Bindings API ---
  // --- Group moderation API ---
  app.get('/api/moderation', (_req, res) => {
    moderationStore.prune(Date.now());
    res.json({
      configs: moderationStore.configs,
      audit: moderationStore.state.audit.slice(-300).reverse(),
      strikeCount: moderationStore.state.strikes.length,
    });
  });

  app.put('/api/moderation/:groupId', (req, res) => {
    const groupId = req.params.groupId;
    if (!/^\d{5,12}$/.test(groupId)) {
      res.status(400).json({ error: '群号格式不对' });
      return;
    }
    if (!state.groups.some((g) => g.groupId === groupId)) {
      res.status(400).json({ error: '只能给已绑定的群开启群管' });
      return;
    }
    const cfg = moderationStore.upsertConfig(req.body || {}, groupId);
    res.json({ config: cfg, configs: moderationStore.configs });
  });

  app.post('/api/groups', (req, res) => {
    try {
      const binding = sanitizeGroupBinding(req.body || {});
      const existingIdx = state.groups.findIndex((g) => g.groupId === binding.groupId);
      if (existingIdx >= 0) {
        state.groups[existingIdx] = binding;
      } else {
        state.groups = [...state.groups, binding];
      }
      saveState(state);
      res.status(201).json({ group: binding, groups: state.groups });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '保存群绑定失败' });
    }
  });

  app.put('/api/groups/:groupId', (req, res) => {
    const idx = state.groups.findIndex((g) => g.groupId === req.params.groupId);
    if (idx === -1) {
      res.status(404).json({ error: `未找到群绑定 ${req.params.groupId}` });
      return;
    }
    try {
      const updated = sanitizeGroupBinding({
        ...state.groups[idx],
        ...req.body,
        groupId: req.params.groupId,
      });
      state.groups[idx] = updated;
      saveState(state);
      res.json({ group: updated, groups: state.groups });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新群绑定失败' });
    }
  });

  app.delete('/api/groups/:groupId', (req, res) => {
    const idx = state.groups.findIndex((g) => g.groupId === req.params.groupId);
    if (idx === -1) {
      res.status(404).json({ error: `未找到群绑定 ${req.params.groupId}` });
      return;
    }
    state.groups.splice(idx, 1);
    saveState(state);
    res.json({ groups: state.groups });
  });

  // --- Sandbox & Message Simulation API ---
  app.post('/api/chat/simulate', async (req, res) => {
    try {
      const {
        groupId = state.groups[0]?.groupId || '789123456',
        senderName = '群友测试号',
        senderQq = '520131400',
        text = '',
        attachmentLog = '',
        imageBase64,
        imageMimeType,
        imageName,
        bypassCooldown = true,
        useAiOverride,
      } = req.body || {};

      if (!String(text).trim() && !String(attachmentLog).trim()) {
        res.status(400).json({ error: '请输入群消息内容或附带日志片段。' });
        return;
      }

      const result = await processIncomingGroupMessage({
        groupId: String(groupId),
        senderQq: String(senderQq),
        senderName: String(senderName),
        text: String(text),
        attachmentLog: String(attachmentLog),
        imageBase64: typeof imageBase64 === 'string' ? imageBase64 : undefined,
        imageMimeType: typeof imageMimeType === 'string' ? imageMimeType : undefined,
        imageName: typeof imageName === 'string' ? imageName : undefined,
        bypassCooldown: Boolean(bypassCooldown),
        useAiOverride: typeof useAiOverride === 'boolean' ? useAiOverride : undefined,
      });

      state.messages = [...state.messages, result.playerMessage];
      if (result.botMessage) {
        state.messages.push(result.botMessage);
      }
      if (state.messages.length > 80) {
        state.messages = state.messages.slice(-80);
      }
      saveState(state);

      res.json({
        playerMessage: result.playerMessage,
        botMessage: result.botMessage,
        routing: result.routing,
        bugs: state.bugs,
        handoffPrompt: generateDevHandoffPrompt(state.bugs, state.mods),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '模拟消息处理失败',
      });
    }
  });

  app.post('/api/chat/clear', (_req, res) => {
    state.messages = [];
    saveState(state);
    res.json({ messages: [] });
  });

  // --- Per-Mod BUG Tracker API ---
  app.patch('/api/bugs/:modId/:id', (req, res) => {
    const bug = state.bugs.find(
      (b) => b.modId === req.params.modId && b.id === req.params.id
    );
    if (!bug) {
      res.status(404).json({ error: `未找到工单 ${req.params.modId}/${req.params.id}` });
      return;
    }

    const { status, workaround, severity } = req.body || {};
    if (status && ['open', 'known', 'fixed'].includes(status)) {
      bug.status = status as BugStatus;
    }
    if (typeof workaround === 'string') {
      bug.workaround = workaround.trim() || undefined;
    }
    if (severity && ['critical', 'high', 'normal'].includes(severity)) {
      bug.severity = severity;
    }
    bug.updatedAt = nowFullTimestamp();
    saveState(state);

    res.json({
      bug,
      markdown: formatBugMarkdown(bug),
      bugs: state.bugs,
      handoffPrompt: generateDevHandoffPrompt(state.bugs, state.mods),
    });
  });

  app.post('/api/bugs', (req, res) => {
    const {
      modId = state.mods[0]?.id || 'oebyz-phoenix',
      title = '',
      description = '',
      modVersion = 'latest',
      gameVersion = '',
      countryOrYear = '未注明',
      severity = 'normal',
      rawLog = '',
    } = req.body || {};

    const mod = state.mods.find((m) => m.id === modId);
    if (!mod) {
      res.status(400).json({ error: `无效的模组 ID：${modId}` });
      return;
    }
    if (!String(title).trim() || !String(description).trim()) {
      res.status(400).json({ error: '请填写工单标题与现象描述。' });
      return;
    }

    const parsedLog = rawLog
      ? parseErrorLog(String(rawLog), mod.game, mod.namespacePrefix)
      : undefined;
    const ticket: BugTicket = {
      id: nextBugIdForMod(mod.id, state.bugs),
      modId: mod.id,
      game: mod.game,
      title: String(title).trim(),
      status: 'open',
      severity: ['critical', 'high', 'normal'].includes(severity) ? severity : 'normal',
      reportsCount: 1,
      modVersion: String(modVersion).trim() || 'latest',
      gameVersion: String(gameVersion).trim() || mod.game.toUpperCase(),
      countryOrYear: String(countryOrYear).trim() || '未注明',
      reproSteps: String(description).trim(),
      description: String(description).trim(),
      suspectedFiles: parsedLog ? parsedLog.suspectedFiles : [],
      logExcerpt:
        parsedLog?.actionableEntries.map((e) => `[${e.category}] ${e.message}`).join('\n') ||
        undefined,
      reporterQq: 'manual',
      reporterName: '作者手动录入',
      createdAt: nowFullTimestamp(),
      updatedAt: nowFullTimestamp(),
    };

    state.bugs = [ticket, ...state.bugs];
    saveState(state);
    res.status(201).json({
      bug: ticket,
      bugs: state.bugs,
      handoffPrompt: generateDevHandoffPrompt(state.bugs, state.mods),
    });
  });

  app.delete('/api/bugs/:modId/:id', (req, res) => {
    const idx = state.bugs.findIndex(
      (b) => b.modId === req.params.modId && b.id === req.params.id
    );
    if (idx === -1) {
      res.status(404).json({ error: `未找到工单 ${req.params.modId}/${req.params.id}` });
      return;
    }
    state.bugs.splice(idx, 1);
    saveState(state);
    res.json({
      bugs: state.bugs,
      handoffPrompt: generateDevHandoffPrompt(state.bugs, state.mods),
    });
  });

  // --- Knowledge Index & Log Cleaner API ---
  app.get('/api/docs/content', (req, res) => {
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    const doc = state.docs.find((d) => d.id === id);
    if (!doc) {
      res.status(404).json({ error: '找不到这个文件。' });
      return;
    }
    res.json({ doc });
  });

  app.get('/api/docs/search', (req, res) => {
    const q = String(req.query.q || '').trim();
    const modId = String(req.query.modId || '').trim();
    const scopedDocs = modId ? state.docs.filter((d) => d.modId === modId) : state.docs;
    const modMap = new Map(state.mods.map((m) => [m.id, m]));
    const hits = q ? searchModKnowledge(q, scopedDocs, 8, modMap) : [];
    res.json({ query: q, modId: modId || 'all', hits });
  });

  app.post('/api/docs', (req, res) => {
    const {
      modId = state.mods[0]?.id || 'oebyz-phoenix',
      path: docPath = '',
      title = '',
      kind = 'faq',
      content = '',
    } = req.body || {};

    const mod = state.mods.find((m) => m.id === modId);
    if (!mod) {
      res.status(400).json({ error: `未找到模组 ${modId}` });
      return;
    }
    if (!String(docPath).trim() || !String(content).trim()) {
      res.status(400).json({ error: '请填写文件路径与文档内容。' });
      return;
    }
    const validKind: ModDocKind = [
      'faq',
      'localization',
      'script',
      'changelog',
      'gfx',
      'lua',
      'tsv',
    ].includes(kind)
      ? kind
      : 'faq';
    const doc: ModDocument = {
      id: `manual-${Date.now()}`,
      modId: mod.id,
      game: mod.game,
      path: String(docPath).trim().replace(/\\/g, '/'),
      kind: validKind,
      title: String(title).trim() || String(docPath).trim(),
      content: String(content),
      updatedAt: nowFullTimestamp().slice(0, 10),
    };
    state.docs = [doc, ...state.docs];
    const manualDocs = state.docs.filter((d) => d.id.startsWith('manual-'));
    const rebuilt = rebuildSingleModIndex(mod, state.config.maxIndexedFiles, manualDocs);
    state.modStats[mod.id] = rebuilt.stats;
    saveState(state);
    res.status(201).json({ doc: docSummary(doc), docs: docSummaries(state.docs), modStats: state.modStats });
  });

  app.post('/api/logs/parse', (req, res) => {
    const { rawLog = '', game = 'eu5', namespace = '' } = req.body || {};
    if (!String(rawLog).trim()) {
      res.status(400).json({ error: '请粘贴日志内容。' });
      return;
    }
    const safeGame = ['eu5', 'hoi4', 'tw3k'].includes(game) ? game : 'eu5';
    const parsed = parseErrorLog(String(rawLog), safeGame, String(namespace));
    res.json(parsed);
  });

  app.put('/api/config', (req, res) => {
    const patch = req.body || {};
    state.config = {
      ...state.config,
      ...patch,
      triggerPrefixes: Array.isArray(patch.triggerPrefixes)
        ? patch.triggerPrefixes.map((s: unknown) => String(s).trim()).filter(Boolean)
        : state.config.triggerPrefixes,
      groupCooldownSec:
        typeof patch.groupCooldownSec === 'number'
          ? Math.max(0, Math.min(60, patch.groupCooldownSec))
          : state.config.groupCooldownSec,
      userMaxPerMin:
        typeof patch.userMaxPerMin === 'number'
          ? Math.max(1, Math.min(30, patch.userMaxPerMin))
          : state.config.userMaxPerMin,
      geminiMaxPerMinPerGroup:
        typeof patch.geminiMaxPerMinPerGroup === 'number'
          ? Math.max(0, Math.min(60, patch.geminiMaxPerMinPerGroup))
          : state.config.geminiMaxPerMinPerGroup,
      maxIndexedFiles:
        typeof patch.maxIndexedFiles === 'number'
          ? Math.max(20, Math.min(20000, patch.maxIndexedFiles))
          : state.config.maxIndexedFiles,
      gitSyncIntervalMin:
        typeof patch.gitSyncIntervalMin === 'number'
          ? Math.max(0, Math.min(1440, patch.gitSyncIntervalMin))
          : state.config.gitSyncIntervalMin,
    };

    const manualDocs = state.docs.filter((d) => d.id.startsWith('manual-'));
    const rebuiltAll = rebuildAllModIndexes(state.mods, state.config.maxIndexedFiles, manualDocs);
    state.docs = rebuiltAll.docs;
    state.modStats = rebuiltAll.modStats;

    saveState(state);
    res.json({
      config: state.config,
      modStats: state.modStats,
      deploymentArtifacts: generateDeploymentArtifacts(state.config),
      handoffPrompt: generateDevHandoffPrompt(state.bugs, state.mods),
    });
  });

  // --- Frontend Serving ---
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Multi-Game Mod Bot Workbench listening on http://${HOST}:${PORT}`);
  });
}

startServer();
