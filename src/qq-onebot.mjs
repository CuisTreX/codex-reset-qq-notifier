import fs from 'node:fs';
import path from 'node:path';
import { sanitizeText } from './logger.mjs';

function validUin(value) {
  const account = String(value ?? '');
  if (!/^\d{5,15}$/.test(account)) throw new Error('OneBot 账号格式无效');
  return account;
}

/**
 * Reads the local SnowLuma OneBot endpoint for one account.
 * The token stays in memory and is never returned in logs or error text.
 */
export function readSnowLumaEndpoint(configDir, uin, kind = 'http') {
  const account = validUin(uin);
  const listName = kind === 'http' ? 'httpServers' : kind === 'ws' ? 'wsServers' : null;
  if (!listName) throw new Error('未知的 OneBot 端类型');
  const filePath = path.join(configDir, `onebot_${account}.json`);
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`读取 SnowLuma 账号配置失败：${error.code ?? sanitizeText(error.message, 120)}`);
  }
  const list = cfg?.networks?.[listName];
  const server = (Array.isArray(list) ? list : []).find((item) => Number.isInteger(Number(item?.port)));
  if (!server) throw new Error(`SnowLuma 账号未配置 ${listName}`);
  const rawHost = String(server.host || '127.0.0.1').trim();
  const host = ['0.0.0.0', '::', '[::]'].includes(rawHost) ? '127.0.0.1' : rawHost;
  const port = Number(server.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('OneBot 端口无效');
  let pathname = String(server.path || '/');
  if (!pathname.startsWith('/')) pathname = `/${pathname}`;
  const visibleHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return {
    baseUrl: `http://${visibleHost}:${port}${pathname === '/' ? '' : pathname.replace(/\/$/, '')}`,
    token: typeof server.accessToken === 'string' ? server.accessToken : '',
  };
}

export class OneBotHttpClient {
  constructor({ baseUrl, token = '', timeoutMs = 8000, fetchImpl = globalThis.fetch }) {
    if (typeof fetchImpl !== 'function') throw new Error('当前 Node 运行环境缺少 fetch');
    this.baseUrl = String(baseUrl).replace(/\/$/, '');
    this.token = token;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  async call(action, params = {}, { timeoutMs = this.timeoutMs } = {}) {
    if (!/^[a-z0-9_]+$/i.test(action)) throw new Error('OneBot action 无效');
    let response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/${action}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error(`OneBot ${action} 请求超时`);
      const code = error?.cause?.code || error?.code || '';
      throw new Error(`OneBot ${action} 连接失败${code ? `（${code}）` : ''}`);
    }
    if (!response.ok) throw new Error(`OneBot ${action} HTTP ${response.status}`);
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`OneBot ${action} 返回的不是有效 JSON`);
    }
    if (!payload || payload.status !== 'ok' || (payload.retcode !== undefined && Number(payload.retcode) !== 0)) {
      const detail = sanitizeText(payload?.wording || payload?.message || payload?.msg || '', 160);
      throw new Error(`OneBot ${action} 失败（${payload?.status ?? 'unknown'}:${payload?.retcode ?? '?'}${detail ? ` ${detail}` : ''}）`);
    }
    return payload.data ?? null;
  }
}

export class QqPrivateSender {
  constructor({ snowlumaConfigDir, senderUin, recipientUin, timeoutMs = 8000, fetchImpl = globalThis.fetch }) {
    this.snowlumaConfigDir = snowlumaConfigDir;
    this.senderUin = validUin(senderUin);
    this.recipientUin = validUin(recipientUin);
    if (this.senderUin === this.recipientUin) throw new Error('发件 QQ 与收件 QQ 须为不同账号');
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  clientFor(uin) {
    const endpoint = readSnowLumaEndpoint(this.snowlumaConfigDir, uin, 'http');
    return new OneBotHttpClient({ ...endpoint, timeoutMs: this.timeoutMs, fetchImpl: this.fetchImpl });
  }

  async getLoginInfo(uin) {
    const client = this.clientFor(uin);
    const info = await client.call('get_login_info', {});
    if (!info || String(info.user_id) !== String(uin)) throw new Error('OneBot 当前登录账号与预期不符');
    return info;
  }

  async sendPrivateText(message) {
    const content = String(message);
    if (!content.trim()) throw new Error('待发送的 QQ 消息为空');
    const sender = this.clientFor(this.senderUin);
    const login = await sender.call('get_login_info', {});
    if (!login || String(login.user_id) !== this.senderUin) throw new Error('发件 QQ 当前未上线或登录账号不符');
    const result = await sender.call('send_private_msg', {
      user_id: Number(this.recipientUin),
      message: [{ type: 'text', data: { text: content } }],
    });
    if (!result || result.message_id === undefined || result.message_id === null) {
      throw new Error('OneBot 发送成功但未返回 message_id');
    }
    return { messageId: String(result.message_id) };
  }

  async findIncomingText(marker, { count = 80 } = {}) {
    const recipient = this.clientFor(this.recipientUin);
    const history = await recipient.call('get_friend_msg_history', {
      user_id: Number(this.senderUin),
      count,
    }, { timeoutMs: Math.max(this.timeoutMs, 15000) });
    const messages = Array.isArray(history?.messages) ? history.messages : [];
    for (const item of messages) {
      if (Number(item?.sender?.user_id) !== Number(this.senderUin)) continue;
      const segments = Array.isArray(item.message) ? item.message : [];
      const content = segments.filter((segment) => segment?.type === 'text').map((segment) => segment?.data?.text || '').join('');
      if (content.includes(String(marker))) return { found: true, text: content, messageId: String(item.message_id) };
    }
    return { found: false, text: '', messageId: null };
  }
}
