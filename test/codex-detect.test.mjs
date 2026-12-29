import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCodexSnapshot, observeCodex } from '../src/codex-detect.mjs';

const NOW = Date.parse('2026-12-29T12:00:00.000Z');
const NOW_SECONDS = Math.floor(NOW / 1000);
const POLICY = {
  enabled: true,
  minBeforeUsedPercent: 10,
  minDropPoints: 10,
  maxAfterUsedPercent: 35,
  earlyToleranceSeconds: 120,
  resetTimeJitterSeconds: 120,
};

function rawSnapshot({
  accountId = 'acct-A',
  primaryUsed = 70,
  weeklyUsed = 50,
  primaryReset = NOW_SECONDS + 3600,
  weeklyReset = NOW_SECONDS + 3 * 86400,
  availableCount = 0,
  credits = [],
} = {}) {
  const bucket = {
    limitId: 'codex',
    planType: 'plus',
    primary: { usedPercent: primaryUsed, windowDurationMins: 300, resetsAt: primaryReset },
    secondary: { usedPercent: weeklyUsed, windowDurationMins: 10080, resetsAt: weeklyReset },
  };
  return {
    accountId,
    ordinaryUsageAllowed: true,
    rateLimits: bucket,
    rateLimitsByLimitId: { codex: bucket },
    rateLimitResetCredits: { availableCount, credits },
  };
}

function observe(state, raw, nowMs, policy = POLICY) {
  return observeCodex(state, normalizeCodexSnapshot(raw, nowMs), policy, nowMs);
}

test('normalizes the codex bucket and both windows without relying on slot order', () => {
  const raw = rawSnapshot();
  raw.rateLimitsByLimitId.codex.primary = { usedPercent: 40, windowDurationMins: 10080, resetsAt: NOW_SECONDS + 700000 };
  raw.rateLimitsByLimitId.codex.secondary = { usedPercent: 12, windowDurationMins: 300, resetsAt: NOW_SECONDS + 1000 };
  const snapshot = normalizeCodexSnapshot(raw, NOW);
  assert.deepEqual(Object.keys(snapshot.windows).sort(), ['m:10080', 'm:300']);
  assert.equal(snapshot.windows['m:300'].usedPercent, 12);
  assert.equal(snapshot.windows['m:10080'].usedPercent, 40);
  assert.equal(snapshot.credits.availableCount, 0);
  assert.deepEqual(snapshot.credits.details, []);
});

test('first observation is a silent baseline and the raw account id is not persisted', () => {
  const state = { accounts: {} };
  const result = observe(state, rawSnapshot({ availableCount: 1, credits: [{ id: 'old-card', grantedAt: NOW_SECONDS - 100, status: 'available' }] }), NOW);
  assert.equal(result.baseline, true);
  assert.equal(result.events.length, 0);
  assert.equal(JSON.stringify(state).includes('acct-A'), false);
});

test('new credit id alerts once even when the available count stays the same', () => {
  const state = { accounts: {} };
  observe(state, rawSnapshot({ availableCount: 1, credits: [{ id: 'card-old', grantedAt: NOW_SECONDS - 100, status: 'available' }] }), NOW);
  const replacement = rawSnapshot({
    availableCount: 1,
    credits: [{ id: 'card-new', grantedAt: NOW_SECONDS + 40, expiresAt: NOW_SECONDS + 7 * 86400, status: 'available' }],
  });
  const first = observe(state, replacement, NOW + 45000);
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].type, 'credit-granted');
  assert.equal(first.events[0].payload.count, 1);
  assert.equal(first.events[0].payload.atLeast, false);
  assert.equal(first.events[0].payload.availableCount, 1);
  assert.equal(first.events[0].payload.credits[0].expiresAt, NOW_SECONDS + 7 * 86400);
  const second = observe(state, replacement, NOW + 95000);
  assert.equal(second.events.length, 0);
});

test('redeeming or losing a card does not trigger a new grant alert', () => {
  const state = { accounts: {} };
  observe(state, rawSnapshot({ availableCount: 1, credits: [{ id: 'card-old', grantedAt: NOW_SECONDS - 100, status: 'available' }] }), NOW);
  const afterUse = observe(state, rawSnapshot({ availableCount: 0, credits: [] }), NOW + 45000);
  assert.equal(afterUse.events.length, 0);
});

