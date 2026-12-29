import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { OneBotHttpClient, QqPrivateSender, readSnowLumaEndpoint } from '../src/qq-onebot.mjs';

function writeEndpoint(configDir, uin, port, token, host = '127.0.0.1') {
  fs.writeFileSync(path.join(configDir, `onebot_${uin}.json`), JSON.stringify({
    networks: { httpServers: [{ host, port, path: '/', accessToken: token }] },
  }), 'utf8');
}

test('reads SnowLuma endpoints dynamically and maps wildcard hosts to loopback', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-qq-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeEndpoint(dir, '12345', 3004, 'keep-in-memory', '0.0.0.0');
  const endpoint = readSnowLumaEndpoint(dir, '12345', 'http');
  assert.equal(endpoint.baseUrl, 'http://127.0.0.1:3004');
  assert.equal(endpoint.token, 'keep-in-memory');
  assert.throws(() => readSnowLumaEndpoint(dir, 'bad', 'http'), /账号格式无效/);
});

test('verifies sender identity, sends private text and reads it back from recipient history', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-qq-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeEndpoint(dir, '12345', 3104, 'sender-secret');
  writeEndpoint(dir, '54321', 3100, 'recipient-secret');
  const calls = [];
  const fetchImpl = async (url, init) => {
    const action = String(url).split('/').pop();
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), action, body, authorization: init.headers.Authorization });
    if (action === 'get_login_info') {
      const uid = String(url).includes(':3104') ? 12345 : 54321;
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { user_id: uid, nickname: 'dummy' } }) };
    }
    if (action === 'send_private_msg') {
      assert.equal(body.user_id, 54321);
      assert.deepEqual(body.message, [{ type: 'text', data: { text: 'Codex 测试消息\n第二行' } }]);
      return { ok: true, status: 200, json: async () => ({ status: 'ok', retcode: 0, data: { message_id: 778899 } }) };
    }
    if (action === 'get_friend_msg_history') {
      assert.equal(body.user_id, 12345);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          retcode: 0,
          data: { messages: [{ message_id: 112233, sender: { user_id: 12345 }, message: [{ type: 'text', data: { text: '旧消息 Codex 测试消息\n第二行 selftest-abc' } }] }] },
        }),
      };
    }
    throw new Error(`unexpected action ${action}`);
  };
  const sender = new QqPrivateSender({
    snowlumaConfigDir: dir,
    senderUin: '12345',
    recipientUin: '54321',
    fetchImpl,
  });
  assert.equal((await sender.getLoginInfo('12345')).user_id, 12345);
  const receipt = await sender.sendPrivateText('Codex 测试消息\n第二行');
  assert.equal(receipt.messageId, '778899');
  const readBack = await sender.findIncomingText('selftest-abc');
  assert.equal(readBack.found, true);
  assert.equal(readBack.messageId, '112233');
  const sendCall = calls.find((call) => call.action === 'send_private_msg');
  assert.equal(sendCall.authorization, 'Bearer sender-secret');
  const historyCall = calls.find((call) => call.action === 'get_friend_msg_history');
  assert.equal(historyCall.authorization, 'Bearer recipient-secret');
  assert.equal(JSON.stringify(receipt).includes('sender-secret'), false);
});

test('rejects a sender endpoint logged into another account and redacts tokens in API errors', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-qq-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeEndpoint(dir, '12345', 3104, 'sender-secret');
  writeEndpoint(dir, '54321', 3100, 'recipient-secret');
  const wrongSenderFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: 'ok', retcode: 0, data: { user_id: 99999 } }),
  });
  const sender = new QqPrivateSender({
    snowlumaConfigDir: dir,
    senderUin: '12345',
    recipientUin: '54321',
    fetchImpl: wrongSenderFetch,
  });
  await assert.rejects(() => sender.sendPrivateText('hello'), /发件 QQ 当前未上线或登录账号不符/);

  const failingClient = new OneBotHttpClient({
    baseUrl: 'http://127.0.0.1:3104',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'failed', retcode: 100, wording: 'bad token=top-secret' }),
    }),
  });
  await assert.rejects(() => failingClient.call('get_login_info', {}), (error) => {
    assert.match(error.message, /token=\[redacted\]/);
    assert.equal(error.message.includes('top-secret'), false);
    return true;
  });
});
