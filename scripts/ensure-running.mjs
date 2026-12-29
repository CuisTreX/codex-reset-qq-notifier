#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { pidAlive } from '../src/state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let config;
try {
  config = loadConfig({ rootDir: root });
} catch (error) {
  console.error(`配置加载失败：${error.message}`);
  process.exit(2);
}

function log(message) {
  try {
    fs.mkdirSync(path.dirname(config.storage.watchdogLogFile), { recursive: true });
    fs.appendFileSync(config.storage.watchdogLogFile, `${new Date().toISOString()} ${message}\n`, 'utf8');
  } catch { /* watchdog logging is best-effort */ }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

try {
  const maxAgeMs = Math.max(120000, Math.max(config.codex.requestTimeoutMs, config.tibo.requestTimeoutMs) + 90000);
  let healthy = false;
  let heartbeatPid = null;
  try {
    const heartbeat = readJson(config.storage.heartbeatFile);
    heartbeatPid = Number(heartbeat.pid);
    const updated = Date.parse(heartbeat.updatedAt);
    healthy = heartbeat.running !== false && Number.isFinite(updated) && Date.now() - updated < maxAgeMs && pidAlive(heartbeatPid);
  } catch { /* missing heartbeat means the daemon needs to be started */ }
  if (healthy) process.exit(0);

  try {
    const lock = readJson(config.storage.lockFile);
    const lockPid = Number(lock.pid);
    if (pidAlive(lockPid) && (!heartbeatPid || lockPid === heartbeatPid)) {
      log(`发现心跳过期的提醒守护 PID=${lockPid}，结束旧实例`);
      try { process.kill(lockPid); } catch { /* already exited */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
    }
  } catch { /* no lock: start a fresh daemon below */ }

  const daemonScript = path.join(root, 'src', 'daemon.mjs');
  const child = spawn(process.execPath, [daemonScript, '--quiet'], {
    cwd: root,
    env: process.env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  log(`看门狗拉起提醒守护 PID=${child.pid ?? '未知'}`);
  process.exitCode = 0;
} catch (error) {
  log(`看门狗执行失败：${error?.message || error}`);
  process.exitCode = 1;
}
