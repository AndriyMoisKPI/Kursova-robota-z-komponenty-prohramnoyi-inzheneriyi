'use strict';
const reserved=new Set(['constructor','prototype','__proto__','id','equipment_id','timestamp','state','values','values_json']);
const known={ 'температура':'temperature','вібрація':'vibration','напруга':'voltage','струм':'current','тиск':'pressure','потужність':'power','частота':'frequency','частота обертання':'rpm','опір':'resistance','вологість':'humidity','рівень':'level','витрата':'flow' };
const letters={а:'a',б:'b',в:'v',г:'h',ґ:'g',д:'d',е:'e',є:'ie',ж:'zh',з:'z',и:'y',і:'i',ї:'i',й:'i',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'kh',ц:'ts',ч:'ch',ш:'sh',щ:'shch',ь:'',ю:'iu',я:'ia'};
const standardUnits={temperature:'°C',vibration:'мм/с',voltage:'В'};
function generateMetricCode(name,unit,used=new Set()){
  const normalized=name.trim().toLowerCase();
  let base=Object.hasOwn(known,normalized)?known[normalized]:[...normalized].map(c=>Object.hasOwn(letters,c)?letters[c]:c).join('').replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'');
  if(!/^[a-z]/.test(base)||reserved.has(base)||Object.hasOwn(standardUnits,base)&&standardUnits[base]!==unit)base='param_'+base;
  base=base.slice(0,40).replace(/_+$/,'')||'param';
  let code=base;
  for(let i=2;used.has(code)||reserved.has(code);i++){const suffix='_'+i;code=base.slice(0,40-suffix.length)+suffix;}
  return code;
}
module.exports={generateMetricCode};
