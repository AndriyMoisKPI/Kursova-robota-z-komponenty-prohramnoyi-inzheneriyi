'use strict';
/** Вебінтерфейс Енергоспектр. Усі API-запити проходять через централізовану функцію api(). */
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statusText = {NORMAL:'Норма', WARNING:'Попередження', EMERGENCY:'Аварія'};
const statusClass = {NORMAL:'normal',WARNING:'warning',EMERGENCY:'emergency'};
const roleText = {ADMINISTRATOR:'Адміністратор',OPERATOR:'Оператор',ANALYST:'Аналітик',ENGINEER:'Інженер',PROGRAMMER:'Програміст'};
const metricText = {temperature:'Температура',vibration:'Вібрація',voltage:'Напруга'};
const actions = {STATE_CHANGE:'Зміна стану',LOGIN:'Вхід',LOGOUT:'Вихід',LOGIN_FAILED:'Помилка входу',EVENT_ACK:'Підтвердження події',EVENT_CLOSE:'Закриття події',RULE_CREATE:'Створення правила',RULE_UPDATE:'Редагування правила',USER_CREATE:'Додано користувача',USER_UPDATE:'Зміна доступу',DEMO_READING:'Тестова телеметрія',DEMO_AUTOPLAY:'Демонстраційний режим'};
const ui = {user:null,equipment:[],rules:[],summary:null,eventsOffset:0,eventsTotal:0,view:'overview',selectedDevice:null,stream:null,lastRefresh:0,refreshTimer:null};

