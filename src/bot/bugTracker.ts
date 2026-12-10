import { BugSeverity, BugTicket, GameType, ModEntry, ParsedErrorLog } from './types';
import { tokenizeQuery } from './textUtils';

export const SEED_BUG_TICKETS: BugTicket[] = [
  {
    id: 'BUG-001',
    modId: 'oebyz-phoenix',
    game: 'eu5',
    title: '拜占庭军区制复兴事件选项 A 修正词条缺少简中翻译',
    status: 'known',
    severity: 'normal',
    reportsCount: 4,
    modVersion: 'main',
    gameVersion: '1.0.5',
    countryOrYear: '拜占庭 (BYZ) / 1364年',
    reproSteps: '1360年后拥有君士坦丁堡和塞萨洛尼基触发 byz_phoenix_events.1，选选项 A 后国家修正栏显示英文 key。',
    description: '修正 byz_phoenix_theme_modifier 尚未补齐 simp_chinese 词条，英文版正常。',
    workaround: '不影响军区人力加成生效，下个版本补齐汉化。',
    suspectedFiles: ['events/byz_phoenix_events.txt:21'],
    logExcerpt:
      '[missing_loc] Missing localization key: byz_phoenix_theme_modifier (referenced in events/byz_phoenix_events.txt:21)',
    reporterQq: '204819201',
    reporterName: '紫衣贵族',
    createdAt: '2026-12-02 20:10',
    updatedAt: '2026-12-08 11:20',
  },
  {
    id: 'BUG-001',
    modId: 'dh-shattered-dawn',
    game: 'hoi4',
    title: '德国重整莱茵兰防务工业国策图标显示问号',
    status: 'open',
    severity: 'high',
    reportsCount: 3,
    modVersion: 'main',
    gameVersion: '1.15.3',
    countryOrYear: '德国 (GER) / 1936年',
    reproSteps: '开局打开德国国策树，dh_ger_rearm_rhineland 图标加载失败并报 GFX 缺失。',
    description: 'interface/dh_focus_icons.gfx 中的 texturefile 路径拼写与实际 dds 文件大小写不一致。',
    suspectedFiles: ['interface/dh_focus_icons.gfx:4', 'common/national_focus/dh_germany.txt:7'],
    logExcerpt:
      '[gfx_error] Missing SpriteType texture for GFX_focus_dh_ger_rearm_rhineland in interface/dh_focus_icons.gfx:4',
    reporterQq: '391048215',
    reporterName: '古德里安迷弟',
    createdAt: '2026-12-05 18:45',
    updatedAt: '2026-12-08 21:00',
  },
  {
    id: 'BUG-001',
    modId: 'mod-yuanmo',
    game: 'tw3k',
    title: '第 12 回合红巾举义触发时 Lua 报 attempt to index a nil value',
    status: 'open',
    severity: 'critical',
    reportsCount: 2,
    modVersion: 'main',
    gameVersion: '1.7.1',
    countryOrYear: '韩宋 / 第12回合',
    reproSteps: '游玩大元或韩宋推进到第 12 回合过回合时，红巾举义事件未弹出且 script_log 报错。',
    description: 'ym_red_turban_events.lua 第 5 行在派系已灭亡时未判空 context:faction() 导致 Lua 异常中断。',
    suspectedFiles: ['script/campaign/mod/ym_red_turban_events.lua:5'],
    logExcerpt:
      '[lua_error] script/campaign/mod/ym_red_turban_events.lua:5: attempt to index a nil value (local faction)',
    reporterQq: '882103491',
    reporterName: '淮西宿将',
    createdAt: '2026-12-07 22:30',
    updatedAt: '2026-12-08 23:12',
  },
];

export interface BugDraft {
  title: string;
  severity: BugSeverity;
  modVersion: string;
  gameVersion: string;
  countryOrYear: string;
  reproSteps: string;
  description: string;
  suspectedFiles: string[];
  logExcerpt?: string;
  screenshotSummary?: string;
}

