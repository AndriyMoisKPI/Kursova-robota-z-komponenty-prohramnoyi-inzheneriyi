'use strict';

// Classify a reading using active, applicable threshold rules.
function evaluate(reading,rules) {
  let level=0, trigger=null;
  for (const r of rules) {
    if (r.enabled===0 || !Object.hasOwn(reading,r.metric)) continue;
    const value=reading[r.metric];
    if (!Number.isFinite(value)) continue;
    const emergency=r.comparison==='gt' ? value>=r.emergency_value : value<=r.emergency_value;
    const warning=r.comparison==='gt' ? value>=r.warning_value : value<=r.warning_value;
    const n=emergency?2:warning?1:0;
    if (n>level) {level=n; trigger={metric:r.metric,value,ruleName:r.name};}
  }
  return {state:['NORMAL','WARNING','EMERGENCY'][level],trigger};
}
module.exports={evaluate};
