'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');

// Both adapters expose the same asynchronous query and transaction interface.
function createDatabase() {
  const context = new AsyncLocalStorage();
  const local = process.env.NODE_ENV === 'test' && !process.env.TEST_DATABASE_URL;
  let sqlite, pool;
  let tail = Promise.resolve();
  const schema = process.env.NODE_ENV === 'test' && !local ? 'enerhospektr_test' : 'enerhospektr';
  if (local) {
    const { DatabaseSync } = require('node:sqlite');
    sqlite = new DatabaseSync(process.env.DB_PATH || ':memory:');
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  } else {
    const connectionString = process.env.NODE_ENV === 'test' ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Вкажіть DATABASE_URL у файлі .env');
    const { Pool, types } = require('pg');
    types.setTypeParser(20, Number); // COUNT(*) returns bigint.
    const uri = new URL(connectionString);
    for (const key of ['sslmode','sslcert','sslkey','sslrootcert','ssl']) uri.searchParams.delete(key);
    const ca = process.env.DB_SSL_CA_FILE ? fs.readFileSync(process.env.DB_SSL_CA_FILE,'utf8') : undefined;
    pool = new Pool({connectionString:uri.toString(),ssl:{rejectUnauthorized:true,...(ca?{ca}:{})},max:5,connectionTimeoutMillis:10000,idleTimeoutMillis:30000});
    pool.on('error', e => console.error('PostgreSQL pool:', e.message));
  }
  async function exclusive(fn) {
    const previous=tail;let release;
    tail=new Promise(resolve=>{release=resolve;});
    await previous;
    try{return await fn();}finally{release();}
  }
  function sqlForPg(sql) {
    let index=0;
    return sql.replace(/\b(FROM|JOIN|INTO|UPDATE)\s+(users|equipment|rules|telemetry|events|notifications|audit|sessions|equipment_parameters|event_comments|notification_reads)\b/gi,(_,verb,table)=>`${verb} ${schema}.${table}`)
      .replace(/\?/g,()=>`$${++index}`);
  }
  async function query(sql,args,mode) {
    if(local) {
      const run=()=>{
        const result=sqlite.prepare(sql)[mode](...args);
        return result;
      };
      return context.getStore()?run():exclusive(run);
    }
    const result=await (context.getStore()||pool).query(sqlForPg(sql),args);
    if(mode==='get')return result.rows[0];
    if(mode==='all')return result.rows;
    return {changes:result.rowCount};
  }
  return {
    kind:local?'sqlite-test':'postgresql', lockRow:local?'':' FOR UPDATE',
    prepare(sql){return {get:(...a)=>query(sql,a,'get'),all:(...a)=>query(sql,a,'all'),run:(...a)=>query(sql,a,'run')};},
    async initialize(){
      if(local)sqlite.exec(fs.readFileSync(path.join(__dirname,'schema-local.sql'),'utf8'));
      else if(process.env.NODE_ENV==='test') {
        // A dedicated schema is recreated only by the explicitly requested integration test.
        const ddl=fs.readFileSync(path.join(__dirname,'supabase.sql'),'utf8').replace(/\benerhospektr\b/g,schema);
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE;`);
        await pool.query(ddl);
      }else await pool.query(`SELECT 1 FROM ${schema}.users LIMIT 1`);
    },
    async seedLock(){if(!local)await context.getStore().query('SELECT pg_advisory_xact_lock(81222026)');},
    async transaction(fn){
      if(context.getStore())return fn();
      if(local)return exclusive(async()=>{
        sqlite.exec('BEGIN IMMEDIATE');
        try{const result=await context.run(true,fn);sqlite.exec('COMMIT');return result;}
        catch(e){sqlite.exec('ROLLBACK');throw e;}
      });
      const client=await pool.connect();
      try{await client.query('BEGIN');const result=await context.run(client,fn);await client.query('COMMIT');return result;}
      catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
      finally{client.release();}
    },
    async close(){if(local)sqlite.close();else await pool.end();}
  };
}
module.exports={createDatabase};
