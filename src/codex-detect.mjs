import { createHash } from 'node:crypto';

function hash(value, length = 24) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, length);
}

export function fingerprintAccount(accountId) {
  return hash(`codex-reset-notifier:${String(accountId)}`);
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeWindow(rawWindow, slot) {
  if (!rawWindow || typeof rawWindow !== 'object') return null;
  const usedPercent = finiteNumber(rawWindow.usedPercent);
  if (usedPercent === null) return null;
  const durationMins = finiteNumber(rawWindow.windowDurationMins);
  const resetsAt = finiteNumber(rawWindow.resetsAt);
  return {
    slot,
    durationMins,
    usedPercent,
    resetsAt,
  };
}

export function normalizeCodexSnapshot(raw, observedAtMs = Date.now()) {
  if (!raw || typeof raw !== 'object') throw new Error('Codex 返回了空读数');
  const bucket = raw.rateLimitsByLimitId?.codex
    || (raw.rateLimits && (!raw.rateLimits.limitId || raw.rateLimits.limitId === 'codex') ? raw.rateLimits : null);
  if (!bucket) throw new Error('Codex 读数中没有 codex 额度桶');

  const windows = {};
  for (const slot of ['primary', 'secondary']) {
    const normalized = normalizeWindow(bucket[slot], slot);
    if (!normalized) continue;
    const key = normalized.durationMins !== null ? `m:${normalized.durationMins}` : `slot:${slot}`;
    windows[key] = normalized;
  }
  if (Object.keys(windows).length === 0) throw new Error('Codex 读数中没有可用的额度窗口');

  let credits = null;
  if (raw.rateLimitResetCredits && typeof raw.rateLimitResetCredits === 'object') {
    const availableCount = finiteNumber(raw.rateLimitResetCredits.availableCount);
    if (availableCount !== null && availableCount >= 0) {
      const details = Array.isArray(raw.rateLimitResetCredits.credits)
        ? raw.rateLimitResetCredits.credits
          .filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.id)
          .map((item) => ({
            id: item.id,
            status: typeof item.status === 'string' ? item.status : 'unknown',
            grantedAt: finiteNumber(item.grantedAt),
            expiresAt: finiteNumber(item.expiresAt),
            title: typeof item.title === 'string' ? item.title : null,
            description: typeof item.description === 'string' ? item.description : null,
            resetType: typeof item.resetType === 'string' ? item.resetType : null,
          }))
        : null;
      credits = { availableCount, details };
    }
  }

  return {
    accountId: typeof raw.accountId === 'string' && raw.accountId ? raw.accountId : null,
    planType: bucket.planType ?? null,
    ordinaryUsageAllowed: typeof raw.ordinaryUsageAllowed === 'boolean' ? raw.ordinaryUsageAllowed : null,
    windows,
    credits,
    observedAtMs,
  };
}

function makeCreditAlert(profile, observedAtMs, payload, suffix) {
  const eventKey = suffix || `${observedAtMs}`;
  return {
    id: `codex:credit:${profile}:${hash(eventKey, 32)}`,
    type: 'credit-granted',
    createdAt: new Date(observedAtMs).toISOString(),
    payload,
  };
}

function makeAutoResetAlert(profile, observedAtMs, windows) {
  const material = `${observedAtMs}|${windows.map((item) => `${item.key}:${item.oldResetsAt}:${item.newResetsAt}`).sort().join('|')}`;
  return {
    id: `codex:auto-reset:${profile}:${hash(material, 32)}`,
    type: 'auto-reset',
    createdAt: new Date(observedAtMs).toISOString(),
    payload: { windows },
  };
}

/**
 * Mutates `state.accounts` and returns events discovered from one complete snapshot.
 * The first observation of an account is always a silent baseline.
 */
