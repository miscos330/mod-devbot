import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { ModEntry, ModGitSyncStatus } from './types';
import { isValidGitBranch, isValidGitRepo, isValidModId, resolveInsideDir } from './configLoader';

const execFileAsync = promisify(execFile);

export const REPOS_BASE_DIR = path.resolve(process.cwd(), 'data', 'repos');

export function buildGitCloneUrl(repo: string): string {
  if (!isValidGitRepo(repo)) {
    throw new Error(`非法 Git 仓库名：${repo}`);
  }
  if (repo.startsWith('https://')) {
    return repo.endsWith('.git') ? repo : `${repo}.git`;
  }
  return `https://github.com/${repo}.git`;
}

// Non-cone sparse-checkout patterns (gitignore syntax) derived from the mod's
// include/exclude globs, so a shallow partial clone only downloads the text
// files the indexer reads instead of every texture in a multi-GB mod repo.
// An empty include list means "everything", matching matchesGlobs().
export function buildSparsePatterns(include: string[], exclude: string[]): string[] {
  const anchor = (p: string) => {
    const norm = p.replace(/\\/g, '/').trim().replace(/^\.\//, '');
    return norm.startsWith('**/') || norm.startsWith('/') ? norm : `/${norm}`;
  };
  const inc = include.filter((p) => p.trim()).map(anchor);
  const exc = exclude
    .filter((p) => p.trim() && !p.includes('.git/'))
    .map((p) => `!${anchor(p)}`);
  return [...(inc.length ? inc : ['/*']), ...exc];
}

async function applySparseCheckout(repoDir: string, mod: ModEntry, env: NodeJS.ProcessEnv): Promise<void> {
  await execFileAsync('git', ['-C', repoDir, 'sparse-checkout', 'init', '--no-cone'], {
    timeout: 15_000,
    windowsHide: true,
    env,
  });
  const sparseFile = path.join(repoDir, '.git', 'info', 'sparse-checkout');
  fs.writeFileSync(sparseFile, buildSparsePatterns(mod.include, mod.exclude).join('\n') + '\n', 'utf8');
}

export function getModRepoDir(modId: string): string {
  if (!isValidModId(modId)) {
    throw new Error(`非法模组 ID：${modId}`);
  }
  return resolveInsideDir(REPOS_BASE_DIR, modId);
}

export class GitSyncManager {
  private statuses = new Map<string, ModGitSyncStatus>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private onSynced?: (modId: string) => void;

  constructor(mods: ModEntry[], onSynced?: (modId: string) => void) {
    this.onSynced = onSynced;
    this.registerMods(mods);
  }

  public registerMods(mods: ModEntry[]): void {
    for (const mod of mods) {
      if (mod.source.type !== 'git') {
        this.statuses.set(mod.id, {
          modId: mod.id,
          status: 'not_git',
          lastSyncAt: null,
          commitHash: null,
          branch: null,
          message: mod.source.path
            ? '本地只读目录源（无需 Git 同步）'
            : '本地只读目录源（路径尚未配置）',
          repoDir: mod.source.path || null,
        });
        continue;
      }

      if (!this.statuses.has(mod.id)) {
        const repoDir = getModRepoDir(mod.id);
        const alreadyCloned = fs.existsSync(path.join(repoDir, '.git'));
        this.statuses.set(mod.id, {
          modId: mod.id,
          status: 'idle',
          lastSyncAt: null,
          commitHash: null,
          branch: mod.source.branch || null,
          message: alreadyCloned
            ? '本地已存在浅克隆副本，等待下次拉取更新'
            : '尚未克隆，点击「立即同步 Git」或等待定时拉取',
          repoDir,
        });
      }
    }
  }

  public getStatus(modId: string): ModGitSyncStatus {
    return (
      this.statuses.get(modId) || {
        modId,
        status: 'idle',
        lastSyncAt: null,
        commitHash: null,
        branch: null,
        message: '未初始化',
        repoDir: null,
      }
    );
  }

  public getAllStatuses(): Record<string, ModGitSyncStatus> {
    const out: Record<string, ModGitSyncStatus> = {};
    for (const [k, v] of this.statuses.entries()) {
      out[k] = { ...v };
    }
    return out;
  }

  public async syncMod(mod: ModEntry): Promise<ModGitSyncStatus> {
    if (mod.source.type !== 'git') {
      const st = this.getStatus(mod.id);
      return st;
    }

    // A first sparse clone of a large repo can outlast the periodic interval;
    // a second git process on the same directory would fail on index.lock.
    if (this.getStatus(mod.id).status === 'syncing') {
      return this.getStatus(mod.id);
    }

    const repoDir = getModRepoDir(mod.id);
    const branch = mod.source.branch?.trim() || undefined;
    if (!isValidGitBranch(branch)) {
      const errStatus: ModGitSyncStatus = {
        modId: mod.id,
        status: 'error',
        lastSyncAt: new Date().toISOString(),
        commitHash: null,
        branch: branch || null,
        message: `分支名不合法：${branch}`,
        repoDir,
      };
      this.statuses.set(mod.id, errStatus);
      return errStatus;
    }

    this.statuses.set(mod.id, {
      ...this.getStatus(mod.id),
      status: 'syncing',
      message: '正在执行 Git 只读同步...',
      repoDir,
    });

    try {
      if (!fs.existsSync(REPOS_BASE_DIR)) {
        fs.mkdirSync(REPOS_BASE_DIR, { recursive: true });
      }

      const gitEnv = {
        ...process.env,
        // Prevent hanging on interactive credential prompts if credentials are missing
        GIT_TERMINAL_PROMPT: '0',
      };

      const isCloned = fs.existsSync(path.join(repoDir, '.git'));
      if (!isCloned) {
        const cloneUrl = buildGitCloneUrl(mod.source.repo);
        const args = ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout'];
        if (branch) {
          args.push('--branch', branch);
        }
        args.push(cloneUrl, repoDir);
        await execFileAsync('git', args, {
          timeout: 120_000,
          windowsHide: true,
          env: gitEnv,
        });
        await applySparseCheckout(repoDir, mod, gitEnv);
        // Populates only the sparse paths; missing blobs are fetched on demand.
        await execFileAsync('git', ['-C', repoDir, 'checkout'], {
          timeout: 600_000,
          windowsHide: true,
          env: gitEnv,
          maxBuffer: 16 * 1024 * 1024,
        });
      } else {
        // Re-apply patterns so include/exclude edits in the registry take effect.
        await applySparseCheckout(repoDir, mod, gitEnv);
        await execFileAsync('git', ['-C', repoDir, 'pull', '--ff-only'], {
          timeout: 300_000,
          windowsHide: true,
          env: gitEnv,
          maxBuffer: 16 * 1024 * 1024,
        });
        await execFileAsync('git', ['-C', repoDir, 'sparse-checkout', 'reapply'], {
          timeout: 300_000,
          windowsHide: true,
          env: gitEnv,
        });
      }

      let commitHash: string | null = null;
      let actualBranch: string | null = branch || null;
      try {
        const { stdout: hashOut } = await execFileAsync(
          'git',
          ['-C', repoDir, 'rev-parse', '--short', 'HEAD'],
          { timeout: 10_000, windowsHide: true }
        );
        commitHash = hashOut.trim() || null;

        const { stdout: branchOut } = await execFileAsync(
          'git',
          ['-C', repoDir, 'rev-parse', '--abbrev-ref', 'HEAD'],
          { timeout: 10_000, windowsHide: true }
        );
        actualBranch = branchOut.trim() || actualBranch;
      } catch {
        // Non-fatal
      }

      const okStatus: ModGitSyncStatus = {
        modId: mod.id,
        status: 'ok',
        lastSyncAt: new Date().toISOString(),
        commitHash,
        branch: actualBranch,
        message: isCloned ? '已通过 git pull --ff-only 同步最新只读副本' : '已完成浅克隆（--depth 1）',
        repoDir,
      };
      this.statuses.set(mod.id, okStatus);
      this.onSynced?.(mod.id);
      return okStatus;
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message.replace(/https:\/\/[^@\s]+@/g, 'https://***@').slice(0, 260)
          : String(err);
      console.error(`[GitSync] 同步模组 ${mod.id} 失败（已忽略，不影响服务运行）:`, errMsg);

      const failStatus: ModGitSyncStatus = {
        modId: mod.id,
        status: 'error',
        lastSyncAt: new Date().toISOString(),
        commitHash: this.getStatus(mod.id).commitHash,
        branch: branch || null,
        message: `同步失败：${errMsg}`,
        repoDir,
      };
      this.statuses.set(mod.id, failStatus);
      return failStatus;
    }
  }

  public async syncAll(mods: ModEntry[]): Promise<void> {
    this.registerMods(mods);
    for (const mod of mods) {
      if (mod.source.type === 'git') {
        await this.syncMod(mod);
      }
    }
  }

  public startPeriodicSync(modsGetter: () => ModEntry[], intervalMinutes: number): void {
    this.stopPeriodicSync();
    if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) return;

    const intervalMs = Math.max(5, intervalMinutes) * 60 * 1000;
    this.timer = setInterval(() => {
      void this.syncAll(modsGetter());
    }, intervalMs);
  }

  public stopPeriodicSync(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
