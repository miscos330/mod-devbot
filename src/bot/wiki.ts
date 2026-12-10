// GitHub wiki indexing: markdown pages -> plain-text sections that players can read.
// Pure functions only; cloning/pulling the wiki repo lives in communityRuntime.ts.

import { tokenizeQuery } from './textUtils';

export interface WikiSection {
  modId: string;
  page: string;
  pageTitle: string;
  heading: string;
  /** Heading of the enclosing section, for a subsection ("1644：…" above "波斯与印度"). */
  parent?: string;
  anchor: string;
  lang: 'zh' | 'en';
  /** Plain text, one display line per entry. */
  lines: string[];
  url: string;
  order: number;
}

export interface WikiHit {
  section: WikiSection;
  score: number;
  /** Lines most relevant to the query, in page order. */
  excerpt: string[];
  /** Weight of query words found in this section's heading but not in its page title. */
  sectionBonus?: number;
  /** A table row in this section is the entry for a query name ("关宁军 | 关宁总兵·吴三桂 | …"). */
  entry?: boolean;
}

/** "miscos330/OEBYZ-Phoenix" or a github.com URL -> "owner/name"; null for anything else. */
export function githubSlug(repo: string): string | null {
  const m = /^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(repo.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

export function wikiHomeUrl(slug: string): string {
  return `https://github.com/${slug}/wiki`;
}

/** GitHub's heading anchor: lowercase, drop punctuation (Unicode-aware), spaces to hyphens. */
export function headingAnchor(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

// Percent-encoded CJK anchors balloon a QQ message; past this length link the page only.
const MAX_ANCHOR_CHARS = 60;

export function wikiPageUrl(slug: string, page: string, anchor = ''): string {
  const enc = anchor ? encodeURIComponent(anchor) : '';
  return `${wikiHomeUrl(slug)}/${encodeURIComponent(page)}${enc && enc.length <= MAX_ANCHOR_CHARS ? `#${enc}` : ''}`;
}

/** Markdown inline syntax -> readable text. */
export function stripInlineMarkdown(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/\[\[([^\]|]+)\|[^\]]+\]\]/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function isEnglishPage(page: string): boolean {
  return /-en$/i.test(page);
}

const SKIP_PAGES = /^_(sidebar|footer|header)$/i;

export function parseWikiPage(content: string, page: string, modId: string, slug: string): WikiSection[] {
  if (SKIP_PAGES.test(page)) return [];
  const pageTitle = page === 'Home' ? '首页' : page.replace(/-en$/i, '').replace(/-/g, ' ');
  const lang: 'zh' | 'en' = isEnglishPage(page) ? 'en' : 'zh';
  const sections: WikiSection[] = [];
  let heading = pageTitle;
  let parent: string | undefined;
  let upper = '';
  let lines: string[] = [];
  let inFence = false;

  const flush = () => {
    const kept = lines.filter(Boolean);
    if (kept.length > 0) {
      const anchor = heading === pageTitle ? '' : headingAnchor(heading);
      sections.push({
        modId,
        page,
        pageTitle,
        heading,
        ...(parent ? { parent } : {}),
        anchor,
        lang,
        lines: kept,
        url: wikiPageUrl(slug, page, anchor),
        order: sections.length,
      });
    }
    lines = [];
  };

  for (const raw of content.split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(raw);
    if (h) {
      flush();
      heading = stripInlineMarkdown(h[2]);
      if (h[1].length <= 2) {
        upper = heading;
        parent = undefined;
      } else {
        parent = upper || undefined;
      }
      continue;
    }
    let line = raw.trim();
    if (!line || /^\|?\s*:?-{3,}/.test(line) || /^-{3,}$/.test(line)) continue;
    if (line.startsWith('|')) {
      const cells = line
        .split('|')
        .map((c) => stripInlineMarkdown(c))
        .filter(Boolean);
      line = cells.join(' | ');
    } else {
      line = line.replace(/^>\s*/, '').replace(/^[-*+]\s+/, '• ').replace(/^(\d+)\.\s+/, '$1. ');
      line = stripInlineMarkdown(line);
    }
    if (line && line !== '•') lines.push(line);
  }
  flush();
  return sections;
}

// Question filler that carries no topic. It is cut out of the query before
// tokenising, so CJK n-grams never straddle it ("些架", "么开").
const QUESTION_WORDS = [
  '会发生什么', '发生什么', '会怎么样', '会怎样', '有什么用', '有什么效果', '什么效果', '效果是什么', '是干什么的', '干什么用', '是什么意思', '是什么',
  '为什么', '有没有', '能不能', '怎么样', '哪些', '如何', '怎么', '怎样', '什么', '目前', '现在', '请问', '是谁', '谁',
  '一下', '可以', '都有', '是否', '哪里', '哪个', '的话', '这个', '那个', '吗', '呢', '呀', '啊',
];

// Words every question about the mod contains; matching them finds pages at random
// ("模组" and "内容" both appear in the licence page).
const GENERIC_WORDS = ['我们', '你们', '咱们', '大家', '模组', '内容', '东西', '一些', '的', '吧', '哦', '嘛'];

// "有哪些特色" style questions about the mod as a whole. They are answered with the
// wiki home page when nothing topical is left after removing these words.
const OVERVIEW_RE = /特色|亮点|介绍|简介|有什么|有啥|主要|玩法|是什么|features?|overview/i;
const OVERVIEW_WORDS = ['特色', '亮点', '介绍', '简介', '有啥', '主要', '玩法', '是什么', '有什么'];

function stripWords(q: string, words: string[]): string {
  for (const w of words) q = q.split(w).join(' ');
  return q;
}

/** The query with question filler and generic words removed, for searching game text. */
export function stripQuestionWords(query: string): string {
  return stripWords(stripWords(query, QUESTION_WORDS), GENERIC_WORDS).replace(/[?？!！,，。.、]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function wikiQueryTokens(query: string): string[] {
  const q = stripWords(stripWords(query, QUESTION_WORDS), GENERIC_WORDS);
  return tokenizeQuery(q.replace(/\bmods?\b/gi, ' ')).map((t) => t.toLowerCase());
}

/** True for questions about the mod as a whole ("我们模组有哪些特色内容？"). */
export function isOverviewQuery(query: string): boolean {
  return OVERVIEW_RE.test(query) && wikiQueryTokens(stripWords(query, OVERVIEW_WORDS)).length === 0;
}

// Pages that never answer a player's question.
const NOT_SEARCHED = /^(致谢与许可|Credits-and-Licenses-en)$/;

const OVERVIEW_FOLLOWUPS = ['剧本与纪元', '子模组说明', '局势总览'];

function overviewHits(sections: WikiSection[], lang: 'zh' | 'en', limit: number): WikiHit[] {
  const homePage = lang === 'zh' ? 'Home' : 'Home-en';
  const out: WikiHit[] = [];
  for (const modId of [...new Set(sections.map((s) => s.modId))]) {
    const intro = sections.find(
      (s) => s.modId === modId && s.page === homePage && s.lines.some((l) => !/^(本页适用版本|This page)/i.test(l))
    );
    if (intro) {
      const lines = intro.lines.filter((l) => !/^(本页适用版本|This page)/i.test(l));
      out.push({ section: intro, score: 1, excerpt: lines.slice(0, 3) });
    }
  }
  for (const page of OVERVIEW_FOLLOWUPS) {
    const s = sections.find((x) => x.page === page);
    if (s) out.push({ section: s, score: 0, excerpt: s.lines.slice(0, 3) });
  }
  return out.slice(0, limit);
}

/**
 * The matched words that are not part of a longer matched word, so the eleven pieces of
 * "穆罕默德汗" (穆罕, 罕默, …) count once, as the whole name.
 */
function maximal(matched: Set<string>): Set<string> {
  const all = [...matched];
  return new Set(all.filter((t) => !all.some((o) => o !== t && o.includes(t))));
}

// Release notes mention everything once in passing; a player asking about a name wants
// the page that describes it, so their body matches count for less.
const CHANGELOG_PAGE = /^(更新日志|changelog(-en)?)$|^v\d/i;
const CHANGELOG_FACTOR = 0.6;

/**
 * Extra weight, in multiples of the phrase's own weight, for a section that is about the
 * phrase rather than mentioning it: the whole phrase appears (not just its pieces), it fills
 * a short table cell (a "国家 | 君主" row naming it), and it recurs on several lines.
 */
function entryWeight(phrase: string, lines: string[]): number {
  const hits = lines.filter((l) => l.toLowerCase().includes(phrase));
  if (hits.length === 0) return 0;
  return 1 + (inShortCell(phrase, hits) ? 1 : 0) + 0.25 * Math.min(3, hits.length - 1);
}

/** The phrase fills a short cell of a table row: the row is about it, not a sentence mentioning it. */
function inShortCell(phrase: string, lines: string[]): boolean {
  const cellMax = Math.max(12, phrase.length * 2 + 4);
  return lines.some(
    (l) => l.includes(' | ') && l.split(' | ').some((c) => c.length <= cellMax && c.toLowerCase().includes(phrase))
  );
}

// Body matches stop adding up past this, so one long section cannot win on volume alone.
const BODY_CAP = 24;

/**
 * Weight per query token: 1 for a word most sections contain, rising toward ~2.5 for one
 * found in a single section. A rare name ("纳兹尔") then outweighs a common one ("穆罕默德汗")
 * that happens to appear more often elsewhere.
 */
function inverseFrequency(tokens: string[], pool: WikiSection[]): Map<string, number> {
  const texts = pool.map((s) => `${s.pageTitle}\n${s.heading}\n${s.lines.join('\n')}`.toLowerCase());
  const n = texts.length;
  if (n < 2) return new Map(tokens.map((t) => [t, 1]));
  const out = new Map<string, number>();
  for (const t of tokens) {
    const df = texts.reduce((c, x) => c + (x.includes(t) ? 1 : 0), 0);
    out.set(t, 1 + Math.log(n / (1 + df)) / Math.log(n));
  }
  return out;
}

function hasCjk(s: string): boolean {
  return /[一-鿿]/.test(s);
}

export function searchWiki(query: string, sections: WikiSection[], limit = 3): WikiHit[] {
  const wantLang: 'zh' | 'en' = hasCjk(query) ? 'zh' : 'en';
  if (isOverviewQuery(query)) return overviewHits(sections, wantLang, limit);
  const hits = rankWikiSections(query, sections);
  // One hit per page keeps the "also see" list varied. Pages rank by their best section;
  // the page is then represented by the section that best combines score and own-heading match.
  const pageKey = (h: WikiHit) => `${h.section.modId}::${h.section.page}`;
  const seen = new Set<string>();
  const out: WikiHit[] = [];
  for (const h of hits) {
    const key = pageKey(h);
    if (seen.has(key)) continue;
    seen.add(key);
    const best = hits
      .filter((x) => pageKey(x) === key)
      .reduce((a, b) => (b.score + (b.sectionBonus ?? 0) / 2 > a.score + (a.sectionBonus ?? 0) / 2 ? b : a));
    out.push(best);
    if (out.length >= limit) break;
  }
  return out;
}

/** Every section that matches the query, best first (several per page). */
export function rankWikiSections(query: string, sections: WikiSection[]): WikiHit[] {
  const wantLang: 'zh' | 'en' = hasCjk(query) ? 'zh' : 'en';
  const tokens = wikiQueryTokens(query);
  if (tokens.length === 0) return [];
  const pool = sections.filter((s) => s.lang === wantLang && !NOT_SEARCHED.test(s.page));
  const idf = inverseFrequency(tokens, pool);
  const weight = (t: string) => (t.length >= 3 ? 2 : 1) * idf.get(t)!;
  const sum = (set: Set<string>) => [...maximal(set)].reduce((s, t) => s + weight(t), 0);
  // The query's own words, unsplit ("吴三桂", not "吴三"/"三桂").
  const phrases = [...maximal(new Set(tokens))].filter((t) => t.length >= 3);
  const hits: WikiHit[] = [];

  for (const section of pool) {
    const title = section.pageTitle.toLowerCase();
    const heading = section.heading.toLowerCase();
    const parent = (section.parent ?? '').toLowerCase();
    const headMatched = new Set<string>();
    const ownHead = new Set<string>();
    const parentOnly = new Set<string>();
    const bodyMatched = new Set<string>();
    const lineScores = section.lines.map(() => 0);
    for (const t of tokens) {
      const inTitle = title.includes(t);
      const inHeading = heading.includes(t);
      if (inTitle || inHeading) headMatched.add(t);
      else if (parent.includes(t)) parentOnly.add(t);
      // A word only this section's heading carries ("开启" in "怎样开启…") decides which
      // section represents its page; it does not change how pages rank against each other.
      if (inHeading && !inTitle) ownHead.add(t);
      section.lines.forEach((l, i) => {
        if (l.toLowerCase().includes(t)) {
          lineScores[i] += weight(t);
          bodyMatched.add(t);
        }
      });
    }
    // Require a real topical match: one stray bigram ("计划" in "凤凰计划") is not enough,
    // in the heading or in the body.
    const need = Math.min(2, tokens.length);
    const strongHead = headMatched.size >= need || [...headMatched].some((t) => t.length >= 3);
    if (!strongHead && bodyMatched.size < need) continue;
    let body = sum(bodyMatched);
    // A phrase already in the title or headings has located the section; repeating it in the
    // body says nothing more about which section is the entry for it.
    let entry = false;
    for (const p of phrases) {
      if (title.includes(p) || heading.includes(p) || parent.includes(p)) continue;
      body += entryWeight(p, section.lines) * weight(p);
      entry ||= inShortCell(p, section.lines);
    }
    if (CHANGELOG_PAGE.test(section.page)) body *= CHANGELOG_FACTOR;
    const raw = 3 * sum(headMatched) + 3 * sum(parentOnly) + Math.min(BODY_CAP, body);
    hits.push({
      section,
      score: Math.round(raw * 10) / 10,
      excerpt: pickExcerpt(section.lines, lineScores),
      sectionBonus: sum(ownHead),
      ...(entry ? { entry } : {}),
    });
  }

  return hits.sort(
    (a, b) =>
      b.score - a.score ||
      a.section.lines.join('').length - b.section.lines.join('').length ||
      a.section.order - b.section.order
  );
}

const EXCERPT_LINES = 4;

/** Best-matching lines in page order, topped up with the lines that follow so a bare "安装：" label keeps its list. */
export function pickExcerpt(lines: string[], lineScores: number[]): string[] {
  // A short section (a numbered procedure, say) reads best whole.
  if (lines.length <= EXCERPT_LINES + 1) return lines;
  const ranked = lineScores
    .map((s, i) => ({ s, i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, EXCERPT_LINES)
    .map((x) => x.i);
  const picked = new Set(ranked.length > 0 ? ranked : [0]);
  const first = Math.min(...picked);
  for (let i = first + 1; picked.size < EXCERPT_LINES && i < lines.length; i++) picked.add(i);
  return [...picked].sort((a, b) => a - b).map((i) => lines[i]);
}

export function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
