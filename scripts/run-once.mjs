#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotifierApp } from '../src/app.mjs';
import { CodexClient } from '../src/codex-client.mjs';
import { loadConfig } from '../src/config.mjs';
import { createLogger } from '../src/logger.mjs';
import { QqPrivateSender } from '../src/qq-onebot.mjs';
import { acquireLock, loadState, releaseLock } from '../src/state.mjs';
import { TiboClient } from '../src/tibo-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const config = loadConfig({ rootDir: root });
const logger = createLogger({ logFile: config.storage.logFile, consoleEnabled: true });
const state = loadState(config.storage.stateFile);
const codexClient = config.codex.enabled ? new CodexClient({
  executable: config.codex.executable,
  requestTimeoutMs: config.codex.requestTimeoutMs,
  cwd: root,
}) : null;
const tiboClient = config.tibo.enabled ? new TiboClient({
  url: config.tibo.url,
  proxy: config.tibo.proxy,
  timeoutMs: config.tibo.requestTimeoutMs,
  userAgent: config.tibo.userAgent,
}) : null;
const qqSender = config.qq.enabled && !args.has('--no-qq') ? new QqPrivateSender({
  snowlumaConfigDir: config.qq.snowlumaConfigDir,
  senderUin: config.qq.senderUin,
  recipientUin: config.qq.recipientUin,
  timeoutMs: config.qq.requestTimeoutMs,
}) : null;
const app = new NotifierApp({
  config,
  state,
  codexReader: codexClient ? () => codexClient.readRateLimits() : null,
  tiboFetcher: tiboClient ? () => tiboClient.fetchTimeline() : null,
  qqSender,
  logger,
});
if (!acquireLock(config.storage.lockFile)) {
  console.error('已有提醒守护实例在运行；本次单次执行已退出，避免并发写状态。可先运行 npm run status 查看状态。');
  await tiboClient?.close?.();
  process.exit(3);
}

try {
  const summary = {};
  if (!args.has('--tibo-only') && !args.has('--qq-only')) summary.codex = await app.scanCodex();
  if (!args.has('--codex-only') && !args.has('--qq-only')) summary.tibo = await app.scanTibo();
  if (qqSender) summary.qq = await app.flushOutbox();
  const safe = {
    codex: summary.codex ? {
      failed: Boolean(summary.codex.failed),
      baseline: Boolean(summary.codex.baseline),
      queued: summary.codex.queued || 0,
      eventTypes: (summary.codex.events || []).map((event) => event.type),
    } : undefined,
    tibo: summary.tibo ? {
      failed: Boolean(summary.tibo.failed),
      baseline: Boolean(summary.tibo.baseline),
      queued: summary.tibo.queued || 0,
      phases: (summary.tibo.events || []).map((event) => event.payload.phase),
    } : undefined,
    qq: summary.qq || undefined,
    pendingOutbox: state.outbox.length,
  };
  console.log(JSON.stringify(safe, null, 2));
  if (summary.codex?.failed || summary.tibo?.failed) process.exitCode = 1;
} finally {
  releaseLock(config.storage.lockFile);
  await tiboClient?.close?.();
}
