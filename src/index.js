// import { config } from './config.js';
// import { Logger } from './logger/Logger.js';
// import { LocalIdentityStore } from './security/LocalIdentityStore.js';
// import { AgentApiService } from './services/AgentApiService.js';
// import { MonitoringService } from './services/MonitoringService.js';
// import { MonitoringAgent } from './core/MonitoringAgent.js';

// const identityStore=new LocalIdentityStore();
// const api=new AgentApiService(config.agentApiUrl,identityStore);
// const agent=new MonitoringAgent({config,api,identityStore,monitoringService:new MonitoringService(api)});
// let stopping=false;
// async function shutdown(signal){if(stopping)return;stopping=true;await agent.shutdown(signal);process.exit(0);}
// process.on('SIGINT',()=>shutdown('SIGINT'));process.on('SIGTERM',()=>shutdown('SIGTERM'));
// process.on('unhandledRejection',e=>Logger.error('Unhandled promise rejection',{message:e?.message||String(e)}));
// agent.initialize().catch(async e=>{Logger.error('Agent startup failed',{message:e.message});try{await api.heartbeat('ERROR');}catch{}process.exit(1);});

import { config } from './config.js';
import { Logger } from './logger/Logger.js';
import { LocalIdentityStore } from './security/LocalIdentityStore.js';
import { AgentApiService } from './services/AgentApiService.js';
import { MonitoringService } from './services/MonitoringService.js';
import { MonitoringAgent } from './core/MonitoringAgent.js';

const identityStore=new LocalIdentityStore();
const api=new AgentApiService(config.agentApiUrl,identityStore);
const agent=new MonitoringAgent({config,api,identityStore,monitoringService:new MonitoringService(api)});
let stopping=false;
async function shutdown(signal){if(stopping)return;stopping=true;await agent.shutdown(signal);process.exit(0);}
process.on('SIGINT',()=>shutdown('SIGINT'));process.on('SIGTERM',()=>shutdown('SIGTERM'));
process.on('unhandledRejection',e=>Logger.error('Unhandled promise rejection',{message:e?.message||String(e)}));
agent.initialize().catch(async e=>{Logger.error('Agent startup failed',{message:e.message});await agent.shutdown('startup failure');process.exit(1);});