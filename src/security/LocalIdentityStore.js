import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export class LocalIdentityStore {
  constructor(filename = path.join(os.homedir(), '.homeguard', 'agent-identity.json')) {
    this.filename = filename;
  }
  async load() {
    try {
      const data = JSON.parse(await fs.readFile(this.filename, 'utf8'));
      if (!data?.credential || typeof data.credential !== 'string') return null;
      return data;
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw new Error(`Cannot read local HomeGuard identity: ${e.message}`);
    }
  }
  async save(identity) {
    const dir = path.dirname(this.filename);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(this.filename, JSON.stringify({ ...identity, savedAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
    try { await fs.chmod(dir, 0o700); await fs.chmod(this.filename, 0o600); } catch {}
  }
  async clear() {
    try { await fs.rm(this.filename, { force: true }); } catch {}
  }
}