async function api(url,options={}) {
  const response=await fetch(url, {credentials:'same-origin',...options,headers:{...(options.body?{'Content-Type':'application/json'}:{}),...(options.headers||{})}});
  if (!response.ok) {
    let text=`Помилка HTTP ${response.status}`;
    try{const body=await response.json();text=body.error||text;}catch{}
    if (response.status===401 && !url.includes('/auth/')) {showLogin();}
    throw new Error(text);
  }
  const type=response.headers.get('Content-Type')||'';
  if (type.includes('json'))return response.json();
  return response;
}
const post=(url,body)=>api(url,{method:'POST',body:JSON.stringify(body)});
const {dateOnly,dateTime,parseDate}=EnerhospektrDates;
function dateInputValue(input){const value=input.value.trim();return value?parseDate(value):'';}
function statusBadge(status){return `<span class="badge-status ${statusClass[status]||'neutral'}">${esc(statusText[status]||status)}</span>`;}
function notify(message,type='success') {
  const el=document.createElement('div');el.className=`toast ${type}`;el.textContent=message;
  $('toast-zone').append(el);setTimeout(()=>el.remove(),4200);
}
function safeAction(promise) {Promise.resolve(promise).catch(e=>notify(e.message,'error'));}
function setupTheme(){
  document.documentElement.dataset.theme=localStorage.getItem('enerhospektr_theme')==='dark'?'dark':'light';
  $('theme-btn').addEventListener('click',()=>{
    const next=document.documentElement.dataset.theme==='light'?'dark':'light';
    document.documentElement.dataset.theme=next;localStorage.setItem('enerhospektr_theme',next);
  });
}
function showLogin(){
  if(ui.stream){ui.stream.close();ui.stream=null;}
  if(ui.refreshTimer){clearTimeout(ui.refreshTimer);ui.refreshTimer=null;}
  ui.user=null;
  $('login-screen').classList.remove('hidden');$('app-screen').classList.add('hidden');$('header-controls').classList.add('hidden');
}
async function showApp(user){
  ui.user=user;
  $('login-screen').classList.add('hidden');$('app-screen').classList.remove('hidden');$('header-controls').classList.remove('hidden');
  $('user-tag').textContent=roleText[user.role];
  for(const [cls,allowed] of Object.entries({'admin-only':['ADMINISTRATOR','PROGRAMMER'],'operator-only':['OPERATOR','PROGRAMMER'],'incident-only':['ENGINEER','OPERATOR','PROGRAMMER'],'programmer-only':['PROGRAMMER']}))document.querySelectorAll('.'+cls).forEach(el=>el.classList.toggle('hidden',!allowed.includes(user.role)));
  await Promise.all([refreshEquipment(),refreshSummary(),loadNotifications()]);
  selectView(location.hash.slice(1)||'overview');
  connectStream();
}
function canEdit(){return ['ENGINEER','OPERATOR','PROGRAMMER'].includes(ui.user?.role);}
function canClose(){return ['ENGINEER','PROGRAMMER'].includes(ui.user?.role);}
function isAdmin(){return ['ADMINISTRATOR','PROGRAMMER'].includes(ui.user?.role);}
async function login(e){
  e.preventDefault();$('login-error').textContent='';
  try {
    const result=await post('/api/auth/login',{username:$('login-name').value.trim(),password:$('login-password').value});
    $('login-password').value='';await showApp(result.user);
  } catch(err){$('login-error').textContent=err.message;}
}
async function logout(){
  await post('/api/auth/logout',{});
  showLogin();location.hash='';
}
function selectView(id){
  const allowed=['overview','equipment','events','rules','notifications','analytics','incidents','users','simulator','settings','add-equipment'];
  if(!allowed.includes(id))id='overview';
  if($('view-'+id)?.classList.contains('hidden'))id='overview';
  ui.view=id;
  document.querySelectorAll('.view').forEach(x=>x.classList.toggle('active',x.id===`view-${id}`));
  document.querySelectorAll('[data-go].nav-pill').forEach(x=>x.classList.toggle('active',x.dataset.go===id));
  location.hash=id;
  window.scrollTo({top:0,behavior:'instant'});
  const loaders={overview:()=>refreshOverview(),equipment:()=>refreshEquipment(),events:()=>loadEvents(),rules:()=>refreshRules(),notifications:()=>loadNotifications(),analytics:()=>loadReport(),users:()=>Promise.all([loadUsers(),loadAudit()]),simulator:()=>loadSimulator(),incidents:()=>loadIncidents(),settings:()=>loadSettings(),'add-equipment':()=>setupEquipmentForm()};
  if(loaders[id])safeAction(loaders[id]());
}
async function refreshSummary(){
  const summary=await api('/api/summary');ui.summary=summary;
  $('kpi-total').textContent=summary.total;
  $('kpi-normal').textContent=summary.counts.NORMAL;
  $('kpi-warning').textContent=summary.counts.WARNING;
  $('kpi-emergency').textContent=summary.counts.EMERGENCY;
  $('kpi-open').textContent=`Незакритих подій: ${summary.open}`;
  $('last-updated').textContent=`Оновлено ${dateTime(summary.serverTime)}`;
  renderRecent(summary.latest);
}
function renderRecent(events){
  $('recent-events').innerHTML=events.length?events.map(e=>`
    <div class="feed-row"><span class="feed-icon ${statusClass[e.event_type]||'normal'}" style="background:var(--${e.event_type==='EMERGENCY'?'red':e.event_type==='WARNING'?'yellow':'green'}bg);color:var(--${e.event_type==='EMERGENCY'?'red':e.event_type==='WARNING'?'yellow':'green'})">${e.event_type==='NORMAL'?'✓':'!'}</span>
      <div class="feed-data"><strong>${esc(e.equipment_name)}</strong><small title="${esc(e.description)}">${esc(e.description)}</small></div><span class="feed-time">${dateTime(e.timestamp)}</span></div>`).join(''):'<div class="empty">Подій поки немає</div>';
}
async function refreshEquipment(){
  const data=await api('/api/equipment');ui.equipment=data.rows;
  fillDeviceSelects();renderEquipment();renderOverviewEquipment();
  return data;
}
function fillDeviceSelects(){
  const options=ui.equipment.map(e=>`<option value="${esc(e.id)}">${esc(e.id)} · ${esc(e.name)}</option>`).join('');
  for(const id of ['overview-device','simulator-device','rule-device','events-device','auto-device']){
    const el=$(id),prev=el.value,all=['events-device','auto-device'].includes(id),markup=(all?'<option value="">Усе обладнання</option>':'')+options;if(el.dataset.options===markup)continue;el.dataset.options=markup;el.innerHTML=markup;
    if(prev&&ui.equipment.some(e=>e.id===prev))el.value=prev;else if(all)el.value='';
  }
}
function renderOverviewEquipment(){
  $('overview-equipment').innerHTML=ui.equipment.map(e=>`<button class="equipment-tile" data-open-device="${esc(e.id)}">
    <div class="equipment-top"><span class="equipment-code">${esc(e.id)}</span>${statusBadge(e.state)}</div>
    <strong>${esc(e.name)}</strong><small title="${esc(e.location)}">${esc(e.location)}</small></button>`).join('');
}
function renderEquipment(){
  const query=$('equipment-query').value.toLowerCase().trim(),status=$('equipment-state').value;
  const items=ui.equipment.filter(e=>(!status||e.state===status)&&(!query||`${e.id} ${e.name} ${e.type} ${e.location} ${e.serial_number||''}`.toLowerCase().includes(query)));
  $('equipment-body').innerHTML=items.length?items.map(e=>`<tr><td class="cell-muted">${esc(e.id)}</td><td><strong>${esc(e.name)}</strong></td><td>${esc(e.type)}</td><td class="cell-muted">${esc(e.location)}</td><td>${statusBadge(e.state)}</td><td class="cell-muted">${dateTime(e.updated_at)}</td><td><button class="small-link" data-open-device="${esc(e.id)}">Деталі</button></td></tr>`).join(''):'<tr><td colspan="7" class="empty">Обладнання не знайдено</td></tr>';
}
async function openDevice(id){
  selectView('equipment');ui.selectedDevice=id;
  const device=ui.equipment.find(e=>e.id===id);if(!device)return;
  $('equipment-detail').classList.remove('hidden');$('detail-name').textContent=device.name+' ('+device.id+')';$('detail-location').textContent=device.type+' · '+device.location;
  const fields=[['Інвентарний номер','id'],['Заводський номер','serial_number'],['Дата виготовлення','manufactured_on'],['Дата встановлення','installed_on'],['Введення в експлуатацію','commissioned_on'],['Планове завершення експлуатації','retirement_on'],['Місце встановлення','location'],['Тип','type']];
  $('device-passport').innerHTML=fields.map(([label,key])=>`<div><small>${label}</small><strong>${esc(device[key]?(key.endsWith('_on')?dateOnly(device[key]):device[key]):'Не вказано')}</strong></div>`).join('');
  $('detail-edit').classList.toggle('hidden',!['OPERATOR','PROGRAMMER'].includes(ui.user.role));$('device-passport').classList.remove('hidden');$('device-telemetry').classList.add('hidden');$('equipment-detail').scrollIntoView({behavior:'smooth',block:'start'});
}
function svgChart(rows,defs){
  if(!rows.length)return '<div class="empty">Немає телеметрії</div>';
  return defs.map((d,idx)=>{
    const values=rows.map(r=>({value:r.values?.[d.metric],time:r.timestamp})).filter(x=>Number.isFinite(x.value));if(!values.length)return '';
    let min=Math.min(...values.map(x=>x.value)),max=Math.max(...values.map(x=>x.value));const range=Math.max(.01,Math.abs(max)*.01,(max-min)*1.2);const center=(min+max)/2;min=center-range/2;max=center+range/2;
    const points=values.map((x,i)=>[65+i/Math.max(1,values.length-1)*590,95-(x.value-min)/(max-min)*72]);const color=['#367db7','#20a1a3','#e7a046','#8c78b9'][idx%4];
    return `<div class="metric-chart"><div class="chart-title"><strong>${esc(d.name)}</strong><span>${esc(values.at(-1).value.toFixed(2))} ${esc(d.unit)}</span></div><svg role="img" aria-label="Графік ${esc(d.name)}" viewBox="0 0 700 120" width="100%"><line x1="65" y1="22" x2="655" y2="22" class="chart-svg-grid"/><line x1="65" y1="95" x2="655" y2="95" class="chart-svg-grid"/><text x="58" y="26" text-anchor="end" class="chart-svg-label">${max.toPrecision(4)}</text><text x="58" y="99" text-anchor="end" class="chart-svg-label">${min.toPrecision(4)}</text><polyline points="${points.map(x=>x.join(',')).join(' ')}" fill="none" stroke="${color}" stroke-width="2.5"/><circle cx="${points.at(-1)[0]}" cy="${points.at(-1)[1]}" r="3.5" fill="${color}"/><text x="65" y="115" class="chart-svg-label">${dateTime(values[0].time)}</text><text x="655" y="115" text-anchor="end" class="chart-svg-label">${dateTime(values.at(-1).time)}</text></svg></div>`;
  }).join('');
}
async function loadDeviceChart(id,target='detail-chart'){
  if(!id)return;const [data,params]=await Promise.all([api('/api/telemetry?equipmentId='+encodeURIComponent(id)+'&limit=42'),api('/api/equipment/'+encodeURIComponent(id)+'/parameters')]);
  if(target==='detail-chart'&&ui.selectedDevice!==id)return;if(target==='overview-chart'&&$('overview-device').value!==id)return;
  $(target).innerHTML=svgChart(data.rows,params.rows);
  if(target==='detail-chart'){$('detail-metrics').innerHTML=params.rows.map(d=>`<div class="detail-metric"><span>${esc(d.name)}</span><strong>${esc(data.rows.at(-1)?.values?.[d.metric]??'–')} ${esc(d.unit)}</strong></div>`).join('');}
}
async function refreshOverview(){
  await refreshSummary();renderOverviewEquipment();
  if(!ui.equipment.length)await refreshEquipment();
  if(ui.equipment.length)await loadDeviceChart($('overview-device').value||ui.equipment[0].id,'overview-chart');
}
function eventSearch(){
  const query=new URLSearchParams({limit:'15',offset:String(ui.eventsOffset)});
  for(const [id,key] of [['events-query','q'],['events-type','type'],['events-device','equipmentId'],['events-from','from'],['events-to','to']]){
    const value=$(id).hasAttribute('data-date')?dateInputValue($(id)):$(id).value.trim();if(value)query.set(key,value);
  }
  return query;
}
async function loadEvents(){
  const response=await api('/api/events?'+eventSearch().toString());
  ui.eventsTotal=response.total;
  $('events-total').textContent=`Події: ${response.total}`;
  $('events-page').textContent=`${Math.floor(ui.eventsOffset/15)+1} / ${Math.max(1,Math.ceil(response.total/15))}`;
  $('events-prev').disabled=ui.eventsOffset<=0;
  $('events-next').disabled=ui.eventsOffset+15>=response.total;
  $('events-body').innerHTML=response.rows.length?response.rows.map(e=>`<tr><td>${dateTime(e.timestamp)}</td><td>${esc(e.equipment_name)}</td><td>${statusBadge(e.event_type)}</td><td>${esc(e.description)}</td><td>${eventStatus(e.status)}</td><td><button class="small-link" data-detail-event="${esc(e.id)}">Деталі</button></td></tr>`).join(''):'<tr><td colspan="6" class="empty">За заданими параметрами подій не знайдено</td></tr>';
}
const eventStatus=v=>({active:'Активна',acknowledged:'Підтверджена',closed:'Закрита'})[v]||esc(v);
let incidentOffset=0,detailEvent=null,ruleData=null,unitList=[],editingEquipment=null;
async function loadIncidents(){
  const q=new URLSearchParams({type:'EMERGENCY',limit:'25',offset:String(incidentOffset)});if($('incident-filter').value)q.set('status',$('incident-filter').value);
  const {rows,total}=await api('/api/events?'+q);$('incidents-total').textContent='Аварій: '+total;$('incidents-prev').disabled=incidentOffset===0;$('incidents-next').disabled=incidentOffset+25>=total;
  $('incidents-body').innerHTML=rows.length?rows.map(e=>`<tr><td>${dateTime(e.timestamp)}</td><td>${esc(e.equipment_name)}</td><td>${esc(e.description)}</td><td>${eventStatus(e.status)}</td><td><button class="small-link" data-detail-event="${esc(e.id)}">${e.status==='closed'?'Деталі':'Опрацювати'}</button></td></tr>`).join(''):'<tr><td colspan="5" class="empty">Аварій немає</td></tr>';
}
async function openEvent(id,keepComment=false){
  const {row:r,comments,parameter}=await api('/api/events/'+encodeURIComponent(id));detailEvent=id;
  $('event-detail').innerHTML=`<div class="passport-grid">${[['Обладнання',r.equipment_name],['Дата',dateTime(r.timestamp)],['Рівень',statusText[r.event_type]],['Статус',eventStatus(r.status)],['Параметр',parameter?.name||r.metric],['Значення',r.value==null?'–':r.value+(parameter?' '+parameter.unit:'')],['Підтвердив',r.acknowledged_by],['Час підтвердження',dateTime(r.acknowledged_at)],['Закрив',r.closed_by],['Час закриття',dateTime(r.closed_at)]].map(([k,v])=>`<div><small>${k}</small><strong>${esc(v??'–')}</strong></div>`).join('')}</div><p>${esc(r.description)}</p><h3>Коментарі</h3>${comments.length?comments.map(c=>`<article class="event-comment"><strong>${esc(c.username)}</strong><small>${dateTime(c.timestamp)}</small><p>${esc(c.comment)}</p></article>`).join(''):'<p class="muted">Коментарів немає</p>'}`;
  const editable=ui.view==='incidents'&&canEdit()&&r.status!=='closed'&&r.event_type==='EMERGENCY';$('incident-actions').classList.toggle('hidden',!editable);if(!keepComment)$('event-comment').value='';
  $('event-buttons').innerHTML=editable?`<button class="btn btn-secondary" data-incident-action="comments">Додати коментар</button>${canClose()&&r.status==='active'?'<button class="btn btn-primary" data-incident-action="ack">Підтвердити</button>':''}${canClose()&&r.status==='acknowledged'?'<button class="btn btn-primary" data-incident-action="close">Закрити аварію</button>':''}`:'';
  if(!$('event-dialog').open)$('event-dialog').showModal();
}
async function changeEvent(action){
  const id=detailEvent,comment=$('event-comment').value.trim();if(action!=='ack'&&!comment)throw Error('Вкажіть коментар');
  await post('/api/events/'+encodeURIComponent(id)+'/'+action,{comment});notify('Зміни збережено');await Promise.all([openEvent(id),loadIncidents(),refreshSummary()]);
}
async function refreshRules(){
  const id=$('rule-device').value;if(!id)return;
  ruleData=await api('/api/equipment/'+encodeURIComponent(id)+'/parameters');if($('rule-device').value!==id)return;
  const previous=$('rule-metric').value;$('rule-metric').innerHTML=ruleData.rows.map(d=>`<option value="${esc(d.metric)}">${esc(d.name)} (${esc(d.unit)})</option>`).join('');if(ruleData.rows.some(d=>d.metric===previous))$('rule-metric').value=previous;ruleLimits();
  $('rule-list').innerHTML='<h3>Поточні пороги</h3>'+ruleData.rules.filter(r=>ruleData.rows.some(d=>d.metric===r.metric)).map(r=>`<p>${esc(ruleData.rows.find(d=>d.metric===r.metric).name)} ${r.comparison==='gt'?'≥':'≤'} ${r.warning_value} / ${r.emergency_value} · ${r.enabled?'Активний':'Вимкнений'}</p>`).join('');
}
function ruleLimits(){
  const d=ruleData?.rows.find(d=>d.metric===$('rule-metric').value);if(!d)return;const r=ruleData.rules.find(r=>r.metric===d.metric&&r.comparison===$('rule-compare').value);
  for(const id of ['rule-warning','rule-emergency']){const el=$(id);el.min=d.min_value;el.max=d.max_value;}
  $('rule-warning').value=r?.warning_value??'';$('rule-emergency').value=r?.emergency_value??'';$('rule-enabled').checked=!!(r?.enabled??true);$('rule-range').textContent=`Допустимий діапазон: ${d.min_value} – ${d.max_value} ${d.unit}`;
}
async function saveRule(e){e.preventDefault();await post('/api/rules',{equipment_id:$('rule-device').value,metric:$('rule-metric').value,comparison:$('rule-compare').value,warning_value:Number($('rule-warning').value),emergency_value:Number($('rule-emergency').value),enabled:$('rule-enabled').checked});notify('Пороги збережено');await refreshRules();}
async function loadNotifications(){
  const {rows,unread}=await api('/api/notifications');$('unread-dot').classList.toggle('hidden',!unread);$('unread-dot').title='Нових: '+unread;
  if(ui.view!=='notifications')return;
  $('notifications-body').innerHTML=rows.length?rows.map(n=>`<tr class="${n.read_id?'':'unread-row'}"><td>${dateTime(n.timestamp)}</td><td>${esc(n.equipment_name)}</td><td>${statusBadge(n.event_type)}</td><td>${esc(n.description)}</td><td>${n.read_id?'Прочитано':'Нове'}</td><td><button class="small-link" data-notification-event="${esc(n.id)}">Переглянути</button></td></tr>`).join(''):'<tr><td colspan="6" class="empty">Сповіщень немає</td></tr>';
}
async function setupEquipmentForm(){if(!unitList.length)unitList=(await api('/api/units')).rows;if(!$('parameter-rows').children.length&&!editingEquipment)addParameter();}
function addParameter(){const el=document.createElement('div');el.className='parameter-row form-grid';el.innerHTML=`<label>Назва<input name="name" required placeholder="Струм"></label><label>Одиниця<select name="unit">${unitList.map(u=>`<option>${esc(u)}</option>`).join('')}</select></label><label>Мінімум<input name="min_value" type="number" step="any" required></label><label>Максимум<input name="max_value" type="number" step="any" required></label><label>Номінал<input name="nominal" type="number" step="any" required></label><button type="button" class="btn btn-secondary small" data-remove-parameter>Видалити параметр</button>`;$('parameter-rows').append(el);}
function resetEquipmentForm(){editingEquipment=null;$('equipment-form').reset();$('equipment-form').querySelector('[name=id]').readOnly=false;$('parameter-editor').classList.remove('hidden');for(const x of $('parameter-editor').querySelectorAll('input,select,button'))x.disabled=false;$('equipment-form-title').textContent='Додавання обладнання';$('equipment-save').textContent='Зареєструвати обладнання';$('equipment-edit-cancel').classList.add('hidden');}
function editPassport(){const d=ui.equipment.find(x=>x.id===ui.selectedDevice);if(!d)return;editingEquipment=d.id;selectView('add-equipment');$('equipment-form-title').textContent='Редагування паспорта';$('equipment-save').textContent='Зберегти паспорт';$('equipment-edit-cancel').classList.remove('hidden');for(const x of $('passport-fields').querySelectorAll('input'))x.value=d[x.name]?(x.hasAttribute('data-date')?dateOnly(d[x.name]):d[x.name]):'';$('equipment-form').querySelector('[name=id]').readOnly=true;$('parameter-editor').classList.add('hidden');for(const x of $('parameter-editor').querySelectorAll('input,select,button'))x.disabled=true;}
async function addEquipment(e){e.preventDefault();const b=Object.fromEntries([...$('passport-fields').querySelectorAll('input')].map(x=>[x.name,x.hasAttribute('data-date')?dateInputValue(x):x.value]));if(editingEquipment){await api('/api/equipment/'+encodeURIComponent(editingEquipment)+'/passport',{method:'PATCH',body:JSON.stringify(b)});notify('Паспорт оновлено');}else{b.parameters=[...$('parameter-rows').children].map(row=>Object.fromEntries([...row.querySelectorAll('input,select')].map(x=>[x.name,x.type==='number'?Number(x.value):x.value])));await post('/api/equipment',b);notify('Обладнання додано');}resetEquipmentForm();$('parameter-rows').innerHTML='';addParameter();await refreshEquipment();selectView('equipment');}
async function loadSettings(){const d=await api('/api/settings');$('settings-email').value=d.email;$('settings-email-enabled').checked=d.email_enabled;}
async function saveSettings(e){e.preventDefault();await api('/api/settings',{method:'PATCH',body:JSON.stringify({email:$('settings-email').value,email_enabled:$('settings-email-enabled').checked})});notify('Налаштування збережено');}
async function savePassword(e){e.preventDefault();if($('next-password').value!==$('repeat-password').value)throw Error('Паролі не збігаються');await api('/api/auth/password',{method:'PATCH',body:JSON.stringify({current_password:$('current-password').value,new_password:$('next-password').value})});$('password-form').reset();notify('Пароль змінено');}
function reportQuery(){
  const params=new URLSearchParams();if($('report-from').value)params.set('from',dateInputValue($('report-from')));
  if($('report-to').value)params.set('to',dateInputValue($('report-to')));
  return params.toString();
}
async function loadReport(){
  const d=await api('/api/reports/summary?'+reportQuery());
  $('report-total').textContent=d.total;$('report-emergency').textContent=d.counts.EMERGENCY;
  $('report-warning').textContent=d.counts.WARNING;$('report-normal').textContent=d.counts.NORMAL;
  const slices=[['EMERGENCY','#bf4549'],['WARNING','#e7a046'],['NORMAL','#2f8c67']];
  let start=0;const segments=[];
  for(const [name,color] of slices){const a=d.total?d.counts[name]/d.total*100:0;segments.push(`${color} ${start.toFixed(2)}% ${(start+a).toFixed(2)}%`);start+=a;}
  $('report-donut').innerHTML=`<div class="donut-chart" style="background:${d.total?`conic-gradient(${segments.join(',')})`:'var(--main-pale)'}"><div class="donut-inner"><b>${d.total}</b><small>подій</small></div></div><div class="donut-legend">${slices.map(([name,color])=>`<span><i class="legend-dot" style="background:${color}"></i>${statusText[name]} <b>${d.counts[name]}</b></span>`).join('')}</div>`;
  const max=Math.max(1,...d.byEquipment.map(x=>x[1]));
  $('report-bars').innerHTML=d.byEquipment.length?d.byEquipment.slice(0,6).map(([name,count])=>`<div class="bar-row"><div class="bar-caption"><span>${esc(name)}</span><b>${count}</b></div><div class="bar-track"><div class="bar-fill" style="width:${(count/max*100).toFixed(1)}%"></div></div></div>`).join(''):'<div class="empty">За вибраний період подій немає</div>';
  renderDailyTrend(d.byDay);
}
function renderDailyTrend(days){
  const box=$('report-daily');
  if(!days?.length){box.innerHTML='<div class="empty">Подій за вибраний період немає</div>';return;}
  const last=days.slice(-14),max=Math.max(1,...last.map(x=>x.total));
  box.innerHTML='<div class="daily-chart">'+last.map(x=>{
    const total=x.total/max*100,red=x.emergency/max*100;
    return `<div class="daily-column" title="${esc(dateOnly(x.day))}: ${x.total} подій, ${x.emergency} аварій"><span class="daily-value">${x.total}</span><div class="daily-stack"><div class="daily-total" style="height:${total}%"></div><div class="daily-emergency" style="height:${red}%"></div></div><small>${dateOnly(x.day)}</small></div>`;
  }).join('')+'</div>';
}
async function loadAudit(){
  const {rows}=await api('/api/audit');
  $('audit-body').innerHTML=rows.map(x=>`<tr><td class="cell-muted">${dateTime(x.timestamp)}</td><td><strong>${esc(x.username)}</strong></td><td>${esc(actions[x.action]||x.action)}</td><td class="cell-muted">${esc(x.target||'–')}</td><td class="cell-muted">${esc(x.details||'–')}</td></tr>`).join('');
}
async function loadUsers(){
  const {rows}=await api('/api/users');const allowed=Object.entries(roleText).filter(([key])=>ui.user.role==='PROGRAMMER'||key!=='PROGRAMMER');
  $('new-role').innerHTML=allowed.map(([key,label])=>`<option value="${key}">${label}</option>`).join('');
  $('users-body').innerHTML=rows.map(u=>{const blocked=u.role==='PROGRAMMER'&&ui.user.role!=='PROGRAMMER';return `<tr><td>${esc(u.username)}</td><td>${esc(u.email||'–')}</td><td>${blocked?roleText[u.role]:`<select id="user-role-${esc(u.id)}">${allowed.map(([key,label])=>`<option value="${key}" ${u.role===key?'selected':''}>${label}</option>`).join('')}</select>`}</td><td><select id="user-active-${esc(u.id)}" ${blocked?'disabled':''}><option value="1" ${u.is_active?'selected':''}>Активний</option><option value="0" ${!u.is_active?'selected':''}>Заблокований</option></select></td><td>${blocked?'–':`<button class="small-link" data-save-user="${esc(u.id)}">Зберегти</button>`}</td></tr>`;}).join('');
}
async function saveUser(id){await api('/api/users/'+id,{method:'PUT',body:JSON.stringify({role:$('user-role-'+id).value,is_active:$('user-active-'+id).value==='1'})});notify('Доступ змінено');await loadUsers();}
async function addUser(e){e.preventDefault();await post('/api/users',{username:$('new-username').value,email:$('new-email').value,password:$('new-password').value,role:$('new-role').value});$('user-form').reset();notify('Користувача створено');await loadUsers();}
async function simParams(){const id=$('simulator-device').value;if(!id)return;const {rows}=await api('/api/equipment/'+encodeURIComponent(id)+'/parameters');$('sim-metric').innerHTML='<option value="">Автоматичний вибір</option>'+rows.map(d=>`<option value="${esc(d.metric)}">${esc(d.name)} (${esc(d.unit)})</option>`).join('');}
async function loadForced(){const d=await api('/api/demo/status');$('forced-count').textContent='Утримуваних сценаріїв: '+d.forced.length+(d.forced.length?' · '+d.forced.map(x=>x.equipmentId).join(', '):'');}
async function loadSimulator(){const d=await api('/api/demo/status');$('forced-count').textContent='Утримуваних сценаріїв: '+d.forced.length+(d.forced.length?' · '+d.forced.map(x=>x.equipmentId).join(', '):'');$('demo-status').textContent=d.running?'Працює':'Зупинено';for(const [id,k] of [['auto-device','equipmentId'],['sim-interval','interval'],['sim-speed','speed'],['sim-random','randomness'],['sim-warning','warningRate'],['sim-emergency','emergencyRate']])$(id).value=d[k];await simParams();}
async function simulate(e){e.preventDefault();const mode=$('simulator-mode').value;if(mode==='MANUAL'&&(!$('sim-metric').value||$('sim-value').value===''))throw Error('Оберіть параметр і введіть значення');const result=await post('/api/demo/reading',{equipmentId:$('simulator-device').value,mode,metric:$('sim-metric').value,direction:$('sim-direction').value,value:Number($('sim-value').value),hold:$('sim-hold').checked});await loadForced();$('simulator-result').textContent=`Стан: ${statusText[result.reading.state]}. Час обробки: ${result.processingMs} мс.`;notify('Телеметрію оброблено');await Promise.all([refreshEquipment(),refreshSummary(),loadNotifications()]);}
async function toggleDemo(want){await post('/api/demo/autoplay',{running:want,...(want?{equipmentId:$('auto-device').value,interval:Number($('sim-interval').value),speed:Number($('sim-speed').value),randomness:Number($('sim-random').value),warningRate:Number($('sim-warning').value),emergencyRate:Number($('sim-emergency').value)}:{})});$('demo-status').textContent=want?'Працює':'Зупинено';notify(want?'Симуляцію запущено':'Симуляцію зупинено');}
function connectStream(){
  if(ui.stream)ui.stream.close();
  const stream=new EventSource('/api/stream');ui.stream=stream;
  stream.addEventListener('ready',()=>{ $('connection').innerHTML='<span class="signal"></span> У мережі';scheduleUpdate(); });
  stream.addEventListener('telemetry',()=>scheduleUpdate());
  stream.addEventListener('event',()=>scheduleUpdate());
  stream.addEventListener('rules',()=>scheduleUpdate());
  stream.addEventListener('equipment',()=>scheduleUpdate());
  stream.addEventListener('alarm',e=>{
    const d=JSON.parse(e.data);
    notify(`Аварія: ${d.equipment.name}. ${d.event.description}`,'error');
    scheduleUpdate();
  });
  stream.onerror=()=>{ $('connection').innerHTML='<span class="signal offline"></span> Перепідключення'; };
}
function scheduleUpdate(){
  if(ui.refreshTimer)return;
  ui.refreshTimer=setTimeout(async()=>{
    if(!ui.user){ui.refreshTimer=null;return;}
    try{
      await Promise.all([refreshEquipment(),refreshSummary(),loadNotifications()]);
      if(ui.view==='overview')await loadDeviceChart($('overview-device').value,'overview-chart');
      if(ui.view==='events')await loadEvents();
      if(ui.view==='incidents')await loadIncidents();
      if(ui.view==='analytics')await loadReport();
      if(ui.selectedDevice&&ui.view==='equipment'&&!$('device-telemetry').classList.contains('hidden'))await loadDeviceChart(ui.selectedDevice);
    }catch(e){console.warn(e.message);}finally{ui.refreshTimer=null;}
  },350);
}
function download(url){window.location.href=url;}
function setupHandlers(){
  $('login-form').addEventListener('submit',login);
  $('logout-btn').addEventListener('click',()=>safeAction(logout()));
  document.addEventListener('click',e=>{
    const nav=e.target.closest('[data-go]');if(nav&&ui.user){if(nav.dataset.go==='add-equipment')resetEquipmentForm();selectView(nav.dataset.go);return;}
    const item=e.target.closest('[data-open-device]');if(item){safeAction(openDevice(item.dataset.openDevice));return;}
    const event=e.target.closest('[data-detail-event]');if(event){safeAction(openEvent(event.dataset.detailEvent));return;}
    const act=e.target.closest('[data-incident-action]');if(act){safeAction(changeEvent(act.dataset.incidentAction));return;}
    const n=e.target.closest('[data-notification-event]');if(n){safeAction((async()=>{await post('/api/notifications/read',{event_id:n.dataset.notificationEvent});await loadNotifications();await openEvent(n.dataset.notificationEvent);})());return;}
    const rm=e.target.closest('[data-remove-parameter]');if(rm){rm.closest('.parameter-row').remove();return;}
    const user=e.target.closest('[data-save-user]');if(user){safeAction(saveUser(user.dataset.saveUser));return;}
  });
  $('equipment-query').addEventListener('input',renderEquipment);
  $('equipment-state').addEventListener('change',renderEquipment);
  $('equipment-reload').addEventListener('click',()=>safeAction(refreshEquipment()));
  $('overview-device').addEventListener('change',e=>safeAction(loadDeviceChart(e.target.value,'overview-chart')));
  $('detail-close').addEventListener('click',()=>$('equipment-detail').classList.add('hidden'));
  $('events-filter').addEventListener('click',()=>{ui.eventsOffset=0;safeAction(loadEvents());});
  $('events-prev').addEventListener('click',()=>{ui.eventsOffset=Math.max(0,ui.eventsOffset-15);safeAction(loadEvents());});
  $('events-next').addEventListener('click',()=>{ui.eventsOffset+=15;safeAction(loadEvents());});
  $('events-csv').addEventListener('click',()=>safeAction((async()=>download('/api/events/csv?'+eventSearch().toString()))()));
  $('detail-edit').addEventListener('click',editPassport);$('equipment-edit-cancel').addEventListener('click',()=>{resetEquipmentForm();selectView('equipment');});
  $('detail-info-tab').addEventListener('click',()=>{$('device-passport').classList.remove('hidden');$('device-telemetry').classList.add('hidden');});
  $('detail-telemetry-tab').addEventListener('click',()=>{$('device-passport').classList.add('hidden');$('device-telemetry').classList.remove('hidden');safeAction(loadDeviceChart(ui.selectedDevice));});
  $('event-dialog-close').addEventListener('click',()=>$('event-dialog').close());
  $('incident-filter').addEventListener('change',()=>{incidentOffset=0;safeAction(loadIncidents());});$('incident-reload').addEventListener('click',()=>safeAction(loadIncidents()));$('incidents-prev').addEventListener('click',()=>{incidentOffset=Math.max(0,incidentOffset-25);safeAction(loadIncidents());});$('incidents-next').addEventListener('click',()=>{incidentOffset+=25;safeAction(loadIncidents());});
  $('rule-device').addEventListener('change',()=>safeAction(refreshRules()));$('rule-metric').addEventListener('change',ruleLimits);$('rule-compare').addEventListener('change',ruleLimits);$('rule-form').addEventListener('submit',e=>safeAction(saveRule(e)));
  $('parameter-add').addEventListener('click',()=>addParameter());$('equipment-form').addEventListener('submit',e=>safeAction(addEquipment(e)));
  $('read-all').addEventListener('click',()=>safeAction(post('/api/notifications/read',{all:true}).then(loadNotifications)));
  $('settings-form').addEventListener('submit',e=>safeAction(saveSettings(e)));$('password-form').addEventListener('submit',e=>safeAction(savePassword(e)));
  $('report-refresh').addEventListener('click',()=>safeAction(loadReport()));
  $('report-csv').addEventListener('click',()=>safeAction((async()=>download('/api/reports/csv?'+reportQuery()))()));
  $('report-pdf').addEventListener('click',()=>safeAction((async()=>window.open('/api/reports/print?'+reportQuery(),'_blank','noopener'))()));
  $('audit-reload').addEventListener('click',()=>safeAction(loadAudit()));
  $('user-form').addEventListener('submit',e=>safeAction(addUser(e)));
  $('simulator-form').addEventListener('submit',e=>safeAction(simulate(e)));
  $('auto-form').addEventListener('submit',e=>{e.preventDefault();safeAction(toggleDemo(true));});$('demo-stop').addEventListener('click',()=>safeAction(toggleDemo(false)));$('sim-reset').addEventListener('click',()=>safeAction(post('/api/demo/reset',{}).then(loadForced)));$('simulator-device').addEventListener('change',()=>safeAction(simParams()));
  window.addEventListener('hashchange',()=>{
    const next=location.hash.slice(1);
    if(ui.user&&next!==ui.view)selectView(next);
  });
}
async function init(){
  setupTheme();setupHandlers();
  for(const table of document.querySelectorAll('.table-scroll table')){
    const labels=Array.from(table.querySelectorAll('thead th'),th=>th.textContent.trim()||'Дії');
    const body=table.querySelector('tbody');
    const apply=()=>{for(const row of body.rows)for(const [i,cell] of Array.from(row.cells).entries())cell.dataset.label=labels[i]||'';};
    new MutationObserver(apply).observe(body,{childList:true,subtree:true});apply();
  }
  try{const d=await api('/api/auth/me');await showApp(d.user);}catch{showLogin();}
}
document.addEventListener('DOMContentLoaded',()=>safeAction(init()));
