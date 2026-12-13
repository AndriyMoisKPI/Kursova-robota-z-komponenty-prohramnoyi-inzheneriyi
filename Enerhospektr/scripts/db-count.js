'use strict';
const {createDatabase}=require('../db/database');
async function main(){
 const db=createDatabase();try{
  // This script does not modify data.
  const result=await db.prepare('SELECT COUNT(*) n FROM telemetry').get();
  console.log(JSON.stringify({time:new Date().toISOString(),telemetry:result.n,database:db.kind}));
 }finally{await db.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
