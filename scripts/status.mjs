#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = loadConfig({ rootDir: root });

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return fallback; }
}

const heartbeat = readJson(config.storage.heartbeatFile);
const state = readJson(config.storage.stateFile);
const delivered = Object.entries(state?.delivered || {})
  .map(([eventId, value]) => ({ eventId, type: value.type, sentAt: value.sentAt }))
  .sort((a, b) => String(b.sentAt || '').localeCompare(String(a.sentAt || '')))
  .slice(0, 8);
const status = {
  checkedAt: new Date().toISOString(),
  configLoaded: true,
  daemon: heartbeat ? {
    pid: heartbeat.pid,
    running: heartbeat.running,
    startedAt: heartbeat.startedAt,
    updatedAt: heartbeat.updatedAt,
    codex: heartbeat.codex,
    tibo: heartbeat.tibo,
    qq: heartbeat.qq,
  } : { running: false, updatedAt: null },
  ledger: state ? {
    accountsTracked: Object.keys(state.accounts || {}).length,
    tiboEventsTracked: Object.keys(state.tibo?.records || {}).length,
    pendingOutbox: state.outbox?.length || 0,
    deliveredCount: Object.keys(state.delivered || {}).length,
    stats: state.stats,
    recentDelivered: delivered,
  } : null,
};
process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
