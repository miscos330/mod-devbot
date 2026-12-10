// Turns a Paradox event block into plain-language conditions and effects for players:
// "打开约柜" -> "50%：当前君主死亡；50%：君主获得「获得圣杯」……". Deterministic, no AI.

export interface PdxNode {
  key: string;
  op: string;
  value?: string;
  children?: PdxNode[];
}

const TOKEN_RE = /"(?:[^"\\]|\\.)*"|[{}]|<=|>=|!=|\?=|==|[=<>]|[^\s{}=<>!?"#]+/g;

/** Minimal Clausewitz-script parser: key op value | key op { ... } | bare values inside lists. */
export function parsePdx(code: string): PdxNode[] {
  const stripped = code
    .split(/\r?\n/)
    .map((l) => {
      // drop comments outside quotes
      let inQ = false;
      for (let i = 0; i < l.length; i++) {
        if (l[i] === '"') inQ = !inQ;
        else if (l[i] === '#' && !inQ) return l.slice(0, i);
      }
      return l;
    })
    .join('\n');
  const tokens = stripped.match(TOKEN_RE) || [];
  let i = 0;
  const unq = (t: string) => (t.startsWith('"') ? t.slice(1, -1) : t);

  const parseList = (): PdxNode[] => {
    const out: PdxNode[] = [];
    while (i < tokens.length && tokens[i] !== '}') {
      const t = tokens[i++];
      if (t === '{') {
        // anonymous block
        const children = parseList();
        i++;
        out.push({ key: '', op: '', children });
        continue;
      }
      const next = tokens[i];
      if (next && /^(=|<=|>=|!=|\?=|==|<|>)$/.test(next)) {
        i++;
        if (tokens[i] === '{') {
          i++;
          const children = parseList();
          i++; // }
          out.push({ key: unq(t), op: next, children });
        } else {
          out.push({ key: unq(t), op: next, value: unq(tokens[i++] ?? '') });
        }
      } else {
        out.push({ key: unq(t), op: '' });
      }
    }
    return out;
  };
  return parseList();
}

export type LocLookup = (key: string) => string | undefined;

