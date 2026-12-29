import { normalizeCodexSnapshot, observeCodex } from './codex-detect.mjs';
import { formatEvent, formatHealthAlert } from './format.mjs';
import { sanitizeText } from './logger.mjs';
import { pruneLedgers, saveState } from './state.mjs';
import { normalizeTiboResponse, observeTibo } from './tibo.mjs';

const NO_OP_LOGGER = Object.freeze({ info() {}, warn() {}, error() {} });

export class NotifierApp {
  constructor({
    config,
    state,
    codexReader,
    tiboFetcher,
    qqSender = null,
    logger = NO_OP_LOGGER,
    clock = () => Date.now(),
  }) {
    this.config = config;
    this.state = state;
    this.codexReader = codexReader;
    this.tiboFetcher = tiboFetcher;
    this.qqSender = qqSender;
    this.logger = logger;
    this.clock = clock;
  }

  persist() {
    pruneLedgers(this.state);
    saveState(this.config.storage.stateFile, this.state);
  }

  enqueue(event, text = formatEvent(event, { timeZone: this.config.displayTimeZone })) {
    if (!text || !event?.id) return false;
    if (this.state.delivered[event.id] || this.state.outbox.some((item) => item.eventId === event.id)) return false;
    const nowMs = this.clock();
    this.state.outbox.push({
      id: event.id,
      eventId: event.id,
      type: event.type,
      text,
      createdAt: new Date(nowMs).toISOString(),
      attempts: 0,
      nextAttemptAtMs: nowMs,
      lastAttemptAt: null,
      lastError: null,
      messageId: null,
    });
    this.state.stats.eventsQueued += 1;
    return true;
  }

  maybeEnqueueCodexFailureAlert(error) {
    const nowMs = this.clock();
    const health = this.state.health.codex;
    const cfg = this.config.health;
    if (!this.qqSender || !cfg.notifyOnFailure || health.consecutiveFailures < cfg.codexFailureAlertAfter) return;
    const reminderMs = cfg.failureReminderMinutes * 60_000;
    const lastAlertMs = health.lastAlertAt ? Date.parse(health.lastAlertAt) : 0;
    const firstAlert = !health.lastAlertAt;
    if (!firstAlert && nowMs - lastAlertMs < reminderMs) return;
    const since = health.failureSince || new Date(nowMs).toISOString();
    const eventId = firstAlert
      ? `health:codex:${since}`
      : `health:codex:${since}:reminder:${Math.floor(nowMs / reminderMs)}`;
    const event = {
      id: eventId,
      type: 'health',
      createdAt: new Date(nowMs).toISOString(),
      payload: { since, failureCount: health.consecutiveFailures, error: sanitizeText(error?.message || health.lastError, 160) },
    };
    const text = formatHealthAlert(since, health.consecutiveFailures, this.config.displayTimeZone);
    if (this.enqueue(event, text)) {
      health.lastAlertAt = new Date(nowMs).toISOString();
      this.logger.warn('Codex 连续读取失败，已生成健康告警', { failures: health.consecutiveFailures });
    }
  }

  async scanCodex() {
    const nowMs = this.clock();
    const nowIso = new Date(nowMs).toISOString();
    const health = this.state.health.codex;
    health.lastAttemptAt = nowIso;
    try {
      if (!this.config.codex.enabled || !this.codexReader) {
        return { skipped: true, events: [] };
      }
      const raw = await this.codexReader();
      const snapshot = normalizeCodexSnapshot(raw, nowMs);
      const result = observeCodex(this.state, snapshot, this.config.codex.autoReset, nowMs);
      health.consecutiveFailures = 0;
      health.lastSuccessAt = nowIso;
      health.lastError = null;
      health.failureSince = null;
      health.lastAlertAt = null;
      this.state.stats.codexPolls += 1;
      let queued = 0;
      for (const event of result.events) {
        if (this.enqueue(event)) queued += 1;
      }
      this.persist();
      this.logger.info(result.baseline ? 'Codex 账户首次基线已建立' : 'Codex 账户读取成功', { queued, events: result.events.map((event) => event.type) });
      return { baseline: result.baseline, events: result.events, queued };
    } catch (error) {
      health.consecutiveFailures += 1;
      health.lastError = sanitizeText(error?.message || error, 240);
      if (!health.failureSince) health.failureSince = nowIso;
      this.logger.error('Codex 账户读取失败', { failures: health.consecutiveFailures, error: health.lastError });
      this.maybeEnqueueCodexFailureAlert(error);
      this.persist();
      return { failed: true, error: health.lastError, events: [] };
    }
  }