export function observeCodex(state, snapshot, policy, observedAtMs = snapshot.observedAtMs ?? Date.now()) {
  if (!snapshot?.accountId) {
    const error = new Error('Codex 读数缺少账户标识，无法安全区分账户');
    error.code = 'CODEX_ACCOUNT_ID_MISSING';
    throw error;
  }
  if (!state.accounts || typeof state.accounts !== 'object') state.accounts = {};
  const profile = fingerprintAccount(snapshot.accountId);
  const nowIso = new Date(observedAtMs).toISOString();
  const events = [];
  const previous = state.accounts[profile];

  const currentCredits = snapshot.credits
    ? {
      availableCount: snapshot.credits.availableCount,
      ids: snapshot.credits.details ? snapshot.credits.details.map((item) => item.id).sort() : null,
      detailsKnown: Boolean(snapshot.credits.details),
    }
    : null;
  const currentWindows = Object.fromEntries(Object.entries(snapshot.windows).map(([key, item]) => [key, { ...item }]));

  if (!previous) {
    state.accounts[profile] = {
      initializedAt: nowIso,
      lastObservedAt: nowIso,
      planType: snapshot.planType,
      credits: currentCredits,
      windows: currentWindows,
    };
    return { profile, baseline: true, events };
  }

  if (snapshot.credits && previous.credits) {
    const current = snapshot.credits;
    const old = previous.credits;
    const oldIds = Array.isArray(old.ids) ? new Set(old.ids) : null;
    const newDetails = current.details ? current.details.filter((item) => !oldIds || !oldIds.has(item.id)) : [];
    const countDelta = current.availableCount - Number(old.availableCount || 0);

    if (oldIds && newDetails.length > 0) {
      const ids = newDetails.map((item) => item.id).sort();
      const shown = newDetails.length;
      const count = Math.max(countDelta, shown);
      events.push(makeCreditAlert(profile, observedAtMs, {
        count,
        atLeast: countDelta > shown,
        countOnly: false,
        availableCount: current.availableCount,
        previousAvailableCount: old.availableCount,
        credits: newDetails.map((item) => ({
          idHash: hash(item.id, 12),
          status: item.status,
          grantedAt: item.grantedAt,
          expiresAt: item.expiresAt,
        })),
      }, ids.join('+')));
    } else if (countDelta > 0) {
      events.push(makeCreditAlert(profile, observedAtMs, {
        count: countDelta,
        atLeast: false,
        countOnly: true,
        availableCount: current.availableCount,
        previousAvailableCount: old.availableCount,
        credits: [],
      }, `${old.availableCount}->${current.availableCount}@${Math.floor(observedAtMs / 1000)}`));
    }
  }

  if (policy?.enabled) {
    const changed = [];
    const nowSeconds = observedAtMs / 1000;
    for (const [key, current] of Object.entries(snapshot.windows)) {
      const old = previous.windows?.[key];
      if (!old) continue;
      const oldReset = finiteNumber(old.resetsAt);
      const newReset = finiteNumber(current.resetsAt);
      if (oldReset === null || newReset === null) continue;
      const stillBeforeScheduledReset = oldReset - nowSeconds > policy.earlyToleranceSeconds;
      const droppedEnough = Number(old.usedPercent) - Number(current.usedPercent) >= policy.minDropPoints;
      const wasUsedEnough = Number(old.usedPercent) >= policy.minBeforeUsedPercent;
      const landedLow = Number(current.usedPercent) <= policy.maxAfterUsedPercent;
      const resetDidNotMoveBack = newReset >= oldReset - policy.resetTimeJitterSeconds;
      if (stillBeforeScheduledReset && droppedEnough && wasUsedEnough && landedLow && resetDidNotMoveBack) {
        changed.push({
          key,
          durationMins: current.durationMins,
          beforeUsedPercent: Number(old.usedPercent),
          afterUsedPercent: Number(current.usedPercent),
          oldResetsAt: oldReset,
          newResetsAt: newReset,
          resetTimeChanged: Math.abs(newReset - oldReset) > policy.resetTimeJitterSeconds,
        });
      }
    }
    if (changed.length > 0) events.push(makeAutoResetAlert(profile, observedAtMs, changed));
  }

  previous.lastObservedAt = nowIso;
  previous.planType = snapshot.planType;
  // Keep the last known ID set if the backend temporarily omits detail rows.
  if (currentCredits) {
    previous.credits = {
      availableCount: currentCredits.availableCount,
      ids: currentCredits.ids ?? (Array.isArray(previous.credits?.ids) ? previous.credits.ids : null),
      detailsKnown: currentCredits.detailsKnown,
    };
  }
  previous.windows = currentWindows;
  return { profile, baseline: false, events };
}
