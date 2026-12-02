export const ROUTER_METHODS = ['initialize','getStatus','scanConnectedDevices','getDeviceDetails','getControlState','setControlState','dispose'];
export function assertRouterContract(router) {
  const missing = ROUTER_METHODS.filter(name => typeof router?.[name] !== 'function');
  if (missing.length) throw new Error(`Router adapter does not implement: ${missing.join(', ')}`);
  return router;
}
