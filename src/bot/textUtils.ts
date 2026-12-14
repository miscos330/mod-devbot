const STOP_WORDS = new Set([
  '请问',
  '一下',
  '怎么',
  '为什么',
  '如何',
  '什么',
  '可以',
  '这个',
  '那个',
  '是不是',
  '有没有',
  '机器人',
  'mod',
  'eu5',
  'hoi4',
  'tw3k',
  '问题',
  '触发',
  '条件',
]);

export function tokenizeQuery(query: string): string[] {
  const normalized = query.toLowerCase().trim();
  const tokens = new Set<string>();

  const asciiMatches = normalized.match(/[a-z0-9_.-]{2,}/g) || [];
  for (const token of asciiMatches) {
    if (!STOP_WORDS.has(token)) {
      tokens.add(token);
    }
  }

  const cjkSegments = normalized.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const seg of cjkSegments) {
    if (!STOP_WORDS.has(seg)) {
      tokens.add(seg);
    }
    for (let len = 2; len <= Math.min(4, seg.length); len++) {
      for (let i = 0; i <= seg.length - len; i++) {
        const gram = seg.slice(i, i + len);
        if (!STOP_WORDS.has(gram)) {
          tokens.add(gram);
        }
      }
    }
  }

  return Array.from(tokens);
}

// ---------------------------------------------------------------------------
// Player shorthand and outgoing wording

/**
 * Shorthand players use for a country, mapped to the names the game text uses.
 * Matched as a whole word for Latin letters ("roc", not the "roc" in "process").
 */
const QUERY_ALIASES: { pattern: RegExp; adds: string }[] = [
  { pattern: /(^|[^a-z0-9])roc([^a-z0-9]|$)|民国|国府|国民政府|國民政府/i, adds: '国民政府 中华民国 CHI' },
  { pattern: /(^|[^a-z0-9])prc([^a-z0-9]|$)/i, adds: '中华人民共和国 PRC' },
];

/** The query plus the game's own names for any country shorthand in it. */
export function expandQueryAliases(query: string): string {
  const adds = QUERY_ALIASES.filter((a) => a.pattern.test(query)).map((a) => a.adds);
  return adds.length ? `${query} ${adds.join(' ')}` : query;
}

/**
 * QQ groups are reviewed under mainland rules: the bot never names the ROC as a state or quotes
 * its flag, even when the game text does. Applied to every message the bot sends.
 */
const OUTGOING_REWRITES: [RegExp, string][] = [
  [/中华民国|中華民國/g, '国民政府'],
  [/青天白日满地红旗?|青天白日滿地紅旗?/g, '国民政府旗帜'],
];

export function safeOutgoingText(text: string): string {
  let out = text;
  for (const [re, to] of OUTGOING_REWRITES) out = out.replace(re, to);
  return out;
}
