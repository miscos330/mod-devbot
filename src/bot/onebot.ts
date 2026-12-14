import fs from 'fs';
import WebSocket from 'ws';
import { BotConfig, GroupBinding, OneBotConnectionStatus } from './types';
import { MAX_SINGLE_FILE_BYTES } from './modIndex';
import { safeOutgoingText } from './textUtils';

export interface OneBotGroupMessageEvent {
  post_type: 'message';
  message_type: 'group';
  group_id: number;
  user_id: number;
  message_id?: number | string;
  raw_message: string;
  sender?: {
    nickname?: string;
    card?: string;
    /** 'owner' | 'admin' | 'member' as reported by the OneBot implementation. */
    role?: string;
  };
  downloadedLogText?: string;
  downloadedFileName?: string;
}

export interface OneBotGroupUploadNotice {
  post_type: 'notice';
  notice_type: 'group_upload';
  group_id: number;
  user_id: number;
  file?: {
    id?: string;
    name?: string;
    size?: number;
    busid?: number;
  };
}

export type GroupMessageHandler = (event: OneBotGroupMessageEvent) => Promise<string | null>;

export const MIN_RECONNECT_MS = 1000;
export const MAX_RECONNECT_MS = 60_000;

export function computeBackoffMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(MAX_RECONNECT_MS, MIN_RECONNECT_MS * Math.pow(2, safeAttempt));
}

export function resolveOneBotEnv(env: Record<string, string | undefined> = process.env): {
  wsUrl: string;
  accessToken: string;
  source: 'ONEBOT_WS_URL' | 'NAPCAT_WS_URL' | 'default';
} {
  const primaryUrl = env.ONEBOT_WS_URL?.trim();
  const legacyUrl = env.NAPCAT_WS_URL?.trim();
  const primaryToken = env.ONEBOT_ACCESS_TOKEN?.trim();
  const legacyToken = env.NAPCAT_ACCESS_TOKEN?.trim();

  if (primaryUrl) {
    return {
      wsUrl: primaryUrl,
      accessToken: primaryToken || legacyToken || '',
      source: 'ONEBOT_WS_URL',
    };
  }
  if (legacyUrl) {
    return {
      wsUrl: legacyUrl,
      accessToken: primaryToken || legacyToken || '',
      source: 'NAPCAT_WS_URL',
    };
  }
  return {
    wsUrl: '',
    accessToken: primaryToken || legacyToken || '',
    source: 'default',
  };
}

// Fail closed: a group the operator has not bound gets no reply, and an empty
// binding table means the bot stays silent everywhere rather than answering
// every group the alt account happens to be in.
export function isBoundGroup(groups: GroupBinding[], groupId: number | string): boolean {
  const id = String(groupId);
  return groups.some((g) => g.groupId === id);
}

export function isSupportedLogFilename(filename: string): boolean {
  return /(?:error.*\.log|script_log.*\.(?:txt|log)|lua.*\.(?:txt|log)|\.log)$/i.test(
    filename.trim()
  );
}

interface PendingRpc {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class OneBotClient {
  private ws: WebSocket | null = null;
  private status: OneBotConnectionStatus;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private stopped = false;
  private pendingRpc = new Map<string, PendingRpc>();
  private handler: GroupMessageHandler;
  /** Runs before the Q&A handler; returning true means moderation consumed the message. */
  private moderator: ((ev: OneBotGroupMessageEvent) => Promise<boolean>) | null = null;
  private noticeHandler: ((notice: Record<string, any>) => void) | null = null;
  private requestHandler: ((request: Record<string, any>) => void | Promise<void>) | null = null;
  private configGetter: () => BotConfig;
  private groupsGetter: () => GroupBinding[];

  constructor(
    configGetter: () => BotConfig,
    groupsGetter: () => GroupBinding[],
    handler: GroupMessageHandler
  ) {
    this.configGetter = configGetter;
    this.groupsGetter = groupsGetter;
    this.handler = handler;

    const resolved = resolveOneBotEnv();
    this.status = {
      protocol: 'LuckyLillia (OneBot v11)',
      configured: Boolean(resolved.wsUrl),
      connected: false,
      wsUrl: resolved.wsUrl || configGetter().onebotWsUrl,
      envSource: resolved.source,
      reconnectAttempt: 0,
      nextReconnectMs: null,
      lastEventAt: null,
      lastError: null,
      handledMessages: 0,
      downloadedLogFiles: 0,
    };
  }

  public getStatus(): OneBotConnectionStatus {
    return { ...this.status };
  }

  public start(): void {
    const resolved = resolveOneBotEnv();
    if (!resolved.wsUrl) {
      this.status.configured = false;
      this.status.connected = false;
      this.status.envSource = 'default';
      return;
    }

    this.stopped = false;
    this.status.configured = true;
    this.status.wsUrl = resolved.wsUrl;
    this.status.envSource = resolved.source;
    this.connect(resolved.wsUrl, resolved.accessToken);
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const [echo, pending] of this.pendingRpc.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('OneBot WebSocket 已关闭'));
      this.pendingRpc.delete(echo);
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.status.connected = false;
    this.status.nextReconnectMs = null;
  }

