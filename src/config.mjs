import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULTS = Object.freeze({
  displayTimeZone: 'Asia/Shanghai',
  pollIntervalSeconds: 10,
  codex: {
    enabled: true,
    executable: '',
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
  tibo: {
    enabled: true,
    url: 'https://codex-reset.com/api/timeline',
    proxy: '',
    requestTimeoutMs: 20000,
    pollIntervalSeconds: 60,
    includeHints: true,
    includeTypes: ['reset', 'credits'],
    userAgent: 'CuisTreX-codex-reset-notifier/1.0',
  },
  qq: {
    enabled: true,
    snowlumaConfigDir: 'D:/Programs/SnowLuma/config',
    senderUin: '',
    recipientUin: '',
    requestTimeoutMs: 8000,
    retryBaseSeconds: 15,
    retryMaxSeconds: 300,
  },
  health: {
    codexFailureAlertAfter: 3,
    notifyOnFailure: true,
    failureReminderMinutes: 360,
  },
  storage: {
    dataDir: 'data',
    logDir: 'logs',
  },
});

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergeKnown(defaults, value) {
  if (!isObject(defaults) || !isObject(value)) return value === undefined ? structuredClone(defaults) : value;
  const out = {};
  for (const key of Object.keys(defaults)) {
    if (value[key] === undefined) out[key] = structuredClone(defaults[key]);
    else if (isObject(defaults[key])) out[key] = mergeKnown(defaults[key], value[key]);
    else out[key] = value[key];
  }
  return out;
}

function numberInRange(value, fallback, name, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const number = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
    throw new Error(`配置项 ${name} 无效`);
  }
  return number;
}

function resolveFrom(rootDir, candidate) {
  return path.isAbsolute(candidate) ? path.normalize(candidate) : path.resolve(rootDir, candidate);
}

function validateUin(value, name) {
  const text = String(value ?? '');
  if (!/^\d{5,15}$/.test(text)) throw new Error(`配置项 ${name} 须为 5—15 位 QQ 号`);
  return text;
}

