'use strict';
/**
 * Контрольний замір затримки без фонового навантаження.
 * Запустіть сервер, потім: node scripts/latency-smoke.js
 * Не замінює окремий тест під промисловим навантаженням або 10 000 msg/s.
 */
const base=process.env.SENSOR_URL||'http://127.0.0.1:3000';
const count=Math.max(1,Math.min(1000,Number(process.env.SAMPLE_COUNT)||100));
const id=process.env.EQUIPMENT_ID||'EQ-008';
const username=process.env.DEMO_USERNAME||'programmer';
const password=process.env.DEMO_PASSWORD||'Programmer123!';
function percentile(v,p){const sorted=[...v].sort((a,b)=>a-b);return sorted[Math.ceil(sorted.length*p)-1];}
async function main(){
 const auth=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});
 if(!auth.ok)throw Error('Помилка входу');
 const cookie=auth.headers.get('set-cookie').split(';')[0];
 const internal=[],roundtrip=[],critical=[];let created=0;
 for(let i=0;i<count;i++){
  const measurement={equipmentId:id,temperature:i%2?95:55,vibration:2.1,voltage:230};
  const begin=performance.now();
  const response=await fetch(base+'/api/telemetry',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(measurement)});
  const result=await response.json();
  roundtrip.push(performance.now()-begin);
  if(!response.ok)throw Error(result.error||'Помилка телеметрії');
  internal.push(result.processingMs);
  if(result.event?.event_type==='EMERGENCY'){created++;critical.push(result.processingMs); }
 }
 const result={measurements:count,createdEmergencyEvents:created,criticalP95ms:critical.length?+percentile(critical,.95).toFixed(2):null,criticalWithin100msPercent:critical.length?100*critical.filter(x=>x<=100).length/critical.length:null,internalP95ms:+percentile(internal,.95).toFixed(2),roundtripP95ms:+percentile(roundtrip,.95).toFixed(2)};
 console.log(JSON.stringify(result,null,2));
 console.log('Це лише послідовний smoke-тест без навантаження. NF01 і NF02 потребують окремої методики.');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
