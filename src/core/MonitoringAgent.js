import { Logger } from '../logger/Logger.js';
import { HeartbeatService } from '../services/HeartbeatService.js';
import { ScanScheduler } from './ScanScheduler.js';
import { RouterFactory } from '../router/RouterFactory.js';
import { askRouterPassword } from '../utils/consoleInput.js';

export class MonitoringAgent {
  constructor({ config, api, identityStore, monitoringService }) {
    this.config = config; this.api = api; this.identityStore = identityStore; this.db = monitoringService; this.router = null; this.heartbeat = new HeartbeatService(this.db, config.heartbeatIntervalMs); this.scheduler = new ScanScheduler(() => this.scanOnce(), config.scanIntervalMs); this.node = null; this.mapping = null; this.routerConfig = null; this.pool = null; this.lastConfigRefreshAt = 0; this.running = false; this.startupClaimed = false;
  }
  async initialize() {
    Logger.section('HOMEGUARD MONITORING AGENT');
    let identity = await this.api.loadIdentity();
    if (!identity?.credential) { const { askAgentCode } = await import('../utils/consoleInput.js'); const code = await askAgentCode(); const paired = await this.api.pair(code); identity = { credential: paired.credential, monitoringNodeId: paired.node.id }; Logger.success('Agent paired', { monitoringNodeId: paired.node.id }); }
    else { try { await this.api.authenticate(); Logger.success('Existing agent identity authenticated'); } catch (e) { if (e.permanent) { await this.identityStore.clear(); this.api.credential = null; const { askAgentCode } = await import('../utils/consoleInput.js'); const code = await askAgentCode(); await this.api.pair(code); } else throw e; } }
    // Best-effort duplicate-process check. The backend compares the last
    // heartbeat with the 5-minute threshold and records this startup.
    const startup = await this.api.startup();
    if (startup?.alreadyRunning) {
      const error = new Error('This Monitoring Agent is already running on another device. Stop that instance or wait until its heartbeat becomes stale.');
      error.code = 'AGENT_ALREADY_RUNNING';
      throw error;
    }
    this.startupClaimed = true;

    const recovery = await this.db.recoverAbandonedSessions(startup?.previousLastSeen || null);
    Logger.info('Startup recovery completed', { abandonedSessionsClosed: recovery.closedSessions });

    await this.loadRuntimeConfiguration();
    this.lastConfigRefreshAt = Date.now();
    await this.initializeRouter();
    await this.heartbeat.start();
    await this.scanOnce(true);
    this.scheduler.start(); this.running = true; Logger.success('Monitoring started');
  }
  async loadRuntimeConfiguration() {
    const cfg = await this.db.refreshRuntimeSnapshot();
    this.node = cfg.node;
    this.mapping = cfg.mapping;
    this.routerConfig = cfg.router;
    this.pool = cfg.pool;
    Logger.success('Initial runtime snapshot loaded', {
      node: this.node.name || this.node.id,
      mappingId: this.mapping.id,
      pool: this.pool.name,
      router: this.routerConfig.name || this.routerConfig.router_type,
      registeredDevices: cfg.counts.registeredDevices,
      openSessions: cfg.counts.openSessions
    });
  }
  async initializeRouter() {
    if (this.router) { try { await this.router.dispose(); } catch { } this.router = null; }
    let password = null;
    if (String(this.routerConfig.router_type).toLowerCase() !== 'virtual') password = await askRouterPassword();
    this.router = RouterFactory.create(this.routerConfig, { virtualRouterState: this.config.virtualRouterState });
    const status = await this.router.initialize(password);
    if (!status?.online) throw new Error(`Router ${this.routerConfig.name || this.routerConfig.id} is offline`);
    // Logger.success('Router initialized', { driver, status: 'ONLINE' });
    Logger.success('Router initialized', {
      driver: status.driver || this.routerConfig.router_type,
      status: 'ONLINE'
    });
  }
  async scanOnce(initial = false) {
    const started = Date.now(); Logger.section(`SCAN${initial ? ' — INITIAL RECONCILIATION' : ''}`);
    if (!initial && Date.now() - this.lastConfigRefreshAt >= this.config.configRefreshIntervalMs) {
      try { await this.refreshRuntimeConfiguration(); this.lastConfigRefreshAt = Date.now(); }
      catch (e) { Logger.warn('Configuration refresh failed; retaining last known router/mapping', { message: e.message }); }
    }
    try {
      const devices = await this.router.scanConnectedDevices();
      if (!Array.isArray(devices)) throw new Error('Router returned invalid scan result');

      Logger.info('Router scan result', { connectedClients: devices.length });
      if (devices.length) {
        console.log('ROUTER CLIENTS');
        console.log(' #  MAC ADDRESS         IP ADDRESS       HOSTNAME');
        console.log('--------------------------------------------------------------');
        devices.forEach((device, index) => {
          const mac = device.mac ?? device.macAddress ?? device.mac_address ?? device.MAC ?? 'MAC NOT FOUND';
          const ip = device.ip ?? device.ipAddress ?? 'N/A';
          const hostname = device.hostname ?? device.name ?? 'N/A';
          console.log(`${String(index + 1).padStart(2)}  ${String(mac).padEnd(19)} ${String(ip).padEnd(16)} ${hostname}`);
        });
        console.log('--------------------------------------------------------------\n');
      }

      const result = await this.db.reconcileSessions({ config: { node: this.node, mapping: this.mapping, pool: this.pool }, devices });
      const { usageSummary, ...diagnostics } = result;
      Logger.info('Scan reconciliation summary', diagnostics);
      this.db.printUsageSummary(usageSummary);
      await this.enforceWifiPolicy(usageSummary);
      Logger.success('Scan completed', { elapsedMs: Date.now() - started });
    } catch (e) { Logger.error('Scan failed; existing sessions were NOT closed', { message: e.message }); try { await this.db.heartbeat('DEGRADED'); } catch { } }
  }

