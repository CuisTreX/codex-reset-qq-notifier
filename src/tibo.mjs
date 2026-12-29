function text(value, max = 500) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function httpUrl(value) {
  try {
    const url = new URL(String(value));
    return ['https:', 'http:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

export function normalizeTiboResponse(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.events)) {
    throw new Error('Tibo 时间线返回格式无效');
  }
  return {
    updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    events: raw.events
      .filter((event) => event && typeof event === 'object' && event.id !== undefined && event.id !== null)
      .map((event) => ({
        id: String(event.id),
        type: text(event.type, 32).toLowerCase(),
        group: text(event.group, 32).toLowerCase(),
        announcedAt: typeof event.announced_at === 'string' ? event.announced_at : null,
        effectiveAt: typeof event.effective_at === 'string' ? event.effective_at : null,
        summary: text(event.summary, 1000),
        url: httpUrl(event.url),
        preview: event.preview === true,
        confirmed: event.confirmed === true,
        announcementState: text(event.announcement_state, 32).toLowerCase(),
        observationResult: text(event.observation_result, 64).toLowerCase(),
        verificationStatus: text(event.reset_verification_status, 64).toLowerCase(),
        bankedGrant: event.banked_grant === true,
        scope: text(event.scope, 32).toLowerCase(),
      })),
  };
}

export function classifyTiboEvent(event) {
  let phase;
  if (event.observationResult === 'reset_observed') phase = 'observed';
  else if (event.preview || ['hinted', 'hint'].includes(event.announcementState)) phase = 'hint';
  else if (event.confirmed || ['announced', 'confirmed'].includes(event.announcementState)) phase = 'announced';
  else phase = 'mention';
  const rank = { mention: 1, hint: 1, announced: 2, observed: 3 }[phase];
  return { phase, rank };
}

function shouldNotify(event, classification, config) {
  if (!config.includeTypes.includes(event.type)) return false;
  if (['hint', 'mention'].includes(classification.phase) && !config.includeHints) return false;
  return true;
}

/**
 * First successful fetch is a silent baseline. Later fetches enqueue new events
 * and material stage upgrades (hint → announced → observed).
 */
export function observeTibo(state, payload, config, nowMs = Date.now()) {
  if (!state.tibo || typeof state.tibo !== 'object') {
    state.tibo = { initialized: false, records: {} };
  }
  if (!state.tibo.records || typeof state.tibo.records !== 'object') state.tibo.records = {};
  const nowIso = new Date(nowMs).toISOString();
  state.tibo.lastFetchedAt = nowIso;
  state.tibo.lastUpdatedAt = payload.updatedAt;
  const events = [];
  const baseline = !state.tibo.initialized;

  const sorted = [...payload.events].sort((a, b) => String(a.announcedAt || '').localeCompare(String(b.announcedAt || '')));
  for (const event of sorted) {
    const classification = classifyTiboEvent(event);
    const previous = state.tibo.records[event.id];
    const record = {
      type: event.type,
      phase: classification.phase,
      announcedAt: event.announcedAt,
      firstSeenAt: previous?.firstSeenAt || nowIso,
      lastSeenAt: nowIso,
      // Keep the highest stage ever seen so a temporarily downgraded upstream
      // record cannot replay the same announcement later.
      rank: Math.max(Number(previous?.rank || 0), classification.rank),
    };
    state.tibo.records[event.id] = record;
    if (baseline || event.type === 'ignored') continue;

    const isNew = !previous;
    const isUpgrade = previous && classification.rank > Number(previous.rank || 0);
    if (!(isNew || isUpgrade) || !shouldNotify(event, classification, config)) continue;
    events.push({
      id: `tibo:${event.id}:${classification.phase}`,
      type: 'tibo',
      createdAt: nowIso,
      payload: {
        trackerEventId: event.id,
        eventType: event.type,
        phase: classification.phase,
        isUpdate: Boolean(isUpgrade),
        announcedAt: event.announcedAt,
        summary: event.summary,
        url: event.url,
        preview: event.preview,
        confirmed: event.confirmed,
        announcementState: event.announcementState,
        observationResult: event.observationResult,
        bankedGrant: event.bankedGrant,
        scope: event.scope,
      },
    });
  }
  state.tibo.initialized = true;
  return { baseline, events };
}
