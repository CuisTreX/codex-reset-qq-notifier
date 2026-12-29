import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyTiboEvent, normalizeTiboResponse, observeTibo } from '../src/tibo.mjs';

const NOW = Date.parse('2026-12-29T12:00:00.000Z');
const CONFIG = { includeHints: true, includeTypes: ['reset', 'credits'] };

function event(overrides = {}) {
  return {
    id: '1001',
    type: 'reset',
    announced_at: '2026-12-29T10:00:00.000Z',
    summary: 'We will reset again tomorrow',
    url: 'https://x.com/thsottiaux/status/1001',
    preview: true,
    confirmed: false,
    announcement_state: 'hinted',
    observation_result: 'unknown',
    reset_verification_status: 'pending',
    ...overrides,
  };
}

function payload(events) {
  return normalizeTiboResponse({ updated_at: new Date(NOW).toISOString(), events });
}

test('normalizes tracker events and classifies hint, announcement and observed stages', () => {
  const parsed = payload([event()]);
  assert.equal(parsed.events[0].id, '1001');
  assert.equal(classifyTiboEvent(parsed.events[0]).phase, 'hint');
  assert.equal(classifyTiboEvent({ ...parsed.events[0], preview: false, announcementState: 'announced', confirmed: true }).phase, 'announced');
  assert.equal(classifyTiboEvent({ ...parsed.events[0], preview: false, confirmed: true, observationResult: 'reset_observed' }).phase, 'observed');
  assert.equal(classifyTiboEvent({ ...parsed.events[0], preview: false, confirmed: false, announcementState: 'none' }).phase, 'mention');
  assert.throws(() => normalizeTiboResponse({}), /格式无效/);
});

test('first timeline fetch is a silent baseline and existing history is never replayed', () => {
  const state = {};
  const first = observeTibo(state, payload([event({ id: 'old' }), event({ id: 'older', announced_at: '2026-12-28T00:00:00.000Z' })]), CONFIG, NOW);
  assert.equal(first.baseline, true);
  assert.equal(first.events.length, 0);
  assert.equal(Object.keys(state.tibo.records).length, 2);
  const second = observeTibo(state, payload([event({ id: 'old' })]), CONFIG, NOW + 60000);
  assert.equal(second.events.length, 0);
});

test('new Tibo hint is queued once and later stage upgrades are emitted separately', () => {
  const state = {};
  observeTibo(state, payload([event({ id: 'baseline' })]), CONFIG, NOW);
  const hint = observeTibo(state, payload([event({ id: 'baseline' }), event({ id: 'new' })]), CONFIG, NOW + 60000);
  assert.equal(hint.events.length, 1);
  assert.equal(hint.events[0].id, 'tibo:new:hint');
  assert.equal(hint.events[0].payload.phase, 'hint');
  assert.equal(hint.events[0].payload.isUpdate, false);
  assert.equal(observeTibo(state, payload([event({ id: 'new' })]), CONFIG, NOW + 120000).events.length, 0);

  const announcedEvent = event({ id: 'new', preview: false, confirmed: true, announcement_state: 'announced' });
  const announced = observeTibo(state, payload([announcedEvent]), CONFIG, NOW + 180000);
  assert.equal(announced.events.length, 1);
  assert.equal(announced.events[0].id, 'tibo:new:announced');
  assert.equal(announced.events[0].payload.isUpdate, true);

  const observedEvent = event({ id: 'new', preview: false, confirmed: true, announcement_state: 'announced', observation_result: 'reset_observed' });
  const observed = observeTibo(state, payload([observedEvent]), CONFIG, NOW + 240000);
  assert.equal(observed.events.length, 1);
  assert.equal(observed.events[0].id, 'tibo:new:observed');
});

test('hints can be muted without losing the record needed for a later announcement', () => {
  const state = {};
  const noHints = { ...CONFIG, includeHints: false };
  observeTibo(state, payload([event({ id: 'baseline' })]), noHints, NOW);
  assert.equal(observeTibo(state, payload([event({ id: 'hint-only' })]), noHints, NOW + 60000).events.length, 0);
  const announcedEvent = event({ id: 'hint-only', preview: false, confirmed: true, announcement_state: 'announced' });
  const result = observeTibo(state, payload([announcedEvent]), noHints, NOW + 120000);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].payload.phase, 'announced');
});

test('non reset/credit types do not produce alerts', () => {
  const state = {};
  observeTibo(state, payload([event({ id: 'baseline' })]), CONFIG, NOW);
  const result = observeTibo(state, payload([event({ id: 'promo', type: 'promo' })]), CONFIG, NOW + 60000);
  assert.equal(result.events.length, 0);
});

test('credit posts keep their own type for message wording', () => {
  const state = {};
  observeTibo(state, payload([event({ id: 'baseline' })]), CONFIG, NOW);
  const result = observeTibo(state, payload([event({ id: 'credit-1', type: 'credits', preview: false, confirmed: true, announcement_state: 'announced', summary: 'A reset card for everyone' })]), CONFIG, NOW + 60000);
  assert.equal(result.events[0].payload.eventType, 'credits');
  assert.equal(result.events[0].payload.phase, 'announced');
});