export function extractStructuredBug(
  text: string,
  parsedLog: ParsedErrorLog | undefined,
  mod: ModEntry,
  screenshotSummary?: string
): BugDraft {
  const modVerMatch = text.match(/(?:mod|模组|版本)?\s*(v?\d+\.\d+(?:\.\d+)?)/i);
  const gameVerMatch = text.match(/(?:本体|游戏|eu5|hoi4|tw3k)\s*(?:版本)?\s*(1\.\d+(?:\.\d+)?)/i);
  const yearOrTurnMatch = text.match(/(\d{4}\s*年|第?\s*\d+\s*回合)/);
  const factionMatch = text.match(
    /(拜占庭|奥斯曼|大明|德国|苏联|大元|韩宋|朱元璋|张士诚|陈友谅|BYZ|GER|SOV|MNG)/i
  );

  const countryPart = factionMatch ? factionMatch[1] : '';
  const timePart = yearOrTurnMatch ? yearOrTurnMatch[1].replace(/\s+/g, '') : '';
  const countryOrYear = [countryPart, timePart].filter(Boolean).join(' / ') || '未注明';

  let severity: BugSeverity = 'normal';
  if (
    /闪退|崩溃|ctd|坏档|卡死|卡回合/i.test(text) ||
    parsedLog?.actionableEntries.some((e) => e.severity === 'critical')
  ) {
    severity = 'critical';
  } else if (
    /没效果|失效|报错|无法触发|script error|nil value|问号|图标/i.test(text) ||
    parsedLog?.actionableEntries.some((e) => e.severity === 'error')
  ) {
    severity = 'high';
  }

  const firstSentence = text
    .split(/[。！？\n]/)[0]
    .replace(/^(#bug|\/bug|\/反馈)/i, '')
    .trim();
  const title =
    firstSentence.length >= 6
      ? firstSentence.slice(0, 52)
      : `玩家上报异常：${countryOrYear !== '未注明' ? countryOrYear : mod.name}`;

  const logExcerpt =
    parsedLog && parsedLog.actionableEntries.length > 0
      ? parsedLog.actionableEntries
          .slice(0, 6)
          .map((e) => `[${e.category}] ${e.message}`)
          .join('\n')
      : undefined;

  return {
    title,
    severity,
    modVersion: modVerMatch ? modVerMatch[1] : '',
    gameVersion: gameVerMatch ? gameVerMatch[1] : '',
    countryOrYear,
    reproSteps: text.length >= 16 ? text : '',
    description: text,
    suspectedFiles: parsedLog ? parsedLog.suspectedFiles : [],
    logExcerpt,
    screenshotSummary,
  };
}

export function getMissingBugFields(draft: BugDraft, game: GameType): string[] {
  const missing: string[] = [];
  if (!draft.modVersion && !draft.logExcerpt && !draft.screenshotSummary) {
    missing.push('模组版本或大致复现时间（年份/回合）');
  }
  if (!draft.reproSteps && !draft.logExcerpt && !draft.screenshotSummary) {
    missing.push(
      game === 'tw3k'
        ? '复现步骤或 script_log / 报错截图'
        : '复现步骤或 error.log / 报错截图'
    );
  }
  return missing;
}

export function findSimilarBug(
  draft: BugDraft,
  existingTickets: BugTicket[],
  modId: string
): { ticket: BugTicket; score: number } | null {
  const draftTokens = new Set(
    tokenizeQuery(`${draft.title} ${draft.description} ${draft.logExcerpt || ''}`)
  );
  const draftCodeFiles = new Set(
    draft.suspectedFiles
      .map((f) => f.split(':')[0])
      .filter((f) => f.endsWith('.txt') || f.endsWith('.lua') || f.endsWith('.gfx'))
  );

  let best: { ticket: BugTicket; score: number } | null = null;

  for (const ticket of existingTickets) {
    if (ticket.modId !== modId) continue;
    if (ticket.status === 'fixed') continue;

    const ticketTokens = new Set(
      tokenizeQuery(`${ticket.title} ${ticket.description} ${ticket.logExcerpt || ''}`)
    );
    let overlap = 0;
    for (const t of draftTokens) {
      if (ticketTokens.has(t)) overlap++;
    }
    const union = new Set([...draftTokens, ...ticketTokens]).size || 1;
    let score = overlap / union;

    let matchedCodeFile = false;
    for (const sf of ticket.suspectedFiles) {
      const base = sf.split(':')[0];
      if (
        (base.endsWith('.txt') || base.endsWith('.lua') || base.endsWith('.gfx')) &&
        draftCodeFiles.has(base)
      ) {
        score += 0.35;
        matchedCodeFile = true;
        break;
      }
    }

    const threshold = matchedCodeFile ? 0.42 : 0.36;
    if (score >= threshold && (!best || score > best.score)) {
      best = { ticket, score: Math.min(1, Number(score.toFixed(2))) };
    }
  }

  return best;
}

export function nextBugIdForMod(modId: string, existingTickets: BugTicket[]): string {
  const maxNum = existingTickets
    .filter((t) => t.modId === modId)
    .reduce((max, t) => {
      const m = t.id.match(/BUG-(\d+)/);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0);
  return `BUG-${String(maxNum + 1).padStart(3, '0')}`;
}

export function bugCompositeKey(bug: Pick<BugTicket, 'modId' | 'id'>): string {
  return `${bug.modId}::${bug.id}`;
}

export function formatBugMarkdown(ticket: BugTicket): string {
  const filesSection =
    ticket.suspectedFiles.length > 0
      ? ticket.suspectedFiles.map((f) => `- \`${f}\``).join('\n')
      : '- 暂未自动定位到具体脚本文件（待排查）';

  return `---
id: ${ticket.id}
mod_id: ${ticket.modId}
game: ${ticket.game}
status: ${ticket.status}
severity: ${ticket.severity}
reports_count: ${ticket.reportsCount}
mod_version: ${ticket.modVersion || '未注明'}
game_version: ${ticket.gameVersion || '未注明'}
country_or_year: ${ticket.countryOrYear}
reporter_qq: "${ticket.reporterQq}"
created_at: "${ticket.createdAt}"
updated_at: "${ticket.updatedAt}"
---

# [${ticket.modId}] ${ticket.id}: ${ticket.title}

## 现象描述
${ticket.description}

## 复现步骤
${ticket.reproSteps || '玩家未提供详细步骤，请结合下方日志排查。'}

## 疑似脚本线索
${filesSection}

${ticket.logExcerpt ? `## 清洗后的日志片段\n\`\`\`log\n${ticket.logExcerpt}\n\`\`\`\n` : ''}${ticket.screenshotSummary ? `## 截图视觉提取摘要\n${ticket.screenshotSummary}\n` : ''}${ticket.workaround ? `## 已知规避/处理说明\n${ticket.workaround}\n` : ''}`;
}

export function generateDevHandoffPrompt(
  tickets: BugTicket[],
  mods: ModEntry[],
  selectedModId?: string
): string {
  const targetMod = selectedModId ? mods.find((m) => m.id === selectedModId) : undefined;
  const openTickets = tickets
    .filter((t) => t.status !== 'fixed' && (!selectedModId || t.modId === selectedModId))
    .sort((a, b) => b.reportsCount - a.reportsCount)
    .slice(0, 6);

  if (openTickets.length === 0) {
    return targetMod
      ? `模组 ${targetMod.name}（data/bugs/${targetMod.id}/open/）当前没有待处理的开放工单。`
      : '当前所有模组的 data/bugs/<modId>/open/ 下均无待处理工单。';
  }

  const listText = openTickets
    .map((t, idx) => {
      const files = t.suspectedFiles.length > 0 ? t.suspectedFiles.join(', ') : '需全局检索定位';
      return `${idx + 1}. [${t.modId}/${t.id}]（${t.game.toUpperCase()} · 热度 ${t.reportsCount} 次 · 级别 ${t.severity}）${t.title}\n   - 工单路径：data/bugs/${t.modId}/${t.status}/${t.id}.md\n   - 线索文件：${files}\n   - 摘要：${t.description.slice(0, 100)}`;
    })
    .join('\n');

  const scopeHint = targetMod
    ? `模组「${targetMod.name}」（${targetMod.game.toUpperCase()}，目录 data/bugs/${targetMod.id}/open/）`
    : '各模组工单目录（data/bugs/<modId>/open/）';

  return `请在我的本地模组仓库中，按反馈热度优先检查 ${scopeHint} 下的以下 ${openTickets.length} 个工单：

${listText}

执行要求：
1. 严格按照对应游戏引擎语法核对（EU5 / HOI4 严禁混用 EU4 语法；TW3K 严格核对 Lua 空指针与 db .tsv 外键），先给根因定位与最小改动方案；
2. 机器人只读副本位于 data/repos/<modId>/，请仅在你自己的主开发工作区改代码并提交；
3. 修复后生成面向对应 QQ 群的简明更新日志，并标出可关闭的 <modId>/<BUG-xxx> 编号。`;
}
