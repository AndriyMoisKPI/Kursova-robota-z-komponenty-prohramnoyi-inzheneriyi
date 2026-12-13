'use strict';
/**
 * Приклад зовнішнього HTTP-клієнта. Потребує SENSOR_API_KEY, налаштованого на сервері.
 * Для виробничого середовища виключно HTTPS (TLS 1.2+).
 * Запуск: SENSOR_API_KEY=... SENSOR_URL=https://host:3000 node scripts/sensor-client.js EQ-001
 */
const endpoint=process.env.SENSOR_URL||'http://127.0.0.1:3000';
const key=process.env.SENSOR_API_KEY;
const equipmentId=process.argv[2]||'EQ-001';
if(!key){console.error('Потрібна змінна SENSOR_API_KEY');process.exit(1);}
if(process.env.NODE_ENV==='production'&&!endpoint.startsWith('https://')){
 console.error('У production клієнт потребує HTTPS.');process.exit(1);
}
async function main(){
 const data={equipmentId,temperature:55+Math.random()*6,vibration:2+Math.random(),voltage:229+Math.random()*4};
 const r=await fetch(new URL('/api/telemetry',endpoint),{
  method:'POST',headers:{'Content-Type':'application/json','x-api-key':key},body:JSON.stringify(data)
 });
 const body=await r.json();
 console.log(r.status,JSON.stringify(body,null,2));
 if(!r.ok)process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
