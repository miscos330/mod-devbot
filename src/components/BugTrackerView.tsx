import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Check,
  Download,
  Plus,
  Search,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { BugSeverity, BugStatus, BugTicket, ModEntry } from '../bot/types';
import {
  bugCompositeKey,
  formatBugMarkdown,
  generateDevHandoffPrompt,
} from '../bot/bugTracker';

interface BugTrackerViewProps {
  bugs: BugTicket[];
  mods: ModEntry[];
  handoffPrompt: string;
  initialSelectedBugKey?: string | null;
  onBugsUpdated: (bugs: BugTicket[], handoffPrompt: string) => void;
}

const STATUS_LABELS: Record<BugStatus, { label: string; tone: string }> = {
  open: { label: '待修复', tone: 'text-red-700' },
  known: { label: '已知问题', tone: 'text-amber-700' },
  fixed: { label: '已修复', tone: 'text-emerald-700' },
};

const SEVERITY_LABELS: Record<BugSeverity, { label: string; tone: string }> = {
  critical: { label: '严重崩溃', tone: 'text-red-700 font-semibold' },
  high: { label: '高优报错', tone: 'text-amber-700 font-medium' },
  normal: { label: '一般异常', tone: 'text-slate-600' },
};

export const BugTrackerView: React.FC<BugTrackerViewProps> = ({
  bugs,
  mods,
  initialSelectedBugKey,
  onBugsUpdated,
}) => {
  const [modFilter, setModFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | BugStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(
    initialSelectedBugKey || (bugs[0] ? bugCompositeKey(bugs[0]) : null)
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showHandoffModal, setShowHandoffModal] = useState(false);
  const [workaroundDraft, setWorkaroundDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Manual create form state
  const [newModId, setNewModId] = useState(mods[0]?.id || 'oebyz-phoenix');
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newSeverity, setNewSeverity] = useState<BugSeverity>('high');
  const [newCountryYear, setNewCountryYear] = useState('未注明');
  const [newRawLog, setNewRawLog] = useState('');

  useEffect(() => {
    if (initialSelectedBugKey) {
      setSelectedKey(initialSelectedBugKey);
    }
  }, [initialSelectedBugKey]);

  const filteredBugs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...bugs]
      .filter((b) => (modFilter === 'all' ? true : b.modId === modFilter))
      .filter((b) => (statusFilter === 'all' ? true : b.status === statusFilter))
      .filter((b) =>
        q
          ? `${b.modId} ${b.id} ${b.title} ${b.description} ${b.suspectedFiles.join(' ')}`
              .toLowerCase()
              .includes(q)
          : true
      )
      .sort((a, b) => b.reportsCount - a.reportsCount);
  }, [bugs, modFilter, statusFilter, searchQuery]);

  const selectedBug =
    bugs.find((b) => bugCompositeKey(b) === selectedKey) || filteredBugs[0] || null;

  const selectedMarkdown = selectedBug ? formatBugMarkdown(selectedBug) : '';
  const scopedHandoffPrompt = generateDevHandoffPrompt(
    bugs,
    mods,
    modFilter === 'all' ? undefined : modFilter
  );

  const copyText = async (key: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Ignore clipboard error
    }
  };

  const downloadMarkdown = (ticket: BugTicket) => {
    const blob = new Blob([formatBugMarkdown(ticket)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ticket.modId}-${ticket.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const updateBug = async (bug: BugTicket, patch: Partial<BugTicket>) => {
    setSaving(true);
    try {
      const res = await fetch(
        `/api/bugs/${encodeURIComponent(bug.modId)}/${encodeURIComponent(bug.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        }
      );
      const data = await res.json();
      if (res.ok) {
        onBugsUpdated(data.bugs, data.handoffPrompt);
      }
    } finally {
      setSaving(false);
    }
  };

  const deleteBug = async (bug: BugTicket) => {
    setSaving(true);
    try {
      const res = await fetch(
        `/api/bugs/${encodeURIComponent(bug.modId)}/${encodeURIComponent(bug.id)}`,
        { method: 'DELETE' }
      );
      const data = await res.json();
      if (res.ok) {
        onBugsUpdated(data.bugs, data.handoffPrompt);
        setSelectedKey(data.bugs[0] ? bugCompositeKey(data.bugs[0]) : null);
      }
    } finally {
      setSaving(false);
    }
  };

  const createBug = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newDesc.trim()) {
      setFormError('请填写工单标题与现象描述。');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const res = await fetch('/api/bugs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modId: newModId,
          title: newTitle,
          description: newDesc,
          severity: newSeverity,
          countryOrYear: newCountryYear,
          rawLog: newRawLog,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.error || '创建失败');
        return;
      }
      onBugsUpdated(data.bugs, data.handoffPrompt);
      setSelectedKey(bugCompositeKey(data.bug));
      setShowCreateForm(false);
      setNewTitle('');
      setNewDesc('');
      setNewRawLog('');
    } finally {
      setSaving(false);
    }
  };

  const counts = {
    all: bugs.length,
    open: bugs.filter((b) => b.status === 'open').length,
    known: bugs.filter((b) => b.status === 'known').length,
    fixed: bugs.filter((b) => b.status === 'fixed').length,
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="按模组筛选工单"
            value={modFilter}
            onChange={(e) => setModFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600"
          >
            <option value="all">全部模组 ({bugs.length})</option>
            {mods.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.game.toUpperCase()})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                ['all', `全部 ${counts.all}`],
                ['open', `待修复 ${counts.open}`],
                ['known', `已知 ${counts.known}`],
                ['fixed', `已修复 ${counts.fixed}`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  statusFilter === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="检索 BUG 工单"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="按模组、编号或脚本路径检索..."
              className="pl-9 pr-3 py-1.5 w-56 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>手动录入工单</span>
          </button>
          <button
            type="button"
            onClick={() => setShowHandoffModal((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>生成 Antigravity / Claude 修复指令</span>
          </button>
        </div>
      </div>

      {/* Handoff Drawer */}
      {showHandoffModal && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Antigravity / Claude Code 批量修 Bug 交接指令
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                工单按模组独立落盘于 <span className="font-mono">data/bugs/&lt;modId&gt;/open/BUG-xxx.md</span>。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void copyText('handoff', scopedHandoffPrompt)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0"
              >
                {copiedId === 'handoff' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === 'handoff' ? '已复制指令' : '复制修复指令'}</span>
              </button>
              <button
                type="button"
                aria-label="收起修复指令面板"
                onClick={() => setShowHandoffModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <pre className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs font-mono text-slate-800 whitespace-pre-wrap leading-relaxed overflow-x-auto">
            {scopedHandoffPrompt}
          </pre>
        </section>
      )}

      {/* Create Form */}
      {showCreateForm && (
        <form
          onSubmit={createBug}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">手动录入模组 BUG 工单</h3>
            <button
              type="button"
              aria-label="取消新建工单"
              onClick={() => setShowCreateForm(false)}
              className="text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {formError && <p className="text-xs text-red-700">{formError}</p>}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label htmlFor="bug-mod" className="block text-xs font-medium text-slate-700 mb-1">
                所属模组
              </label>
              <select
                id="bug-mod"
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
            <div className="md:col-span-2">
              <label htmlFor="bug-title" className="block text-xs font-medium text-slate-700 mb-1">
                工单标题
              </label>
              <input
                id="bug-title"
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="简明描述现象..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="bug-severity" className="block text-xs font-medium text-slate-700 mb-1">
                严重程度
              </label>
              <select
                id="bug-severity"
                value={newSeverity}
                onChange={(e) => setNewSeverity(e.target.value as BugSeverity)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-blue-600"
              >
                <option value="critical">严重崩溃 (CTD / 卡回合)</option>
                <option value="high">高优脚本 / Lua / GFX 错误</option>
                <option value="normal">一般异常 / 本地化</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="bug-desc" className="block text-xs font-medium text-slate-700 mb-1">
                现象与复现步骤
              </label>
              <textarea
                id="bug-desc"
                rows={3}
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="bug-log" className="block text-xs font-medium text-slate-700 mb-1">
                附带日志（按所选模组游戏引擎自动清洗）
              </label>
              <textarea
                id="bug-log"
                rows={3}
                value={newRawLog}
                onChange={(e) => setNewRawLog(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <label htmlFor="bug-country" className="text-xs text-slate-600">
                国家/派系与年份/回合：
              </label>
              <input
                id="bug-country"
                type="text"
                value={newCountryYear}
                onChange={(e) => setNewCountryYear(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs focus:outline-none focus:border-blue-600"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
            >
              写入 data/bugs/{newModId}/open/
            </button>
          </div>
        </form>
      )}

      {/* Main Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredBugs.length === 0 ? (
            <div className="py-16 px-6 text-center">
              <p className="text-sm font-medium text-slate-700">没有匹配的 BUG 工单</p>
              <p className="text-xs text-slate-500 mt-1">
                尝试切换模组筛选或在 QQ 群联调沙盒提交一条 #bug。
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                    <th className="py-3 px-4 whitespace-nowrap">模组 / 编号</th>
                    <th className="py-3 px-4">问题摘要与线索</th>
                    <th className="py-3 px-4 whitespace-nowrap">状态</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">热度</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredBugs.map((bug) => {
                    const key = bugCompositeKey(bug);
                    const active = selectedBug && bugCompositeKey(selectedBug) === key;
                    return (
                      <tr
                        key={key}
                        className={`transition-colors ${
                          active ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-3 px-4 align-top font-mono text-xs text-slate-700 whitespace-nowrap tabular-nums">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedKey(key);
                              setWorkaroundDraft(bug.workaround || '');
                            }}
                            className="text-left block"
                          >
                            <span className="font-semibold text-blue-700 hover:underline">
                              {bug.id}
                            </span>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {bug.modId} · {bug.game.toUpperCase()}
                            </div>
                          </button>
                        </td>
                        <td className="py-3 px-4 align-top">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedKey(key);
                              setWorkaroundDraft(bug.workaround || '');
                            }}
                            className="text-left block w-full"
                          >
                            <div className="font-medium text-slate-900 leading-snug">
                              {bug.title}
                            </div>
                            <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className={SEVERITY_LABELS[bug.severity].tone}>
                                {SEVERITY_LABELS[bug.severity].label}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{bug.countryOrYear}</span>
                            </div>
                          </button>
                        </td>
                        <td className="py-3 px-4 align-top whitespace-nowrap text-xs font-medium">
                          <span className={STATUS_LABELS[bug.status].tone}>
                            {STATUS_LABELS[bug.status].label}
                          </span>
                        </td>
                        <td className="py-3 px-4 align-top text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                          {bug.reportsCount} 人
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Detail Preview */}
        <aside className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          {!selectedBug ? (
            <div className="py-12 text-center text-sm text-slate-500">
              从左侧选择一条工单以查看 Markdown 落盘内容。
            </div>
          ) : (
            <>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-mono text-slate-500">
                    data/bugs/{selectedBug.modId}/{selectedBug.status}/{selectedBug.id}.md
                  </div>
                  <h3 className="text-base font-semibold text-slate-900 mt-0.5">
                    [{selectedBug.modId}] {selectedBug.id} · {selectedBug.title}
                  </h3>
                </div>
                <button
                  type="button"
                  aria-label={`删除工单 ${selectedBug.modId} ${selectedBug.id}`}
                  onClick={() => void deleteBug(selectedBug)}
                  disabled={saving}
                  className="p-1.5 text-slate-400 hover:text-red-700 rounded-md"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <span className="text-xs text-slate-500">流转状态：</span>
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  {(['open', 'known', 'fixed'] as BugStatus[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      disabled={saving}
                      onClick={() => void updateBug(selectedBug, { status: st })}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        selectedBug.status === st
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {STATUS_LABELS[st].label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="ticket-workaround"
                  className="block text-xs font-medium text-slate-700"
                >
                  群内自动回复规避说明
                </label>
                <div className="flex gap-2">
                  <input
                    id="ticket-workaround"
                    type="text"
                    value={workaroundDraft || selectedBug.workaround || ''}
                    onChange={(e) => setWorkaroundDraft(e.target.value)}
                    placeholder="重复反馈此 BUG 时机器人会自动附上此说明"
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:outline-none focus:border-blue-600"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void updateBug(selectedBug, { workaround: workaroundDraft })
                    }
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap shrink-0"
                  >
                    更新说明
                  </button>
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">
                    落盘 Markdown 工单预览
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(bugCompositeKey(selectedBug), selectedMarkdown)
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
                    >
                      {copiedId === bugCompositeKey(selectedBug) ? (
                        <Check className="w-3.5 h-3.5 text-emerald-700" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedId === bugCompositeKey(selectedBug) ? '已复制' : '复制'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadMarkdown(selectedBug)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>下载 .md</span>
                    </button>
                  </div>
                </div>
                <pre className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-[11px] font-mono text-slate-800 whitespace-pre-wrap leading-relaxed max-h-[340px] overflow-y-auto">
                  {selectedMarkdown}
                </pre>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
};
