import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NotifierApp } from '../src/app.mjs';
import { loadState } from '../src/state.mjs';

const START = Date.parse('2026-12-29T12:00:00.000Z');
const START_SECONDS = Math.floor(START / 1000);

function snapshot({ availableCount = 0, credits = [], primaryUsed = 70, primaryReset = START_SECONDS + 3600 } = {}) {
  const bucket = {
    limitId: 'codex',
    planType: 'plus',
    primary: { usedPercent: primaryUsed, windowDurationMins: 300, resetsAt: primaryReset },
    secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: START_SECONDS + 3 * 86400 },
  };
  return {
    accountId: 'acct-test',
    rateLimits: bucket,
    rateLimitsByLimitId: { codex: bucket },
    rateLimitResetCredits: { availableCount, credits },
  };
}

function tiboEvent(overrides = {}) {
  return {
    id: 't-1',
    type: 'reset',
    announced_at: '2026-12-29T10:00:00.000Z',
    summary: 'Reset lands tomorrow',
    url: 'https://x.com/thsottiaux/status/t-1',
    preview: true,
    confirmed: false,
    announcement_state: 'hinted',
    observation_result: 'unknown',
    ...overrides,
  };
}

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-reset-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clock = { now: START };
  const config = {
    displayTimeZone: 'Asia/Shanghai',
    codex: {
      enabled: true,
      requestTimeoutMs: 30000,
      pollIntervalSeconds: 45,
      autoReset: {
        enabled: true,
        minBeforeUsedPercent: 10,
        minDropPoints: 10,
        maxAfterUsedPercent: 35,
        earlyToleranceSeconds: 120,
        resetTimeJitterSeconds: 120,
      },
    },
    tibo: { enabled: true, includeHints: true, includeTypes: ['reset', 'credits'] },
    qq: { enabled: true, retryBaseSeconds: 15, retryMaxSeconds: 300 },
    health: { codexFailureAlertAfter: 2, notifyOnFailure: true, failureReminderMinutes: 360 },
    storage: { stateFile: path.join(dir, 'state.json') },
    ...overrides,
  };
  let codexRaw = snapshot();
  let tiboRaw = { updated_at: new Date(START).toISOString(), events: [tiboEvent({ id: 'baseline' })] };
  const sent = [];
  const sender = {
    attempts: 0,
    failNext: false,
    async sendPrivateText(text) {
      this.attempts += 1;
      if (this.failNext) {
        this.failNext = false;
        throw new Error('OneBot send_private_msg 连接失败（ECONNREFUSED）');
      }
      sent.push(text);
      return { messageId: `msg-${sent.length}` };
    },
  };
  const app = new NotifierApp({
    config,
    state: loadState(config.storage.stateFile, START),
    codexReader: async () => codexRaw,
    tiboFetcher: async () => tiboRaw,
    qqSender: sender,
    clock: () => clock.now,
  });
  return {
    dir,
    config,
    clock,
    app,
    sender,
    sent,
    setCodexRaw(value) { codexRaw = value; },
    setTiboRaw(value) { tiboRaw = value; },
  };
}

test('baseline is silent; a new card is queued once and delivered after a retry', async (t) => {
  const f = fixture(t);
  await f.app.scanCodex();
  await f.app.scanTibo();
  await f.app.flushOutbox();
  assert.equal(f.app.state.outbox.length, 0);
  assert.equal(f.sender.attempts, 0);

  f.clock.now += 45000;
  f.setCodexRaw(snapshot({
    availableCount: 1,
    credits: [{ id: 'card-real', status: 'available', grantedAt: START_SECONDS + 10, expiresAt: START_SECONDS + 7 * 86400 }],
  }));
  const scan = await f.app.scanCodex();
  assert.equal(scan.queued, 1);
  assert.equal(f.app.state.outbox.length, 1);
  assert.match(f.app.state.outbox[0].text, /检测到重置卡到账/);
  assert.match(f.app.state.outbox[0].text, /新增：1 张/);
  assert.match(f.app.state.outbox[0].text, /最早到期/);

  f.sender.failNext = true;
  const failed = await f.app.flushOutbox();
  assert.equal(failed.sent, 0);
  assert.equal(f.app.state.outbox[0].attempts, 1);
  assert.equal(f.app.state.outbox[0].nextAttemptAtMs, f.clock.now + 15000);
  assert.equal(loadState(f.config.storage.stateFile, f.clock.now).outbox.length, 1);

  const tooEarly = await f.app.flushOutbox();
  assert.equal(tooEarly.sent, 0);
  assert.equal(f.sender.attempts, 1);
  f.clock.now += 15001;
  const retried = await f.app.flushOutbox();
  assert.equal(retried.sent, 1);
  assert.equal(f.app.state.outbox.length, 0);
  assert.equal(f.app.state.stats.messagesSent, 1);
  assert.equal(f.sent.length, 1);
  assert.match(Object.keys(f.app.state.delivered)[0], /^codex:credit:/);
  assert.equal(Object.values(f.app.state.delivered)[0].messageId, 'msg-1');

  f.clock.now += 45000;
  const repeated = await f.app.scanCodex();
  assert.equal(repeated.queued, 0);
  assert.equal(f.app.state.outbox.length, 0);
});

