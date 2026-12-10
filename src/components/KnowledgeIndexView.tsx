import React, { useEffect, useState } from 'react';
import { FileCode2, Plus, Search, Wrench, X } from 'lucide-react';
import {
  GameType,
  KnowledgeHit,
  ModDocKind,
  ModDocSummary,
  ModDocument,
  ModEntry,
  ModIndexStats,
  ParsedErrorLog,
} from '../bot/types';

interface KnowledgeIndexViewProps {
  docs: ModDocSummary[];
  mods: ModEntry[];
  onDocsUpdated: (docs: ModDocSummary[], modStats?: Record<string, ModIndexStats>) => void;
}

const KIND_LABELS: Record<ModDocKind, string> = {
  faq: 'FAQ 文档',
  localization: '本地化 .yml',
  script: '脚本 .txt',
  changelog: '更新日志',
  gfx: 'HOI4 图标 .gfx',
  lua: 'TW3K Lua 脚本',
  tsv: 'TW3K TSV 数据/文本',
};

const SAMPLE_LOGS: Record<GameType, string> = {
  eu5: `[19:42:01][gfx] Failed to load texture gfx/interface/mapmodes/trade.dds
[19:42:02][audio] Audio bank not found: balkan_ambient
[19:42:05][script] Script Error: Undefined trigger 'byz_is_restored' in events/byz_phoenix_events.txt:19
[19:42:08][loc] Missing localization key: byz_phoenix_theme_modifier in localization/simp_chinese/byz_phoenix_l_simp_chinese.yml:15`,
  hoi4: `[20:15:01][gfx] Failed to load texture gfx/interface/foo.dds
[20:15:03][gfx] Missing SpriteType GFX_focus_dh_ger_rearm_rhineland in interface/dh_focus_icons.gfx:4
[20:15:04][script] Invalid focus prereq in common/national_focus/dh_germany.txt:14`,
  tw3k: `[info] campaign script initialised
out: loading script file ym_red_turban_events.lua
[lua] script/campaign/mod/ym_red_turban_events.lua:5: attempt to index a nil value (local 'faction')
stack traceback:
  script/campaign/mod/ym_red_turban_events.lua:5: in function 'trigger_red_turban_uprising'`,
};

