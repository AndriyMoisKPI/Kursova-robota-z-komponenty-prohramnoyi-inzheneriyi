'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {dateOnly,dateTime,parseDate}=require('../public/js/dates');
const {generateMetricCode}=require('../lib/parameter-code');

test('Паспортні дати відображаються без зміщення часового поясу',()=>{
  assert.equal(dateOnly('2026-12-07'),'07.12.2026');
  assert.equal(dateOnly('2024-02-29'),'29.02.2024');
  assert.equal(dateOnly(null),'–');
});
test('Дата і час події відображаються за київським часом',()=>{
  assert.equal(dateTime('2026-12-07T23:05:09Z'),'08.12.2026 01:05:09');
  assert.equal(dateTime('2026-07-07T21:05:09Z'),'08.07.2026 00:05:09');
});
test('Введена дата перетворюється на ISO для API',()=>{
  assert.equal(parseDate('07.12.2026'),'2026-12-07');
  assert.equal(parseDate('29.02.2024'),'2024-02-29');
});
test('Помилкові календарні дати не приймаються',()=>{
  for(const value of ['31.02.2026','29.02.2025','01.13.2026','2026-12-07','1.2.2026','01.01.0000'])assert.throws(()=>parseDate(value));
});
test('Сервер формує відомі коди параметрів за назвою',()=>{
  assert.equal(generateMetricCode('Струм','А'),'current');
  assert.equal(generateMetricCode('Температура','°C'),'temperature');
  assert.equal(generateMetricCode('Тиск','бар'),'pressure');
  assert.equal(generateMetricCode('Напруга','кВ'),'param_voltage');
});
test('Автоматичні коди довільних параметрів коректні й унікальні',()=>{
  const used=new Set(['current','current_2']);
  assert.equal(generateMetricCode('Струм','А',used),'current_3');
  for(const name of ['Температура корпусу','123','constructor','__proto__','😀','Щ'.repeat(80)])assert.match(generateMetricCode(name,'°C'),/^[a-z][a-z0-9_]{0,39}$/);
});
