const numberEnv = (name, fallback) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
};

const apiUrl = String(process.env.AGENT_API_URL || '').trim();
if (!apiUrl) throw new Error('Missing AGENT_API_URL');

export const config = Object.freeze({
  agentApiUrl: apiUrl.replace(/\/$/, ''),
  scanIntervalMs: numberEnv('SCAN_INTERVAL_MS', 60000),
  heartbeatIntervalMs: numberEnv('HEARTBEAT_INTERVAL_MS', 120000),
  configRefreshIntervalMs: numberEnv('CONFIG_REFRESH_INTERVAL_MS', 300000),
  logLevel: String(process.env.LOG_LEVEL || 'INFO').toUpperCase(),
  routerDriverOverride: String(process.env.ROUTER_DRIVER || '').trim().toLowerCase(),
  virtualRouterState: process.env.VIRTUAL_ROUTER_STATE || './src/simulator/virtual-router-state.json'
});
