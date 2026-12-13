'use strict';
document.addEventListener('DOMContentLoaded',()=>{
  const button=document.getElementById('print-report');
  if(button)button.addEventListener('click',()=>window.print());
});
