import readline from 'node:readline';
import { Logger } from '../logger/Logger.js';

export async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, answer => { rl.close(); resolve(answer.trim()); }));
}

export async function askSecret(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Router password prompt requires an interactive terminal');
  return new Promise(resolve => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(question);
    let value = '';
    const onData = chunk => {
      const text = String(chunk);
      if (text.includes('\n') || text.includes('\r')) {
        stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stdout.write('\n'); resolve(value); return;
      }
      if (text === '\u0003') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); throw new Error('Input cancelled'); }
      if (text === '\u0008' || text === '\u007f') { value = value.slice(0, -1); return; }
      value += text;
    };
    stdin.setEncoding('utf8'); stdin.setRawMode(true); stdin.resume(); stdin.on('data', onData);
  });
}

export async function askAgentCode() {
  const code = await ask('Enter HomeGuard Monitoring Agent Code: ');
  if (!code) throw new Error('Monitoring Agent Code cannot be empty');
  return code;
}

export async function askRouterPassword() {
  const password = await askSecret('Enter router admin password: ');
  if (!password) throw new Error('Router admin password cannot be empty');
  return password;
}

export function logIdentityEvent(message, details) { Logger.info(message, details); }
