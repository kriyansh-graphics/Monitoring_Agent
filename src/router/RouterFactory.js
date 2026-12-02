import { VirtualRouter } from './virtual/VirtualRouter.js';
import { TPLinkRouter } from './tplink/TPLinkRouter.js';
import { assertRouterContract } from './RouterInterface.js';

export class RouterFactory {
  static create(routerConfig, runtime = {}) {
    const type = String(routerConfig?.router_type || routerConfig?.routerType || '').toLowerCase();
    switch (type) {
      case 'virtual': return assertRouterContract(new VirtualRouter({ stateFile: runtime.virtualRouterState, config: routerConfig }));
      case 'tp-link':
      case 'tplink':
      case 'tp_link': return assertRouterContract(new TPLinkRouter(routerConfig));
      default: throw new Error(`Unsupported router_type "${routerConfig?.router_type}"`);
    }
  }
}
