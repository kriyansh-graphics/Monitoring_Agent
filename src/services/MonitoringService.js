import { Logger } from '../logger/Logger.js';

const normalizeMac = value =>
  String(value || '').trim().toLowerCase().replace(/[:-]/g, '');

export class MonitoringService {
  constructor(api) {
    this.api = api;
    this.registeredDevices = [];
    this.openSessions = new Map();
    this.usageDate = null;
    this.usageTimezone = 'Asia/Kolkata';
    this.completedUsageByDevice = new Map();
    this.poolPolicy = null;
    this.currentPoolId = null;
    this.runtimeInitialized = false;
  }

  async getConfiguration() {
    return this.api.getConfiguration();
  }

  async heartbeat(status = 'ONLINE') {
    return this.api.heartbeat(status);
  }

  async refreshRuntimeSnapshot() {
    // One authenticated Edge Function request supplies a consistent snapshot
    // of configuration, active devices, open sessions and today's usage.
    const snapshot = await this.api.getRuntimeSnapshot();
    if (!snapshot?.node || !snapshot?.mapping || !snapshot?.router || !snapshot?.pool) {
      throw new Error('Backend returned an incomplete runtime snapshot');
    }
    if (!Array.isArray(snapshot.devices) || !Array.isArray(snapshot.openSessions) || !snapshot.usageReport) {
      throw new Error('Backend returned an incomplete runtime data snapshot');
    }

    this.registeredDevices = snapshot.devices;
    this.openSessions = new Map(
      snapshot.openSessions.map(session => [session.device_id, session])
    );
    this.currentPoolId = snapshot.mapping.pool_id;
    this.loadUsageReport(snapshot.usageReport);
    this.runtimeInitialized = true;

    return {
      node: snapshot.node,
      mapping: snapshot.mapping,
      router: snapshot.router,
      pool: snapshot.pool,
      counts: {
        registeredDevices: this.registeredDevices.length,
        openSessions: this.openSessions.size,
        usageDate: this.usageDate
      }
    };
  }

  // Retained for compatibility with callers outside MonitoringAgent.
  async initializeRuntimeState() {
    return this.refreshRuntimeSnapshot();
  }

  loadUsageReport(report) {
    this.usageDate = report?.usageDate || null;
    this.usageTimezone = report?.timezone || 'Asia/Kolkata';
    this.poolPolicy = report?.pool || null;
    this.completedUsageByDevice.clear();

    for (const session of report?.sessions || []) {
      if (!session.device_id) continue;
      const minutes = this.overlapMinutes(session, report.dayStart, report.dayEnd);
      if (minutes <= 0) continue;

      // Only completed intervals are stored here. Open intervals are
      // represented by openSessions and are calculated dynamically.
      if (session.off_time) {
        this.completedUsageByDevice.set(
          session.device_id,
          (this.completedUsageByDevice.get(session.device_id) || 0) + minutes
        );
      }
    }
  }

  overlapMinutes(session, dayStart, dayEnd) {
    const start = Math.max(
      new Date(session.on_time).getTime(),
      new Date(dayStart).getTime()
    );
    const end = Math.min(
      new Date(session.off_time || new Date().toISOString()).getTime(),
      new Date(dayEnd).getTime(),
      Date.now()
    );

    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      return 0;
    }

