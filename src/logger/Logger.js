const LEVELS = { DEBUG: 10, INFO: 20, SUCCESS: 20, WARN: 30, ERROR: 40 };
const threshold = LEVELS[String(process.env.LOG_LEVEL || 'INFO').toUpperCase()] ?? LEVELS.INFO;

function safeDetails(details) {
  if (details === undefined || details === null) return '';
  if (typeof details === 'string') return ` | ${details}`;
  try {
    const formatted = JSON.stringify(details, null, 2);
    return `\n${formatted.split('\n').map(line => `    ${line}`).join('\n')}`;
  } catch {
    return ' | [details-unserializable]';
  }
}

function write(level, message, details) {
  if ((LEVELS[level] ?? 20) < threshold) return;
  const timestamp = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', hour12: false
  });
  const line = `[${timestamp}] [${level.padEnd(7)}] ${message}${safeDetails(details)}`;
  (level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log)(line);
}

export const Logger = Object.freeze({
  debug: (m, d) => write('DEBUG', m, d),
  info: (m, d) => write('INFO', m, d),
  success: (m, d) => write('SUCCESS', m, d),
  warn: (m, d) => write('WARN', m, d),
  error: (m, d) => write('ERROR', m, d),
  section: name => console.log(`\n${'='.repeat(76)}\n${name}\n${'='.repeat(76)}`)
});
