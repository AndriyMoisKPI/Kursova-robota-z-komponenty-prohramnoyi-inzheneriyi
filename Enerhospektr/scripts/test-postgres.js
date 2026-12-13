'use strict';
const {spawnSync}=require('node:child_process');
if(!process.env.TEST_DATABASE_URL){console.error('Вкажіть TEST_DATABASE_URL окремого тестового проєкту Supabase.');process.exit(1);}
const r=spawnSync(process.execPath,['--test','tests/system.test.js'],{stdio:'inherit',env:{...process.env,NODE_ENV:'test',ENERHOSPEKTR_POSTGRES_TEST:'1',EMAIL_WEBHOOK_URL:'',SMS_WEBHOOK_URL:'',INITIAL_ADMIN_PASSWORD:'Admin123!',INITIAL_OPERATOR_PASSWORD:'Operator123!',INITIAL_ANALYST_PASSWORD:'Analyst123!'}});
process.exitCode=r.status??1;
