#!/usr/bin/env node
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { formatTestMessage } from '../src/format.mjs';
import { QqPrivateSender } from '../src/qq-onebot.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = loadConfig({ rootDir: root });
if (!config.qq.enabled) throw new Error('qq.enabled 为 false，测试发送跳过');
const sender = new QqPrivateSender({
  snowlumaConfigDir: config.qq.snowlumaConfigDir,
  senderUin: config.qq.senderUin,
  recipientUin: config.qq.recipientUin,
  timeoutMs: config.qq.requestTimeoutMs,
});
const senderInfo = await sender.getLoginInfo(config.qq.senderUin);
const recipientInfo = await sender.getLoginInfo(config.qq.recipientUin);
if (String(senderInfo.user_id) === String(recipientInfo.user_id)) throw new Error('两个 OneBot 端点返回了同一账号');
const nonce = `selftest-${crypto.randomBytes(4).toString('hex')}`;
const message = formatTestMessage({ timeZone: config.displayTimeZone, nonce });
const receipt = await sender.sendPrivateText(message);
await new Promise((resolve) => setTimeout(resolve, 1800));
const readBack = await sender.findIncomingText(nonce);
process.stdout.write(`${JSON.stringify({
  senderOnline: true,
  recipientOnline: true,
  sent: true,
  messageId: receipt.messageId,
  readBackFromRecipientHistory: readBack.found,
  readBackMessageId: readBack.messageId,
  checkedAt: new Date().toISOString(),
}, null, 2)}\n`);
if (!readBack.found) process.exitCode = 2;
