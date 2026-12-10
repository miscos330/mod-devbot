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
