import React, { useState } from 'react';
import { Check, Copy, Download, ShieldCheck, Save } from 'lucide-react';
import { BotConfig, OneBotConnectionStatus } from '../bot/types';
import { DeploymentArtifact } from '../bot/deployBundle';

interface DeployConfigViewProps {
  config: BotConfig;
  onebotStatus: OneBotConnectionStatus;
  geminiConfigured: boolean;
  listenAddress: string;
  artifacts: DeploymentArtifact[];
  onConfigSaved: (
    config: BotConfig,
    artifacts: DeploymentArtifact[],
    handoffPrompt: string,
    modStats?: any
  ) => void;
}

export const DeployConfigView: React.FC<DeployConfigViewProps> = ({
  config,
  onebotStatus,
  geminiConfigured,
  listenAddress,
  artifacts,
  onConfigSaved,
}) => {
  const [draft, setDraft] = useState<BotConfig>(config);
  const [prefixesInput, setPrefixesInput] = useState(config.triggerPrefixes.join(', '));
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [activeArtifact, setActiveArtifact] = useState(artifacts[0]?.filename || '');
  const [copiedFile, setCopiedFile] = useState<string | null>(null);

  const selectedArtifact =
    artifacts.find((a) => a.filename === activeArtifact) || artifacts[0] || null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    try {
      const payload = {
        ...draft,
        triggerPrefixes: prefixesInput
          .split(/[,，\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      };
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (res.ok) {
        setDraft(data.config);
        onConfigSaved(
          data.config,
          data.deploymentArtifacts,
          data.handoffPrompt,
          data.modStats
        );
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 2500);
      }
    } finally {
      setSaving(false);
    }
  };

  const copyContent = async (filename: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedFile(filename);
      setTimeout(() => setCopiedFile(null), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const downloadFile = (artifact: DeploymentArtifact) => {
    const blob = new Blob([artifact.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = artifact.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left 6 cols: LuckyLillia OneBot & Local Limits Config */}
      <form
        onSubmit={handleSave}
        className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-5"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              LuckyLillia（OneBot v11）接入与本地运行参数
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              正向 WebSocket 鉴权优先使用 Authorization: Bearer，断线指数退避重连（1s 起，上限 60s）
            </p>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? '保存中...' : '保存配置'}</span>
          </button>
        </div>

        {savedNotice && (
          <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
            配置已保存，索引上限与右侧 Windows 部署模板已同步更新。
          </div>
        )}

        {/* Real LuckyLillia Connection & Env Status */}
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-700">{onebotStatus.protocol}</span>
            <span
              className={
                onebotStatus.connected
                  ? 'text-emerald-700 font-medium'
                  : 'text-slate-600'
              }
            >
              {onebotStatus.connected
                ? '已连接正向 WebSocket'
                : onebotStatus.configured
                ? `指数退避重连中（第 ${onebotStatus.reconnectAttempt} 次）`
                : '未配置 ONEBOT_WS_URL（本地沙盒模式）'}
            </span>
          </div>
          <div className="text-slate-500 font-mono tabular-nums">
            地址：{onebotStatus.wsUrl} · 变量源：{onebotStatus.envSource} · 监听：{listenAddress}
          </div>
          <div className="text-slate-500 font-mono tabular-nums">
            已处理群事件：{onebotStatus.handledMessages} · 已拉取群日志：{onebotStatus.downloadedLogFiles} · Gemini：{geminiConfigured ? `已启用 (${config.geminiModel})` : '未配置密钥（纯本地检索）'}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="cfg-bot-name" className="block text-xs font-medium text-slate-700 mb-1">
              机器人群昵称（用于 @ 识别）
            </label>
            <input
              id="cfg-bot-name"
              type="text"
              value={draft.botName}
              onChange={(e) => setDraft({ ...draft, botName: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label htmlFor="cfg-bot-qq" className="block text-xs font-medium text-slate-700 mb-1">
              机器人专用小号 QQ
            </label>
            <input
              id="cfg-bot-qq"
              type="text"
              value={draft.botSelfQq}
              onChange={(e) => setDraft({ ...draft, botSelfQq: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
            />
          </div>

          <div>
            <label htmlFor="cfg-ws" className="block text-xs font-medium text-slate-700 mb-1">
              LuckyLillia 正向 WS 地址（ONEBOT_WS_URL）
            </label>
            <input
              id="cfg-ws"
              type="text"
              value={draft.onebotWsUrl}
              onChange={(e) => setDraft({ ...draft, onebotWsUrl: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label htmlFor="cfg-gemini-model" className="block text-xs font-medium text-slate-700 mb-1">
              默认 Gemini 模型（GEMINI_MODEL）
            </label>
            <input
              id="cfg-gemini-model"
              type="text"
              value={draft.geminiModel}
              onChange={(e) => setDraft({ ...draft, geminiModel: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
            />
          </div>

          <div>
            <label htmlFor="cfg-max-files" className="block text-xs font-medium text-slate-700 mb-1">
              单模组最大索引文件数（单文件硬上限 2MB）
            </label>
            <input
              id="cfg-max-files"
              type="number"
              min={20}
              max={5000}
              value={draft.maxIndexedFiles}
              onChange={(e) =>
                setDraft({ ...draft, maxIndexedFiles: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label htmlFor="cfg-sync-interval" className="block text-xs font-medium text-slate-700 mb-1">
              Git 定时拉取间隔（分钟，0 = 仅手动）
            </label>
            <input
              id="cfg-sync-interval"
              type="number"
              min={0}
              max={1440}
              value={draft.gitSyncIntervalMin}
              onChange={(e) =>
                setDraft({ ...draft, gitSyncIntervalMin: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:outline-none focus:border-blue-600"
            />
          </div>

          <div>
            <label htmlFor="cfg-cooldown" className="block text-xs font-medium text-slate-700 mb-1">
              群级防刷屏冷却（秒）
            </label>
            <input
              id="cfg-cooldown"
              type="number"
              min={0}
              max={60}
              value={draft.groupCooldownSec}
              onChange={(e) =>
                setDraft({ ...draft, groupCooldownSec: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <label htmlFor="cfg-ai-rate" className="block text-xs font-medium text-slate-700 mb-1">
              默认每群每分钟 Gemini 上限
            </label>
            <input
              id="cfg-ai-rate"
              type="number"
              min={0}
              max={60}
              value={draft.geminiMaxPerMinPerGroup}
              onChange={(e) =>
                setDraft({ ...draft, geminiMaxPerMinPerGroup: Number(e.target.value) })
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>

        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div>
            <label htmlFor="cfg-prefixes" className="block text-xs font-medium text-slate-700 mb-1">
              显式触发前缀（英文逗号分隔）
            </label>
            <input
              id="cfg-prefixes"
              type="text"
              value={prefixesInput}
              onChange={(e) => setPrefixesInput(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-blue-600"
            />
          </div>

          <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.blockPromptInjection}
              onChange={(e) =>
                setDraft({ ...draft, blockPromptInjection: e.target.checked })
              }
              className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span className="text-xs text-slate-700 leading-relaxed">
              启用第 0 层提示词注入拦截（自动拒绝针对本机文件、终端命令与全量源码导出的越权指令）
            </span>
          </label>
        </div>
      </form>

      {/* Right 6 cols: Windows LuckyLillia Artifacts */}
      <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Windows 本机部署模板（LuckyLillia · 无 Docker / 无 Bash）
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              详见项目根目录 README_LOCAL.md，按步骤启动 LuckyLillia 与本服务即可在 127.0.0.1:3000 运行
            </p>
          </div>
          <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {artifacts.map((art) => (
            <button
              key={art.filename}
              type="button"
              onClick={() => setActiveArtifact(art.filename)}
              className={`px-2.5 py-1.5 text-xs font-mono rounded-md transition-colors whitespace-nowrap shrink-0 ${
                selectedArtifact?.filename === art.filename
                  ? 'bg-white text-slate-900 shadow-xs font-medium'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {art.filename}
            </button>
          ))}
        </div>

        {selectedArtifact && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-600">{selectedArtifact.description}</p>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void copyContent(selectedArtifact.filename, selectedArtifact.content)
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900"
                >
                  {copiedFile === selectedArtifact.filename ? (
                    <Check className="w-3.5 h-3.5 text-emerald-700" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copiedFile === selectedArtifact.filename ? '已复制' : '复制'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadFile(selectedArtifact)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>下载</span>
                </button>
              </div>
            </div>

            <pre className="bg-[#0F172A] text-slate-100 rounded-lg p-4 text-xs font-mono leading-relaxed whitespace-pre-wrap break-words overflow-y-auto max-h-[340px]">
              {selectedArtifact.content}
            </pre>
          </div>
        )}

        <div className="border-t border-slate-100 pt-4 space-y-2 text-xs text-slate-600">
          <h3 className="font-semibold text-slate-900">Windows 运行与安全红线</h3>
          <ol className="list-decimal pl-4 space-y-1.5 leading-relaxed">
            <li>
              <strong>仅本机回环监听</strong>：控制台和 LuckyLillia 正向 WS 默认均绑定 <span className="font-mono">127.0.0.1</span>，避免局域网/公网暴露。
            </li>
            <li>
              <strong>只读副本隔离</strong>：Git 模组浅克隆至 <span className="font-mono">data\repos\&lt;id&gt;</span>，私有仓库（如 <span className="font-mono">your-name/your-tw3k-mod</span>）直接复用 Windows Git Credential Manager，机器人绝不写回。
            </li>
            <li>
              <strong>群文件自动拉取</strong>：收到群内上传的 <span className="font-mono">error.log</span> 或 <span className="font-mono">script_log.txt</span> 时，通过 <span className="font-mono">get_group_file_url / get_file</span> 拉取（上限 2MB）并按游戏引擎清洗归档。
            </li>
          </ol>
        </div>
      </section>
    </div>
  );
};
