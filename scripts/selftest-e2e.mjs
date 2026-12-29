#!/usr/bin/env node
/**
 * Opt-in real-QQ acceptance test. It uses an isolated state file and a
 * deliberately labelled synthetic reset card; it never touches production state.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NotifierApp } from '../src/app.mjs';
import { loadConfig } from '../src/config.mjs';
import { QqPrivateSender } from '../src/qq-onebot.mjs';
import { emptyState } from '../src/state.mjs';

if (!process.argv.includes('--real-qq')) {
  console.error('此验收会发送一条明确标注的模拟提醒；确认后请加 --real-qq 运行。');
  process.exit(2);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = loadConfig({ rootDir: root });
if (!config.qq.enabled) throw new Error('QQ 发送在配置中已关闭');
const testDir = path.join(config.storage.dataDir, 'selftest');
fs.rmSync(testDir, { recursive: true, force: true });
fs.mkdirSync(testDir, { recursive: true });
config.storage.stateFile = path.join(testDir, 'state.json');
const nonce = `e2e-${crypto.randomBytes(4).toString('hex')}`;
const nowSeconds = Math.floor(Date.now() / 1000);
let observation = 0;
const codexReader = async () => {
  observation += 1;
  const bucket = {
    limitId: 'codex',
    planType: 'plus',
    primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: nowSeconds + 1800 },
    secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: nowSeconds + 500000 },
  };
  return {
    accountId: 'synthetic-selftest-account',
    rateLimits: bucket,
    rateLimitsByLimitId: { codex: bucket },
    rateLimitResetCredits: observation === 1
      ? { availableCount: 0, credits: [] }
      : { availableCount: 1, credits: [{ id: `synthetic-${nonce}`, status: 'available', grantedAt: nowSeconds, expiresAt: nowSeconds + 86400 }] },
  };
};
const realSender = new QqPrivateSender({
  snowlumaConfigDir: config.qq.snowlumaConfigDir,
  senderUin: config.qq.senderUin,
  recipientUin: config.qq.recipientUin,
  timeoutMs: config.qq.requestTimeoutMs,
});
const labelledSender = {
  async sendPrivateText(text) {
    return realSender.sendPrivateText(`【验收模拟，不是实际重置】\n${text}\n测试标记：${nonce}`);
  },
};
const app = new NotifierApp({
  config,
  state: emptyState(),
  codexReader,
  tiboFetcher: null,
  qqSender: labelledSender,
});
const baseline = await app.scanCodex();
const simulated = await app.scanCodex();
const flushed = await app.flushOutbox();
await new Promise((resolve) => setTimeout(resolve, 1800));
const readBack = await realSender.findIncomingText(nonce);
const result = {
  baselineSilent: baseline.baseline === true && baseline.queued === 0,
  simulatedEventQueued: simulated.queued === 1,
  formattedAsCreditGrant: app.state.outbox.length === 0 && Object.values(app.state.delivered)[0]?.type === 'credit-granted',
  sent: flushed.sent === 1,
  readBackFromRecipientHistory: readBack.found,
  productionStateUntouched: config.storage.stateFile.includes(`${path.sep}selftest${path.sep}`),
  checkedAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(testDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
fs.rmSync(testDir, { recursive: true, force: true });
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
if (Object.entries(result).some(([key, value]) => key !== 'checkedAt' && value !== true)) process.exitCode = 2;
