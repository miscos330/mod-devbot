import React, { useState } from 'react';
import { Plus, Save, Shield, Trash2, Users, X } from 'lucide-react';
import { GroupBinding, GroupRole, ModEntry } from '../bot/types';

interface GroupBindingsViewProps {
  groups: GroupBinding[];
  mods: ModEntry[];
  onGroupsUpdated: (groups: GroupBinding[]) => void;
}

export const GroupBindingsView: React.FC<GroupBindingsViewProps> = ({
  groups,
  mods,
  onGroupsUpdated,
}) => {
  const [busyGroupId, setBusyGroupId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedGroupId, setSavedGroupId] = useState<string | null>(null);

  // Add new group form
  const [showCreate, setShowCreate] = useState(false);
  const [newGroupId, setNewGroupId] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<GroupRole>('public');
  const [newAiMax, setNewAiMax] = useState(6);
  const [newModIds, setNewModIds] = useState<string[]>(mods[0] ? [mods[0].id] : []);

  // Local editable map for existing groups
  const [drafts, setDrafts] = useState<Record<string, GroupBinding>>({});

  const getDraft = (g: GroupBinding): GroupBinding => drafts[g.groupId] || g;

  const updateDraft = (g: GroupBinding, patch: Partial<GroupBinding>) => {
    setDrafts((prev) => ({
      ...prev,
      [g.groupId]: { ...getDraft(g), ...patch },
    }));
  };

  const toggleModOnDraft = (g: GroupBinding, modId: string) => {
    const cur = getDraft(g);
    const exists = cur.modIds.includes(modId);
    const nextModIds = exists
      ? cur.modIds.filter((id) => id !== modId)
      : [...cur.modIds, modId];
    updateDraft(g, { modIds: nextModIds });
  };

  const saveGroup = async (g: GroupBinding) => {
    const payload = getDraft(g);
    setBusyGroupId(g.groupId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(g.groupId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || '保存失败');
        return;
      }
      onGroupsUpdated(data.groups);
      setSavedGroupId(g.groupId);
      setTimeout(() => setSavedGroupId(null), 1800);
    } finally {
      setBusyGroupId(null);
    }
  };

  const deleteGroup = async (groupId: string) => {
    setBusyGroupId(groupId);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (res.ok) {
        onGroupsUpdated(data.groups);
      }
    } finally {
      setBusyGroupId(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupId.trim()) {
      setErrorMsg('请输入 5~15 位 QQ 群号。');
      return;
    }
    setBusyGroupId('__create__');
    setErrorMsg(null);
    try {
      const res = await fetch('/api/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groupId: newGroupId.trim(),
          name: newName.trim() || `QQ群 ${newGroupId.trim()}`,
          role: newRole,
          modIds: newModIds,
          aiMaxPerMin: newAiMax,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || '创建群绑定失败');
        return;
      }
      onGroupsUpdated(data.groups);
      setShowCreate(false);
      setNewGroupId('');
      setNewName('');
    } finally {
      setBusyGroupId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            QQ 群与模组绑定（config/groups.json）
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            /查、/faq、#bug 均严格限定在当前群绑定的模组内检索；public 玩家群自动禁止输出超 20 行脚本与本机绝对路径。
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>新增 QQ 群绑定</span>
        </button>
      </div>

      {/* Role Policy Reference */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="space-y-1">
          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-blue-700" />
            <span>internal（内测 / 开发群）</span>
          </div>
          <p className="text-slate-600 leading-relaxed">
            允许展示较长脚本溯源片段与精确日志行号，适合作者与内测成员快速定位 EU5/HOI4 脚本或 TW3K Lua 异常。
          </p>
        </div>
        <div className="space-y-1">
          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-emerald-700" />
            <span>public（公开玩家群）</span>
          </div>
          <p className="text-slate-600 leading-relaxed">
            强制开启防泄密脱敏：单次回复绝不输出超过 20 行原始脚本，自动剥离 C:\、/home/、data/repos/ 等本机绝对路径。
          </p>
        </div>
      </div>

      {errorMsg && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5">
          {errorMsg}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">添加新的 QQ 群绑定</h3>
            <button
              type="button"
              aria-label="关闭新增群绑定表单"
              onClick={() => setShowCreate(false)}
              className="text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <label htmlFor="grp-new-id" className="block text-xs font-medium text-slate-700 mb-1">
                QQ 群号
              </label>
              <input
                id="grp-new-id"
                type="text"
                value={newGroupId}
                onChange={(e) => setNewGroupId(e.target.value)}
                placeholder="例如：912345678"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="grp-new-name" className="block text-xs font-medium text-slate-700 mb-1">
                群名称备注
              </label>
              <input
                id="grp-new-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="例如：元末玩家二群"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="grp-new-role" className="block text-xs font-medium text-slate-700 mb-1">
                群角色权限
              </label>
              <select
                id="grp-new-role"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as GroupRole)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-blue-600"
              >
                <option value="public">public（公开玩家群）</option>
                <option value="internal">internal（内测开发群）</option>
              </select>
            </div>
            <div>
              <label htmlFor="grp-new-ai" className="block text-xs font-medium text-slate-700 mb-1">
                每分钟 Gemini 调用上限
              </label>
              <input
                id="grp-new-ai"
                type="number"
                min={0}
                max={60}
                value={newAiMax}
                onChange={(e) => setNewAiMax(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-700">
              绑定模组（可多选）：
            </span>
            <div className="flex flex-wrap gap-3">
              {mods.map((m) => (
                <label
                  key={m.id}
                  className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={newModIds.includes(m.id)}
                    onChange={() =>
                      setNewModIds((prev) =>
                        prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id]
                      )
                    }
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <span>
                    {m.name} ({m.game.toUpperCase()})
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busyGroupId === '__create__'}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg disabled:opacity-50"
            >
              保存到 config/groups.json
            </button>
          </div>
        </form>
      )}

      {/* Group Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {groups.map((g) => {
          const cur = getDraft(g);
          const isBusy = busyGroupId === g.groupId;

          return (
            <section
              key={g.groupId}
              data-testid={`group-card-${g.groupId}`}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono tabular-nums text-slate-800 font-semibold">
                      群号 {g.groupId}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        cur.role === 'internal'
                          ? 'text-blue-700 font-medium'
                          : 'text-emerald-700 font-medium'
                      }
                    >
                      {cur.role === 'internal' ? '内测群 (internal)' : '公开玩家群 (public)'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      AI 限额 {cur.aiMaxPerMin} 次/分
                    </span>
                  </div>
                  <input
                    type="text"
                    aria-label={`群 ${g.groupId} 名称`}
                    value={cur.name}
                    onChange={(e) => updateDraft(g, { name: e.target.value })}
                    className="w-full text-base font-semibold text-slate-900 bg-transparent border-b border-transparent hover:border-slate-200 focus:border-blue-600 focus:outline-none py-0.5"
                  />
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void saveGroup(g)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savedGroupId === g.groupId ? '已保存' : '保存修改'}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`删除群绑定 ${g.groupId}`}
                    disabled={isBusy}
                    onClick={() => void deleteGroup(g.groupId)}
                    className="p-1.5 text-slate-400 hover:text-red-700 rounded-md"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    群角色（切换脱敏级别）
                  </label>
                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    {(['internal', 'public'] as GroupRole[]).map((role) => (
                      <button
                        key={role}
                        type="button"
                        onClick={() => updateDraft(g, { role })}
                        className={`flex-1 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          cur.role === role
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {role === 'internal' ? '内测群' : '公开玩家群'}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label
                    htmlFor={`ai-max-${g.groupId}`}
                    className="block text-xs font-medium text-slate-600 mb-1"
                  >
                    每分钟 Gemini 调用上限（0 = 纯本地）
                  </label>
                  <input
                    id={`ai-max-${g.groupId}`}
                    type="number"
                    min={0}
                    max={60}
                    value={cur.aiMaxPerMin}
                    onChange={(e) =>
                      updateDraft(g, { aiMaxPerMin: Number(e.target.value) })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono tabular-nums focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-100">
                <span className="block text-xs font-medium text-slate-600">
                  绑定检索模组（已选 {cur.modIds.length} 个）：
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {mods.map((m) => (
                    <label
                      key={m.id}
                      className="flex items-center gap-2 text-xs text-slate-700 bg-slate-50 rounded-md px-2.5 py-2 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={cur.modIds.includes(m.id)}
                        onChange={() => toggleModOnDraft(g, m.id)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <span className="truncate font-medium text-slate-800">{m.name}</span>
                      <span className="font-mono text-[11px] text-slate-500 ml-auto shrink-0">
                        {m.game.toUpperCase()}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};
