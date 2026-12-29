import fs from 'node:fs';
import path from 'node:path';

export const STATE_VERSION = 1;

export function emptyState(nowMs = Date.now()) {
  return {
    version: STATE_VERSION,
    createdAt: new Date(nowMs).toISOString(),
    accounts: {},
    tibo: {
      initialized: false,
      records: {},
      lastUpdatedAt: null,
      lastFetchedAt: null,
    },
    outbox: [],
    delivered: {},
    health: {
      codex: {
        consecutiveFailures: 0,
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastError: null,
        failureSince: null,
        lastAlertAt: null,
      },
      tibo: {
        consecutiveFailures: 0,
        lastAttemptAt: null,
        lastSuccessAt: null,
        lastError: null,
      },
    },
    stats: {
      codexPolls: 0,
      tiboPolls: 0,
      eventsQueued: 0,
      messagesSent: 0,
      sendFailures: 0,
    },
  };
}

function normalizeLoaded(parsed, nowMs) {
  const base = emptyState(nowMs);
  if (!parsed || typeof parsed !== 'object') return base;
  return {
    ...base,
    ...parsed,
    accounts: parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {},
    tibo: { ...base.tibo, ...(parsed.tibo || {}), records: parsed.tibo?.records && typeof parsed.tibo.records === 'object' ? parsed.tibo.records : {} },
    outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
    delivered: parsed.delivered && typeof parsed.delivered === 'object' ? parsed.delivered : {},
    health: {
      codex: { ...base.health.codex, ...(parsed.health?.codex || {}) },
      tibo: { ...base.health.tibo, ...(parsed.health?.tibo || {}) },
    },
    stats: { ...base.stats, ...(parsed.stats || {}) },
  };
}

export function loadState(stateFile, nowMs = Date.now()) {
  if (!fs.existsSync(stateFile)) return emptyState(nowMs);
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, ''));
    if (parsed.version !== STATE_VERSION) {
      throw new Error(`不支持的状态版本 ${parsed.version}`);
    }
    return normalizeLoaded(parsed, nowMs);
  } catch (error) {
    const backup = `${stateFile}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(stateFile, backup); } catch { /* best-effort backup */ }
    throw new Error(`读取状态失败，已保留损坏副本 ${path.basename(backup)}：${error.message}`);
  }
}

export function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    fs.renameSync(temp, file);
  } finally {
    try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch { /* best effort */ }
  }
}

export function saveState(stateFile, state) {
  atomicWriteJson(stateFile, state);
}

export function pruneLedgers(state, { maxDelivered = 800, maxTiboRecords = 400 } = {}) {
  const deliveredEntries = Object.entries(state.delivered);
  if (deliveredEntries.length > maxDelivered) {
    deliveredEntries.sort((a, b) => String(b[1]?.sentAt || '').localeCompare(String(a[1]?.sentAt || '')));
    state.delivered = Object.fromEntries(deliveredEntries.slice(0, maxDelivered));
  }
  const tiboEntries = Object.entries(state.tibo.records);
  if (tiboEntries.length > maxTiboRecords) {
    tiboEntries.sort((a, b) => String(b[1]?.announcedAt || '').localeCompare(String(a[1]?.announcedAt || '')));
    state.tibo.records = Object.fromEntries(tiboEntries.slice(0, maxTiboRecords));
  }
}

export function pidAlive(pid) {
  const number = Number(pid);
  if (!Number.isInteger(number) || number <= 0) return false;
  try {
    process.kill(number, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function acquireLock(lockFile, startedAt = new Date().toISOString()) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt }), 'utf8');
      fs.closeSync(fd);
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let oldPid = null;
      try { oldPid = Number(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid); } catch { /* stale or malformed */ }
      if (pidAlive(oldPid)) return false;
      try { fs.unlinkSync(lockFile); } catch { /* another contender may have removed or replaced it */ }
    }
  }
  return false;
}

export function releaseLock(lockFile, pid = process.pid) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (Number(parsed.pid) === Number(pid)) fs.unlinkSync(lockFile);
  } catch { /* already absent or owned by someone else */ }
}
