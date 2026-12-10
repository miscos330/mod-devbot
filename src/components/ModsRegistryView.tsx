import React, { useState } from 'react';
import {
  GitBranch,
  FolderOpen,
  RefreshCw,
  Plus,
  Trash2,
  Save,
  X,
  Database,
} from 'lucide-react';
import {
  GameType,
  ModEntry,
  ModGitSyncStatus,
  ModIndexStats,
} from '../bot/types';

interface ModsRegistryViewProps {
  mods: ModEntry[];
  modStats: Record<string, ModIndexStats>;
  gitStatuses: Record<string, ModGitSyncStatus>;
  onRegistryUpdated: (payload: {
    mods?: ModEntry[];
    groups?: any[];
    modStats?: Record<string, ModIndexStats>;
    gitStatuses?: Record<string, ModGitSyncStatus>;
    docs?: any[];
  }) => void;
}

const GAME_NAMES: Record<GameType, string> = {
  eu5: 'EU5 欧陆风云5',
  hoi4: 'HOI4 钢铁雄心4',
  tw3k: 'TW3K 全战三国',
};

function syncStatusLabel(st?: ModGitSyncStatus): { text: string; tone: string } {
  if (!st) return { text: '未初始化', tone: 'text-slate-500' };
  switch (st.status) {
    case 'ok':
      return { text: '同步成功', tone: 'text-emerald-700 font-medium' };
    case 'syncing':
      return { text: '同步中...', tone: 'text-blue-700 font-medium' };
    case 'error':
      return { text: '同步失败（已隔离，不影响运行）', tone: 'text-red-700 font-medium' };
    case 'not_git':
      return { text: '本地只读目录', tone: 'text-slate-600' };
    default:
      return { text: '待同步', tone: 'text-amber-700' };
  }
}