  async scanTibo() {
    const nowMs = this.clock();
    const nowIso = new Date(nowMs).toISOString();
    const health = this.state.health.tibo;
    health.lastAttemptAt = nowIso;
    try {
      if (!this.config.tibo.enabled || !this.tiboFetcher) {
        return { skipped: true, events: [] };
      }
      const raw = await this.tiboFetcher();
      const payload = normalizeTiboResponse(raw);
      const result = observeTibo(this.state, payload, this.config.tibo, nowMs);
      health.consecutiveFailures = 0;
      health.lastSuccessAt = nowIso;
      health.lastError = null;
      this.state.stats.tiboPolls += 1;
      let queued = 0;
      for (const event of result.events) {
        if (this.enqueue(event)) queued += 1;
      }
      this.persist();
      this.logger.info(result.baseline ? 'Tibo 时间线首次基线已建立' : 'Tibo 时间线读取成功', { queued, events: result.events.map((event) => event.payload.phase) });
      return { baseline: result.baseline, events: result.events, queued };
    } catch (error) {
      health.consecutiveFailures += 1;
      health.lastError = sanitizeText(error?.message || error, 240);
      this.logger.error('Tibo 时间线读取失败', { failures: health.consecutiveFailures, error: health.lastError });
      this.persist();
      return { failed: true, error: health.lastError, events: [] };
    }
  }

  async flushOutbox() {
    if (!this.qqSender) return { sent: 0, pending: this.state.outbox.length };
    const nowMs = this.clock();
    const pending = [...this.state.outbox].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    let sent = 0;
    for (const entry of pending) {
      if (Number(entry.nextAttemptAtMs || 0) > nowMs) continue;
      const attemptIso = new Date(nowMs).toISOString();
      entry.lastAttemptAt = attemptIso;
      try {
        const receipt = await this.qqSender.sendPrivateText(entry.text);
        this.state.outbox = this.state.outbox.filter((item) => item.id !== entry.id);
        this.state.delivered[entry.eventId] = {
          type: entry.type,
          sentAt: attemptIso,
          messageId: String(receipt.messageId),
        };
        this.state.stats.messagesSent += 1;
        sent += 1;
        this.persist();
        this.logger.info('QQ 提醒已发送', { type: entry.type, messageId: String(receipt.messageId) });
      } catch (error) {
        const qq = this.config.qq;
        entry.attempts = Number(entry.attempts || 0) + 1;
        entry.lastError = sanitizeText(error?.message || error, 240);
        const backoffSeconds = Math.min(qq.retryMaxSeconds, qq.retryBaseSeconds * (2 ** Math.max(0, entry.attempts - 1)));
        entry.nextAttemptAtMs = nowMs + backoffSeconds * 1000;
        this.state.stats.sendFailures += 1;
        this.persist();
        this.logger.warn('QQ 提醒发送失败，已保留在发件箱', { type: entry.type, attempts: entry.attempts, nextRetrySeconds: backoffSeconds, error: entry.lastError });
        break;
      }
    }
    return { sent, pending: this.state.outbox.length };
  }

  heartbeat({ pid = process.pid, startedAt = null, running = true } = {}) {
    const nextPending = this.state.outbox
      .map((item) => Number(item.nextAttemptAtMs || 0))
      .filter((value) => Number.isFinite(value));
    return {
      version: 1,
      pid,
      running,
      startedAt,
      updatedAt: new Date(this.clock()).toISOString(),
      codex: {
        enabled: this.config.codex.enabled,
        consecutiveFailures: this.state.health.codex.consecutiveFailures,
        lastSuccessAt: this.state.health.codex.lastSuccessAt,
        lastAttemptAt: this.state.health.codex.lastAttemptAt,
        lastError: this.state.health.codex.lastError,
      },
      tibo: {
        enabled: this.config.tibo.enabled,
        consecutiveFailures: this.state.health.tibo.consecutiveFailures,
        lastSuccessAt: this.state.health.tibo.lastSuccessAt,
        lastAttemptAt: this.state.health.tibo.lastAttemptAt,
        lastError: this.state.health.tibo.lastError,
      },
      qq: {
        enabled: Boolean(this.qqSender),
        pendingOutbox: this.state.outbox.length,
        nextRetryAt: nextPending.length > 0 ? new Date(Math.min(...nextPending)).toISOString() : null,
        messagesSent: this.state.stats.messagesSent,
        sendFailures: this.state.stats.sendFailures,
      },
    };
  }
}
