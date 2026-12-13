'use strict';
const base=process.env.SENSOR_URL||'http://127.0.0.1:3000';
const interval=Number(process.env.CHECK_INTERVAL_MS||5000),duration=Number(process.env.DURATION_SECONDS||3600)*1000;
if(!Number.isFinite(interval)||interval<1000||!Number.isFinite(duration)||duration<interval)throw Error('Некоректний інтервал або тривалість');
(async()=>{
 const start=Date.now();let all=0,ok=0;
 while(Date.now()-start<duration){
  const tick=Date.now();let success=false;try{const r=await fetch(base+'/api/health',{signal:AbortSignal.timeout(Math.min(interval,4000))});success=r.ok&&(await r.json()).status==='ok';}catch{}
  all++;if(success)ok++;console.log(JSON.stringify({timestamp:new Date().toISOString(),available:success}));
  await new Promise(r=>setTimeout(r,Math.max(0,Math.min(interval-(Date.now()-tick),duration-(Date.now()-start)))));
 }
 console.log(JSON.stringify({checks:all,successful:ok,availabilityPercent:100*ok/all}));
})().catch(e=>{console.error(e.message);process.exitCode=1;});
