import axios from 'axios';
import crypto from 'node:crypto';

export class AgentApiError extends Error {
  constructor(message, { status, code, permanent = false } = {}) { super(message); this.name='AgentApiError'; this.status=status; this.code=code; this.permanent=permanent; }
}

export class AgentApiService {
  constructor(baseUrl, identityStore) { this.baseUrl=baseUrl; this.identityStore=identityStore; this.credential=null; }
  async loadIdentity() { const identity=await this.identityStore.load(); this.credential=identity?.credential || null; return identity; }
  async pair(agentCode) {
    const result=await this.call('pair',{agentCode});
    if (!result?.credential) throw new AgentApiError('Pairing response did not contain a credential');
    await this.identityStore.save({ credential: result.credential, monitoringNodeId: result.node.id });
    this.credential=result.credential;
    return result;
  }
  async authenticate() { return this.call('authenticate'); }
  async ensureAuthenticated() {
    if (!this.credential) return false;
    try { await this.authenticate(); return true; }
    catch (e) { if (e.permanent) { await this.identityStore.clear(); this.credential=null; return false; } throw e; }
  }
  async getConfiguration() { return this.call('configuration'); }
  async getRuntimeSnapshot() { return this.call('runtime_snapshot'); }
  async startup() { return this.call('startup'); }
  async heartbeat(status) { return this.call('heartbeat',{status}); }
  async getRegisteredDevices() { return this.call('registered_devices'); }
  async getUsageReport() { return this.call('usage_report'); }
  async getOpenSessions() { return this.call('open_sessions'); }
  async createSession(payload) { return this.call('create_session',payload); }
  async closeSession(sessionId, offTime) { return this.call('close_session',{sessionId,offTime}); }
  async updateSessionDuration(sessionId, duration) { return this.call('update_session_duration',{sessionId,duration}); }
  async call(action, payload={}) {
    const headers = this.credential ? { Authorization: `Bearer ${this.credential}` } : {};
    try {
      const {data} = await axios.post(this.baseUrl,{action,...payload},{headers,timeout:15000});
      if (!data?.ok) throw new AgentApiError(data?.message || `Backend rejected ${action}`,{status:data?.status,code:data?.code,permanent:data?.permanent===true});
      return data.data;
    } catch (e) {
      if (e instanceof AgentApiError) throw e;
      const status=e.response?.status;
      const body=e.response?.data;
      throw new AgentApiError(body?.message || e.message,{status,code:body?.code,permanent:status===401 || body?.permanent===true});
    }
  }
  static hashCredential(value) { return crypto.createHash('sha256').update(String(value)).digest('hex'); }
}
