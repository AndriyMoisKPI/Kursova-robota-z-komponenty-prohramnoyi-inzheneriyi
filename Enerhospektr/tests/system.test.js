'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'enerhospektr-test-'));
process.env.DB_PATH=path.join(tmp,'test.sqlite');
process.env.NODE_ENV='test';
if(process.env.ENERHOSPEKTR_POSTGRES_TEST!=='1')delete process.env.TEST_DATABASE_URL;
process.env.EMAIL_WEBHOOK_URL='';process.env.SMS_WEBHOOK_URL='';
for(const [name,pass] of Object.entries({ADMIN:'Admin123!',OPERATOR:'Operator123!',ANALYST:'Analyst123!'}))process.env[`INITIAL_${name}_PASSWORD`]=pass;
process.env.SESSION_SECRET='test-secret-not-for-production';
const {server,db,classify,ready}=require('../server');
let url,adminCookie,analystCookie,operatorCookie,engineerCookie,programmerCookie;
async function send(route,method='GET',body=null,cookie=null){
 const r=await fetch(url+route,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},body:body?JSON.stringify(body):undefined});
 const contentType=r.headers.get('Content-Type')||'';
 const payload=contentType.includes('json')?await r.json():await r.text();
 return {status:r.status,headers:r.headers,body:payload};
}
async function login(username,password){
 const r=await send('/api/auth/login','POST',{username,password});
 assert.equal(r.status,200);
 return r.headers.get('set-cookie').split(';')[0];
}
test('Система моніторингу: API, ролі, правила, події, звіти',async t=>{
 await ready;
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 url=`http://127.0.0.1:${server.address().port}`;
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await db.close();fs.rmSync(tmp,{recursive:true,force:true});});
 await t.test('Без авторизації захищений API не доступний',async()=>{
  assert.equal((await send('/api/equipment')).status,401);
  assert.equal((await send('/api/health')).body.status,'ok');
 });
 await t.test('П’ять ролей можуть увійти',async()=>{
  adminCookie=await login('admin','Admin123!');operatorCookie=await login('operator','Operator123!');analystCookie=await login('analyst','Analyst123!');engineerCookie=await login('engineer','Engineer123!');programmerCookie=await login('programmer','Programmer123!');
  const {body}=await send('/api/summary','GET',null,adminCookie);
  assert.equal(body.total,8);
  assert.equal(body.counts.NORMAL+body.counts.WARNING+body.counts.EMERGENCY,8);
 });
 await t.test('Оператор може створити та змінити правило; адміністратор та аналітик не можуть',async()=>{
  const rule={name:'Тестовий поріг температури',metric:'temperature',comparison:'gt',equipment_id:'EQ-002',warning_value:70,emergency_value:85,enabled:true};
  assert.equal((await send('/api/rules','POST',rule,analystCookie)).status,403);
  assert.equal((await send('/api/rules','POST',rule,adminCookie)).status,403);const created=await send('/api/rules','POST',rule,operatorCookie);
  assert.equal(created.status,200);
  const changed=await send(`/api/rules/${created.body.id}`,'PUT',{...rule,warning_value:65,emergency_value:82},operatorCookie);
  assert.equal(changed.status,200);
  const rules=(await send('/api/rules','GET',null,adminCookie)).body.rows;
  assert.equal(rules.find(r=>r.id===created.body.id).warning_value,65);
  assert.equal((await send('/api/rules','POST',{...rule,warning_value:90,emergency_value:80},operatorCookie)).status,400);
 });
 await t.test('Повнота телеметрії: відхилення некоректних повідомлень',async()=>{
  const response=await send('/api/telemetry','POST',{equipmentId:'EQ-002',temperature:58,vibration:2},programmerCookie);
  assert.equal(response.status,400);
  const noSensorKey=await send('/api/telemetry','POST',{equipmentId:'EQ-002',temperature:58,vibration:2,voltage:230});
  assert.equal(noSensorKey.status,401);
 });
 await t.test('Пороги станів та генерація подій при зміні стану',async()=>{
  const id='EQ-002';
  let r=await send('/api/telemetry','POST',{equipmentId:id,temperature:70,vibration:2,voltage:230},programmerCookie);
  assert.equal(r.status,201);assert.equal(r.body.reading.state,'WARNING');assert.equal(r.body.event.event_type,'WARNING');
  r=await send('/api/telemetry','POST',{equipmentId:id,temperature:92,vibration:2,voltage:230},programmerCookie);
  assert.equal(r.body.reading.state,'EMERGENCY');assert.equal(r.body.event.event_type,'EMERGENCY');
  const eventId=r.body.event.id;
  r=await send('/api/telemetry','POST',{equipmentId:id,temperature:93,vibration:2,voltage:230},programmerCookie);
  assert.equal(r.body.reading.state,'EMERGENCY');assert.equal(r.body.event,null);
  r=await send('/api/events/'+eventId+'/ack','POST',{},analystCookie);
  assert.equal(r.status,403);
  assert.equal((await send('/api/events/'+eventId+'/ack','POST',{},operatorCookie)).status,403);r=await send('/api/events/'+eventId+'/ack','POST',{},engineerCookie);
  assert.equal(r.status,200);assert.equal(r.body.row.status,'acknowledged');
  assert.equal((await send('/api/events/'+eventId+'/close','POST',{},engineerCookie)).status,400);r=await send('/api/events/'+eventId+'/close','POST',{comment:'Причину усунено'},engineerCookie);
  assert.equal(r.body.row.status,'closed');
  r=await send('/api/telemetry','POST',{equipmentId:id,temperature:50,vibration:2,voltage:230},programmerCookie);
  assert.equal(r.body.reading.state,'NORMAL');assert.equal(r.body.event.event_type,'NORMAL');
 });
 await t.test('Напруга нижча порога викликає аварію',async()=>{
  const r=await send('/api/telemetry','POST',{equipmentId:'EQ-005',temperature:50,vibration:1,voltage:191},programmerCookie);
  assert.equal(r.body.reading.state,'EMERGENCY');assert.equal(r.body.event.metric,'voltage');
 });
 await t.test('Сповіщення для кожного користувача, Email вимкнено за замовчуванням',async()=>{
  const {body}=await send('/api/notifications','GET',null,operatorCookie);
  assert.ok(body.rows.some(x=>x.event_type==='EMERGENCY'));assert.ok(body.unread>0);assert.equal((await send('/api/settings','GET',null,operatorCookie)).body.email_enabled,false);await send('/api/notifications/read','POST',{all:true},operatorCookie);assert.equal((await send('/api/notifications','GET',null,operatorCookie)).body.unread,0);assert.ok((await send('/api/notifications','GET',null,analystCookie)).body.unread>0);
 });
 await t.test('Аналітика та CSV-звіт, контроль доступу до аудиту',async()=>{
  const rpt=await send('/api/reports/summary','GET',null,analystCookie);
  assert.ok(rpt.body.total>=4);
  assert.ok(rpt.body.counts.EMERGENCY>=2);assert.ok(rpt.body.byDay.length>=1);
  const csv=await send('/api/reports/csv','GET',null,analystCookie);
  assert.equal(csv.status,200);assert.ok(csv.body.includes('Дата і час'));assert.match(csv.body,/"\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}"/);
  const filteredCsv=await send('/api/events/csv?type=EMERGENCY','GET',null,operatorCookie);
  assert.equal(filteredCsv.status,200);assert.ok(filteredCsv.body.includes('Аварія'));assert.ok(!filteredCsv.body.includes('Попередження'));
  const printable=await send('/api/reports/print','GET',null,analystCookie);
  assert.equal(printable.status,200);assert.ok(printable.body.includes('id="print-report"'));assert.match(printable.body,/<td>\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}<\/td>/);
  const period=await send('/api/reports/print?from=2020-01-01&to=2040-01-01','GET',null,analystCookie);assert.match(period.body,/01\.01\.2020 – 01\.01\.2040/);
  assert.equal((await send('/api/audit','GET',null,analystCookie)).status,403);
  assert.equal((await send('/api/audit','GET',null,adminCookie)).status,200);
  const filtered=await send('/api/reports/summary?from=2030-01-01&to=2030-12-31','GET',null,analystCookie);
  assert.equal(filtered.body.total,0);
 });
 await t.test('Керування обліковими записами та заборона зниження власної ролі',async()=>{
  const created=await send('/api/users','POST',{username:'new_operator',email:'new_operator@example.test',password:'StrongPass10!',role:'OPERATOR'},adminCookie);
  assert.equal(created.status,201);
  assert.equal((await send('/api/users','GET',null,operatorCookie)).status,403);
  const me=(await send('/api/auth/me','GET',null,adminCookie)).body.user;
  assert.equal((await send(`/api/users/${me.id}`,'PUT',{role:'ANALYST',is_active:true},adminCookie)).status,409);
 });
 await t.test('Модель класифікації працює з вимірюваннями без запису до БД',async()=>{
  assert.equal((await classify({temperature:45,vibration:1,voltage:230},'EQ-006')).state,'NORMAL');
  assert.equal((await classify({temperature:77,vibration:1,voltage:230},'EQ-006')).state,'WARNING');
  assert.equal((await classify({temperature:91,vibration:1,voltage:230},'EQ-006')).state,'EMERGENCY');
 });
 await t.test('BUG-001: паралельне повторне закриття не перезаписує користувача',async()=>{
  const reading={equipmentId:'EQ-001',temperature:50,vibration:1,voltage:230};
  await send('/api/telemetry','POST',reading,programmerCookie);
  const created=await send('/api/telemetry','POST',{...reading,temperature:95},programmerCookie);
  const id=created.body.event.id;
  assert.equal((await send(`/api/events/${id}/close`,'POST',{comment:'Передчасно'},engineerCookie)).status,409);assert.equal((await send(`/api/events/${id}/ack`,'POST',{},engineerCookie)).status,200);const first=await send(`/api/events/${id}/close`,'POST',{comment:'Усунено'},engineerCookie);
  assert.equal(first.status,200);
  const second=await Promise.all([send(`/api/events/${id}/close`,'POST',{comment:'Повтор'},programmerCookie),send(`/api/events/${id}/close`,'POST',{comment:'Повтор'},engineerCookie)]);
  assert.deepEqual(second.map(x=>x.status),[409,409]);
  const saved=await db.prepare('SELECT * FROM events WHERE id=?').get(id);
  assert.equal(saved.closed_by,'engineer');assert.equal(saved.closed_at,first.body.row.closed_at);
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM audit WHERE action='EVENT_CLOSE' AND target=?").get(id)).n,1);
 });
 await t.test('BUG-002: некоректна пагінація',async()=>{
  for(const q of ['limit=1.5','limit=-1','limit=0','limit=abc','offset=0.5'])assert.equal((await send('/api/events?'+q,'GET',null,adminCookie)).status,400);
  assert.equal((await send('/api/events?limit=1','GET',null,adminCookie)).body.rows.length,1);
  assert.equal((await send('/api/telemetry?equipmentId=EQ-001&limit=1.5','GET',null,adminCookie)).status,400);
 });
 await t.test('BUG-003: некоректні дати',async()=>{
  for(const q of ['to=invalid','from=2026-02-30','from=2026-12-31&to=2026-01-01'])assert.equal((await send('/api/events?'+q,'GET',null,adminCookie)).status,400);
  assert.equal((await send('/api/reports/print?to=invalid','GET',null,adminCookie)).status,400);
 });
 await t.test('BUG-004: від’ємна вібрація не зберігається',async()=>{
  const rule={name:'BUG-004',metric:'vibration',comparison:'gt',warning_value:-10,emergency_value:-5,equipment_id:'EQ-001',enabled:true};
  assert.equal((await send('/api/rules','POST',rule,operatorCookie)).status,400);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM rules WHERE name=?').get(rule.name)).n,0);
 });
 await t.test('Довільні параметри, паспорт, окремі пороги та сценарії',async()=>{
  const equipment={id:'TEST-01',name:'Тестовий насос',type:'Насос',location:'Зал 1',serial_number:'TEST-SERIAL',manufactured_on:'2020-01-01',installed_on:'2020-02-01',commissioned_on:'2020-03-01',retirement_on:'2040-03-01',parameters:[{name:'Тиск',unit:'бар',min_value:0,max_value:20,nominal:5}]};
  assert.equal((await send('/api/equipment','POST',equipment,adminCookie)).status,403);
  assert.equal((await send('/api/equipment','POST',equipment,operatorCookie)).status,201);
  assert.equal((await send('/api/equipment/TEST-01/parameters','GET',null,operatorCookie)).body.rows[0].metric,'pressure');
  assert.equal((await send('/api/equipment','POST',equipment,operatorCookie)).status,409);
  assert.equal((await send('/api/equipment/TEST-01/passport','PATCH',{...equipment,location:'Зал 2'},operatorCookie)).status,200);
  assert.equal((await send('/api/equipment','GET',null,analystCookie)).body.rows.find(x=>x.id==='TEST-01').location,'Зал 2');
  assert.equal((await send('/api/rules','POST',{equipment_id:'TEST-01',metric:'pressure',comparison:'gt',warning_value:8,emergency_value:12},operatorCookie)).status,200);
  assert.equal((await send('/api/telemetry','POST',{equipmentId:'TEST-01',values:{pressure:5}},programmerCookie)).status,201);
  const alarm=await send('/api/demo/reading','POST',{equipmentId:'TEST-01',mode:'EMERGENCY',metric:'pressure',hold:true},programmerCookie);assert.equal(alarm.status,201);assert.equal(alarm.body.reading.state,'EMERGENCY');
  assert.equal((await send('/api/demo/status','GET',null,programmerCookie)).body.forced[0].equipmentId,'TEST-01');
  const id=alarm.body.event.id;assert.equal((await send('/api/events/'+id+'/comments','POST',{comment:'Перевіряю'},operatorCookie)).status,200);
  assert.equal((await send('/api/events/'+id+'/comments','POST',{comment:'Не дозволено'},analystCookie)).status,403);
  assert.equal((await send('/api/events/'+id+'/ack','POST',{},engineerCookie)).status,200);
  assert.equal((await send('/api/events/'+id+'/close','POST',{comment:'Роботу виконано'},engineerCookie)).status,200);
  assert.equal((await send('/api/events/'+id+'/comments','POST',{comment:'Закрито'},operatorCookie)).status,409);
  assert.equal((await send('/api/events/'+id,'GET',null,analystCookie)).body.comments.length,2);
  assert.equal((await send('/api/equipment','GET',null,analystCookie)).body.rows.find(x=>x.id==='TEST-01').state,'EMERGENCY');
  const history=await send('/api/telemetry?equipmentId=TEST-01','GET',null,analystCookie);assert.equal(history.body.rows.at(-1).values.pressure,12);
  assert.equal((await send('/api/demo/status','GET',null,operatorCookie)).status,403);
  assert.equal((await send('/api/demo/reading','POST',{equipmentId:'TEST-01',mode:'MANUAL',metric:'pressure',value:5},programmerCookie)).body.reading.state,'NORMAL');
  assert.equal((await send('/api/demo/reading','POST',{equipmentId:'TEST-01',mode:'NORMAL'},programmerCookie)).status,201);assert.equal((await send('/api/demo/status','GET',null,programmerCookie)).body.forced.length,0);
 });
 await t.test('Персональні налаштування, пароль і рольова модель',async()=>{
  assert.equal((await send('/api/settings','PATCH',{email:'analyst@example.test',email_enabled:false},analystCookie)).status,200);
  assert.equal((await send('/api/settings','GET',null,analystCookie)).body.email,'analyst@example.test');
  assert.equal((await send('/api/auth/password','PATCH',{current_password:'wrong',new_password:'NewAnalyst123!'},analystCookie)).status,400);
  const previous=await login('analyst','Analyst123!');assert.equal((await send('/api/auth/password','PATCH',{current_password:'Analyst123!',new_password:'NewAnalyst123!'},analystCookie)).status,200);
  assert.equal((await send('/api/auth/me','GET',null,previous)).status,401);assert.equal((await send('/api/auth/login','POST',{username:'analyst',password:'Analyst123!'})).status,401);
  assert.equal((await send('/api/users','POST',{username:'privileged',email:'p@example.test',password:'StrongPass10!',role:'PROGRAMMER'},adminCookie)).status,403);
  assert.equal((await send('/api/demo/autoplay','POST',{running:true,interval:5000,speed:1},programmerCookie)).status,200);
  assert.equal((await send('/api/demo/autoplay','POST',{running:false},programmerCookie)).status,200);
 });
 await t.test('BUG-005: завершена сесія не може бути повторно використана',async()=>{
  assert.equal((await send('/api/auth/logout','POST',{},analystCookie)).status,200);
  assert.equal((await send('/api/auth/me','GET',null,analystCookie)).status,401);
  assert.equal((await send('/api/events','GET',null,analystCookie)).status,401);
 });
 await t.test('Паралельні показники одного об’єкта створюють одну подію',async()=>{
  const normal={equipmentId:'EQ-008',temperature:50,vibration:1,voltage:230};
  await send('/api/telemetry','POST',normal,programmerCookie);
  const results=await Promise.all(Array.from({length:5},()=>send('/api/telemetry','POST',{...normal,temperature:95},programmerCookie)));
  assert.ok(results.every(x=>x.status===201));assert.equal(results.filter(x=>x.body.event).length,1);
  assert.equal(new Set(results.map(x=>x.body.reading.id)).size,5);
 });
 await t.test('Зміна стану фіксується в аудиті',async()=>{
  assert.ok((await send('/api/audit','GET',null,adminCookie)).body.rows.some(x=>x.action==='STATE_CHANGE'));
 });

});
