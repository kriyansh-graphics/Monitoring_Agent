import { Logger } from '../logger/Logger.js';
export class HeartbeatService {
  constructor(service,intervalMs){this.service=service;this.intervalMs=intervalMs;this.timer=null;this.busy=false;}
  async tick(){if(this.busy)return;this.busy=true;try{await this.service.heartbeat('ONLINE');Logger.debug('Heartbeat updated');}catch(e){Logger.warn('Heartbeat failed',{message:e.message});}finally{this.busy=false;}}
  async start(){await this.tick();this.timer=setInterval(()=>this.tick(),this.intervalMs);Logger.info('Heartbeat service started',{intervalMs:this.intervalMs});}
  stop(){if(this.timer)clearInterval(this.timer);this.timer=null;}
}
