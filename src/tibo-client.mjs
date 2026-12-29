import { ProxyAgent, fetch } from 'undici';

export class TiboClient {
  constructor({ url, proxy = '', timeoutMs = 20000, userAgent }) {
    this.url = url;
    this.timeoutMs = timeoutMs;
    this.userAgent = userAgent;
    this.dispatcher = proxy ? new ProxyAgent(proxy) : undefined;
  }

  async fetchTimeline() {
    let response;
    try {
      response = await fetch(this.url, {
        headers: { accept: 'application/json', 'user-agent': this.userAgent },
        dispatcher: this.dispatcher,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const reason = error?.cause?.code || error?.code || error?.name || 'network error';
      throw new Error(`Tibo 时间线网络请求失败（${reason}）`);
    }
    if (!response.ok) throw new Error(`Tibo 时间线返回 HTTP ${response.status}`);
    const body = await response.text();
    if (body.length > 3_000_000) throw new Error('Tibo 时间线响应过大');
    try {
      return JSON.parse(body);
    } catch {
      throw new Error('Tibo 时间线返回的不是有效 JSON');
    }
  }

  async close() {
    try { await this.dispatcher?.close(); } catch { /* optional cleanup */ }
  }
}
