'use strict';
// Єдиний формат дат для вебінтерфейсу та звітів.
(function(root){
  const dateFormat=new Intl.DateTimeFormat('uk-UA',{day:'2-digit',month:'2-digit',year:'numeric',timeZone:'Europe/Kyiv'});
  const clockFormat=new Intl.DateTimeFormat('uk-UA',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZone:'Europe/Kyiv'});
  function parseDate(value){
    const match=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(value).trim());
    if(!match)throw new Error('Введіть дату у форматі дд.мм.рррр');
    const iso=`${match[3]}-${match[2]}-${match[1]}`;
    const date=new Date(iso+'T00:00:00Z');
    if(match[3]==='0000'||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==iso)throw new Error('Некоректна календарна дата');
    return iso;
  }
  function dateOnly(value){
    if(!value)return '–';
    const match=typeof value==='string'&&/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if(match)return `${match[3]}.${match[2]}.${match[1]}`;
    const date=new Date(value);return Number.isFinite(date.getTime())?dateFormat.format(date):'–';
  }
  function dateTime(value){
    if(!value)return '–';
    const date=new Date(value);return Number.isFinite(date.getTime())?`${dateOnly(date)} ${clockFormat.format(date)}`:'–';
  }
  const helpers={parseDate,dateOnly,dateTime};
  if(typeof module==='object'&&module.exports)module.exports=helpers;else root.EnerhospektrDates=helpers;
})(typeof globalThis==='object'?globalThis:this);
