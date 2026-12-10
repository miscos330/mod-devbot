import React, { useEffect, useState } from 'react';
import {
  MessageSquare,
  Layers,
  Users,
  Bug,
  BookOpen,
  Server,
  Download,
  Menu,
  X,
  ShieldAlert,
} from 'lucide-react';
import {
  BotConfig,
  BugTicket,
  GroupBinding,
  ModDocSummary,
  ModEntry,
  ModGitSyncStatus,
  ModIndexStats,
  OneBotConnectionStatus,
  SimulatedMessage,
} from './bot/types';
import { DeploymentArtifact } from './bot/deployBundle';
import { SandboxView } from './components/SandboxView';
import { ModsRegistryView } from './components/ModsRegistryView';
import { GroupBindingsView } from './components/GroupBindingsView';
import { BugTrackerView } from './components/BugTrackerView';
import { KnowledgeIndexView } from './components/KnowledgeIndexView';
import { DeployConfigView } from './components/DeployConfigView';
import { ModerationView } from './components/ModerationView';

type ActiveTab = 'sandbox' | 'mods' | 'groups' | 'moderation' | 'bugs' | 'knowledge' | 'deploy';

interface AppStatePayload {
  config: BotConfig;
  mods: ModEntry[];
  groups: GroupBinding[];
  modStats: Record<string, ModIndexStats>;
  gitStatuses: Record<string, ModGitSyncStatus>;
  docs: ModDocSummary[];
  bugs: BugTicket[];
  messages: SimulatedMessage[];
  onebot: OneBotConnectionStatus;
  geminiConfigured: boolean;
  handoffPrompt: string;
  deploymentArtifacts: DeploymentArtifact[];
  listenAddress: string;
}

