
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const {
  createRouterClient
} = require('./tp_link_router.cjs');


export class TPLinkRouter {

  constructor(config = {}) {
    this.config = config;
    this.client = null;
    this.initialized = false;
  }


  // ----------------------------------------------------------
  // INITIALIZE
  // ----------------------------------------------------------

  async initialize(password) {

    if (!password) {
      throw new Error('TP-Link router password is required');
    }

    if (this.client) {
      await this.dispose();
    }

    const ip =
      this.config.ip_address ||
      this.config.ip ||
      this.config.host;

    const port =
      Number(this.config.port || 80);

    if (!ip) {
      throw new Error(
        'TP-Link router IP address is missing'
      );
    }

    this.client = createRouterClient({
      ip,
      // port,
      password
    });

    const online = await this.client.checkRouter();

    if (!online) {
      await this.dispose();

      throw new Error(
        `Cannot connect to TP-Link router at ${ip}:${port}`
      );
    }

    this.initialized = true;

    console.log(
      `[TP-Link] Router initialized at ${ip}:${port}`
    );

    return this.getStatus();
  }


  // ----------------------------------------------------------
  // INITIALIZATION CHECK
  // ----------------------------------------------------------

  ensureInitialized() {

    if (!this.initialized || !this.client) {
      throw new Error(
        'TP-Link router is not initialized'
      );
    }
  }


  // ----------------------------------------------------------
  // STATUS
  // ----------------------------------------------------------

  async getStatus() {

    this.ensureInitialized();

    const online = await this.client.checkRouter();

    return {
      online,
      driver: 'tp-link',
      routerType: 'TP-Link',
      ip: this.config.ip_address || this.config.ip,
      port: Number(this.config.port || 80)
    };
  }


  // ----------------------------------------------------------
  // CONNECTED DEVICE SCAN
  // ----------------------------------------------------------

  async scanConnectedDevices() {

    this.ensureInitialized();

    const rows =
      await this.client.getConnectedDevices();

    if (!Array.isArray(rows)) {
      throw new Error(
        'TP-Link connected-device scan failed'
      );
    }

    return rows.map(device => {

      const mac = String(
        device.MACAddress ||
        device.mac ||
        ''
      )
        .trim()
        .replace(/-/g, ':')
        .toUpperCase();

      return {
        mac,

        ip:
          device.ipAddress ||
          device.ip ||
          null,

        hostname:
          device.hostname ||
          device.name ||
          '',

        connected: true,

        lastSeen:
          new Date().toISOString(),

        source: 'tp-link'
      };

    }).filter(device => device.mac);
  }


  // ----------------------------------------------------------
  // CONTROL KEY MAPPING
  // ----------------------------------------------------------

  getWifiType(controlKey) {

    const key = String(
      controlKey || 'MAIN_SSID'
    ).toUpperCase();

    if (key === 'MAIN_SSID') {
      return 1;
    }

    if (key === 'GUEST_SSID') {
      return 2;
    }

    throw new Error(
      `Unsupported TP-Link control key: ${key}`
    );
  }


  // ----------------------------------------------------------
  // READ SSID STATE
  // ----------------------------------------------------------

  async getControlState(controlKey = 'MAIN_SSID') {

    this.ensureInitialized();

    const wifiType =
      this.getWifiType(controlKey);

    const statuses =
      await this.client.getWifiOnOffStatus();

    if (!Array.isArray(statuses)) {
      throw new Error(
        'Unable to read TP-Link Wi-Fi status'
      );
    }

    const expectedSsid =
      wifiType === 1 ? 'VAP0' : 'VAP1';

    const selected =
      statuses.find(
        item => item.ssid === expectedSsid
      );

    if (!selected) {
      throw new Error(
        `SSID status not found for ${controlKey}`
      );
    }

    return {
      controlKey,
      enabled: selected.isEnabled,
      ssidName: selected.name
    };
  }


  // ----------------------------------------------------------
  // CHANGE SSID STATE
  // ----------------------------------------------------------

  async setControlState(
    controlKey = 'MAIN_SSID',
    enabled
  ) {

    this.ensureInitialized();

    if (typeof enabled !== 'boolean') {
      throw new Error(
        'SSID state must be a boolean'
      );
    }

    const wifiType =
      this.getWifiType(controlKey);

    const result =
      await this.client.disableWifi(
        enabled,
        wifiType
      );

    if (result !== true) {
      throw new Error(
        `TP-Link failed to change ${controlKey}`
      );
    }

    // Verify the requested state.
    const actual =
      await this.getControlState(controlKey);

    if (actual.enabled !== enabled) {
      throw new Error(
        `TP-Link SSID state verification failed for ${controlKey}`
      );
    }

    return {
      success: true,
      controlKey,
      enabled: actual.enabled,
      verified: true
    };
  }


  // ----------------------------------------------------------
  // DEVICE DETAILS
  // ----------------------------------------------------------

  async getDeviceDetails(macAddress) {

    const target = String(macAddress || '')
      .replace(/[:-]/g, '')
      .toLowerCase();

    const devices =
      await this.scanConnectedDevices();

    return devices.find(device =>
      device.mac
        .replace(/[:-]/g, '')
        .toLowerCase() === target
    ) || null;
  }


  // ----------------------------------------------------------
  // CLEANUP
  // ----------------------------------------------------------

  async dispose() {

    if (this.client) {
      try {
        await this.client.dispose();
      } catch (error) {
        console.warn(
          '[TP-Link] Cleanup warning:',
          error.message
        );
      }
    }

    this.client = null;
    this.initialized = false;
  }

}
