import { Logger } from '../logger/Logger.js';
export class ScanScheduler {
  constructor(task,intervalMs){this.task=task;this.intervalMs=intervalMs;this.timer=null;this.running=false;this.busy=false;}
  async runNow(){if(this.busy){Logger.warn('Scan already in progress; skipping');return;}this.busy=true;try{await this.task();}finally{this.busy=false;}}
  start(){if(this.running)return;this.running=true;const loop=async()=>{if(!this.running)return;await this.runNow();if(this.running)this.timer=setTimeout(loop,this.intervalMs);};loop();}
  stop(){this.running=false;if(this.timer)clearTimeout(this.timer);this.timer=null;}
}