test('delivered state survives a restart and suppresses replay of the same card', async (t) => {
  const f = fixture(t);
  await f.app.scanCodex();
  f.clock.now += 45000;
  const cardRaw = snapshot({ availableCount: 1, credits: [{ id: 'persisted-card', status: 'available', grantedAt: START_SECONDS + 1 }] });
  f.setCodexRaw(cardRaw);
  await f.app.scanCodex();
  await f.app.flushOutbox();
  assert.equal(f.sent.length, 1);

  const restarted = new NotifierApp({
    config: f.config,
    state: loadState(f.config.storage.stateFile, f.clock.now),
    codexReader: async () => cardRaw,
    tiboFetcher: async () => ({ updated_at: new Date().toISOString(), events: [] }),
    qqSender: f.sender,
    clock: () => f.clock.now,
  });
  assert.equal(Object.keys(restarted.state.delivered).length, 1);
  await restarted.scanCodex();
  await restarted.flushOutbox();
  assert.equal(f.sent.length, 1);
  assert.equal(restarted.state.outbox.length, 0);
});

test('Tibo hint and later announcement produce clearly labelled messages', async (t) => {
  const f = fixture(t);
  await f.app.scanTibo();
  f.clock.now += 60000;
  f.setTiboRaw({ updated_at: new Date(f.clock.now).toISOString(), events: [tiboEvent({ id: 'new-reset' })] });
  await f.app.scanTibo();
  await f.app.flushOutbox();
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0], /预告\/暗示/);
  assert.match(f.sent[0], /不等于你的账户已经到账/);

  f.clock.now += 60000;
  f.setTiboRaw({
    updated_at: new Date(f.clock.now).toISOString(),
    events: [tiboEvent({ id: 'new-reset', preview: false, confirmed: true, announcement_state: 'announced' })],
  });
  await f.app.scanTibo();
  await f.app.flushOutbox();
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1], /状态更新/);
  assert.match(f.sent[1], /Tibo 宣布 Codex 额度重置/);
});

test('repeated Codex failures enqueue one health alert per episode and recovery resets the counter', async (t) => {
  const f = fixture(t);
  let shouldFail = true;
  const originalReader = f.app.codexReader;
  f.app.codexReader = async () => {
    if (shouldFail) throw new Error('token=secret-value failed');
    return originalReader();
  };
  await f.app.scanCodex();
  assert.equal(f.app.state.health.codex.consecutiveFailures, 1);
  assert.equal(f.app.state.outbox.length, 0);
  f.clock.now += 45000;
  await f.app.scanCodex();
  assert.equal(f.app.state.health.codex.consecutiveFailures, 2);
  assert.equal(f.app.state.outbox.length, 1);
  assert.match(f.app.state.outbox[0].text, /连续读取失败 2 次/);
  assert.equal(f.app.state.outbox[0].text.includes('secret-value'), false);

  f.clock.now += 45000;
  await f.app.scanCodex();
  assert.equal(f.app.state.outbox.length, 1);
  shouldFail = false;
  await f.app.scanCodex();
  assert.equal(f.app.state.health.codex.consecutiveFailures, 0);
  assert.equal(f.app.state.health.codex.failureSince, null);
});
