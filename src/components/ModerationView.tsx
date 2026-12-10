import React, { useEffect, useState } from 'react';
import { Save, ShieldAlert } from 'lucide-react';
import { GroupBinding } from '../bot/types';
import {
  AuditEntry,
  GroupModerationConfig,
  ModerationMode,
  RULE_LABELS,
  RuleId,
  defaultModerationConfig,
  formatDuration,
} from '../bot/moderation';

interface ModerationPayload {
  configs: GroupModerationConfig[];
  audit: AuditEntry[];
  strikeCount: number;
}

const MODE_LABEL: Record<ModerationMode, string> = {
  off: '关闭',
  observe: '观察模式（只记录、通知管理员）',
  enforce: '执行模式（撤回 / 禁言 / 移出）',
};

const ACTION_LABEL: Record<AuditEntry['action'], string> = {
  recall: '撤回',
  mute: '禁言',
  unmute: '解禁',
  kick: '移出',
  warn: '警告',
  report: '举报',
  appeal: '申诉',
  whole_ban: '全员禁言',
  observe: '观察记录',
};

const NUMBER_FIELDS: { key: keyof GroupModerationConfig; label: string }[] = [
  { key: 'floodMaxMessages', label: '刷屏：窗口内条数' },
  { key: 'floodWindowSec', label: '刷屏：窗口秒数' },
  { key: 'duplicateMax', label: '重复：同内容次数' },
  { key: 'duplicateWindowSec', label: '重复：窗口秒数' },
  { key: 'newMemberHours', label: '新成员限制（小时）' },
  { key: 'spamKickMemberDays', label: '广告新号自动移出（入群天数，0=关）' },
];

const toLines = (list: string[]) => list.join('\n');
const fromLines = (text: string) =>
  text
    .split(/[\n,，]/)
    .map((s) => s.trim())
    .filter(Boolean);

function ruleText(rule: string): string {
  return rule in RULE_LABELS ? RULE_LABELS[rule as RuleId].label : rule;
}

