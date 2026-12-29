import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.mjs';

function writeConfig(t, value) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-config-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(value), 'utf8');
  return { dir, file };
}

test('merges defaults, resolves storage paths and accepts two distinct QQ accounts', (t) => {
  const { dir, file } = writeConfig(t, { qq: { senderUin: '12345', recipientUin: '54321' } });
  const cfg = loadConfig({ rootDir: dir, configPath: file });
  assert.equal(cfg.codex.pollIntervalSeconds, 45);
  assert.equal(cfg.storage.dataDir, path.join(dir, 'data'));
  assert.equal(cfg.storage.stateFile, path.join(dir, 'data', 'state.json'));
  assert.equal(cfg.qq.senderUin, '12345');
  assert.equal(cfg.qq.recipientUin, '54321');
});

test('rejects placeholder or identical QQ numbers when QQ is enabled', (t) => {
  const placeholder = writeConfig(t, { qq: { senderUin: 'YOUR_SMALL_QQ_NUMBER', recipientUin: 'YOUR_MAIN_QQ_NUMBER' } });
  assert.throws(() => loadConfig({ rootDir: placeholder.dir, configPath: placeholder.file }), /5—15 位 QQ 号/);
  const same = writeConfig(t, { qq: { senderUin: '12345', recipientUin: '12345' } });
  assert.throws(() => loadConfig({ rootDir: same.dir, configPath: same.file }), /须为不同账号/);
});

test('rejects unsafe timing and proxy combinations', (t) => {
  const fastTracker = writeConfig(t, { qq: { enabled: false }, tibo: { pollIntervalSeconds: 5 } });
  assert.throws(() => loadConfig({ rootDir: fastTracker.dir, configPath: fastTracker.file }), /tibo.pollIntervalSeconds/);
  const badProxy = writeConfig(t, { qq: { enabled: false }, tibo: { proxy: 'socks5://127.0.0.1:1080' } });
  assert.throws(() => loadConfig({ rootDir: badProxy.dir, configPath: badProxy.file }), /仅支持 HTTP\(S\) 代理/);
});
