import fs from 'node:fs';
import path from 'node:path';

export function sanitizeText(value, max = 500) {
  return String(value ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [redacted]')
    .replace(/((?:access[_-]?)?token=)[^&\s]+/gi, '$1[redacted]')
    .replace(/("(?:token|password|authorization)"\s*:\s*")[^"]+/gi, '$1[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, max);
}

export function createLogger({ logFile, consoleEnabled = false }) {
  function write(level, message, meta = undefined) {
    const safeMessage = sanitizeText(message);
    let suffix = '';
    if (meta !== undefined) {
      try {
        suffix = ` ${sanitizeText(JSON.stringify(meta), 1200)}`;
      } catch {
        suffix = ' [meta serialization failed]';
      }
    }
    const line = `${new Date().toISOString()} ${level.toUpperCase()} ${safeMessage}${suffix}`;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, `${line}\n`, 'utf8');
    } catch {
      // A logger failure must never terminate the notifier.
    }
    if (consoleEnabled) {
      if (level === 'error') console.error(line);
      else if (level === 'warn') console.warn(line);
      else console.log(line);
    }
  }
  return {
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
  };
}