export const ModerationView: React.FC<{ groups: GroupBinding[] }> = ({ groups }) => {
  const [data, setData] = useState<ModerationPayload | null>(null);
  const [drafts, setDrafts] = useState<Record<string, GroupModerationConfig>>({});
  const [listDrafts, setListDrafts] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    const res = await fetch('/api/moderation');
    if (res.ok) setData((await res.json()) as ModerationPayload);
  };

  useEffect(() => {
    void load();
  }, []);

  const current = (groupId: string): GroupModerationConfig =>
    drafts[groupId] ||
    data?.configs.find((c) => c.groupId === groupId) || { ...defaultModerationConfig(groupId), mode: 'off' };

  const patch = (groupId: string, p: Partial<GroupModerationConfig>) =>
    setDrafts((prev) => ({ ...prev, [groupId]: { ...current(groupId), ...p } }));

  const listValue = (groupId: string, key: 'linkWhitelist' | 'customWords' | 'moderatorQqs') =>
    listDrafts[groupId]?.[key] ?? toLines(current(groupId)[key]);

  const setList = (groupId: string, key: 'linkWhitelist' | 'customWords' | 'moderatorQqs', text: string) =>
    setListDrafts((prev) => ({ ...prev, [groupId]: { ...prev[groupId], [key]: text } }));

  const save = async (groupId: string) => {
    const base = current(groupId);
    const lists = listDrafts[groupId] || {};
    const body: GroupModerationConfig = {
      ...base,
      linkWhitelist: lists.linkWhitelist !== undefined ? fromLines(lists.linkWhitelist) : base.linkWhitelist,
      customWords: lists.customWords !== undefined ? fromLines(lists.customWords) : base.customWords,
      moderatorQqs: lists.moderatorQqs !== undefined ? fromLines(lists.moderatorQqs) : base.moderatorQqs,
    };
    setBusy(groupId);
    setMessage(null);
    try {
      const res = await fetch(`/api/moderation/${encodeURIComponent(groupId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) {
        setMessage(json.error || '保存失败');
        return;
      }
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[groupId];
        return next;
      });
      setListDrafts((prev) => {
        const next = { ...prev };
        delete next[groupId];
        return next;
      });
      setData((prev) => (prev ? { ...prev, configs: json.configs } : prev));
      setMessage(`已保存群 ${groupId} 的群管设置`);
    } finally {
      setBusy(null);
    }
  };

  const input = 'w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-500';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-slate-900">群管（config/moderation.json）</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          自动处理只管客观规则：刷屏、外链、引流、黄赌诈广告、新成员发链接。话题类（群规③④）只按你自己的词表撤回并通知管理员，不自动禁言。群主、管理员不受自动规则约束。审计记录保留 90 天。
        </p>
      </div>

      {message && <div className="text-xs px-3 py-2 rounded-md bg-blue-50 text-blue-800 border border-blue-200">{message}</div>}

      {groups.map((g) => {
        const cfg = current(g.groupId);
        return (
          <div key={g.groupId} className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-slate-500" />
                <span className="text-sm font-medium text-slate-900">{g.name}</span>
                <span className="text-xs text-slate-500">{g.groupId}</span>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={cfg.mode}
                  onChange={(e) => patch(g.groupId, { mode: e.target.value as ModerationMode })}
                  className="px-2 py-1.5 text-xs border border-slate-300 rounded-md"
                >
                  {(Object.keys(MODE_LABEL) as ModerationMode[]).map((m) => (
                    <option key={m} value={m}>
                      {MODE_LABEL[m]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy === g.groupId}
                  onClick={() => void save(g.groupId)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
                >
                  <Save className="w-3.5 h-3.5" />
                  保存
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="text-xs text-slate-600 space-y-1">
                <span>管理群群号（通知发到这里；留空则在本群 @管理员）</span>
                <input
                  className={input}
                  value={cfg.adminGroupId}
                  onChange={(e) => patch(g.groupId, { adminGroupId: e.target.value.trim() })}
                />
              </label>
              {NUMBER_FIELDS.map((f) => (
                <label key={f.key} className="text-xs text-slate-600 space-y-1">
                  <span>{f.label}</span>
                  <input
                    type="number"
                    className={input}
                    value={Number(cfg[f.key])}
                    onChange={(e) => patch(g.groupId, { [f.key]: Number(e.target.value) } as Partial<GroupModerationConfig>)}
                  />
                </label>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="text-xs text-slate-600 space-y-1">
                <span>外链白名单（每行一个域名，含子域名）</span>
                <textarea
                  rows={6}
                  className={input}
                  value={listValue(g.groupId, 'linkWhitelist')}
                  onChange={(e) => setList(g.groupId, 'linkWhitelist', e.target.value)}
                />
              </label>
              <label className="text-xs text-slate-600 space-y-1">
                <span>自定义话题词（群规③④，命中只撤回并通知，不自动禁言）</span>
                <textarea
                  rows={6}
                  className={input}
                  value={listValue(g.groupId, 'customWords')}
                  onChange={(e) => setList(g.groupId, 'customWords', e.target.value)}
                />
              </label>
              <label className="text-xs text-slate-600 space-y-1">
                <span>额外可用管理指令的 QQ（群主、管理员自动拥有）</span>
                <textarea
                  rows={6}
                  className={input}
                  value={listValue(g.groupId, 'moderatorQqs')}
                  onChange={(e) => setList(g.groupId, 'moderatorQqs', e.target.value)}
                />
              </label>
            </div>
          </div>
        );
      })}

      <div className="bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-medium text-slate-900">审计记录（最近 300 条，保留 90 天）</h3>
          <button type="button" onClick={() => void load()} className="text-xs text-blue-700 hover:underline">
            刷新
          </button>
        </div>
        {!data || data.audit.length === 0 ? (
          <p className="text-xs text-slate-500">暂无记录。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-slate-500 text-left">
                <tr>
                  <th className="py-1 pr-3">时间</th>
                  <th className="py-1 pr-3">群</th>
                  <th className="py-1 pr-3">对象</th>
                  <th className="py-1 pr-3">动作</th>
                  <th className="py-1 pr-3">规则 / 原因</th>
                  <th className="py-1 pr-3">执行人</th>
                  <th className="py-1 pr-3">摘要</th>
                  <th className="py-1">结果</th>
                </tr>
              </thead>
              <tbody className="text-slate-700">
                {data.audit.map((a) => (
                  <tr key={a.id} className="border-t border-slate-100 align-top">
                    <td className="py-1 pr-3 whitespace-nowrap">{new Date(a.at).toLocaleString('zh-CN', { hour12: false })}</td>
                    <td className="py-1 pr-3">{a.groupId}</td>
                    <td className="py-1 pr-3">{a.userQq || '—'}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">
                      {ACTION_LABEL[a.action]}
                      {a.durationSec ? ` ${formatDuration(a.durationSec)}` : ''}
                    </td>
                    <td className="py-1 pr-3">{ruleText(a.rule)}</td>
                    <td className="py-1 pr-3">{a.by === 'bot' ? '机器人' : a.by}</td>
                    <td className="py-1 pr-3 max-w-xs break-all">{a.excerpt || '—'}</td>
                    <td className={`py-1 ${a.ok ? 'text-green-700' : 'text-red-700'}`}>{a.ok ? '成功' : a.error || '失败'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