test('count-only inventory detects an increase and avoids replaying old IDs when details later appear', () => {
  const state = { accounts: {} };
  observe(state, rawSnapshot({ availableCount: 0, credits: null }), NOW);
  const countOnly = observe(state, rawSnapshot({ availableCount: 1, credits: null }), NOW + 45000);
  assert.equal(countOnly.events.length, 1);
  assert.equal(countOnly.events[0].payload.countOnly, true);
  assert.equal(countOnly.events[0].payload.count, 1);
  assert.equal(observe(state, rawSnapshot({ availableCount: 1, credits: [] }), NOW + 90000).events.length, 0);

  const next = rawSnapshot({ availableCount: 2, credits: [{ id: 'new-detail', grantedAt: NOW_SECONDS + 100, status: 'available' }] });
  state.accounts[Object.keys(state.accounts)[0]].credits.ids = ['hidden-old'];
  const detail = observe(state, next, NOW + 135000);
  assert.equal(detail.events.length, 1);
  assert.equal(detail.events[0].payload.credits.length, 1);
});

test('early substantial drop before resetsAt is detected as auto reset and does not repeat', () => {
  const state = { accounts: {} };
  observe(state, rawSnapshot({ primaryUsed: 82, primaryReset: NOW_SECONDS + 3600 }), NOW);
  const late = NOW + 45000;
  const resetAt = Math.floor(late / 1000) + 18000;
  const changed = rawSnapshot({ primaryUsed: 2, primaryReset: resetAt, weeklyUsed: 50 });
  const first = observe(state, changed, late);
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].type, 'auto-reset');
  assert.equal(first.events[0].payload.windows[0].durationMins, 300);
  assert.equal(first.events[0].payload.windows[0].beforeUsedPercent, 82);
  assert.equal(first.events[0].payload.windows[0].afterUsedPercent, 2);
  assert.equal(first.events[0].payload.windows[0].resetTimeChanged, true);
  assert.equal(observe(state, changed, late + 45000).events.length, 0);
});

test('a drop before the scheduled reset is still detected when reset time remains unchanged', () => {
  const state = { accounts: {} };
  const reset = NOW_SECONDS + 3600;
  observe(state, rawSnapshot({ primaryUsed: 70, primaryReset: reset }), NOW);
  const result = observe(state, rawSnapshot({ primaryUsed: 1, primaryReset: reset }), NOW + 30000);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].payload.windows[0].resetTimeChanged, false);
});

test('normal scheduled rollover is ignored', () => {
  const state = { accounts: {} };
  const oldReset = NOW_SECONDS + 60;
  observe(state, rawSnapshot({ primaryUsed: 88, primaryReset: oldReset }), NOW);
  const later = NOW + 600000;
  const afterNaturalRefresh = rawSnapshot({ primaryUsed: 1, primaryReset: Math.floor(later / 1000) + 18000 });
  assert.equal(observe(state, afterNaturalRefresh, later).events.length, 0);
});

test('small drops and reset times pulled backwards are not labelled as extra resets', () => {
  const state = { accounts: {} };
  const reset = NOW_SECONDS + 3600;
  observe(state, rawSnapshot({ primaryUsed: 30, primaryReset: reset }), NOW);
  assert.equal(observe(state, rawSnapshot({ primaryUsed: 24, primaryReset: reset + 60 }), NOW + 30000).events.length, 0);
  assert.equal(observe(state, rawSnapshot({ primaryUsed: 24, primaryReset: reset }), NOW + 30000).events.length, 0);
  const backward = rawSnapshot({ primaryUsed: 1, primaryReset: reset - 600 });
  assert.equal(observe(state, backward, NOW + 60000).events.length, 0);
});

test('both changed windows are grouped into one event', () => {
  const state = { accounts: {} };
  observe(state, rawSnapshot({ primaryUsed: 80, weeklyUsed: 90 }), NOW);
  const late = NOW + 30000;
  const raw = rawSnapshot({
    primaryUsed: 0,
    weeklyUsed: 0,
    primaryReset: Math.floor(late / 1000) + 18000,
    weeklyReset: Math.floor(late / 1000) + 7 * 86400,
  });
  const result = observe(state, raw, late);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].payload.windows.length, 2);
});

test('switching accounts starts a new silent baseline instead of comparing inventories', () => {
  const state = { accounts: {} };
  observe(state, rawSnapshot({ accountId: 'acct-A', availableCount: 0 }), NOW);
  const other = rawSnapshot({ accountId: 'acct-B', availableCount: 3, credits: [{ id: 'b1', grantedAt: NOW_SECONDS, status: 'available' }] });
  const result = observe(state, other, NOW + 45000);
  assert.equal(result.baseline, true);
  assert.equal(result.events.length, 0);
  assert.equal(Object.keys(state.accounts).length, 2);
});

test('missing account id is rejected rather than mixing snapshots', () => {
  assert.throws(() => observe({ accounts: {} }, { ...rawSnapshot(), accountId: null }, NOW), /账户标识/);
});
