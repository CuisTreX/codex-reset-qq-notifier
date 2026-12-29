function pad(number) {
  return String(number).padStart(2, '0');
}

export function formatTime(value, timeZone = 'Asia/Shanghai') {
  if (value === null || value === undefined || value === '') return '未知';
  const date = typeof value === 'number' ? new Date(value * 1000) : new Date(value);
  if (Number.isNaN(date.getTime())) return '未知';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).map((item) => [item.type, item.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function formatWindowName(durationMins) {
  if (Number(durationMins) === 300) return '5 小时窗口';
  if (Number(durationMins) === 10080) return '每周窗口';
  if (Number.isFinite(Number(durationMins))) return `${Number(durationMins)} 分钟窗口`;
  return '额度窗口';
}

export function formatCreditGrant(event, { timeZone = 'Asia/Shanghai' } = {}) {
  const p = event.payload;
  const lines = [
    '【Codex 提醒】检测到重置卡到账',
    `新增：${p.atLeast ? '至少 ' : ''}${p.count} 张；当前可用：${p.availableCount} 张`,
  ];
  const expiries = (p.credits || []).map((item) => item.expiresAt).filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (expiries.length > 0) lines.push(`最早到期：${formatTime(expiries[0], timeZone)}（${timeZone}）`);
  else if (!p.countOnly) lines.push('到期时间：后端未提供');
  lines.push(`检测时间：${formatTime(event.createdAt, timeZone)}（${timeZone}）`);
  lines.push('说明：这是重置卡到账，额度尚未自动恢复；可在 Codex 的用量页面选择使用。');
  return lines.join('\n');
}

export function formatAutoReset(event, { timeZone = 'Asia/Shanghai' } = {}) {
  const lines = ['【Codex 提醒】检测到额度在原定刷新前恢复'];
  for (const item of event.payload.windows) {
    lines.push(`${formatWindowName(item.durationMins)}：已用 ${item.beforeUsedPercent}% → ${item.afterUsedPercent}%`);
    if (item.resetTimeChanged) {
      lines.push(`重置时间：${formatTime(item.oldResetsAt, timeZone)} → ${formatTime(item.newResetsAt, timeZone)}`);
    } else {
      const suffix = typeof item.newResetsAt === 'number' ? `（${formatTime(item.newResetsAt, timeZone)}）` : '';
      lines.push(`重置时间未改变${suffix}`);
    }
  }
  lines.push(`检测时间：${formatTime(event.createdAt, timeZone)}（${timeZone}）`);
  lines.push('说明：这是在原定刷新前观测到的额度变化，可能对应一次额外重置或全局重置。');
  return lines.join('\n');
}

export function formatTiboEvent(event, { timeZone = 'Asia/Shanghai' } = {}) {
  const p = event.payload;
  let title;
  if (p.eventType === 'credits') {
    if (p.phase === 'hint' || p.phase === 'mention') title = 'Tibo 提到 Codex 重置卡（预告/暗示）';
    else if (p.phase === 'observed') title = '追踪站记录 Codex 重置卡动态已被观测';
    else title = 'Tibo 发布 Codex 重置卡相关通知';
  } else if (p.phase === 'mention') {
    title = '追踪站收录了一条 Tibo 的重置相关动态（未证实）';
  } else if (p.phase === 'hint') {
    title = 'Tibo 发出 Codex 重置预告/暗示';
  } else if (p.phase === 'observed') {
    title = '追踪站记录 Codex 额度重置已被观测到';
  } else {
    title = 'Tibo 宣布 Codex 额度重置';
  }
  const lines = [
    `【Codex 动态】${p.isUpdate ? '状态更新：' : ''}${title}`,
    `摘要：${p.summary || '（无摘要）'}`,
    `动态时间：${formatTime(p.announcedAt, timeZone)}（${timeZone}）`,
  ];
  if (p.url) lines.push(`来源：${p.url}`);
  lines.push(p.phase === 'observed'
    ? '说明：这是第三方追踪动态；你的账户是否到账以本机提醒为准。'
    : '说明：这是公告或预告，不等于你的账户已经到账。');
  return lines.join('\n');
}

export function formatHealthAlert(since, failureCount, timeZone = 'Asia/Shanghai') {
  return [
    '【Codex 提醒】监控读取异常',
    `Codex 账户状态连续读取失败 ${failureCount} 次。`,
    `开始异常时间：${formatTime(since, timeZone)}（${timeZone}）`,
    '这期间的重置卡或额度恢复可能没有被发现；恢复后会继续读取并使用上次成功基线。',
  ].join('\n');
}

export function formatEvent(event, options = {}) {
  if (event.type === 'credit-granted') return formatCreditGrant(event, options);
  if (event.type === 'auto-reset') return formatAutoReset(event, options);
  if (event.type === 'tibo') return formatTiboEvent(event, options);
  throw new Error(`未知事件类型 ${event.type}`);
}

export function formatTestMessage({ timeZone = 'Asia/Shanghai', nowMs = Date.now(), nonce = '' } = {}) {
  return [
    '【Codex 额度提醒】通道测试',
    `这是一条明确标注的测试消息，用于验证重置卡/额度恢复提醒能送达 QQ 大号。${nonce ? `测试标记：${nonce}` : ''}`,
    `发送时间：${formatTime(nowMs, timeZone)}（${timeZone}）`,
  ].join('\n');
}
