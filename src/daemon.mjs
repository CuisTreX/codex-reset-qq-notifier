#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotifierApp } from './app.mjs';
import { CodexClient } from './codex-client.mjs';
import { loadConfig } from './config.mjs';
import { createLogger } from './logger.mjs';
import { QqPrivateSender } from './qq-onebot.mjs';
import { acquireLock, atomicWriteJson, loadState, pidAlive, releaseLock } from './state.mjs';
import { TiboClient } from './tibo-client.mjs';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');
let config;

try {
  config = loadConfig({ rootDir: PROJECT_ROOT });
} catch (error) {
  console.error(`配置加载失败：${error.message}`);
  process.exit(2);
}

fs.mkdirSync(config.storage.dataDir, { recursive: true });
fs.mkdirSync(config.storage.logDir, { recursive: true });
const logger = createLogger({ logFile: config.storage.logFile, consoleEnabled: !quiet });
const startedAt = new Date().toISOString();

if (!acquireLock(config.storage.lockFile, startedAt)) {
  let owner = null;
  try { owner = JSON.parse(fs.readFileSync(config.storage.lockFile, 'utf8')).pid; } catch { /* ignore */ }
  logger.info('已有提醒守护实例在运行，本次退出', { ownerPid: owner });
  process.exit(0);
}

process.on('exit', () => releaseLock(config.storage.lockFile));

let app;
let tiboClient = null;
let stopping = false;
let timer = null;
let nextCodexAt = 0;
let nextTiboAt = 0;
let nextFlushAt = 0;

function writeHeartbeat(running = true) {
  try {
    atomicWriteJson(config.storage.heartbeatFile, app.heartbeat({ pid: process.pid, startedAt, running }));
  } catch (error) {
    logger.error('写入心跳失败', { error: error.message });
  }
}

function stop(signal, exitCode = 0) {
  if (stopping) return;
  stopping = true;
  if (timer) clearTimeout(timer);
  logger.info('提醒守护退出', { signal });
  releaseLock(config.storage.lockFile);
  if (app) writeHeartbeat(false);
  Promise.resolve(tiboClient?.close?.()).catch(() => {}).finally(() => {
    setTimeout(() => process.exit(exitCode), 50).unref();
  });
}

async function tick() {
  if (stopping) return;
  const tickStartedAt = Date.now();
  try {
    if (config.codex.enabled && tickStartedAt >= nextCodexAt) {
      nextCodexAt = Date.now() + config.codex.pollIntervalSeconds * 1000;
      await app.scanCodex();
      nextFlushAt = 0;
    }
    if (config.tibo.enabled && tickStartedAt >= nextTiboAt) {
      nextTiboAt = Date.now() + config.tibo.pollIntervalSeconds * 1000;
      await app.scanTibo();
      nextFlushAt = 0;
    }
    if (config.qq.enabled && Date.now() >= nextFlushAt) {
      await app.flushOutbox();
      nextFlushAt = Date.now() + Math.min(5000, config.pollIntervalSeconds * 1000);
    }
    writeHeartbeat(true);
  } catch (error) {
    logger.error('提醒守护主循环异常', { error: error.message });
    writeHeartbeat(true);
  } finally {
    if (!stopping) {
      const tickMs = Math.max(1000, Math.min(5000, config.pollIntervalSeconds * 1000));
      timer = setTimeout(tick, tickMs);
    }
  }
}

try {
  const state = loadState(config.storage.stateFile);
  const codexClient = config.codex.enabled
    ? new CodexClient({ executable: config.codex.executable, requestTimeoutMs: config.codex.requestTimeoutMs, cwd: config.rootDir })
    : null;
  tiboClient = config.tibo.enabled
    ? new TiboClient({
      url: config.tibo.url,
      proxy: config.tibo.proxy,
      timeoutMs: config.tibo.requestTimeoutMs,
      userAgent: config.tibo.userAgent,
    })
    : null;
  const qqSender = config.qq.enabled
    ? new QqPrivateSender({
      snowlumaConfigDir: config.qq.snowlumaConfigDir,
      senderUin: config.qq.senderUin,
      recipientUin: config.qq.recipientUin,
      timeoutMs: config.qq.requestTimeoutMs,
    })
    : null;
  app = new NotifierApp({
    config,
    state,
    codexReader: codexClient ? () => codexClient.readRateLimits() : null,
    tiboFetcher: tiboClient ? () => tiboClient.fetchTimeline() : null,
    qqSender,
    logger,
  });
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGHUP', () => stop('SIGHUP'));
  process.on('uncaughtException', (error) => {
    logger.error('提醒守护未捕获异常', { error: error.message });
    stop('uncaughtException', 1);
  });
  process.on('unhandledRejection', (error) => {
    logger.error('提醒守护未处理拒绝', { error: error?.message || String(error) });
  });
  logger.info('提醒守护启动', {
    codex: config.codex.enabled,
    tibo: config.tibo.enabled,
    qq: config.qq.enabled,
    codexPollSeconds: config.codex.pollIntervalSeconds,
    tiboPollSeconds: config.tibo.pollIntervalSeconds,
  });
  nextCodexAt = 0;
  nextTiboAt = 0;
  nextFlushAt = 0;
  writeHeartbeat(true);
  await tick();
} catch (error) {
  logger.error('提醒守护启动失败', { error: error.message });
  stop('startupFailure', 1);
}
