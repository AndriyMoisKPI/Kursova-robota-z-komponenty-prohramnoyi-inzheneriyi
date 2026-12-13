/**
 * Енергоспектр. Сервер на стандартних модулях Node.js.
 * PostgreSQL (Supabase); локальна SQLite лише для ізольованих тестів.
 * Для демонстрації робота з телеметрією виконується через HTTP API і SSE.
 */
'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { evaluate } = require('./lib/classification');
const { createDatabase } = require('./db/database');

const {generateMetricCode}=require('./lib/parameter-code');
const {dateOnly,dateTime}=require('./public/js/dates');
const ROOT = __dirname;
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const SECURE = !!(process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE);
const PROD = process.env.NODE_ENV === 'production';
if (PROD && (!process.env.SENSOR_API_KEY||process.env.SENSOR_API_KEY.length<24)) throw new Error('У production задайте SENSOR_API_KEY (24+ символів)');
if (PROD && !SECURE && process.env.TRUST_PROXY !== '1') throw new Error('Production вимагає HTTPS або TRUST_PROXY=1');
const db = createDatabase();
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const responders = new Set();
const loginAttempts = new Map();
let demoTimer = null, demoBusy=false;
const roles=['ADMINISTRATOR','OPERATOR','ANALYST','ENGINEER','PROGRAMMER'];
const standardParameters=[['temperature','Температура','°C',-80,250,55],['vibration','Вібрація','мм/с',0,150,2],['voltage','Напруга','В',0,1000,230]];
const units=['°C','K','мВ','В','кВ','мА','А','кА','Вт','кВт','МВт','Вт·год','кВт·год','МВт·год','Гц','кГц','Ом','кОм','МОм','мм/с','м/с²','Па','кПа','МПа','бар','об/хв','л/хв','м³/год','мм','см','м','%','мкФ','нФ','пФ','мГн','Гн','cos φ','кг','г','с','м/с','м³','л','безрозмірна'];
const bad=(message,status=400)=>Object.assign(new Error(message),{status});
function text(v,label,max=150){if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw bad(`Некоректне поле: ${label}`);return v.trim();}
function emailAddress(v){const email=text(v,'електронна пошта',254).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw bad('Некоректна електронна пошта');return email;}
async function uniqueEmail(email,id=''){if(await db.prepare('SELECT id FROM users WHERE email=? AND id!=?').get(email,id))throw bad('Ця пошта вже використовується',409);}
async function deviceParameters(id){return db.prepare('SELECT * FROM equipment_parameters WHERE equipment_id=? ORDER BY metric').all(id);}
function sampleValues(row){if(row.values_json)return JSON.parse(row.values_json);return Object.fromEntries(standardParameters.filter(x=>row[x[0]]!=null).map(x=>[x[0],row[x[0]]]));}
const sim={interval:5000,speed:1,randomness:10,warningRate:3,emergencyRate:1,equipmentId:''};
const forcedScenarios=new Map();



function passwordHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function checkPassword(password, stored) {
  const [salt, hashed] = String(stored).split(':');
  if (!salt || !hashed || !/^[a-f0-9]{128}$/i.test(hashed)) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(actual, Buffer.from(hashed, 'hex'));
}
async function logAction(username, action, target = '', details = '') {
  (await db.prepare('INSERT INTO audit VALUES (?, ?, ?, ?, ?, ?)').run(uuid(), now(), username, action, target, details));
}
async function seed() {
  const count=(await db.prepare('SELECT COUNT(*) AS n FROM users').get()).n;
  const initial=[['admin','ADMINISTRATOR','Admin123!'],['operator','OPERATOR','Operator123!'],['analyst','ANALYST','Analyst123!'],['engineer','ENGINEER','Engineer123!'],['programmer','PROGRAMMER','Programmer123!']];
  for(const [name,role,pass] of initial){
    if(count && !['ENGINEER','PROGRAMMER'].includes(role))continue;
    if(await db.prepare('SELECT id FROM users WHERE role=?').get(role))continue;
    if(await db.prepare('SELECT id FROM users WHERE username=?').get(name))continue;
    const password=process.env[`INITIAL_${name.toUpperCase()}_PASSWORD`]||(!PROD?pass:'');
    if(password.length<8 || (PROD&&password.length<12))throw Error(`Задайте INITIAL_${name.toUpperCase()}_PASSWORD`);
    await db.prepare('INSERT INTO users(id,username,password_hash,role,is_active,created_at) VALUES (?,?,?,?,?,?)').run(uuid(),name,passwordHash(password),role,1,now());
  }
  if (!(await db.prepare('SELECT COUNT(*) AS n FROM equipment').get()).n) {
    const add = db.prepare('INSERT INTO equipment(id,name,type,location,state,updated_at) VALUES (?,?,?,?,?,?)');
    for (const x of [
      ['EQ-001','Силовий трансформатор Т-1','Трансформатор','ПС Північна, секція 1'],
      ['EQ-002','Силовий трансформатор Т-2','Трансформатор','ПС Північна, секція 2'],
      ['EQ-003','Генератор Г-1','Генератор','Машинний зал № 1'],
      ['EQ-004','Генератор Г-2','Генератор','Машинний зал № 2'],
      ['EQ-005','Вимикач ВВ-35/1','Вимикач','РУ 35 кВ'],
      ['EQ-006','Вимикач ВВ-35/2','Вимикач','РУ 35 кВ'],
      ['EQ-007','Електродвигун Н-1','Електродвигун','Насосна станція'],
      ['EQ-008','Електродвигун Н-2','Електродвигун','Насосна станція']
    ]) {await add.run(...x,'NORMAL',now());await db.prepare('UPDATE equipment SET serial_number=?,manufactured_on=?,installed_on=?,commissioned_on=?,retirement_on=? WHERE id=?').run('SN-'+x[0],'2020-01-15','2020-06-01','2020-06-15','2040-06-15',x[0]);}
  }
  for(const d of await db.prepare('SELECT id FROM equipment').all()){
    if(!(await deviceParameters(d.id)).length)for(const param of standardParameters)await db.prepare('INSERT INTO equipment_parameters VALUES (?,?,?,?,?,?,?)').run(d.id,...param);
  }
  if (!(await db.prepare('SELECT COUNT(*) AS n FROM rules').get()).n) {
    const add = db.prepare('INSERT INTO rules VALUES (?,?,?,?,?,?,?,?,?)');
    for (const [name,metric,cmp,w,e] of [['Температура корпусу', 'temperature', 'gt', 75, 90],
     ['Рівень вібрації', 'vibration', 'gt', 4.5, 7],
     ['Низька напруга', 'voltage', 'lt', 210, 195]
    ]) await add.run(uuid(),name,null,metric,cmp,w,e,1,now());
  }
  if (!(await db.prepare('SELECT COUNT(*) AS n FROM telemetry').get()).n) {
    const equip = (await db.prepare('SELECT id FROM equipment ORDER BY id').all());
    const samples=[];
    const ts0 = Date.now();
    for (const [index, device] of equip.entries()) {
      for (let j=41;j>=0;j--) {
        const a = (41-j) / 4 + index;
        let temperature = 49 + 6*Math.sin(a) + index*1.7;
        let vibration = 1.3 + Math.abs(1.4*Math.sin(a*1.5)) + index*0.07;
        let voltage = 229 + 3*Math.sin(a*.8);
        if (index===2 && j<8) temperature = 78 + Math.sin(a)*2;
        if (index===6 && j<6) vibration = 7.5 + Math.sin(a)*0.3;
        const state = temperature>=90||vibration>=7||voltage<=195 ? 'EMERGENCY' :
          temperature>=75||vibration>=4.5||voltage<=210 ? 'WARNING' : 'NORMAL';
        samples.push([uuid(),device.id,new Date(ts0-j*60000).toISOString(),
          +temperature.toFixed(2), +vibration.toFixed(2),+voltage.toFixed(2),state]);
        if (j===0) (await db.prepare('UPDATE equipment SET state=?, updated_at=? WHERE id=?')
          .run(state,now(),device.id));
      }
    }
    for(let i=0;i<samples.length;i+=84){
      const chunk=samples.slice(i,i+84);
      await db.prepare('INSERT INTO telemetry(id,equipment_id,timestamp,temperature,vibration,voltage,state) VALUES '+chunk.map(()=>'(?,?,?,?,?,?,?)').join(',')).run(...chunk.flat());
    }
    const initial = (await db.prepare("SELECT t.* FROM telemetry t JOIN (SELECT equipment_id,MAX(timestamp) ts FROM telemetry GROUP BY equipment_id) z ON t.equipment_id=z.equipment_id AND t.timestamp=z.ts WHERE t.state!='NORMAL'").all());
    for (const t of initial) {
      const description = `Демонстраційна подія: зафіксовано стан «${t.state==='EMERGENCY'?'Аварія':'Попередження'}»`;
      (await db.prepare('INSERT INTO events(id,equipment_id,timestamp,event_type,metric,value,description,status) VALUES (?,?,?,?,?,?,?,?)')
        .run(uuid(),t.equipment_id,t.timestamp,t.state,t.state==='EMERGENCY'?'vibration':'temperature',
          t.state==='EMERGENCY'?t.vibration:t.temperature,description,t.state==='EMERGENCY'?'active':'closed'));
    }
  }
}