export const ModsRegistryView: React.FC<ModsRegistryViewProps> = ({
  mods,
  modStats,
  gitStatuses,
  onRegistryUpdated,
}) => {
  const [busyModId, setBusyModId] = useState<string | null>(null);
  const [editingModId, setEditingModId] = useState<string | null>(null);
  const [editLocalPath, setEditLocalPath] = useState('');
  const [editRepo, setEditRepo] = useState('');
  const [editBranch, setEditBranch] = useState('');
  const [editNamespace, setEditNamespace] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Add new mod form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newGame, setNewGame] = useState<GameType>('eu5');
  const [newSourceType, setNewSourceType] = useState<'git' | 'local'>('git');
  const [newRepo, setNewRepo] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [newLocalPath, setNewLocalPath] = useState('');
  const [newNamespace, setNewNamespace] = useState('');

  const startEdit = (mod: ModEntry) => {
    setEditingModId(mod.id);
    setEditNamespace(mod.namespacePrefix);
    if (mod.source.type === 'local') {
      setEditLocalPath(mod.source.path);
      setEditRepo('');
      setEditBranch('');
    } else {
      setEditRepo(mod.source.repo);
      setEditBranch(mod.source.branch || '');
      setEditLocalPath('');
    }
    setErrorMsg(null);
  };

  const handleSaveEdit = async (mod: ModEntry) => {
    setBusyModId(mod.id);
    setErrorMsg(null);
    try {
      const source =
        mod.source.type === 'local'
          ? { type: 'local' as const, path: editLocalPath.trim() }
          : {
              type: 'git' as const,
              repo: editRepo.trim(),
              ...(editBranch.trim() ? { branch: editBranch.trim() } : {}),
            };

      const res = await fetch(`/api/mods/${encodeURIComponent(mod.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          namespacePrefix: editNamespace.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || '更新失败');
        return;
      }
      onRegistryUpdated(data);
      setEditingModId(null);
    } finally {
      setBusyModId(null);
    }
  };

  const handleSyncGit = async (modId: string) => {
    setBusyModId(modId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/mods/${encodeURIComponent(modId)}/sync`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || '同步触发失败');
        return;
      }
      onRegistryUpdated(data);
    } finally {
      setBusyModId(null);
    }
  };

  const handleReindex = async (modId: string) => {
    setBusyModId(modId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/mods/${encodeURIComponent(modId)}/reindex`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || '重建索引失败');
        return;
      }
      onRegistryUpdated(data);
    } finally {
      setBusyModId(null);
    }
  };

  const handleDeleteMod = async (modId: string) => {
    setBusyModId(modId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/mods/${encodeURIComponent(modId)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (res.ok) {
        onRegistryUpdated(data);
      }
    } finally {
      setBusyModId(null);
    }
  };

  const handleCreateMod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newId.trim() || !newName.trim()) {
      setErrorMsg('请填写模组 ID 与显示名称。');
      return;
    }
    setBusyModId('__create__');
    setErrorMsg(null);
    try {
      const defaultIncludes =
        newGame === 'tw3k'
          ? ['FAQ.md', 'script/**/*.lua', 'db/**/*.tsv', 'text/**/*.loc.tsv', 'text/**/*.tsv']
          : newGame === 'hoi4'
          ? [
              'FAQ.md',
              'localisation/**/*_l_simp_chinese.yml',
              'localisation/**/*_l_english.yml',
              'common/**/*.txt',
              'events/**/*.txt',
              'interface/**/*.gfx',
            ]
          : [
              'FAQ.md',
              'localization/**/*_l_simp_chinese.yml',
              'localization/**/*_l_english.yml',
              'events/**/*.txt',
              'common/**/*.txt',
              'decisions/**/*.txt',
            ];

      const defaultExcludes =
        newGame === 'tw3k' ? ['**/.git/**', '**/*.pack'] : ['**/.git/**', '**/*.dds'];

      const res = await fetch('/api/mods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: newId.trim(),
          name: newName.trim(),
          game: newGame,
          source:
            newSourceType === 'git'
              ? {
                  type: 'git',
                  repo: newRepo.trim(),
                  ...(newBranch.trim() ? { branch: newBranch.trim() } : {}),
                }
              : { type: 'local', path: newLocalPath.trim() },
          include: defaultIncludes,
          exclude: defaultExcludes,
          namespacePrefix: newNamespace.trim(),
          faqPath: 'FAQ.md',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || '创建失败');
        return;
      }
      onRegistryUpdated(data);
      setShowAddForm(false);
      setNewId('');
      setNewName('');
      setNewRepo('');
      setNewBranch('');
      setNewLocalPath('');
      setNewNamespace('');
    } finally {
      setBusyModId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            多游戏模组注册表（config/mods.json）
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Git 源浅克隆至只读副本 data/repos/&lt;id&gt;，定时 git pull --ff-only；Local 源只读访问；单文件上限 2MB，TW3K 二进制 .pack 自动跳过。
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAddForm((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新增模组条目</span>
        </button>
      </div>

      {errorMsg && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {errorMsg}
        </div>
      )}

      {showAddForm && (
        <form
          onSubmit={handleCreateMod}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">注册新模组</h3>
            <button
              type="button"
              aria-label="关闭新增模组表单"
              onClick={() => setShowAddForm(false)}
              className="text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label htmlFor="mod-new-id" className="block text-xs font-medium text-slate-700 mb-1">
                模组 ID（唯一目录名）
              </label>
              <input
                id="mod-new-id"
                type="text"
                value={newId}
                onChange={(e) => setNewId(e.target.value)}
                placeholder="例如：eu5-ming-pack"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="mod-new-name" className="block text-xs font-medium text-slate-700 mb-1">
                显示名称
              </label>
              <input
                id="mod-new-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="例如：天命维新"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="mod-new-game" className="block text-xs font-medium text-slate-700 mb-1">
                所属游戏引擎
              </label>
              <select
                id="mod-new-game"
                value={newGame}
                onChange={(e) => setNewGame(e.target.value as GameType)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-blue-600"
              >
                <option value="eu5">EU5 (Paradox)</option>
                <option value="hoi4">HOI4 (Paradox + Focus/GFX)</option>
                <option value="tw3k">TW3K (Total War Lua/TSV)</option>
              </select>
            </div>
            <div>
              <label htmlFor="mod-new-ns" className="block text-xs font-medium text-slate-700 mb-1">
                命名空间前缀
              </label>
              <input
                id="mod-new-ns"
                type="text"
                value={newNamespace}
                onChange={(e) => setNewNamespace(e.target.value)}
                placeholder="例如：byz_ / dh_ / ym_"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="mod-new-src" className="block text-xs font-medium text-slate-700 mb-1">
                数据源类型
              </label>
              <select
                id="mod-new-src"
                value={newSourceType}
                onChange={(e) => setNewSourceType(e.target.value as 'git' | 'local')}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-blue-600"
              >
                <option value="git">Git 仓库（浅克隆到 data/repos/）</option>
                <option value="local">本地只读目录</option>
              </select>
            </div>
            {newSourceType === 'git' ? (
              <>
                <div>
                  <label htmlFor="mod-new-repo" className="block text-xs font-medium text-slate-700 mb-1">
                    Git 仓库（owner/name）
                  </label>
                  <input
                    id="mod-new-repo"
                    type="text"
                    value={newRepo}
                    onChange={(e) => setNewRepo(e.target.value)}
                    placeholder="miscos330/Your-Mod"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="mod-new-branch" className="block text-xs font-medium text-slate-700 mb-1">
                    分支（可选，留空用默认分支）
                  </label>
                  <input
                    id="mod-new-branch"
                    type="text"
                    value={newBranch}
                    onChange={(e) => setNewBranch(e.target.value)}
                    placeholder="main"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
                  />
                </div>
              </>
            ) : (
              <div className="md:col-span-2">
                <label htmlFor="mod-new-path" className="block text-xs font-medium text-slate-700 mb-1">
                  本机只读目录路径（Windows 示例：D:\Mods\Qyvaria-ZH）
                </label>
                <input
                  id="mod-new-path"
                  type="text"
                  value={newLocalPath}
                  onChange={(e) => setNewLocalPath(e.target.value)}
                  placeholder="留空可稍后填写"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
                />
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busyModId === '__create__'}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
            >
              保存到 config/mods.json
            </button>
          </div>
        </form>
      )}

      {/* Registered Mods List */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {mods.map((mod) => {
          const stats = modStats[mod.id];
          const gitSt = gitStatuses[mod.id];
          const syncDisplay = syncStatusLabel(gitSt);
          const isEditing = editingModId === mod.id;
          const isBusy = busyModId === mod.id;

          return (
            <section
              key={mod.id}
              data-testid={`mod-card-${mod.id}`}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono text-slate-700">{mod.id}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-blue-700">{GAME_NAMES[mod.game]}</span>
                    {mod.namespacePrefix && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">前缀 {mod.namespacePrefix}</span>
                      </>
                    )}
                  </div>
                  <h3 className="text-base font-semibold text-slate-900 mt-1 truncate">
                    {mod.name}
                  </h3>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {mod.source.type === 'git' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSyncGit(mod.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                      <span>立即同步 Git</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleReindex(mod.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:border-slate-300 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Database className="w-3.5 h-3.5" />
                    <span>重建索引</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`删除模组 ${mod.name}`}
                    disabled={isBusy}
                    onClick={() => void handleDeleteMod(mod.id)}
                    className="p-1.5 text-slate-400 hover:text-red-700 rounded-md"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Source + Git Sync Row */}
              <div className="bg-slate-50 rounded-lg p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-slate-700 font-mono truncate">
                    {mod.source.type === 'git' ? (
                      <>
                        <GitBranch className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span className="truncate">
                          git: {mod.source.repo}
                          {mod.source.branch ? `#${mod.source.branch}` : ''}
                        </span>
                      </>
                    ) : (
                      <>
                        <FolderOpen className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span className="truncate">
                          local: {mod.source.path || '（待填本机只读目录路径）'}
                        </span>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => (isEditing ? setEditingModId(null) : startEdit(mod))}
                    className="text-blue-700 hover:underline whitespace-nowrap shrink-0"
                  >
                    {isEditing ? '取消编辑' : '配置源路径'}
                  </button>
                </div>

                {isEditing && (
                  <div className="pt-2 border-t border-slate-200 space-y-2.5">
                    {mod.source.type === 'local' ? (
                      <div>
                        <label
                          htmlFor={`edit-path-${mod.id}`}
                          className="block text-slate-600 mb-1"
                        >
                          本机只读目录路径（如 D:\Mods\Qyvaria-ZH）
                        </label>
                        <input
                          id={`edit-path-${mod.id}`}
                          type="text"
                          value={editLocalPath}
                          onChange={(e) => setEditLocalPath(e.target.value)}
                          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:outline-none focus:border-blue-600"
                        />
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label
                            htmlFor={`edit-repo-${mod.id}`}
                            className="block text-slate-600 mb-1"
                          >
                            仓库 (owner/name)
                          </label>
                          <input
                            id={`edit-repo-${mod.id}`}
                            type="text"
                            value={editRepo}
                            onChange={(e) => setEditRepo(e.target.value)}
                            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:outline-none focus:border-blue-600"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`edit-branch-${mod.id}`}
                            className="block text-slate-600 mb-1"
                          >
                            分支（可选）
                          </label>
                          <input
                            id={`edit-branch-${mod.id}`}
                            type="text"
                            value={editBranch}
                            onChange={(e) => setEditBranch(e.target.value)}
                            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:outline-none focus:border-blue-600"
                          />
                        </div>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        aria-label={`编辑 ${mod.name} 命名空间`}
                        value={editNamespace}
                        onChange={(e) => setEditNamespace(e.target.value)}
                        placeholder="命名空间前缀"
                        className="w-36 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-mono text-xs"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleSaveEdit(mod)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                      >
                        <Save className="w-3 h-3" />
                        <span>保存并重建索引</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Git Sync Result */}
                <div className="pt-1.5 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2">
                  <span className={syncDisplay.tone}>
                    最近同步：{syncDisplay.text}
                    {gitSt?.commitHash ? ` · ${gitSt.commitHash}` : ''}
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {gitSt?.lastSyncAt
                      ? gitSt.lastSyncAt.replace('T', ' ').slice(0, 19)
                      : '尚未执行'}
                  </span>
                </div>
                {gitSt?.message && (
                  <p className="text-slate-600 leading-relaxed break-all">{gitSt.message}</p>
                )}
              </div>

              {/* Index Statistics Grid */}
              {stats && (
                <div className="space-y-2.5 pt-1">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>
                      索引统计（{stats.sourceMode === 'disk' ? '真实磁盘只读索引' : '内置示例索引'}）
                    </span>
                    <span className="font-mono tabular-nums">
                      文件数 {stats.totalFiles} / {stats.maxFilesLimit}
                      {stats.limitReached ? '（已达上限）' : ''}
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-3 py-2.5 border-y border-slate-100 text-xs">
                    <div>
                      <div className="text-slate-500">本地化词条</div>
                      <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                        {stats.localizationEntries}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">
                        {mod.game === 'tw3k' ? 'Lua 块' : '脚本/国策块'}
                      </div>
                      <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                        {stats.scriptBlocks}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">
                        {mod.game === 'tw3k' ? 'DB TSV 行' : 'GFX 图标'}
                      </div>
                      <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
                        {mod.game === 'tw3k' ? stats.tsvRows : stats.gfxEntries}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">跳过 .pack</div>
                      <div className="text-base font-semibold font-mono tabular-nums text-slate-700 mt-0.5">
                        {stats.skippedPackCount}
                      </div>
                    </div>
                  </div>

                  {stats.skippedPackFiles.length > 0 && (
                    <div className="text-xs text-slate-600 bg-slate-50 rounded-lg p-2.5">
                      <div className="font-medium text-slate-800 mb-1">
                        已跳过的二进制 .pack 文件（{stats.skippedPackFiles.length} 个）：
                      </div>
                      <div className="font-mono text-[11px] text-slate-600 break-all">
                        {stats.skippedPackFiles.join(', ')}
                      </div>
                    </div>
                  )}

                  {stats.skippedOversizedFiles.length > 0 && (
                    <div className="text-xs text-amber-800 bg-amber-50 rounded-lg p-2.5">
                      超过 2MB 已跳过：{stats.skippedOversizedFiles.join(', ')}
                    </div>
                  )}

                  {stats.warning && (
                    <p className="text-xs text-slate-500 leading-relaxed">{stats.warning}</p>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
};
