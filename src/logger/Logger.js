const LEVELS = { DEBUG: 10, INFO: 20, SUCCESS: 20, WARN: 30, ERROR: 40 };
const threshold = LEVELS[String(process.env.LOG_LEVEL || 'INFO').toUpperCase()] ?? LEVELS.INFO;
function safeDetails(details) {
  if (details === undefined) return '';
  try { return ` ${typeof details === 'string' ? details : JSON.stringify(details)}`; }
  catch { return ' [details-unserializable]'; }
}
function write(level, message, details) {
  if ((LEVELS[level] ?? 20) < threshold) return;
  const line = `[${new Date().toISOString()}] [${level.padEnd(7)}] ${message}${safeDetails(details)}`;
  (level === 'ERROR' ? console.error : level === 'WARN' ? console.warn : console.log)(line);
}
export const Logger = Object.freeze({
  debug: (m,d) => write('DEBUG',m,d), info: (m,d) => write('INFO',m,d),
  success: (m,d) => write('SUCCESS',m,d), warn: (m,d) => write('WARN',m,d), error: (m,d) => write('ERROR',m,d),
  section: name => console.log(`\n${'='.repeat(76)}\n${name}\n${'='.repeat(76)}`)
});