function sessionToken(req) {
  return (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('enerhospektr_session='))?.slice("enerhospektr_session=".length)||'';
}
function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
async function makeSession(user) {
  const token=crypto.randomBytes(32).toString('hex');
  await db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(now());
  await db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(tokenHash(token),user.id,new Date(Date.now()+43200000).toISOString());
  return token;
}
async function currentUser(req) {
  const token=sessionToken(req);
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  return await db.prepare('SELECT u.id,u.username,u.role,u.is_active,u.email,u.email_enabled FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at>? AND u.is_active=1').get(tokenHash(token),now())||null;
}
function json(res, status, value) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
  res.end(JSON.stringify(value));
}
function error(res,status,message) { json(res,status,{error:message}); }
function params(url) { return new URL(url,`http://${HOST}`); }
function requireAuth(res,user,roles) {
  if (!user) {error(res,401,'Потрібна авторизація');return false;}
  if (roles && !roles.includes(user.role)) {error(res,403,'Недостатньо прав');return false;}
  return true;
}
async function readBody(req) {
  let size=0; const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>65536) throw Object.assign(new Error('Тіло запиту завелике'),{status:413});
    chunks.push(chunk);
  }
  if (!size) return {};
  try {const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!body||typeof body!=='object'||Array.isArray(body))throw Error();return body;}
  catch {throw Object.assign(new Error('Некоректний JSON'),{status:400});}
}
function safeNum(v, name, min, max) {
  if (typeof v!=='number' || !Number.isFinite(v) || v<min || v>max) throw Object.assign(new Error(`Некоректне значення: ${name}`),{status:400});
  return v;
}
function isTls(req) {
  return SECURE || !!req.socket.encrypted || (process.env.TRUST_PROXY==='1' && req.headers['x-forwarded-proto']==='https');
}
function sendEvent(kind,payload) {
  const msg=`event: ${kind}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of responders) { try {res.write(msg);}catch {responders.delete(res);} }
}
function enrichEvents(rows) { return rows; }
function stateLabel(s) {return ({NORMAL:'Норма',WARNING:'Попередження',EMERGENCY:'Аварія'})[s]||s;}
async function classify(reading, equipmentId) {
  const rules=await applicableRules(equipmentId);
  return evaluate(reading,rules.filter(r=>r.enabled));
}
async function applicableRules(id){
  const rows=await db.prepare('SELECT * FROM rules WHERE equipment_id IS NULL OR equipment_id=? ORDER BY equipment_id DESC NULLS LAST, updated_at DESC,id').all(id);
  const result=new Map();for(const r of rows){const k=r.metric+':'+r.comparison;if(!result.has(k))result.set(k,r);}return [...result.values()];
}
async function sendEmail(event,device,recipient){
  const url=process.env.EMAIL_WEBHOOK_URL,id=uuid(),created=now();
  const valid=url&&/^https:\/\//i.test(url);
  await db.prepare('INSERT INTO notifications VALUES (?,?,?,?,?,?,?)').run(id,event.id,'email',valid?'queued':'not_configured',created,null,recipient.email);
  if(!valid)return;
  let status='failed',details=recipient.email;
  try{
    const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...(process.env.NOTIFICATION_WEBHOOK_TOKEN?{Authorization:`Bearer ${process.env.NOTIFICATION_WEBHOOK_TOKEN}`}:{})},body:JSON.stringify({to:recipient.email,subject:'Енергоспектр: аварійна подія',eventId:event.id,equipment:device.name,description:event.description,timestamp:event.timestamp}),signal:AbortSignal.timeout(1800)});
    status=r.ok?'accepted':'failed';details+=` · HTTP ${r.status}`;
  }catch(e){details+=' · Помилка доставки';}
  await db.prepare('UPDATE notifications SET delivery_status=?,dispatched_at=?,details=? WHERE id=?').run(status,now(),details,id);
}
async function publishNotification(event,device){
  sendEvent('alarm',{event,equipment:device});
  const recipients=await db.prepare('SELECT email FROM users WHERE is_active=1 AND email_enabled=1 AND email IS NOT NULL').all();
  await Promise.all(recipients.map(u=>sendEmail(event,device,u)));
}
async function ingest(data) {
  if (typeof data.equipmentId!=='string') throw Object.assign(new Error('Вкажіть обладнання'),{status:400});
  const {t,event,device}=await db.transaction(async()=>{
  const device=await db.prepare('SELECT * FROM equipment WHERE id=?'+db.lockRow).get(data.equipmentId);
  if(!device)throw bad('Обладнання не знайдено',404);
  const definitions=await deviceParameters(device.id);
  const supplied=data.values===undefined?Object.fromEntries(definitions.filter(d=>Object.hasOwn(data,d.metric)).map(d=>[d.metric,data[d.metric]])):data.values;
  if(!supplied||typeof supplied!=='object'||Array.isArray(supplied)||Object.keys(supplied).length!==definitions.length||!definitions.length)throw bad('Неповний або некоректний набір показників');
  const reading=Object.fromEntries(definitions.map(d=>[d.metric,safeNum(Object.hasOwn(supplied,d.metric)?supplied[d.metric]:undefined,d.name,d.min_value,d.max_value)]));
  const date=now();
  const detected=(await classify(reading,device.id));
  const t={id:uuid(),equipment_id:device.id,timestamp:date,temperature:reading.temperature??null,vibration:reading.vibration??null,voltage:reading.voltage??null,values:reading,state:detected.state};
  const changed=detected.state!==device.state;
  let event=null;
  // Обидві операції виконуються в одній транзакції, щоб не втратити зміну стану.

    (await db.prepare('INSERT INTO telemetry(id,equipment_id,timestamp,temperature,vibration,voltage,state,values_json) VALUES (?,?,?,?,?,?,?,?)')
      .run(t.id,t.equipment_id,t.timestamp,t.temperature??null,t.vibration??null,t.voltage??null,t.state,JSON.stringify(reading)));
    (await db.prepare('UPDATE equipment SET state=?, updated_at=? WHERE id=?').run(t.state,changed?date:device.updated_at,device.id));
    if (changed) {
      const trigger=detected.trigger;
      const message=t.state==='NORMAL'?`Показники нормалізувалися, попередній стан: ${stateLabel(device.state)}`:
        `Стан «${stateLabel(t.state)}»: ${trigger.ruleName}, ${trigger.value}`;
      event={id:uuid(),equipment_id:device.id,timestamp:date,event_type:t.state,
        metric:trigger?.metric||null,value:trigger?.value??null,description:message,
        status:t.state==='EMERGENCY'?'active':'closed'};
      (await db.prepare('INSERT INTO events(id,equipment_id,timestamp,event_type,metric,value,description,status) VALUES(?,?,?,?,?,?,?,?)')
        .run(event.id,event.equipment_id,event.timestamp,event.event_type,event.metric,event.value,event.description,event.status));
    }
    if (event) (await logAction('system','STATE_CHANGE',device.id,event.description));
    return {t,event,device};
  });
  sendEvent('telemetry',{reading:t,equipmentId:device.id,event});
  const processingMs=Math.round((performance.now()-(data._start??performance.now()))*100)/100;
  if (event && event.event_type==='EMERGENCY') publishNotification(event,device).catch(e=>console.error('Email:',e.message));
  else if (event) sendEvent('event',{event,equipment:device});
  return {reading:t, event, processingMs};
}
function kyivDateStart(day) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||Number.isNaN(Date.parse(day+'T00:00:00Z'))||new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day)
    throw Object.assign(new Error('Некоректна дата'),{status:400});
  const midnight=Date.parse(day+'T00:00:00Z');
  const parts=new Intl.DateTimeFormat('en-US',{
    timeZone:'Europe/Kyiv',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit'
  }).formatToParts(new Date(midnight));
  const v=Object.fromEntries(parts.map(p=>[p.type,p.value]));
  const offset=Date.UTC(+v.year,+v.month-1,+v.day,+v.hour,+v.minute,+v.second)-midnight;
  return new Date(midnight-offset).toISOString();
}
function nextDay(day) {
  kyivDateStart(day);
  const d=new Date(Date.parse(day+'T00:00:00Z')+86400000);
  return d.toISOString().slice(0,10);
}
function addDateFilter(clauses,args,search){
  const from=search.get('from'),to=search.get('to');
  if(from&&to&&from>to)throw Object.assign(new Error('Початкова дата після кінцевої'),{status:400});
  if(from){clauses.push('v.timestamp>=?');args.push(kyivDateStart(from));}
  if(to){clauses.push('v.timestamp<?');args.push(kyivDateStart(nextDay(to)));}
}
function integerParam(search,key,defaultValue,min,max) {
  const raw=search.get(key);if(raw===null)return defaultValue;
  const n=Number(raw);
  if(!/^\d+$/.test(raw)||!Number.isSafeInteger(n)||n<min||n>max)throw Object.assign(new Error(`Некоректний параметр ${key}`),{status:400});
  return n;
}
async function queryEvents(search, maxRows = 500) {
  const clauses=['1=1'],args=[];
  if (search.get('status')){clauses.push('v.status=?');args.push(search.get('status'));}
  if (search.get('type')){clauses.push('v.event_type=?');args.push(search.get('type'));}
  if (search.get('equipmentId')){clauses.push('v.equipment_id=?');args.push(search.get('equipmentId'));}
  addDateFilter(clauses,args,search);
  if (search.get('q')){clauses.push('(v.description LIKE ? OR e.name LIKE ?)');args.push(`%${search.get('q')}%`,`%${search.get('q')}%`);}
  const where=clauses.join(' AND ');
  const count=(await db.prepare(`SELECT COUNT(*) n FROM events v JOIN equipment e ON e.id=v.equipment_id WHERE ${where}`).get(...args)).n;
  const limit=integerParam(search,'limit',100,1,maxRows);
  const offset=integerParam(search,'offset',0,0,100000000);
  const rows=(await db.prepare(`SELECT v.*,e.name equipment_name FROM events v JOIN equipment e ON e.id=v.equipment_id WHERE ${where} ORDER BY v.timestamp DESC LIMIT ? OFFSET ?`).all(...args,limit,offset));
  return {rows,total:count,limit,offset};
}
function csvCell(x){let value=String(x??'');if(typeof x==='string'&&/^[=+@\-\t\r]/.test(value))value="'"+value;return `"${value.replace(/"/g,'""')}"`;}
function csvResponse(res,rows){
  res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="enerhospektr-report.csv"','Cache-Control':'no-store'});
  res.end('\ufeff'+rows.map(r=>r.map(csvCell).join(';')).join('\r\n'));
}
async function reportData(search) {
  const s=new URLSearchParams(search);s.set('limit','500');s.set('offset','0');
  // Пошук із звітного періоду використовується без обмеження 500 записів.
  const clauses=['1=1'],args=[];
  addDateFilter(clauses,args,s);
  const where=clauses.join(' AND ');
  const rows=(await db.prepare(`SELECT v.*, e.name equipment_name FROM events v JOIN equipment e ON e.id=v.equipment_id WHERE ${where} ORDER BY v.timestamp DESC`).all(...args));
  const counts={NORMAL:0,WARNING:0,EMERGENCY:0};rows.forEach(x=>counts[x.event_type]++);
  const byEquipment=Object.entries(rows.reduce((acc,x)=>(acc[x.equipment_name]=(acc[x.equipment_name]||0)+1,acc),{})).sort((a,b)=>b[1]-a[1]);
  const grouped=new Map();
  for (const event of rows) {
    const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(event.timestamp));
    if (!grouped.has(day)) grouped.set(day,{day,total:0,emergency:0});
    const item=grouped.get(day);item.total++;
    if(event.event_type==='EMERGENCY')item.emergency++;
  }
  const byDay=[...grouped.values()].sort((a,b)=>a.day.localeCompare(b.day));
  return {rows,counts,byEquipment,byDay,from:s.get('from'),to:s.get('to'),total:rows.length};
}
function escapeHtml(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function pdfReadyHtml(report) {
  const rows=report.rows.map(x=>`<tr><td>${escapeHtml(dateTime(x.timestamp))}</td><td>${escapeHtml(x.equipment_name)}</td><td>${stateLabel(x.event_type)}</td><td>${escapeHtml(x.description)}</td></tr>`).join('');
  return `<!doctype html><html lang="uk"><head><meta charset="utf-8"><title>Звіт Енергоспектр</title><style>body{font-family:Arial,sans-serif;color:#203243;margin:34px}h1{color:#24577a}small{color:#627487}table{border-collapse:collapse;width:100%;font-size:11px}td,th{padding:8px;border:1px solid #cbd5e1;text-align:left}th{background:#e9f2f8}button{padding:12px 18px;background:#24577a;color:white;border:0;cursor:pointer}@media print{button{display:none}@page{size:A4 landscape;margin:13mm}}</style></head><body><button id="print-report" type="button">Друк / Зберегти як PDF</button><h1>Звіт про аварійні стани</h1><p>Період: ${escapeHtml(report.from?dateOnly(report.from):'початок спостереження')} – ${escapeHtml(report.to?dateOnly(report.to):'поточна дата')}</p><p>Усього подій: <b>${report.total}</b> · Аварій: <b>${report.counts.EMERGENCY}</b> · Попереджень: <b>${report.counts.WARNING}</b></p><table><thead><tr><th>Дата й час</th><th>Обладнання</th><th>Стан</th><th>Опис</th></tr></thead><tbody>${rows||'<tr><td colspan="4">Немає подій за вибраний період</td></tr>'}</tbody></table><p><small>Енергоспектр</small></p><script src="/js/print.js" defer></script></body></html>`;
}
function headers(req,res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'");
}
function staticFile(req,res,url) {
  const rel=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname);
  const target=path.resolve(ROOT,'public','.'+rel);
  if (!target.startsWith(path.resolve(ROOT,'public')+path.sep))return error(res,403,'Недопустимий шлях');
  let stat;try{stat=fs.statSync(target);}catch{return error(res,404,'Файл не знайдено');}
  if (!stat.isFile())return error(res,404,'Файл не знайдено');
  const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};
  res.writeHead(200,{'Content-Type':mime[path.extname(target)]||'application/octet-stream','Cache-Control':'no-store'});
  fs.createReadStream(target).pipe(res);
}
async function eventRow(id) {
  return (await db.prepare('SELECT v.*, e.name equipment_name FROM events v JOIN equipment e ON v.equipment_id=e.id WHERE v.id=?').get(id));
}
function permissionForMutation(req,user){
  if (!req.method.match(/^(POST|PUT|PATCH|DELETE)$/))return true;
  const origin=req.headers.origin;
  if (!origin) return true;
  try {
    const candidate=new URL(origin);
    const host=req.headers.host;
    return candidate.host===host;
  } catch{return false;}
}
async function handler(req,res) {
  headers(req,res);
  const u=params(req.url);const pathname=u.pathname;
  if (!pathname.startsWith('/api/'))return staticFile(req,res,u);
  if (!permissionForMutation(req))return error(res,403,'Некоректне походження запиту');
  const method=req.method;
  if (method==='GET'&&pathname==='/api/health'){await db.prepare('SELECT 1').get();return json(res,200,{status:'ok',time:now(),database:db.kind,mode:PROD?'production':'demo'});}
  if (method==='POST'&&pathname==='/api/auth/login') {
    const ip=req.socket.remoteAddress||'unknown';
    const attempts=loginAttempts.get(ip)||[];
    const recent=attempts.filter(t=>Date.now()-t<15*60*1000);
    if (recent.length>=10)return error(res,429,'Забагато спроб входу, спробуйте пізніше');
    const body=await readBody(req);
    const username=String(body.username||'').trim();const password=String(body.password||'');
    const found=(await db.prepare('SELECT * FROM users WHERE username=? AND is_active=1').get(username));
    if (!found || password.length>256 || !checkPassword(password,found.password_hash)) {
      recent.push(Date.now());loginAttempts.set(ip,recent);
      (await logAction(username||'(невідомо)','LOGIN_FAILED'));
      return error(res,401,'Невірний логін або пароль');
    }
    loginAttempts.delete(ip);
    res.setHeader('Set-Cookie',`enerhospektr_session=${await makeSession(found)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=43200${isTls(req)?'; Secure':''}`);
    (await logAction(found.username,'LOGIN'));
    return json(res,200,{user:{id:found.id,username:found.username,role:found.role}});
  }
  const user=(await currentUser(req));
  if (method==='GET'&&pathname==='/api/auth/me')return user?json(res,200,{user}):error(res,401,'Не авторизовано');
  if (!user && method==='POST' && pathname==='/api/telemetry') {
    const expected=process.env.SENSOR_API_KEY;
    const supplied=req.headers['x-api-key'];
    if (!expected || typeof supplied!=='string' || Buffer.byteLength(supplied)!==Buffer.byteLength(expected) || !crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected)))return error(res,401,'Некоректний ключ датчика');
  } else if (!requireAuth(res,user)) return;

  if (method==='POST'&&pathname==='/api/auth/logout') {
    await db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash(sessionToken(req)));
    for (const stream of responders) if(stream.session===sessionToken(req)) stream.end();
    res.setHeader('Set-Cookie',`enerhospektr_session=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0${isTls(req)?'; Secure':''}`);
    (await logAction(user.username,'LOGOUT'));return json(res,200,{ok:true});
  }
  if (method==='GET'&&pathname==='/api/stream') {
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
    res.write(`event: ready\ndata: ${JSON.stringify({time:now()})}\n\n`);
    res.session=sessionToken(req);res.userId=user.id; responders.add(res);
    const timer=setInterval(async()=>{try{if(!await currentUser(req))return res.end();res.write(': keepalive\n\n');}catch{res.end();}},5000);
    res.on('close',()=>{clearInterval(timer);responders.delete(res);});
    return;
  }
  if (method==='GET'&&pathname==='/api/summary') {
    const counts={NORMAL:0,WARNING:0,EMERGENCY:0};
    (await db.prepare('SELECT state,COUNT(*) n FROM equipment GROUP BY state').all()).forEach(x=>counts[x.state]=x.n);
    const total=(await db.prepare('SELECT COUNT(*) n FROM equipment').get()).n;
    const open=(await db.prepare("SELECT COUNT(*) n FROM events WHERE status!='closed' AND event_type='EMERGENCY'").get()).n;
    const latest=(await db.prepare('SELECT v.*,e.name equipment_name FROM events v JOIN equipment e ON e.id=v.equipment_id ORDER BY v.timestamp DESC LIMIT 6').all());
    return json(res,200,{total,counts,open,latest,serverTime:now()});
  }
  if (method==='GET'&&pathname==='/api/equipment')return json(res,200,{rows:(await db.prepare('SELECT * FROM equipment ORDER BY id').all())});
  if(method==='GET'&&pathname==='/api/units')return json(res,200,{rows:units});
  let eqMatch=pathname.match(/^\/api\/equipment\/([^/]+)\/parameters$/);
  if(method==='GET'&&eqMatch){const id=decodeURIComponent(eqMatch[1]);if(!await db.prepare('SELECT id FROM equipment WHERE id=?').get(id))return error(res,404,'Обладнання не знайдено');return json(res,200,{rows:await deviceParameters(id),rules:await applicableRules(id)});}
  const passportMatch=pathname.match(/^\/api\/equipment\/([^/]+)\/passport$/);
  if(method==='PATCH'&&passportMatch){
    if(!requireAuth(res,user,['OPERATOR','PROGRAMMER']))return;
    const id=decodeURIComponent(passportMatch[1]),b=await readBody(req),name=text(b.name,'назва'),type=text(b.type,'тип'),location=text(b.location,'місце'),serial=text(b.serial_number,'заводський номер',80);
    const dates=['manufactured_on','installed_on','commissioned_on','retirement_on'].map(k=>{const v=text(b[k],k,10);kyivDateStart(v);return v;});if(dates.some((v,i)=>i>0&&v<dates[i-1]))throw bad('Дати мають бути в хронологічному порядку');
    await db.transaction(async()=>{const r=await db.prepare('UPDATE equipment SET name=?,type=?,location=?,serial_number=?,manufactured_on=?,installed_on=?,commissioned_on=?,retirement_on=? WHERE id=?').run(name,type,location,serial,...dates,id);if(!r.changes)throw bad('Обладнання не знайдено',404);await logAction(user.username,'EQUIPMENT_UPDATE',id);});sendEvent('equipment',{id});return json(res,200,{ok:true});
  }
  if(method==='POST'&&pathname==='/api/equipment'){
    if(!requireAuth(res,user,['OPERATOR','PROGRAMMER']))return;
    const b=await readBody(req),id=text(b.id,'інвентарний номер',40),name=text(b.name,'назва'),type=text(b.type,'тип'),location=text(b.location,'місце'),serial=text(b.serial_number,'заводський номер',80);
    if(!/^[\p{L}\p{N}_.-]+$/u.test(id))throw bad('Інвентарний номер містить недопустимі символи');
    const dates=['manufactured_on','installed_on','commissioned_on','retirement_on'].map(k=>{const v=text(b[k],k,10);kyivDateStart(v);return v;});
    if(dates.some((v,i)=>i>0&&v<dates[i-1]))throw bad('Дати мають бути в хронологічному порядку');
    if(!Array.isArray(b.parameters)||!b.parameters.length||b.parameters.length>40)throw bad('Потрібно від 1 до 40 параметрів');
    const seen=new Set();const definitions=b.parameters.map(d=>{
      if(!d||typeof d!=='object'||Array.isArray(d))throw bad('Некоректний параметр');
      const label=text(d.name,'назва параметра',80),unit=d.unit;
      const metric=d.metric===undefined?generateMetricCode(label,unit,seen):text(d.metric,'код параметра',40);
      if(!/^[a-z][a-z0-9_]{0,39}$/.test(metric)||seen.has(metric)||['constructor','prototype','__proto__','id','equipment_id','timestamp','state','values','values_json'].includes(metric)||!units.includes(unit))throw bad('Некоректний або повторний параметр');seen.add(metric);
      const min=safeNum(d.min_value,'мінімум',-1e12,1e12),max=safeNum(d.max_value,'максимум',-1e12,1e12),nom=safeNum(d.nominal,'номінал',min,max);
      if(min>=max||(['vibration','voltage'].includes(metric)&&min<0))throw bad('Некоректний діапазон параметра');
      if(standardParameters.some(p=>p[0]===metric&&p[2]!==unit))throw bad('Для стандартного коду використайте стандартну одиницю або інший код');
      return [metric,label,unit,min,max,nom];
    });
    await db.transaction(async()=>{
      if(await db.prepare('SELECT id FROM equipment WHERE id=?').get(id))throw bad('Інвентарний номер вже існує',409);
      await db.prepare('INSERT INTO equipment(id,name,type,location,state,updated_at,serial_number,manufactured_on,installed_on,commissioned_on,retirement_on) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id,name,type,location,'NORMAL',now(),serial,...dates);
      for(const d of definitions){await db.prepare('INSERT INTO equipment_parameters VALUES (?,?,?,?,?,?,?)').run(id,...d);
        // New devices get independent thresholds, configured on the Parameters page.
        for(const cmp of ['gt','lt']){const global=await db.prepare('SELECT * FROM rules WHERE equipment_id IS NULL AND metric=? AND comparison=? ORDER BY id LIMIT 1').get(d[0],cmp);if(global){const span=d[4]-d[3],w=cmp==='gt'?d[4]-span*.1:d[3]+span*.1,e=cmp==='gt'?d[4]:d[3];await db.prepare('INSERT INTO rules VALUES (?,?,?,?,?,?,?,?,?)').run(uuid(),d[1],id,d[0],cmp,w,e,0,now());}}
      }
      await logAction(user.username,'EQUIPMENT_CREATE',id,name);
    });sendEvent('equipment',{id});return json(res,201,{id});
  }
  if(method==='GET'&&pathname==='/api/settings')return json(res,200,{email:user.email||'',email_enabled:!!user.email_enabled});
  if(method==='PATCH'&&pathname==='/api/settings'){
    const b=await readBody(req),email=emailAddress(b.email);if(typeof b.email_enabled!=='boolean')throw bad('Вкажіть стан сповіщень');
    await uniqueEmail(email,user.id);await db.prepare('UPDATE users SET email=?,email_enabled=? WHERE id=?').run(email,b.email_enabled?1:0,user.id);await logAction(user.username,'SETTINGS_UPDATE',user.id);return json(res,200,{ok:true});
  }
  if(method==='PATCH'&&pathname==='/api/auth/password'){
    const b=await readBody(req),password=text(b.new_password,'новий пароль',256);if(password.length<8)throw bad('Пароль має містити не менше 8 символів');
    const row=await db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id);if(typeof b.current_password!=='string'||b.current_password.length>256||!checkPassword(b.current_password,row.password_hash))throw bad('Неправильний поточний пароль');
    await db.transaction(async()=>{await db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(passwordHash(password),user.id);await db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash!=?').run(user.id,tokenHash(sessionToken(req)));await logAction(user.username,'PASSWORD_CHANGE',user.id);});
    for(const stream of responders)if(stream.userId===user.id&&stream.session!==sessionToken(req))stream.end();return json(res,200,{ok:true});
  }
  if (method==='GET'&&pathname==='/api/rules'){
    return json(res,200,{rows:(await db.prepare('SELECT r.*, e.name equipment_name FROM rules r LEFT JOIN equipment e ON e.id=r.equipment_id ORDER BY r.metric,r.name').all())});
  }
  if (method==='GET'&&pathname==='/api/telemetry') {
    const equipmentId=u.searchParams.get('equipmentId');
    if (!equipmentId)return error(res,400,'Вкажіть equipmentId');
    const limit=integerParam(u.searchParams,'limit',60,1,250);
    return json(res,200,{rows:(await db.prepare('SELECT * FROM telemetry WHERE equipment_id=? ORDER BY timestamp DESC LIMIT ?').all(equipmentId,limit)).reverse().map(r=>({...r,values:sampleValues(r)}))});
  }
  if (method==='POST'&&pathname==='/api/telemetry') {
    if (PROD&&!isTls(req))return error(res,403,'Для телеметрії потрібен TLS');
    if (user&&user.role!=='PROGRAMMER')return error(res,403,'Недостатньо прав');
    const body=await readBody(req);body._start=performance.now();
    return json(res,201,(await ingest(body)));
  }
  if (method==='GET'&&pathname==='/api/events/csv') {
    const q=new URLSearchParams(u.searchParams);q.set('limit','100000');q.set('offset','0');
    const rows=(await queryEvents(q,100000)).rows;
    const head=['Дата і час','Обладнання','Рівень','Опис','Показник','Значення','Статус обробки'];
    csvResponse(res,[head,...rows.map(x=>[dateTime(x.timestamp),x.equipment_name,stateLabel(x.event_type),x.description,x.metric,x.value,x.status])]);
    return;
  }
  if (method==='GET'&&pathname==='/api/events')return json(res,200,(await queryEvents(u.searchParams)));
  let match=pathname.match(/^\/api\/events\/([^/]+)(?:\/(ack|close|comments))?$/);
  if(method==='GET'&&match&&!match[2]){
    const row=await eventRow(match[1]);if(!row)return error(res,404,'Подію не знайдено');
    const param=row.metric?(await deviceParameters(row.equipment_id)).find(d=>d.metric===row.metric):null;return json(res,200,{row,parameter:param||null,comments:await db.prepare('SELECT * FROM event_comments WHERE event_id=? ORDER BY timestamp,id').all(row.id)});
  }
  if(method==='POST'&&match&&match[2]){
    const action=match[2];if(!requireAuth(res,user,action==='comments'?['ENGINEER','OPERATOR','PROGRAMMER']:['ENGINEER','PROGRAMMER']))return;
    const b=await readBody(req);
    const row=await db.transaction(async()=>{
      const target=await db.prepare('SELECT * FROM events WHERE id=?'+db.lockRow).get(match[1]);if(!target)throw bad('Подію не знайдено',404);
      if(target.event_type!=='EMERGENCY'||target.status==='closed')throw bad('Аварія неактивна або вже закрита',409);
      if(action==='ack'){
        if(target.status!=='active')throw bad('Аварію вже підтверджено',409);
        await db.prepare("UPDATE events SET status='acknowledged',acknowledged_by=?,acknowledged_at=? WHERE id=?").run(user.username,now(),target.id);
      }else{
        if(action==='close'&&target.status!=='acknowledged')throw bad('Спочатку підтвердіть аварію',409);
        const comment=text(b.comment,'коментар',2000);
        await db.prepare('INSERT INTO event_comments VALUES (?,?,?,?,?)').run(uuid(),target.id,user.username,now(),comment);
        if(action==='close')await db.prepare("UPDATE events SET status='closed',closed_by=?,closed_at=? WHERE id=?").run(user.username,now(),target.id);
      }
      await logAction(user.username,({ack:'EVENT_ACK',close:'EVENT_CLOSE',comments:'EVENT_COMMENT'})[action],target.id);return eventRow(target.id);
    });sendEvent('event',{event:row});return json(res,200,{row});
  }
  if((method==='POST'&&pathname==='/api/rules')||(method==='PUT'&&/^\/api\/rules\/[^/]+$/.test(pathname))){
    if(!requireAuth(res,user,['OPERATOR','PROGRAMMER']))return;
    const b=await readBody(req),eq=text(b.equipment_id,'обладнання',40),metric=b.metric,comparison=b.comparison;
    if(!['gt','lt'].includes(comparison))throw bad('Некоректна умова');
    const d=(await deviceParameters(eq)).find(d=>d.metric===metric);if(!d)throw bad('Параметр не належить обладнанню');
    const w=safeNum(b.warning_value,'попередження',d.min_value,d.max_value),e=safeNum(b.emergency_value,'аварія',d.min_value,d.max_value);
    if((comparison==='gt'&&e<=w)||(comparison==='lt'&&e>=w))throw bad('Аварійний поріг має бути суворішим за попереджувальний');
    const enabled=b.enabled===false?0:1;
    const id=await db.transaction(async()=>{
      await db.prepare('SELECT id FROM equipment WHERE id=?'+db.lockRow).get(eq);
      const opposite=(await applicableRules(eq)).find(r=>r.metric===metric&&r.comparison!==comparison&&r.enabled);if(enabled&&opposite&&((comparison==='gt'&&w<=opposite.warning_value)||(comparison==='lt'&&w>=opposite.warning_value)))throw bad('Нижня межа попередження має бути меншою за верхню');
      let existing=await db.prepare('SELECT id FROM rules WHERE equipment_id=? AND metric=? AND comparison=? ORDER BY updated_at DESC,id LIMIT 1').get(eq,metric,comparison);
      if(method==='PUT'&&(!existing||existing.id!==pathname.split('/').at(-1)))throw bad('Правило не знайдено',404);
      const id=existing?.id||uuid(),name=text(b.name||d.name,'назва',100);
      if(existing)await db.prepare('UPDATE rules SET name=?,warning_value=?,emergency_value=?,enabled=?,updated_at=? WHERE id=?').run(name,w,e,enabled,now(),id);
      else await db.prepare('INSERT INTO rules VALUES (?,?,?,?,?,?,?,?,?)').run(id,name,eq,metric,comparison,w,e,enabled,now());
      await logAction(user.username,existing?'RULE_UPDATE':'RULE_CREATE',id,name);return id;
    });sendEvent('rules',{id});return json(res,200,{ok:true,id});
  }
  if(method==='GET'&&pathname==='/api/notifications'){
    const unread=(await db.prepare('SELECT COUNT(*) n FROM events e LEFT JOIN notification_reads r ON r.event_id=e.id AND r.user_id=? WHERE r.event_id IS NULL').get(user.id)).n;
    const rows=await db.prepare('SELECT e.*,d.name equipment_name,r.event_id read_id FROM events e JOIN equipment d ON d.id=e.equipment_id LEFT JOIN notification_reads r ON r.event_id=e.id AND r.user_id=? ORDER BY e.timestamp DESC LIMIT 100').all(user.id);
    return json(res,200,{rows,unread});
  }
  if(method==='POST'&&pathname==='/api/notifications/read'){
    const b=await readBody(req);if(b.all===true)await db.prepare('INSERT INTO notification_reads(user_id,event_id) SELECT ?,id FROM events WHERE 1=1 ON CONFLICT(user_id,event_id) DO NOTHING').run(user.id);
    else {if(!await eventRow(b.event_id))throw bad('Подію не знайдено',404);await db.prepare('INSERT INTO notification_reads VALUES (?,?) ON CONFLICT(user_id,event_id) DO NOTHING').run(user.id,b.event_id);}
    return json(res,200,{ok:true});
  }
  if (method==='GET'&&pathname==='/api/audit'){
    if (!requireAuth(res,user,['ADMINISTRATOR','PROGRAMMER']))return;
    return json(res,200,{rows:(await db.prepare('SELECT * FROM audit ORDER BY timestamp DESC LIMIT 250').all())});
  }
  if (method==='GET'&&pathname==='/api/users') {
    if (!requireAuth(res,user,['ADMINISTRATOR','PROGRAMMER']))return;
    return json(res,200,{rows:(await db.prepare('SELECT id,username,role,is_active,created_at,email FROM users ORDER BY username').all())});
  }
  if (method==='POST'&&pathname==='/api/users') {
    if (!requireAuth(res,user,['ADMINISTRATOR','PROGRAMMER']))return;
    const b=await readBody(req),username=String(b.username||'').trim(),password=String(b.password||'');
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)||password.length<8||password.length>256||!roles.includes(b.role))return error(res,400,'Некоректний логін, пароль або роль');
    if ((await db.prepare('SELECT 1 FROM users WHERE username=?').get(username)))return error(res,409,'Такий логін уже є');
    if(user.role!=='PROGRAMMER'&&b.role==='PROGRAMMER')throw bad('Лише програміст може призначити цю роль',403);const email=emailAddress(b.email);await uniqueEmail(email);await db.prepare('INSERT INTO users(id,username,password_hash,role,is_active,created_at,email) VALUES (?,?,?,?,?,?,?)').run(uuid(),username,passwordHash(password),b.role,1,now(),email);
    (await logAction(user.username,'USER_CREATE',username,b.role));return json(res,201,{ok:true});
  }
  match=pathname.match(/^\/api\/users\/([^/]+)$/);
  if (method==='PUT'&&match) {
    if (!requireAuth(res,user,['ADMINISTRATOR','PROGRAMMER']))return;
    const b=await readBody(req);
    if (!roles.includes(b.role)||typeof b.is_active!=='boolean')return error(res,400,'Некоректна роль або стан');
    if (match[1]===user.id&&(!b.is_active||b.role!==user.role))return error(res,409,'Не можна деактивувати або понизити власний обліковий запис');
    const target=await db.prepare('SELECT role FROM users WHERE id=?').get(match[1]);if(!target)throw bad('Користувача не знайдено',404);if(user.role!=='PROGRAMMER'&&(target.role==='PROGRAMMER'||b.role==='PROGRAMMER'))throw bad('Недостатньо прав',403);
    const r=(await db.prepare('UPDATE users SET role=?,is_active=? WHERE id=?').run(b.role,b.is_active?1:0,match[1]));
    if (!r.changes)return error(res,404,'Користувача не знайдено');
    if(match[1]!==user.id){await db.prepare('DELETE FROM sessions WHERE user_id=?').run(match[1]);for(const stream of responders)if(stream.userId===match[1])stream.end();}
    (await logAction(user.username,'USER_UPDATE',match[1],`${b.role}/${b.is_active}`));return json(res,200,{ok:true});
  }
  if (method==='GET'&&pathname==='/api/reports/summary') {
    const rpt=(await reportData(u.searchParams));delete rpt.rows;
    return json(res,200,rpt);
  }
  if (method==='GET'&&pathname==='/api/reports/csv') {
    const rpt=(await reportData(u.searchParams));
    const head=['Дата і час','Обладнання','Стан','Опис','Показник','Значення','Статус обробки'];
    const lines=[head,...rpt.rows.map(x=>[dateTime(x.timestamp),x.equipment_name,stateLabel(x.event_type),x.description,x.metric,x.value,x.status])];
    csvResponse(res,lines);return;
  }
  if (method==='GET'&&pathname==='/api/reports/print') {
    const report=await reportData(u.searchParams);
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    return res.end(pdfReadyHtml(report));
  }
  if(pathname.startsWith('/api/demo/')){
    if(!requireAuth(res,user,['PROGRAMMER']))return;
    if(method==='GET'&&pathname==='/api/demo/status')return json(res,200,{running:!!demoTimer,...sim,busy:demoBusy,forced:[...forcedScenarios].map(([equipmentId,scenario])=>({equipmentId,...scenario}))});
    if(method==='POST'&&pathname==='/api/demo/reading'){
      const b=await readBody(req);const device=await db.prepare('SELECT id FROM equipment WHERE id=?').get(b.equipmentId);if(!device)throw bad('Обладнання не знайдено',404);
      const mode=b.mode||'NORMAL';if(!['NORMAL','WARNING','EMERGENCY','MANUAL'].includes(mode))throw bad('Некоректний сценарій');
      const values=await generateValues(device.id,mode,b.metric,b.direction,b.value);
      const result=await ingest({equipmentId:device.id,values,_start:performance.now()});
      if(mode==='NORMAL')forcedScenarios.delete(device.id);
      else if(b.hold===true){
        // Store the actual scenario readings so subsequent cycles do not randomly clear the fault.
        forcedScenarios.set(device.id,{mode,metric:b.metric||'',values});
      }
      await logAction(user.username,'SIM_READING',device.id,mode);return json(res,201,result);
    }
    if(method==='POST'&&pathname==='/api/demo/reset'){forcedScenarios.clear();await logAction(user.username,'SIM_RESET');return json(res,200,{ok:true});}
    if(method==='POST'&&pathname==='/api/demo/autoplay'){
      const b=await readBody(req);if(typeof b.running!=='boolean')throw bad('Задайте running');
      const next={interval:safeNum(b.interval??sim.interval,'інтервал',1000,60000),speed:safeNum(b.speed??sim.speed,'швидкість',.5,10),randomness:safeNum(b.randomness??sim.randomness,'випадковість',0,30),warningRate:safeNum(b.warningRate??sim.warningRate,'частота попереджень',0,50),emergencyRate:safeNum(b.emergencyRate??sim.emergencyRate,'частота аварій',0,50),equipmentId:b.equipmentId??sim.equipmentId};
      if(next.warningRate+next.emergencyRate>100)throw bad('Сума імовірностей перевищує 100%');if(next.equipmentId&&!await db.prepare('SELECT id FROM equipment WHERE id=?').get(next.equipmentId))throw bad('Обладнання не знайдено');
      Object.assign(sim,next);if(demoTimer)clearInterval(demoTimer);demoTimer=null;
      if(b.running)demoTimer=setInterval(simulationCycle,Math.max(100,sim.interval/sim.speed));
      await logAction(user.username,'SIM_AUTOPLAY','',b.running?'started':'stopped');return json(res,200,{running:!!demoTimer,...sim});
    }
  }
  return error(res,404,'Маршрут не знайдено');
}
// Simulate physical readings; the ordinary ingestion pipeline decides the state.
async function generateValues(id,mode='NORMAL',metric='',direction='',manual){
  const defs=await deviceParameters(id),rules=(await applicableRules(id)).filter(r=>r.enabled),values={};
  for(const d of defs){
    let low=d.min_value,high=d.max_value;
    for(const r of rules.filter(r=>r.metric===d.metric)){const margin=Math.max(1e-8,Math.abs(r.warning_value)*1e-6);if(r.comparison==='gt')high=Math.min(high,r.warning_value-margin);else low=Math.max(low,r.warning_value+margin);}
    const v=d.nominal+(Math.random()-.5)*2*Math.abs(d.nominal||1)*sim.randomness/100;
    values[d.metric]=low<=high?Math.max(low,Math.min(high,v)):d.nominal;
  }
  if(mode==='MANUAL'){const d=defs.find(x=>x.metric===metric);if(!d)throw bad('Невідомий параметр');values[metric]=safeNum(manual,d.name,d.min_value,d.max_value);}
  else if(mode!=='NORMAL'){
    const options=rules.filter(r=>(!metric||r.metric===metric)&&(!direction||r.comparison===direction)&&defs.some(d=>d.metric===r.metric));
    if(!options.length)throw bad('Спочатку встановіть активні пороги для цього сценарію');
    const r=options[Math.floor(Math.random()*options.length)];values[r.metric]=mode==='EMERGENCY'?r.emergency_value:(r.warning_value+r.emergency_value)/2;
  }
  return values;
}
async function simulationCycle(){
  if(demoBusy)return;demoBusy=true;
  try{const equipment=sim.equipmentId?[{id:sim.equipmentId}]:await db.prepare('SELECT id FROM equipment ORDER BY id').all();
    for(const d of equipment){if(!demoTimer)break;const roll=Math.random()*100;const mode=roll<sim.emergencyRate?'EMERGENCY':roll<sim.emergencyRate+sim.warningRate?'WARNING':'NORMAL';let values;
      try{values=forcedScenarios.get(d.id)?.values||await generateValues(d.id,mode);}catch{values=await generateValues(d.id,'NORMAL');}
      await ingest({equipmentId:d.id,values,_start:performance.now()});
    }
  }catch(e){console.error('Simulator:',e.message);}finally{demoBusy=false;}
}
const secureOpts=SECURE?{cert:fs.readFileSync(process.env.TLS_CERT_FILE),key:fs.readFileSync(process.env.TLS_KEY_FILE),minVersion:'TLSv1.2'}:null;
const ready=db.initialize().then(()=>db.transaction(async()=>{await db.seedLock();await seed();}));
const requestHandler=(req,res)=>ready.then(()=>handler(req,res)).catch(e=>{
  if(e.code==='23505'||String(e.code).includes('SQLITE_CONSTRAINT_UNIQUE'))e=Object.assign(new Error('Запис уже існує'),{status:409});
  if (!e.status || e.status>=500) console.error(e);
  if (!res.headersSent)error(res,e.status||500,e.status?e.message:'Внутрішня помилка сервера');
  else res.end();
});
const server=SECURE?https.createServer(secureOpts,requestHandler):http.createServer(requestHandler);
if (require.main===module) ready.then(()=>server.listen(PORT,HOST,()=>{
  console.log(`Енергоспектр: ${SECURE?'https':'http'}://${HOST}:${PORT}`);
  console.log(`Database: ${db.kind}`);
})).catch(e=>{console.error('Не вдалося підключити БД:',e.message);process.exitCode=1;db.close();});
module.exports={server,db,ingest,classify,reportData,ready};