  async enforceWifiPolicy(usageSummary) {
    const enabled = !usageSummary.exhausted;
    const controlKey = this.mapping.control_key || 'MAIN_SSID';

    const current = await this.router.getControlState(controlKey);
    if (current.enabled === enabled) {
      Logger.info('Wi-Fi policy already satisfied', { controlKey, enabled, consumedMinutes: Math.floor(usageSummary.consumedMinutes), limitMinutes: usageSummary.limitMinutes });
      return;
    }

    Logger.warn('Changing Wi-Fi state according to pool policy', {
      controlKey,
      from: current.enabled ? 'ENABLED' : 'DISABLED',
      to: enabled ? 'ENABLED' : 'DISABLED',
      consumedMinutes: Math.floor(usageSummary.consumedMinutes),
      limitMinutes: usageSummary.limitMinutes
    });

    const result = await this.router.setControlState(controlKey, enabled);
    Logger.success('Wi-Fi state changed and verified', result);
  }

  async refreshRuntimeConfiguration() {
    // The snapshot refreshes config AND the in-memory device/session/usage
    // state. It is committed only after the complete backend response validates.
    const next = await this.db.refreshRuntimeSnapshot();
    const oldRouter = this.routerConfig || {};
    const newRouter = next.router || {};
    const routerChanged =
      String(oldRouter.id || '') !== String(newRouter.id || '') ||
      String(oldRouter.router_type || '') !== String(newRouter.router_type || '') ||
      String(oldRouter.ip_address || '') !== String(newRouter.ip_address || '') ||
      String(oldRouter.port || '') !== String(newRouter.port || '');
    const mappingChanged =
      String(this.mapping?.id || '') !== String(next.mapping?.id || '') ||
      String(this.mapping?.pool_id || '') !== String(next.mapping?.pool_id || '') ||
      String(this.mapping?.control_key || '') !== String(next.mapping?.control_key || '');
    const poolPolicyChanged =
      String(this.pool?.weekday_method || '') !== String(next.pool?.weekday_method || '') ||
      Number(this.pool?.weekday_limit || 0) !== Number(next.pool?.weekday_limit || 0) ||
      String(this.pool?.weekend_method || '') !== String(next.pool?.weekend_method || '') ||
      Number(this.pool?.weekend_limit || 0) !== Number(next.pool?.weekend_limit || 0);

    this.node = next.node;
    this.mapping = next.mapping;
    this.routerConfig = newRouter;
    this.pool = next.pool;

    Logger.info('Runtime configuration synchronized', {
      registeredDevices: next.counts.registeredDevices,
      openSessions: next.counts.openSessions,
      mappingChanged,
      poolPolicyChanged,
      routerChanged
    });

    if (mappingChanged && !routerChanged) {
      Logger.info('Monitoring mapping changed; new pool/control settings will be used on this scan', {
        mappingId: next.mapping.id,
        poolId: next.mapping.pool_id,
        controlKey: next.mapping.control_key
      });
    }
    if (routerChanged) {
      Logger.warn('Router connection settings changed; reinitializing router connection', {
        router: newRouter.name || newRouter.router_type,
        routerId: newRouter.id
      });
      await this.initializeRouter();
    }
  }
  async shutdown(signal = 'shutdown') {
    if (!this.running && !this.scheduler.running && !this.startupClaimed) return;
    this.running = false;
    this.scheduler.stop();
    this.heartbeat.stop();
    Logger.warn(`Received ${signal}; shutting down`);

    // Close only this node's open sessions. Do not change router SSID state
    // during shutdown; quota policy remains responsible for that state.
    try {
      const response = await this.api.getOpenSessions();
      const sessions = Array.isArray(response?.sessions) ? response.sessions : [];
      const offTime = new Date().toISOString();
      for (const session of sessions) {
        try {
          await this.api.closeSession(session.id, offTime);
          Logger.info('Session closed during graceful shutdown', { sessionId: session.id, deviceId: session.device_id });
        } catch (e) {
          Logger.warn('Could not close session during shutdown', { sessionId: session.id, message: e.message });
        }
      }
    } catch (e) {
      Logger.warn('Could not retrieve open sessions during shutdown', { message: e.message });
    }

    try { await this.router?.dispose(); } catch (e) { Logger.warn('Router dispose failed', { message: e.message }); }
    try { await this.db.heartbeat('OFFLINE'); } catch (e) { Logger.warn('Could not mark monitoring node offline', { message: e.message }); }
    this.startupClaimed = false;
    Logger.success('Monitoring agent stopped');
  }
}