    return (end - start) / 60000;
  }

  async createSession(payload) {
    const session = await this.api.createSession(payload);
    this.openSessions.set(session.device_id, session);
    return session;
  }

  async closeSession(id, offTime) {
    let session = null;
    for (const value of this.openSessions.values()) {
      if (value.id === id) { session = value; break; }
    }

    const closed = await this.api.closeSession(id, offTime);

    if (session && String(session.pool_id || '') === String(this.currentPoolId || '') && this.localDateFor(session.on_time) === this.usageDate) {
      const duration = Math.max(
        0,
        (new Date(closed.off_time || new Date().toISOString()).getTime() -
          new Date(session.on_time).getTime()) / 60000
      );

      this.completedUsageByDevice.set(
        session.device_id,
        (this.completedUsageByDevice.get(session.device_id) || 0) + duration
      );
    }

    for (const [deviceId, value] of this.openSessions) {
      if (value.id === id) this.openSessions.delete(deviceId);
    }

    return closed;
  }

  async recoverAbandonedSessions(previousLastSeen) {
    const response = await this.api.getOpenSessions();
    const sessions = Array.isArray(response?.sessions) ? response.sessions : [];
    let closed = 0;

    for (const session of sessions) {
      const startedAt = new Date(session.on_time).getTime();
      let endAt = previousLastSeen ? new Date(previousLastSeen).getTime() : startedAt;
      if (!Number.isFinite(endAt) || !Number.isFinite(startedAt)) {
        Logger.warn('Skipping abandoned session with invalid timestamp', { sessionId: session.id });
        continue;
      }
      // Never create a negative duration. If last_seen predates the session,
      // close at the session start (zero minutes).
      endAt = Math.max(startedAt, endAt);
      await this.api.closeSession(session.id, new Date(endAt).toISOString());
      closed++;
      Logger.info('Recovered abandoned session', {
        sessionId: session.id,
        deviceId: session.device_id,
        offTime: new Date(endAt).toISOString()
      });
    }

    return { closedSessions: closed };
  }

  localDateFor(iso) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: this.usageTimezone,
      year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date(iso));
  }

  getDeviceUsage(deviceId) {
    let minutes = this.completedUsageByDevice.get(deviceId) || 0;
    const open = this.openSessions.get(deviceId);

    // A session belongs to the date on which it started. This also
    // prevents a session started yesterday from consuming today's quota.
    if (open && this.localDateFor(open.on_time) === this.usageDate) {
      const elapsed = Math.max(
        0,
        (Date.now() - new Date(open.on_time).getTime()) / 60000
      );
      minutes += elapsed;
    }

    return minutes;
  }

  getUsageSummary(config) {
    const now = new Date();
    const currentDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: this.usageTimezone,
      year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(now);

    if (this.usageDate !== currentDate) {
      this.usageDate = currentDate;
      this.completedUsageByDevice.clear();
    }

    const day = new Intl.DateTimeFormat('en-US', {
      timeZone: this.usageTimezone,
      weekday: 'short'
    }).format(now);

    const weekend = day === 'Sat' || day === 'Sun';
    const method = String(
      (weekend ? config.pool?.weekend_method : config.pool?.weekday_method) || 'SUM'
    ).toUpperCase();

    const limit = Number(
      weekend ? config.pool?.weekend_limit : config.pool?.weekday_limit
    ) || 0;

    const devices = this.registeredDevices.map(device => ({
      id: device.id,
      name: device.name,
      identifier: device.normalized_identifier || device.identifier,
      active: this.openSessions.has(device.id),
      usageMinutes: this.getDeviceUsage(device.id)
    }));

    const totalDeviceUsage = devices.reduce(
      (sum, device) => sum + device.usageMinutes,
      0
    );

    const usageValues = devices.map(device => device.usageMinutes);
    let poolUsage = totalDeviceUsage;
    if (method === 'MAX') poolUsage = usageValues.length ? Math.max(...usageValues) : 0;
    else if (method === 'MIN') poolUsage = usageValues.length ? Math.min(...usageValues) : 0;
    else if (method === 'AVG') poolUsage = usageValues.length ? totalDeviceUsage / usageValues.length : 0;

    return {
      usageDate: this.usageDate,
      timezone: this.usageTimezone,
      poolName: config.pool?.name || 'Unknown Pool',
      method,
      limitMinutes: limit,
      consumedMinutes: poolUsage,
      remainingMinutes: Math.max(0, limit - poolUsage),
      devices,
      activeCount: devices.filter(device => device.active).length,
      registeredCount: devices.length,
      exhausted: limit > 0 && poolUsage >= limit
    };
  }

  async reconcileSessions({ config, devices }) {
    if (!this.runtimeInitialized) {
      await this.initializeRuntimeState();
    }

    const byMac = new Map(
      this.registeredDevices
        .map(d => [normalizeMac(d.normalized_identifier || d.identifier), d])
        .filter(([mac]) => mac)
    );

    const present = new Set();
    let matched = 0;
    let unknown = 0;
    let opened = 0;
    let closed = 0;

    for (const rd of devices) {
      const mac = normalizeMac(rd.mac);
      if (!mac) continue;

      present.add(mac);
      const device = byMac.get(mac);
      if (!device) {
        unknown++;
        continue;
      }

      matched++;

      if (!this.openSessions.has(device.id)) {
        await this.createSession({
          deviceId: device.id,
          macAddress: rd.mac,
          poolId: config.mapping.pool_id,
          routerId: config.mapping.router_id,
          mappingId: config.mapping.id,
          monitoringNodeId: config.node.id
        });

        opened++;
        Logger.success('Session opened', {
          device: device.name,
          mac: rd.mac
        });
      }
    }

    const activeDeviceIds = new Set(this.registeredDevices.map(device => String(device.id)));
    for (const session of [...this.openSessions.values()]) {
      const mac = normalizeMac(session.normalized_mac || session.mac_address);
      const stillRegistered = activeDeviceIds.has(String(session.device_id));
      const belongsToCurrentPool = String(session.pool_id || '') === String(config.mapping.pool_id || '');
      const belongsToCurrentMapping = String(session.mapping_id || '') === String(config.mapping.id || '');

      let closeReason = null;
      if (!stillRegistered) closeReason = 'device is no longer active in the assigned pool';
      else if (!belongsToCurrentPool || !belongsToCurrentMapping) closeReason = 'session belongs to an old pool/router mapping';
      else if (!present.has(mac)) closeReason = 'device absent from successful router scan';

      if (closeReason) {
        await this.closeSession(session.id);
        closed++;
        Logger.info('Session closed', {
          device: session.device_name || session.device_id,
          mac: session.mac_address,
          reason: closeReason
        });
      }
    }

    const usageSummary = this.getUsageSummary(config);

    return {
      registered: this.registeredDevices.length,
      routerCount: devices.length,
      matched,
      unknown,
      opened,
      closed,
      activeSessions: this.openSessions.size,
      activeIntervalMinutes: [...this.openSessions.values()].reduce(
        (sum, session) => sum + Math.max(
          0,
          (Date.now() - new Date(session.on_time).getTime()) / 60000
        ),
        0
      ),
      usageSummary
    };
  }

  formatDuration(minutes) {
    const total = Math.max(0, Math.floor(Number(minutes) || 0));
    const hours = Math.floor(total / 60);
    const mins = total % 60;
    return `${String(hours).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m`;
  }

  printUsageSummary(summary) {
    Logger.section('CURRENT DEVICE AND POOL USAGE');
    Logger.info('POOL SUMMARY', {
      pool: summary.poolName,
      date: summary.usageDate,
      policy: `${summary.method} / ${this.formatDuration(summary.limitMinutes)}`,
      used: this.formatDuration(summary.consumedMinutes),
      remaining: this.formatDuration(summary.remainingMinutes),
      status: summary.exhausted ? 'LIMIT REACHED' : 'WITHIN LIMIT'
    });

    if (!summary.devices.length) {
      Logger.info('No active registered devices in this pool');
      return;
    }

    console.log('DEVICE                    STATUS       USED          IDENTIFIER');
    console.log('------------------------------------------------------------------');
    for (const device of summary.devices) {
      const name = String(device.name || 'Unnamed').slice(0, 24).padEnd(24);
      const status = (device.active ? 'ONLINE' : 'OFFLINE').padEnd(12);
      const used = this.formatDuration(device.usageMinutes).padEnd(13);
      console.log(`${name} ${status} ${used} ${device.identifier || 'N/A'}`);
    }
    console.log('------------------------------------------------------------------');
  }

  static normalizeMac = normalizeMac;
}