export const KnowledgeIndexView: React.FC<KnowledgeIndexViewProps> = ({
  docs,
  mods,
  onDocsUpdated,
}) => {
  const [activeTool, setActiveTool] = useState<'index' | 'logCleaner'>('index');
  const [modFilter, setModFilter] = useState<string>('all');
  const [selectedDocId, setSelectedDocId] = useState<string>(docs[0]?.id || '');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<KnowledgeHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  // Add new doc form
  const [showAddDoc, setShowAddDoc] = useState(false);
  const [newModId, setNewModId] = useState(mods[0]?.id || 'oebyz-phoenix');
  const [newPath, setNewPath] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newKind, setNewKind] = useState<ModDocKind>('faq');
  const [newContent, setNewContent] = useState('');
  const [docError, setDocError] = useState<string | null>(null);
  const [savingDoc, setSavingDoc] = useState(false);

  // Game-aware log cleaner
  const [logGame, setLogGame] = useState<GameType>('eu5');
  const [logNamespace, setLogNamespace] = useState('byz_');
  const [rawLog, setRawLog] = useState(SAMPLE_LOGS.eu5);
  const [parsedLog, setParsedLog] = useState<ParsedErrorLog | null>(null);
  const [parsingLog, setParsingLog] = useState(false);

  const visibleDocs = modFilter === 'all' ? docs : docs.filter((d) => d.modId === modFilter);
  const selectedDoc =
    visibleDocs.find((d) => d.id === selectedDocId) || visibleDocs[0] || null;

  // The list carries no file text; load it when a file is shown.
  const [docText, setDocText] = useState<{ id: string; content: string } | null>(null);
  const [docTextError, setDocTextError] = useState<string | null>(null);
  const selectedId = selectedDoc?.id ?? '';
  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    setDocTextError(null);
    fetch(`/api/docs/content?id=${encodeURIComponent(selectedId)}`)
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data.doc as ModDocument;
      })
      .then((doc) => {
        if (!cancelled) setDocText({ id: doc.id, content: doc.content });
      })
      .catch((err) => {
        if (!cancelled) setDocTextError(err instanceof Error ? err.message : '读取失败');
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);
  const selectedContent = docText && docText.id === selectedId ? docText.content : null;

  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!searchQuery.trim()) {
      setSearchHits(null);
      return;
    }
    setSearching(true);
    try {
      const params = new URLSearchParams({ q: searchQuery.trim() });
      if (modFilter !== 'all') params.set('modId', modFilter);
      const res = await fetch(`/api/docs/search?${params.toString()}`);
      const data = await res.json();
      setSearchHits(data.hits || []);
    } finally {
      setSearching(false);
    }
  };

  const handleAddDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPath.trim() || !newContent.trim()) {
      setDocError('请填写相对文件路径与内容。');
      return;
    }
    setSavingDoc(true);
    setDocError(null);
    try {
      const res = await fetch('/api/docs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modId: newModId,
          path: newPath,
          title: newTitle || newPath,
          kind: newKind,
          content: newContent,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setDocError(data.error || '保存失败');
        return;
      }
      onDocsUpdated(data.docs, data.modStats);
      setSelectedDocId(data.doc.id);
      setShowAddDoc(false);
      setNewPath('');
      setNewTitle('');
      setNewContent('');
    } finally {
      setSavingDoc(false);
    }
  };

  const runLogCleaner = async () => {
    if (!rawLog.trim()) return;
    setParsingLog(true);
    try {
      const res = await fetch('/api/logs/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawLog, game: logGame, namespace: logNamespace }),
      });
      const data = await res.json();
      if (res.ok) {
        setParsedLog(data);
      }
    } finally {
      setParsingLog(false);
    }
  };

  const switchLogGame = (g: GameType) => {
    setLogGame(g);
    setRawLog(SAMPLE_LOGS[g]);
    setLogNamespace(g === 'eu5' ? 'byz_' : g === 'hoi4' ? 'dh_' : 'ym_');
    setParsedLog(null);
  };

  return (
    <div className="space-y-6">
      {/* Sub-mode switch */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTool('index')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTool === 'index'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              多游戏只读索引 ({visibleDocs.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTool('logCleaner')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTool === 'logCleaner'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              分游戏日志清洗测试器
            </button>
          </div>

          {activeTool === 'index' && (
            <select
              aria-label="按模组过滤索引文件"
              value={modFilter}
              onChange={(e) => setModFilter(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="all">全部模组 ({docs.length})</option>
              {mods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.game.toUpperCase()})
                </option>
              ))}
            </select>
          )}
        </div>

        {activeTool === 'index' && (
          <button
            type="button"
            onClick={() => setShowAddDoc((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>补充 FAQ / 测试文件</span>
          </button>
        )}
      </div>

      {activeTool === 'logCleaner' ? (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  按游戏引擎清洗错误日志
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  区分 Paradox（EU5/HOI4 error.log）与 Total War（TW3K script_log / Lua stack traceback）
                </p>
              </div>
              <button
                type="button"
                onClick={() => void runLogCleaner()}
                disabled={parsingLog}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span>{parsingLog ? '清洗中...' : '执行清洗提取'}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(['eu5', 'hoi4', 'tw3k'] as GameType[]).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => switchLogGame(g)}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      logGame === g
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {g.toUpperCase()}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 text-xs">
                <label htmlFor="log-ns" className="text-slate-600">
                  命名空间：
                </label>
                <input
                  id="log-ns"
                  type="text"
                  value={logNamespace}
                  onChange={(e) => setLogNamespace(e.target.value)}
                  className="w-24 rounded-md border border-slate-300 px-2 py-1 font-mono text-xs"
                />
              </div>
            </div>

            <textarea
              aria-label="原始错误日志输入区"
              rows={11}
              value={rawLog}
              onChange={(e) => setRawLog(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-xs font-mono text-slate-800 leading-relaxed focus:outline-none focus:border-blue-600"
            />
          </section>

          <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">结构化清洗结果</h2>
            {!parsedLog ? (
              <p className="text-sm text-slate-500 py-10 text-center">
                切换左侧游戏引擎后点击「执行清洗提取」，验证 Paradox 与 Total War 日志解析效果。
              </p>
            ) : (
              <div className="space-y-4">
                <p className="text-sm text-slate-700">{parsedLog.summary}</p>
                <div className="grid grid-cols-3 gap-4 py-3 border-y border-slate-100 text-xs">
                  <div>
                    <div className="text-slate-500">原始行数</div>
                    <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                      {parsedLog.totalLines}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">剔除噪音/重复</div>
                    <div className="text-lg font-semibold font-mono tabular-nums text-slate-600 mt-0.5">
                      {parsedLog.noiseLinesStripped}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">有效线索</div>
                    <div className="text-lg font-semibold font-mono tabular-nums text-red-700 mt-0.5">
                      {parsedLog.actionableEntries.length}
                    </div>
                  </div>
                </div>

                {parsedLog.actionableEntries.length > 0 && (
                  <div className="space-y-2.5">
                    {parsedLog.actionableEntries.map((entry, idx) => (
                      <div key={idx} className="bg-slate-50 rounded-lg p-3 space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span
                            className={`font-medium font-mono ${
                              entry.severity === 'critical' || entry.severity === 'error'
                                ? 'text-red-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {entry.category}
                          </span>
                          {entry.filePath && (
                            <span className="font-mono text-slate-700">
                              {entry.filePath}
                              {entry.fileLine ? `:${entry.fileLine}` : ''}
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-mono text-slate-800 break-all">
                          {entry.message}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Search Bar */}
          <form
            onSubmit={runSearch}
            className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center"
          >
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="测试跨游戏词条反查脚本"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="例如：军区制复兴 (EU5)、重整莱茵兰防务工业 (HOI4 Focus+GFX)、红巾举义 / halberdier (TW3K Lua+TSV)"
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0"
            >
              {searching ? '检索中...' : '测试反查链路'}
            </button>
            {searchHits !== null && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchHits(null);
                }}
                className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                清除
              </button>
            )}
          </form>

          {searchHits !== null && (
            <section
              data-testid="knowledge-search-results"
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  反查结果：{searchHits.length} 条命中（关键词：{searchQuery}）
                </h3>
                <span className="text-xs text-slate-500">支持 Paradox + HOI4 Focus/GFX + TW3K Lua/TSV</span>
              </div>
              {searchHits.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">
                  未命中任何条目。机器人会据实拒答并引导玩家提交 #bug。
                </p>
              ) : (
                <div className="space-y-3">
                  {searchHits.map((hit, idx) => (
                    <div
                      key={`${hit.modId}-${hit.filePath}-${idx}`}
                      className="bg-slate-50 rounded-lg p-3.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-mono text-slate-700">
                          [{hit.modName}] {hit.filePath}
                          {hit.line ? `:${hit.line}` : ''}
                        </span>
                        <span className="text-slate-500 font-mono tabular-nums">
                          {hit.game.toUpperCase()} · {KIND_LABELS[hit.sourceType]} · 权重 {hit.score}
                        </span>
                      </div>
                      <div className="text-sm font-medium text-slate-900">{hit.title}</div>
                      {hit.relatedGfx && (
                        <div className="text-xs font-mono text-emerald-800">
                          HOI4 GFX 图标：{hit.relatedGfx.id} ({hit.relatedGfx.filePath}:{hit.relatedGfx.startLine})
                        </div>
                      )}
                      {hit.relatedScript && (
                        <div className="pt-2 border-t border-slate-200">
                          <div className="flex items-center gap-1.5 text-xs text-blue-700 font-mono mb-1">
                            <FileCode2 className="w-3.5 h-3.5" />
                            <span>
                              反查脚本：{hit.relatedScript.filePath}:
                              {hit.relatedScript.startLine}-{hit.relatedScript.endLine}
                            </span>
                          </div>
                          <pre className="text-xs font-mono text-slate-700 overflow-x-auto max-h-40">
                            {hit.relatedScript.code}
                          </pre>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Add Doc Form */}
          {showAddDoc && (
            <form
              onSubmit={handleAddDoc}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">手动补充模组索引文件</h3>
                <button
                  type="button"
                  aria-label="关闭新增文档表单"
                  onClick={() => setShowAddDoc(false)}
                  className="text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {docError && <p className="text-xs text-red-700">{docError}</p>}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div>
                  <label htmlFor="doc-mod" className="block text-xs font-medium text-slate-700 mb-1">
                    归属模组
                  </label>
                  <select
                    id="doc-mod"
                    value={newModId}
                    onChange={(e) => setNewModId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-blue-600"
                  >
                    {mods.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.game.toUpperCase()})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="doc-path" className="block text-xs font-medium text-slate-700 mb-1">
                    相对路径
                  </label>
                  <input
                    id="doc-path"
                    type="text"
                    value={newPath}
                    onChange={(e) => setNewPath(e.target.value)}
                    placeholder="如 FAQ.md 或 script/ym_extra.lua"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="doc-title" className="block text-xs font-medium text-slate-700 mb-1">
                    文档标题
                  </label>
                  <input
                    id="doc-title"
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="doc-kind" className="block text-xs font-medium text-slate-700 mb-1">
                    类型
                  </label>
                  <select
                    id="doc-kind"
                    value={newKind}
                    onChange={(e) => setNewKind(e.target.value as ModDocKind)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-blue-600"
                  >
                    <option value="faq">FAQ 文档 (.md)</option>
                    <option value="localization">Paradox 本地化 (.yml)</option>
                    <option value="script">Paradox 脚本 / Focus (.txt)</option>
                    <option value="gfx">HOI4 图标 (.gfx)</option>
                    <option value="lua">TW3K Lua 脚本 (.lua)</option>
                    <option value="tsv">TW3K TSV 数据/本地化 (.tsv)</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="doc-content" className="block text-xs font-medium text-slate-700 mb-1">
                  文件内容
                </label>
                <textarea
                  id="doc-content"
                  rows={5}
                  value={newContent}
                  onChange={(e) => setNewContent(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-blue-600"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingDoc}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
                >
                  保存并加入索引
                </button>
              </div>
            </form>
          )}

          {/* Indexed Documents Browser */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden max-h-[540px] overflow-y-auto">
              {visibleDocs.map((doc) => {
                const active = selectedDoc?.id === doc.id;
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => setSelectedDocId(doc.id)}
                    className={`w-full text-left px-4 py-3 transition-colors ${
                      active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-sm font-medium text-slate-900 truncate">{doc.title}</div>
                    <div className="text-xs text-slate-500 mt-0.5 font-mono truncate">
                      [{doc.modId}] {doc.path}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {doc.game.toUpperCase()} · {KIND_LABELS[doc.kind]}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              {selectedDoc ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">{selectedDoc.title}</h3>
                      <p className="text-xs font-mono text-slate-500 mt-0.5">
                        {selectedDoc.modId} / {selectedDoc.path}
                      </p>
                    </div>
                    <span className="text-xs text-slate-500 font-mono tabular-nums">
                      {selectedDoc.game.toUpperCase()} · {selectedDoc.lineCount} 行
                    </span>
                  </div>
                  <pre className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs font-mono text-slate-800 leading-relaxed overflow-x-auto max-h-[460px] whitespace-pre-wrap">
                    {selectedContent ?? (docTextError ? `读取失败：${docTextError}` : '加载中…')}
                  </pre>
                </>
              ) : (
                <p className="text-sm text-slate-500 py-10 text-center">暂无索引文件</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
