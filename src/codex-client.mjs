import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { sanitizeText } from './logger.mjs';

function executableOnPath(name) {
  try {
    const command = process.platform === 'win32' ? 'where.exe' : 'which';
    const output = execFileSync(command, [name], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return output.split(/\r?\n/).map((line) => line.trim()).find((line) => line && fs.existsSync(line)) || '';
  } catch {
    return '';
  }
}

function scanWindowsApps() {
  if (process.platform !== 'win32') return '';
  const roots = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps'),
  ].filter(Boolean);
  const found = [];
  for (const root of roots) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^OpenAI\.Codex_/i.test(entry.name)) continue;
      const candidate = path.join(root, entry.name, 'app', 'resources', 'codex.exe');
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile()) found.push({ candidate, mtimeMs: stat.mtimeMs });
      } catch { /* package without the CLI or inaccessible */ }
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found[0]?.candidate || '';
}

export function discoverCodexExecutable(configured = '') {
  const requested = String(configured || '').trim();
  if (requested && fs.existsSync(requested) && fs.statSync(requested).isFile()) return requested;
  if (process.env.CODEX_EXECUTABLE && fs.existsSync(process.env.CODEX_EXECUTABLE)) return process.env.CODEX_EXECUTABLE;
  const fromPath = executableOnPath(requested && !/[\\/]/.test(requested) ? requested : 'codex');
  if (fromPath) return fromPath;
  const fromPackage = scanWindowsApps();
  if (fromPackage) return fromPackage;
  if (requested) throw new Error(`找不到 Codex 可执行文件：${requested}`);
  throw new Error('找不到 Codex CLI；请把 codex.executable 配置为 codex 可执行文件的完整路径');
}

export class CodexClient {
  constructor({ executable = '', requestTimeoutMs = 30000, cwd = process.cwd() } = {}) {
    this.configuredExecutable = executable;
    this.requestTimeoutMs = requestTimeoutMs;
    this.cwd = cwd;
    this.resolvedExecutable = '';
  }

  resolveExecutable() {
    if (this.resolvedExecutable && fs.existsSync(this.resolvedExecutable)) return this.resolvedExecutable;
    this.resolvedExecutable = discoverCodexExecutable(this.configuredExecutable);
    return this.resolvedExecutable;
  }

  async readRateLimits() {
    const executable = this.resolveExecutable();
    return new Promise((resolve, reject) => {
      let settled = false;
      let stderrTail = '';
      let child;
      let rl;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { rl?.close(); } catch { /* already closed */ }
        try { child?.stdin?.end(); } catch { /* already closed */ }
        try { child?.kill(); } catch { /* already exited */ }
        if (error) reject(error);
        else resolve(result);
      };
      const timer = setTimeout(() => {
        finish(new Error(`Codex app-server 读取超时（${this.requestTimeoutMs}ms）`));
      }, this.requestTimeoutMs);

      try {
        child = spawn(executable, ['app-server', '--stdio'], {
          cwd: this.cwd,
          env: process.env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (error) {
        finish(new Error(`启动 Codex app-server 失败：${error.message}`));
        return;
      }
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { stderrTail = `${stderrTail}${chunk}`.slice(-1200); });
      child.once('error', (error) => finish(new Error(`启动 Codex app-server 失败：${error.message}`)));
      child.once('exit', (code, signal) => {
        if (!settled) {
          const tail = sanitizeText(stderrTail.trim(), 260);
          finish(new Error(`Codex app-server 提前退出（code=${code ?? ''} signal=${signal ?? ''}）${tail ? `：${tail}` : ''}`));
        }
      });
      child.stdin.on('error', () => { /* finish handles the useful error */ });

      function write(message) {
        if (!settled) child.stdin.write(`${JSON.stringify(message)}\n`);
      }

      rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message.id === 1) {
          if (message.error) {
            finish(new Error(`Codex app-server 初始化失败：${message.error.message || 'unknown error'}`));
            return;
          }
          write({ method: 'initialized' });
          write({ id: 2, method: 'account/rateLimits/read', params: {} });
        } else if (message.id === 2) {
          if (message.error) finish(new Error(`Codex 账户读数失败：${message.error.message || 'unknown error'}`));
          else finish(null, message.result);
        }
      });

      write({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'codex-reset-qq-notifier', title: 'Codex Reset QQ Notifier', version: '1.0.0' },
        },
      });
    });
  }
}