export function loadConfig({ rootDir = PROJECT_ROOT, configPath = process.env.CODEX_RESET_NOTIFIER_CONFIG } = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedConfig = configPath
    ? path.resolve(configPath)
    : path.join(resolvedRoot, 'config', 'config.json');
  if (!fs.existsSync(resolvedConfig)) {
    throw new Error(`找不到配置文件 ${resolvedConfig}；请复制 config/config.example.json 后填写`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(resolvedConfig, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`读取配置失败：${error.message}`);
  }
  const cfg = mergeKnown(DEFAULTS, raw);

  const displayTimeZone = String(cfg.displayTimeZone || DEFAULTS.displayTimeZone);
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: displayTimeZone }).format(0);
  } catch {
    throw new Error('配置项 displayTimeZone 不是有效时区');
  }

  cfg.pollIntervalSeconds = numberInRange(cfg.pollIntervalSeconds, DEFAULTS.pollIntervalSeconds, 'pollIntervalSeconds', { min: 1, max: 3600 });

  cfg.codex.requestTimeoutMs = numberInRange(cfg.codex.requestTimeoutMs, DEFAULTS.codex.requestTimeoutMs, 'codex.requestTimeoutMs', { min: 3000, max: 180000, integer: true });
  cfg.codex.pollIntervalSeconds = numberInRange(cfg.codex.pollIntervalSeconds, DEFAULTS.codex.pollIntervalSeconds, 'codex.pollIntervalSeconds', { min: 5, max: 86400 });
  cfg.codex.executable = String(cfg.codex.executable || '').trim();
  const a = cfg.codex.autoReset;
  a.minBeforeUsedPercent = numberInRange(a.minBeforeUsedPercent, DEFAULTS.codex.autoReset.minBeforeUsedPercent, 'codex.autoReset.minBeforeUsedPercent', { min: 1, max: 100 });
  a.minDropPoints = numberInRange(a.minDropPoints, DEFAULTS.codex.autoReset.minDropPoints, 'codex.autoReset.minDropPoints', { min: 1, max: 100 });
  a.maxAfterUsedPercent = numberInRange(a.maxAfterUsedPercent, DEFAULTS.codex.autoReset.maxAfterUsedPercent, 'codex.autoReset.maxAfterUsedPercent', { min: 0, max: 100 });
  a.earlyToleranceSeconds = numberInRange(a.earlyToleranceSeconds, DEFAULTS.codex.autoReset.earlyToleranceSeconds, 'codex.autoReset.earlyToleranceSeconds', { min: 0, max: 3600 });
  a.resetTimeJitterSeconds = numberInRange(a.resetTimeJitterSeconds, DEFAULTS.codex.autoReset.resetTimeJitterSeconds, 'codex.autoReset.resetTimeJitterSeconds', { min: 0, max: 3600 });

  cfg.tibo.url = String(cfg.tibo.url || '').trim();
  let tiboUrl;
  try {
    tiboUrl = new URL(cfg.tibo.url);
  } catch {
    throw new Error('配置项 tibo.url 不是有效 URL');
  }
  if (!['https:', 'http:'].includes(tiboUrl.protocol)) throw new Error('配置项 tibo.url 仅支持 HTTP(S)');
  cfg.tibo.proxy = String(cfg.tibo.proxy || '').trim();
  if (cfg.tibo.proxy) {
    let proxy;
    try {
      proxy = new URL(cfg.tibo.proxy);
    } catch {
      throw new Error('配置项 tibo.proxy 不是有效 URL');
    }
    if (!['http:', 'https:'].includes(proxy.protocol)) throw new Error('配置项 tibo.proxy 仅支持 HTTP(S) 代理');
  }
  cfg.tibo.requestTimeoutMs = numberInRange(cfg.tibo.requestTimeoutMs, DEFAULTS.tibo.requestTimeoutMs, 'tibo.requestTimeoutMs', { min: 2000, max: 180000, integer: true });
  cfg.tibo.pollIntervalSeconds = numberInRange(cfg.tibo.pollIntervalSeconds, DEFAULTS.tibo.pollIntervalSeconds, 'tibo.pollIntervalSeconds', { min: 60, max: 86400 });
  cfg.tibo.includeHints = Boolean(cfg.tibo.includeHints);
  if (!Array.isArray(cfg.tibo.includeTypes) || cfg.tibo.includeTypes.some((item) => typeof item !== 'string')) {
    throw new Error('配置项 tibo.includeTypes 须为字符串数组');
  }
  cfg.tibo.includeTypes = [...new Set(cfg.tibo.includeTypes.map((item) => item.trim().toLowerCase()).filter(Boolean))];
  cfg.tibo.userAgent = String(cfg.tibo.userAgent || DEFAULTS.tibo.userAgent).trim();

  cfg.qq.enabled = Boolean(cfg.qq.enabled);
  cfg.qq.snowlumaConfigDir = String(cfg.qq.snowlumaConfigDir || '').trim();
  if (cfg.qq.enabled) {
    if (!cfg.qq.snowlumaConfigDir) throw new Error('配置项 qq.snowlumaConfigDir 必须填写');
    cfg.qq.senderUin = validateUin(cfg.qq.senderUin, 'qq.senderUin');
    cfg.qq.recipientUin = validateUin(cfg.qq.recipientUin, 'qq.recipientUin');
    if (cfg.qq.senderUin === cfg.qq.recipientUin) throw new Error('发件 QQ 与收件 QQ 须为不同账号');
  }
  cfg.qq.requestTimeoutMs = numberInRange(cfg.qq.requestTimeoutMs, DEFAULTS.qq.requestTimeoutMs, 'qq.requestTimeoutMs', { min: 2000, max: 60000, integer: true });
  cfg.qq.retryBaseSeconds = numberInRange(cfg.qq.retryBaseSeconds, DEFAULTS.qq.retryBaseSeconds, 'qq.retryBaseSeconds', { min: 1, max: 3600 });
  cfg.qq.retryMaxSeconds = numberInRange(cfg.qq.retryMaxSeconds, DEFAULTS.qq.retryMaxSeconds, 'qq.retryMaxSeconds', { min: cfg.qq.retryBaseSeconds, max: 86400 });

  cfg.health.codexFailureAlertAfter = numberInRange(cfg.health.codexFailureAlertAfter, DEFAULTS.health.codexFailureAlertAfter, 'health.codexFailureAlertAfter', { min: 1, max: 100, integer: true });
  cfg.health.notifyOnFailure = Boolean(cfg.health.notifyOnFailure);
  cfg.health.failureReminderMinutes = numberInRange(cfg.health.failureReminderMinutes, DEFAULTS.health.failureReminderMinutes, 'health.failureReminderMinutes', { min: 5, max: 10080 });

  cfg.storage.dataDir = resolveFrom(resolvedRoot, String(cfg.storage.dataDir || 'data'));
  cfg.storage.logDir = resolveFrom(resolvedRoot, String(cfg.storage.logDir || 'logs'));
  cfg.storage.stateFile = path.join(cfg.storage.dataDir, 'state.json');
  cfg.storage.heartbeatFile = path.join(cfg.storage.dataDir, 'heartbeat.json');
  cfg.storage.lockFile = path.join(cfg.storage.dataDir, 'daemon.lock');
  cfg.storage.logFile = path.join(cfg.storage.logDir, 'notifier.log');
  cfg.storage.watchdogLogFile = path.join(cfg.storage.logDir, 'watchdog.log');
  cfg.rootDir = resolvedRoot;
  cfg.configPath = resolvedConfig;
  return cfg;
}

export { PROJECT_ROOT };