/** Paradox loc markup -> plain text (same rules as the player reply). */
function plain(s: string): string {
  return s
    .replace(/\\n/g, ' ')
    .replace(/§[A-Za-z!]/g, '')
    .replace(/#[A-Za-z_]+\s?|#!/g, '')
    .replace(/\$[^$]*\$/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/@\w+!?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// Country tags the base game localises (the mod's files don't carry them).
const COMMON_TAGS: Record<string, string> = {
  BYZ: '拜占庭', TUR: '奥斯曼', VEN: '威尼斯', GEN: '热那亚', FRA: '法兰西', ENG: '英格兰', CAS: '卡斯蒂利亚',
  ARA: '阿拉贡', POR: '葡萄牙', HUN: '匈牙利', POL: '波兰', MOS: '莫斯科', RUS: '俄罗斯', HRE: '神圣罗马帝国',
  PAP: '教廷', MNG: '大明', YUA: '大元', MAM: '马穆鲁克', TIM: '帖木儿', SER: '塞尔维亚', BUL: '保加利亚',
  GER: '德国', SOV: '苏联', USA: '美国', ITA: '意大利', JAP: '日本', CHI: '中国',
};

class Explainer {
  constructor(private readonly loc: LocLookup) {}

  text(key: string | undefined): string | undefined {
    if (!key) return undefined;
    const t = this.loc(key);
    return t ? plain(t) : undefined;
  }

  modifierName(m: string): string {
    return this.text(`STATIC_MODIFIER_NAME_${m}`) || this.text(m) || this.text(`MODIFIER_NAME_${m}`) || m;
  }

  modifierDesc(m: string): string | undefined {
    return this.text(`STATIC_MODIFIER_DESC_${m}`) || this.text(`${m}_desc`) || this.text(`${m}_DESC`);
  }

  country(tag: string): string {
    return this.text(tag) || COMMON_TAGS[tag] || tag;
  }

  eventTitle(id: string): string | undefined {
    return this.text(`${id}.t`) || this.text(`${id}.title`) || this.text(`${id}.name`);
  }

  // ---------------------------------------------------------------- conditions

  conditions(nodes: PdxNode[], effectVars: Set<string>): string[] {
    const out: string[] = [];
    let other = 0;
    for (const n of nodes) {
      const v = n.value;
      if (n.key === 'tag' && v) out.push(`仅限${this.country(v)}`);
      else if (n.key === 'has_country_modifier' && v) out.push(`需要有「${this.modifierName(v)}」`);
      else if (n.key === 'has_ruler' && v === 'yes') out.push('有在位君主');
      else if (n.key === 'is_ai' && v === 'no') out.push('仅玩家可选');
      else if (n.key === 'is_at_war') out.push(v === 'yes' ? '正在打仗' : '不在战争中');
      else if (n.key === 'NOT' && n.children) {
        const hv = n.children.find((c) => c.key === 'has_variable' && c.value);
        if (hv && effectVars.has(hv.value!)) out.push('每局只能选一次');
        else if (n.children.length === 1 && n.children[0].key === 'has_country_modifier' && n.children[0].value)
          out.push(`没有「${this.modifierName(n.children[0].value)}」`);
        else other++;
      } else if (n.key === 'custom_tooltip' || n.key === 'custom_trigger_tooltip') {
        const t = this.text(v) || this.text(n.children?.find((c) => c.key === 'text')?.value);
        if (t) out.push(t);
        else other++;
      } else other++;
    }
    if (other > 0) out.push(`另有 ${other} 项条件（游戏内悬停可见）`);
    return out;
  }

  // ---------------------------------------------------------------- effects

  duration(children: PdxNode[] | undefined): string {
    const y = children?.find((c) => c.key === 'years')?.value;
    const m = children?.find((c) => c.key === 'months')?.value;
    const d = children?.find((c) => c.key === 'days')?.value;
    if (y === '-1' || (!y && !m && !d)) return '永久';
    if (y) return `${y} 年`;
    if (m) return `${m} 个月`;
    return `${d} 天`;
  }

  /** Effects as bullet lines. `who` names the current scope ("君主" inside ruler = { }). */
  effects(nodes: PdxNode[], who = ''): string[] {
    const out: string[] = [];
    for (const n of nodes) {
      const k = n.key;
      const v = n.value;
      const kids = n.children;
      if (k === 'custom_tooltip' || k === 'tooltip') {
        const t = this.text(v) || this.text(kids?.find((c) => c.key === 'text')?.value);
        if (t) out.push(`提示：${t}`);
        if (kids) out.push(...this.effects(kids.filter((c) => c.key !== 'text'), who));
      } else if (k === 'hidden_effect' && kids) {
        out.push(...this.effects(kids, who));
      } else if (k === 'random_list' && kids) {
        const branches = kids.filter((c) => c.children && /^\d+(\.\d+)?$/.test(c.key));
        const total = branches.reduce((s, b) => s + Number(b.key), 0) || 1;
        for (const b of branches) {
          const pct = Math.round((Number(b.key) / total) * 100);
          const inner = this.effects(b.children!.filter((c) => c.key !== 'modifier'), who);
          out.push(`${pct}% 概率：${inner.length ? joinClauses(inner) : '无事发生'}`);
        }
      } else if (k === 'if' || k === 'else_if' || k === 'else') {
        if (kids) out.push(...this.effects(kids.filter((c) => c.key !== 'limit'), who));
      } else if (k === 'ruler' && kids) {
        out.push(...this.effects(kids, '君主'));
      } else if (k === 'heir' && kids) {
        out.push(...this.effects(kids, '继承人'));
      } else if (/^scope:/.test(k) && kids) {
        out.push(...this.effects(kids, /ruler/i.test(k) ? '君主' : who));
      } else if (k === 'kill_character') {
        out.push(`${/ruler/i.test(v || '') || who === '君主' ? '当前君主' : who || '该人物'}死亡`);
      } else if (/^add_(country|character|location|province|state)_modifier$/.test(k)) {
        const m = kids?.find((c) => c.key === 'modifier')?.value || v;
        if (m) {
          const desc = this.modifierDesc(m);
          const target = k === 'add_character_modifier' ? who || '人物' : k === 'add_country_modifier' ? '国家' : '当地';
          out.push(`${target}获得「${this.modifierName(m)}」（${this.duration(kids)}）${desc ? `：${clip(desc, 60)}` : ''}`);
        }
      } else if (/^remove_(country|character|location|province)_modifier$/.test(k) && v) {
        out.push(`移除「${this.modifierName(v)}」`);
      } else if (k === 'trigger_event' || k === 'country_event' || k === 'character_event') {
        const id = v || kids?.find((c) => c.key === 'id')?.value;
        if (id) out.push(`触发后续事件${this.eventTitle(id) ? `「${this.eventTitle(id)}」` : ''}`);
      } else if (NUMERIC_EFFECTS[k] && v !== undefined) {
        out.push(`${NUMERIC_EFFECTS[k]} ${amount(v)}`);
      }
      // set_variable, save_scope_as and other bookkeeping are invisible to players.
    }
    return out;
  }
}

/** "220" -> "+220"; script values such as prestige_mild_bonus -> "小幅增加". */
/** Clauses joined with "；"; a clause's own closing "。" would read as "。；". */
export function joinClauses(parts: string[]): string {
  return parts.map((x, i) => (i < parts.length - 1 ? x.replace(/[。；;.\s]+$/u, '') : x)).join('；');
}

export function amount(v: string): string {
  const num = Number(v);
  if (Number.isFinite(num)) return `${num > 0 ? '+' : ''}${v}`;
  const n = v.toLowerCase();
  const size = /tiny|minor|small|mild|little/.test(n)
    ? '小幅'
    : /medium|moderate|mid/.test(n)
      ? '中幅'
      : /large|major|big|huge|massive|great/.test(n)
        ? '大幅'
        : '';
  const down = /penalty|malus|loss|lose|cost|decrease|reduc|negative/.test(n);
  return `${size}${down ? '减少' : '增加'}`;
}

const NUMERIC_EFFECTS: Record<string, string> = {
  add_stability: '稳定度',
  add_prestige: '威望',
  add_legitimacy: '合法性',
  add_gold: '金钱',
  add_treasury: '金钱',
  add_manpower: '人力',
  add_sailors: '水手',
  add_inflation: '通胀',
  add_war_exhaustion: '厌战度',
  add_army_tradition: '陆军传统',
  add_navy_tradition: '海军传统',
  add_religious_influence: '宗教影响力',
  add_political_power: '政治点数',
  add_war_support: '战争支持度',
  add_command_power: '指挥点数',
};

function collectSetVariables(nodes: PdxNode[], out = new Set<string>()): Set<string> {
  for (const n of nodes) {
    if (n.key === 'set_variable' && n.value) out.add(n.value);
    if (n.key === 'set_variable' && n.children) {
      const name = n.children.find((c) => c.key === 'name')?.value;
      if (name) out.add(name);
    }
    if (n.children) collectSetVariables(n.children, out);
  }
  return out;
}

/** "食物保障是什么": a named thing (modifier, decision, situation…) with its in-game description. */
export function describeLocKey(key: string, loc: LocLookup): string | null {
  const name = loc(key);
  if (!name) return null;
  const base = key.replace(/^STATIC_MODIFIER_NAME_/, '').replace(/(_name|_title|\.t|\.title|\.name)$/i, '');
  const descKey = [`STATIC_MODIFIER_DESC_${base}`, `${base}_desc`, `${base}_DESC`, `${base}.desc`, `${base}.d`, `${key}_desc`].find(
    (k) => k !== key && loc(k)
  );
  if (!descKey) return null;
  const isModifier = key.startsWith('STATIC_MODIFIER_NAME_') || descKey.startsWith('STATIC_MODIFIER_DESC_');
  return `「${plain(name)}」${isModifier ? '（修正）' : ''}：${clip(plain(loc(descKey)!), 200)}`;
}

/**
 * Explains an event block for players. When `matchedKey` names one of its options,
 * explains that option; when it is the event's own title/desc, summarises the event.
 * Returns null for blocks that are not events with options.
 */
export function explainEvent(eventId: string, code: string, matchedKey: string, loc: LocLookup): string | null {
  const root = parsePdx(code);
  const ev = root.find((n) => n.key === eventId && n.children) ?? (root.length === 1 ? root[0] : undefined);
  const body = ev?.children;
  if (!body) return null;
  const options = body.filter((n) => n.key === 'option' && n.children);
  if (options.length === 0) return null;

  const ex = new Explainer(loc);
  const titleKey = body.find((n) => n.key === 'title')?.value;
  const descKey = body.find((n) => n.key === 'desc')?.value;
  const title = ex.text(titleKey) || ex.eventTitle(eventId) || eventId;

  const optionName = (o: PdxNode) => ex.text(o.children!.find((c) => c.key === 'name')?.value) || '（未命名选项）';
  const optionEffects = (o: PdxNode) => {
    const effects = o.children!.filter((c) => !['name', 'trigger', 'ai_chance', 'ai_will_do', 'highlight', 'exclusive'].includes(c.key));
    return ex.effects(effects);
  };

  const opt = options.find((o) => o.children!.some((c) => c.key === 'name' && c.value === matchedKey));
  if (opt) {
    const lines = [`「${optionName(opt)}」是事件「${title}」里的一个选项。`];
    const trig = opt.children!.find((c) => c.key === 'trigger')?.children;
    if (trig?.length) {
      const conds = ex.conditions(trig, collectSetVariables(opt.children!));
      if (conds.length) lines.push(`条件：${joinClauses(conds)}`);
    }
    const eff = optionEffects(opt);
    lines.push(...(eff.length ? ['效果：', ...eff.map((e) => `• ${e}`)] : ['效果：游戏内悬停该选项可见。']));
    return lines.join('\n');
  }

  const lines = [`事件「${title}」`];
  const desc = ex.text(descKey);
  if (desc) lines.push(clip(desc, 160));
  lines.push('选项：');
  for (const o of options.slice(0, 5)) {
    const eff = optionEffects(o).filter((e) => !e.startsWith('提示：'));
    lines.push(`• ${optionName(o)}${eff.length ? `：${clip(joinClauses(eff), 80)}` : ''}`);
  }
  if (options.length > 5) lines.push(`…… 共 ${options.length} 个选项`);
  return lines.join('\n');
}