const NAV_ITEMS: {
  id: ActiveTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'sandbox', label: 'QQ 群联调沙盒', icon: MessageSquare },
  { id: 'mods', label: '模组注册表', icon: Layers },
  { id: 'groups', label: '群绑定', icon: Users },
  { id: 'moderation', label: '群管', icon: ShieldAlert },
  { id: 'bugs', label: 'BUG 工单库', icon: Bug },
  { id: 'knowledge', label: 'MOD 知识索引', icon: BookOpen },
  { id: 'deploy', label: '本地部署与隔离', icon: Server },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('sandbox');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [data, setData] = useState<AppStatePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [jumpBugKey, setJumpBugKey] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetch('/api/state');
        if (!res.ok) throw new Error('无法读取本地机器人工作台状态');
        const json = (await res.json()) as AppStatePayload;
        if (active) {
          setData(json);
        }
      } catch (err) {
        if (active) {
          setLoadError(err instanceof Error ? err.message : '加载失败');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const exportFullBundle = () => {
    if (!data) return;
    const combined = data.deploymentArtifacts
      .map(
        (art) =>
          `================================================================\nFILE: ${art.filename}\nDESC: ${art.description}\n================================================================\n${art.content}\n`
      )
      .join('\n');
    const blob = new Blob([combined], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'multigame-mod-bot-windows-bundle.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab)!;
  const openBugsCount = data ? data.bugs.filter((b) => b.status === 'open').length : 0;

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex">
      {/* Desktop Sidebar (248px) */}
      <aside className="hidden lg:flex lg:w-[248px] lg:flex-col bg-white border-r border-slate-200 shrink-0">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Mod Bot Studio
          </span>
        </div>

        <nav aria-label="主导航" className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const badgeCount =
              item.id === 'bugs'
                ? openBugsCount
                : item.id === 'mods'
                ? data?.mods.length ?? 0
                : item.id === 'groups'
                ? data?.groups.length ?? 0
                : 0;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {badgeCount > 0 && (
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {badgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {data && (
          <div className="p-4 border-t border-slate-200 space-y-1.5 text-xs text-slate-500">
            <div className="font-medium text-slate-800 truncate">
              EU5 · HOI4 · TW3K
            </div>
            <div className="font-mono tabular-nums">
              {data.mods.length} 模组 · {data.groups.length} 群 · {data.bugs.length} 工单
            </div>
            <div className="font-mono truncate">{data.onebot.protocol}</div>
          </div>
        )}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-50 w-64 bg-white h-full flex flex-col border-r border-slate-200">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="text-base font-bold text-slate-900">Mod Bot Studio</span>
              <button
                type="button"
                aria-label="关闭导航菜单"
                onClick={() => setMobileNavOpen(false)}
                className="p-2 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav aria-label="移动端导航" className="p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      active
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="打开导航菜单"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 hidden sm:inline">多游戏多模组机器人</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 truncate">{currentNav.label}</h1>
            </div>
          </div>

          <button
            type="button"
            onClick={exportFullBundle}
            disabled={!data}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 Windows 部署包</span>
          </button>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1360px] w-full mx-auto">
          {loading ? (
            <div className="space-y-4">
              <div className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
              <div className="h-96 bg-white border border-slate-200 rounded-xl animate-pulse" />
            </div>
          ) : loadError || !data ? (
            <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-700">
              {loadError || '初始化工作台数据失败，请刷新重试。'}
            </div>
          ) : (
            <>
              {activeTab === 'sandbox' && (
                <SandboxView
                  config={data.config}
                  groups={data.groups}
                  mods={data.mods}
                  messages={data.messages}
                  geminiConfigured={data.geminiConfigured}
                  onMessageProcessed={(payload) => {
                    setData((prev) => {
                      if (!prev) return prev;
                      const nextMsgs = [...prev.messages, payload.playerMessage];
                      if (payload.botMessage) nextMsgs.push(payload.botMessage);
                      return {
                        ...prev,
                        messages: nextMsgs,
                        bugs: payload.bugs,
                        handoffPrompt: payload.handoffPrompt,
                      };
                    });
                  }}
                  onClearMessages={async () => {
                    const res = await fetch('/api/chat/clear', { method: 'POST' });
                    if (res.ok) {
                      setData((prev) => (prev ? { ...prev, messages: [] } : prev));
                    }
                  }}
                  onJumpToBug={(modId, bugId) => {
                    setJumpBugKey(`${modId}::${bugId}`);
                    setActiveTab('bugs');
                  }}
                />
              )}

              {activeTab === 'mods' && (
                <ModsRegistryView
                  mods={data.mods}
                  modStats={data.modStats}
                  gitStatuses={data.gitStatuses}
                  onRegistryUpdated={(patch) => {
                    setData((prev) => (prev ? { ...prev, ...patch } : prev));
                  }}
                />
              )}

              {activeTab === 'groups' && (
                <GroupBindingsView
                  groups={data.groups}
                  mods={data.mods}
                  onGroupsUpdated={(groups) => {
                    setData((prev) => (prev ? { ...prev, groups } : prev));
                  }}
                />
              )}

              {activeTab === 'moderation' && <ModerationView groups={data.groups} />}

              {activeTab === 'bugs' && (
                <BugTrackerView
                  bugs={data.bugs}
                  mods={data.mods}
                  handoffPrompt={data.handoffPrompt}
                  initialSelectedBugKey={jumpBugKey}
                  onBugsUpdated={(bugs, handoffPrompt) => {
                    setData((prev) => (prev ? { ...prev, bugs, handoffPrompt } : prev));
                  }}
                />
              )}

              {activeTab === 'knowledge' && (
                <KnowledgeIndexView
                  docs={data.docs}
                  mods={data.mods}
                  onDocsUpdated={(docs, modStats) => {
                    setData((prev) =>
                      prev
                        ? {
                            ...prev,
                            docs,
                            ...(modStats ? { modStats } : {}),
                          }
                        : prev
                    );
                  }}
                />
              )}

              {activeTab === 'deploy' && (
                <DeployConfigView
                  config={data.config}
                  onebotStatus={data.onebot}
                  geminiConfigured={data.geminiConfigured}
                  listenAddress={data.listenAddress}
                  artifacts={data.deploymentArtifacts}
                  onConfigSaved={(config, deploymentArtifacts, handoffPrompt, modStats) => {
                    setData((prev) =>
                      prev
                        ? {
                            ...prev,
                            config,
                            deploymentArtifacts,
                            handoffPrompt,
                            ...(modStats ? { modStats } : {}),
                          }
                        : prev
                    );
                  }}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
