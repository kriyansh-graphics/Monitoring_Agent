import fs from 'node:fs/promises';
import path from 'node:path';

export class VirtualRouter {
  constructor({ stateFile, config = {} } = {}) { this.stateFile = path.resolve(stateFile || './virtual-router-state.json'); this.config = config; this.state = null; }
  async initialize() {
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true });
    try { this.state = JSON.parse(await fs.readFile(this.stateFile, 'utf8')); }
    catch (e) {
      if (e.code !== 'ENOENT') throw e;
      this.state = { online: true, scanFailure: false, devices: [], controls: { MAIN_SSID: true, GUEST_SSID: true } };
      await this.save();
    }
    return this.getStatus();
  }
  async save() { await fs.writeFile(this.stateFile, JSON.stringify(this.state, null, 2)); }
  async getStatus() { return { online: this.state?.online !== false, driver: 'virtual' }; }
  async scanConnectedDevices() {
    if (!this.state) await this.initialize();
    if (this.state.online === false) throw new Error('Virtual router is offline');
    if (this.state.scanFailure) throw new Error('Virtual router scan failed');
    return (this.state.devices || []).filter(d => d.connected !== false).map(d => ({
      mac: String(d.mac || d.MACAddress || '').toUpperCase(), ip: d.ip || d.ipAddress || '',
      hostname: d.hostname || d.name || '', connected: true, lastSeen: new Date().toISOString(), source: 'virtual'
    })).filter(d => d.mac);
  }
  async getDeviceDetails(mac) { return (this.state?.devices || []).find(d => String(d.mac || '').replace(/[:-]/g,'').toLowerCase() === String(mac).replace(/[:-]/g,'').toLowerCase()) || null; }
  async getControlState(controlKey = 'MAIN_SSID') { return { controlKey, enabled: this.state?.controls?.[controlKey] ?? true }; }
  async setControlState(controlKey = 'MAIN_SSID', enabled) { this.state.controls ||= {}; this.state.controls[controlKey] = Boolean(enabled); await this.save(); return { controlKey, enabled: Boolean(enabled), success: true }; }
  async dispose() {}
}
