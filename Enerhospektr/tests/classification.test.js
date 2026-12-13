'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {evaluate}=require('../lib/classification');
const rules=[{name:'Temperature',metric:'temperature',comparison:'gt',warning_value:75,emergency_value:90},{name:'Vibration',metric:'vibration',comparison:'gt',warning_value:4.5,emergency_value:7},{name:'Voltage',metric:'voltage',comparison:'lt',warning_value:210,emergency_value:195}];
for(const [metric,values] of Object.entries({temperature:[[74.99,'NORMAL'],[75,'WARNING'],[89.99,'WARNING'],[90,'EMERGENCY'],[91,'EMERGENCY']],vibration:[[4.49,'NORMAL'],[4.5,'WARNING'],[6.99,'WARNING'],[7,'EMERGENCY']],voltage:[[210.01,'NORMAL'],[210,'WARNING'],[195.01,'WARNING'],[195,'EMERGENCY'],[190,'EMERGENCY']]})){
 for(const [value,expected] of values)test(`${metric}: ${value} → ${expected}`,()=>{
  const result=evaluate({temperature:50,vibration:1,voltage:230,[metric]:value},rules);assert.equal(result.state,expected);if(expected!=='NORMAL')assert.equal(result.trigger.metric,metric);
 });
}
test('Найвищий рівень має пріоритет',()=>assert.equal(evaluate({temperature:80,vibration:8,voltage:230},rules).state,'EMERGENCY'));
test('Відсутність правил',()=>assert.deepEqual(evaluate({temperature:120},[]),{state:'NORMAL',trigger:null}));