  public setModerator(fn: (ev: OneBotGroupMessageEvent) => Promise<boolean>): void {
    this.moderator = fn;
  }

  /** Receives group join requests (request.group); the handler decides approval. */
  public setRequestHandler(fn: (request: Record<string, any>) => void | Promise<void>): void {
    this.requestHandler = fn;
  }

  /** Receives every notice event except group_upload (handled here); used for join welcomes. */
  public setNoticeHandler(fn: (notice: Record<string, any>) => void): void {
    this.noticeHandler = fn;
  }

  public callAction(action: string, params: Record<string, unknown>, timeoutMs = 10_000): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('OneBot WebSocket 未连接'));
        return;
      }

      params = withSafeText(action, params);
      const echo = `rpc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const timer = setTimeout(() => {
        this.pendingRpc.delete(echo);
        reject(new Error(`OneBot 动作 ${action} 超时`));
      }, timeoutMs);

      this.pendingRpc.set(echo, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ action, params, echo }));
    });
  }

  public async downloadGroupLogFile(
    groupId: number,
    fileId: string,
    busid?: number,
    fileName = 'error.log'
  ): Promise<string | null> {
    if (!fileId) return null;

    let fileUrl: string | undefined;
    let localFile: string | undefined;
    let base64Content: string | undefined;

    // 1. Try get_group_file_url first (standard OneBot v11 / LuckyLillia)
    try {
      const res = await this.callAction('get_group_file_url', {
        group_id: groupId,
        file_id: fileId,
        ...(typeof busid === 'number' ? { busid } : {}),
      });
      fileUrl = res?.data?.url || res?.url;
    } catch {
      // Fall through to get_file
    }

    // 2. Fallback to get_file (LuckyLillia / LLOneBot supports returning url, local file, or base64)
    if (!fileUrl) {
      try {
        const res = await this.callAction('get_file', { file_id: fileId });
        fileUrl = res?.data?.url || res?.url;
        localFile = res?.data?.file || res?.file;
        base64Content = res?.data?.base64 || res?.base64;
      } catch (err) {
        this.status.lastError = `下载群文件 ${fileName} 失败: ${
          err instanceof Error ? err.message : String(err)
        }`;
        return null;
      }
    }

    if (base64Content) {
      const buf = Buffer.from(base64Content, 'base64');
      if (buf.byteLength > MAX_SINGLE_FILE_BYTES) return null;
      this.status.downloadedLogFiles += 1;
      return buf.toString('utf8');
    }

    if (localFile && fs.existsSync(localFile)) {
      try {
        const stat = fs.statSync(localFile);
        if (stat.isFile() && stat.size <= MAX_SINGLE_FILE_BYTES) {
          this.status.downloadedLogFiles += 1;
          return fs.readFileSync(localFile, 'utf8');
        }
      } catch {
        // Fall through to URL if present
      }
    }

    if (fileUrl) {
      let parsed: URL;
      try {
        parsed = new URL(fileUrl);
      } catch {
        return null;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const resp = await fetch(parsed.toString(), { signal: controller.signal });
        if (!resp.ok) return null;
        const contentLength = Number(resp.headers.get('content-length') || 0);
        if (contentLength > MAX_SINGLE_FILE_BYTES) return null;
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength > MAX_SINGLE_FILE_BYTES) return null;
        this.status.downloadedLogFiles += 1;
        return buf.toString('utf8');
      } catch (err) {
        this.status.lastError = `拉取群文件 URL 失败: ${
          err instanceof Error ? err.message : String(err)
        }`;
        return null;
      } finally {
        clearTimeout(timeout);
      }
    }

    return null;
  }

  private connect(wsUrl: string, accessToken: string): void {
    const headers: Record<string, string> = {};
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    try {
      this.ws = new WebSocket(wsUrl, { headers });
    } catch (err) {
      this.status.lastError = err instanceof Error ? err.message : String(err);
      this.scheduleReconnect(wsUrl, accessToken);
      return;
    }

    this.ws.on('open', () => {
      this.reconnectAttempt = 0;
      this.status.connected = true;
      this.status.reconnectAttempt = 0;
      this.status.nextReconnectMs = null;
      this.status.lastError = null;
    });

    this.ws.on('message', async (data) => {
      try {
        const payload = JSON.parse(data.toString());

        // Correlate RPC responses by echo
        if (payload?.echo && this.pendingRpc.has(String(payload.echo))) {
          const key = String(payload.echo);
          const pending = this.pendingRpc.get(key)!;
          clearTimeout(pending.timer);
          this.pendingRpc.delete(key);
          if (payload.status === 'failed' || (typeof payload.retcode === 'number' && payload.retcode !== 0)) {
            pending.reject(new Error(payload.message || payload.wording || `retcode=${payload.retcode}`));
          } else {
            pending.resolve(payload);
          }
          return;
        }

        const boundGroups = this.groupsGetter();

        // Handle group_upload notice for error.log / script_log.txt
        if (payload?.post_type === 'notice' && payload?.notice_type === 'group_upload') {
          const notice = payload as OneBotGroupUploadNotice;
          if (!isBoundGroup(boundGroups, notice.group_id)) {
            return;
          }
          const fileName = notice.file?.name || '';
          const fileId = notice.file?.id || '';
          if (fileId && isSupportedLogFilename(fileName)) {
            const logText = await this.downloadGroupLogFile(
              notice.group_id,
              fileId,
              notice.file?.busid,
              fileName
            );
            if (logText) {
              this.status.lastEventAt = new Date().toISOString();
              this.status.handledMessages += 1;
              const reply = await this.handler({
                post_type: 'message',
                message_type: 'group',
                group_id: notice.group_id,
                user_id: notice.user_id,
                raw_message: `#bug 上传群文件日志 ${fileName}`,
                downloadedLogText: logText,
                downloadedFileName: fileName,
              });
              if (reply && this.ws && this.ws.readyState === WebSocket.OPEN) {
                this.ws.send(
                  JSON.stringify({
                    action: 'send_group_msg',
                    params: {
                      group_id: notice.group_id,
                      message: `[CQ:at,qq=${notice.user_id}] ${safeOutgoingText(reply)}`,
                    },
                  })
                );
              }
            }
          }
          return;
        }

        if (payload?.post_type === 'request' && payload?.request_type === 'group' && this.requestHandler) {
          try {
            await this.requestHandler(payload);
          } catch (err) {
            this.status.lastError = `request: ${err instanceof Error ? err.message : String(err)}`;
          }
          return;
        }

        if (payload?.post_type === 'notice' && this.noticeHandler) {
          try {
            this.noticeHandler(payload);
          } catch (err) {
            this.status.lastError = `notice: ${err instanceof Error ? err.message : String(err)}`;
          }
          return;
        }

        // Handle standard group message events (including inline CQ:file)
        if (payload?.post_type === 'message' && payload?.message_type === 'group') {
          if (!isBoundGroup(boundGroups, payload.group_id)) {
            return;
          }

          const msgEvent = payload as OneBotGroupMessageEvent;
          if (this.moderator) {
            try {
              if (await this.moderator(msgEvent)) return;
            } catch (err) {
              // A moderation failure must not silence the Q&A bot.
              this.status.lastError = `moderation: ${err instanceof Error ? err.message : String(err)}`;
            }
          }
          const cqFileMatch = String(msgEvent.raw_message || '').match(
            /\[CQ:file,[^\]]*file_id=([^,\]]+)[^\]]*\]/i
          );
          if (cqFileMatch) {
            const fileNameMatch = String(msgEvent.raw_message || '').match(/file=([^,\]]+)/i);
            const fname = fileNameMatch ? fileNameMatch[1] : 'error.log';
            if (isSupportedLogFilename(fname)) {
              const logText = await this.downloadGroupLogFile(
                msgEvent.group_id,
                cqFileMatch[1],
                undefined,
                fname
              );
              if (logText) {
                msgEvent.downloadedLogText = logText;
                msgEvent.downloadedFileName = fname;
              }
            }
          }

          this.status.lastEventAt = new Date().toISOString();
          this.status.handledMessages += 1;

          const reply = await this.handler(msgEvent);
          if (reply && this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(
              JSON.stringify({
                action: 'send_group_msg',
                params: {
                  group_id: msgEvent.group_id,
                  message: `[CQ:at,qq=${msgEvent.user_id}] ${safeOutgoingText(reply)}`,
                },
              })
            );
          }
        }
      } catch (err) {
        this.status.lastError = err instanceof Error ? err.message : String(err);
      }
    });

    this.ws.on('close', () => {
      this.status.connected = false;
      this.scheduleReconnect(wsUrl, accessToken);
    });

    this.ws.on('error', (err) => {
      this.status.connected = false;
      this.status.lastError = err.message;
    });
  }

  private scheduleReconnect(wsUrl: string, accessToken: string): void {
    if (this.stopped || this.reconnectTimer) return;
    const delayMs = computeBackoffMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.status.reconnectAttempt = this.reconnectAttempt;
    this.status.nextReconnectMs = delayMs;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(wsUrl, accessToken);
    }, delayMs);
  }
}

const TEXT_ACTIONS = new Set(['send_group_msg', 'send_private_msg', 'send_msg', '_send_group_notice']);

/** Outgoing text goes through safeOutgoingText whichever code path sends it. */
export function withSafeText(action: string, params: Record<string, unknown>): Record<string, unknown> {
  if (!TEXT_ACTIONS.has(action)) return params;
  const out = { ...params };
  for (const k of ['message', 'content']) if (typeof out[k] === 'string') out[k] = safeOutgoingText(out[k] as string);
  return out;
}
