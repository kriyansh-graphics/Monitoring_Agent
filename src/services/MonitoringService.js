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
  }

  async getConfiguration() {
    return this.api.getConfiguration();
  }

  async heartbeat(status = 'ONLINE') {
    return this.api.heartbeat(status);
  }

  async initializeRuntimeState() {
    const registered = await this.api.getRegisteredDevices();
    this.registeredDevices = registered.devices || [];

    const open = await this.api.getOpenSessions();
    this.openSessions = new Map(
      (open.sessions || []).map(session => [session.device_id, session])
    );

    const report = await this.api.getUsageReport();
    this.loadUsageReport(report);

    return {
      registered: this.registeredDevices.length,
      openSessions: this.openSessions.size,
      usageDate: this.usageDate
    };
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

  async closeSession(id) {
    let session = null;
    for (const value of this.openSessions.values()) {
      if (value.id === id) { session = value; break; }
    }

    const closed = await this.api.closeSession(id);

    if (session && this.localDateFor(session.on_time) === this.usageDate) {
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
      weekend ? config.pool?.weekend_method : config.pool?.weekday_method
    ).toUpperCase() || 'SUM';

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

    const poolUsage = method === 'MAX'
      ? Math.max(0, ...devices.map(device => device.usageMinutes))
      : totalDeviceUsage;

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
    if (!this.registeredDevices.length) {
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

    for (const session of [...this.openSessions.values()]) {
      const mac = normalizeMac(session.normalized_mac || session.mac_address);

      if (!present.has(mac)) {
        await this.closeSession(session.id);
        closed++;
        Logger.info('Session closed: device absent from successful scan', {
          sessionId: session.id,
          mac: session.mac_address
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

  printUsageSummary(summary) {
    Logger.info('DEVICE USAGE / WIFI POLICY', {
      pool: summary.poolName,
      date: summary.usageDate,
      timezone: summary.timezone,
      policy: `${summary.method} / ${summary.limitMinutes} min`,
      consumed: `${Math.floor(summary.consumedMinutes)} min`,
      remaining: `${Math.floor(summary.remainingMinutes)} min`,
      status: summary.exhausted ? 'LIMIT REACHED' : 'WITHIN LIMIT'
    });

    console.log('\n================ DEVICE-WISE USAGE ================');
    for (const device of summary.devices) {
      console.log(
        `${device.name || 'Unnamed'} | ` +
        `${device.identifier || 'N/A'} | ` +
        `${device.active ? 'ACTIVE' : 'INACTIVE'} | ` +
        `${Math.floor(device.usageMinutes)} min today`
      );
    }
    console.log('=====================================================\n');
  }

  static normalizeMac = normalizeMac;
}
