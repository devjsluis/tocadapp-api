const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { Pool } = require('pg');
const ts = require('typescript');
const jwt = require('jsonwebtoken');
const express = require('express');
const url = process.env.METRICS_TEST_DATABASE_URL;

test('admin metrics and snapshot use isolated PostgreSQL', { skip: !url }, async t => {
  const parsed = new URL(url);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname));
  assert.equal(parsed.pathname, '/tocadapp_metrics_test');
  const schema = 'metrics_test_' + process.pid + '_' + Date.now();
  const admin = new Pool({connectionString: url});
  await admin.query('CREATE SCHEMA ' + schema);
  const pool = new Pool({connectionString: url, options: '-c search_path=' + schema});
  await pool.query(`CREATE TABLE users(id integer primary key, email text, role text, session_version integer, created_at timestamptz, email_verified_at timestamptz, deleted_at timestamptz);
    CREATE TABLE plans(id integer primary key, billing_interval text, interval_count integer);
    CREATE TABLE subscriptions(id integer primary key, user_id integer, plan_id integer, provider text, status text, created_at timestamptz, current_period_end timestamptz, cancel_at_period_end boolean, price_amount integer, currency text);
    CREATE TABLE gigs(id integer primary key, user_id integer, collected_amount numeric); CREATE TABLE gig_earnings(gig_id integer, user_id integer, collected_amount numeric);
    ALTER TABLE subscriptions ADD COLUMN provider_subscription_id text;
    CREATE TABLE subscription_payments(id integer primary key, subscription_id integer, user_id integer, provider text, amount integer);`);
  for (const file of ['043_add_users_is_internal.sql', '044_admin_metrics_snapshots.sql'])
    await pool.query(fs.readFileSync(path.join(__dirname, '../src/migrations', file), 'utf8'));
  await pool.query(`INSERT INTO users VALUES
    (1,'admin@example.invalid','admin',1,NOW(),NOW(),NULL,true),
    (2,'musician@example.invalid','musician',1,NOW(),NULL,NULL,false),
    (3,'manual@example.invalid','musician',1,NOW(),NOW(),NULL,false),
    (4,'expired@example.invalid','musician',1,NOW(),NULL,NULL,false);
    INSERT INTO plans VALUES (1,'MONTH',1), (2,'YEAR',1);
    INSERT INTO subscriptions(id,user_id,plan_id,provider,status,created_at,current_period_end,cancel_at_period_end,price_amount,currency) VALUES
    (1,2,1,'TRIAL','EXPIRED',NOW()-interval '20 days',NOW()-interval '13 days',false,0,'MXN'),
    (2,2,2,'STRIPE','ACTIVE',NOW(),NOW()+interval '5 days',true,69900,'MXN'),
    (3,3,1,'MANUAL','ACTIVE',NOW(),NOW()+interval '5 days',false,0,'MXN'),
    (4,4,1,'TRIAL','ACTIVE',NOW()-interval '8 days',NOW()-interval '1 day',false,0,'MXN');
    INSERT INTO subscription_payments VALUES (1,2,2,'STRIPE',69900);
    INSERT INTO gigs(id,user_id) VALUES (1,2),(2,2),(3,2),(4,2),(5,2),(6,3);
    INSERT INTO users VALUES (6,'trial@example.invalid','musician',1,NOW(),NULL,NULL,false);
    INSERT INTO subscriptions(id,user_id,plan_id,provider,status,created_at,current_period_end,cancel_at_period_end,price_amount,currency) VALUES (6,6,1,'TRIAL','ACTIVE',NOW(),NOW()+interval '1 day',false,0,'MXN');
    INSERT INTO gig_earnings VALUES (6,6,0); ALTER TABLE users ADD COLUMN name text DEFAULT 'Usuario';`);
  const original = Module._load;
  Module._load = function(name, parent, isMain) {
    if (name === '../lib/db' && parent?.filename.includes(path.join('src', 'routes')) || name === '../lib/db' && parent?.filename.includes(path.join('src','services')) || name === '../lib/db' && parent?.filename.includes(path.join('src','middleware'))) return { pool };
    return original.call(this, name, parent, isMain);
  };
  const previous = require.extensions['.ts'];
  require.extensions['.ts'] = function(mod, filename) {
    const code = ts.transpileModule(fs.readFileSync(filename,'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
    mod._compile(code, filename);
  };
  process.env.JWT_SECRET = 'isolated-metrics-test-secret'; process.env.JWT_REFRESH_SECRET = 'isolated-refresh-test-secret';
  const router = require('../src/routes/adminMetrics.routes.ts').default;
  const { captureDailyMetrics } = require('../src/services/adminMetricsSnapshot.service.ts');
  const app = express(); app.use('/admin/metrics', router);
  const server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await pool.end(); await admin.end(); Module._load = original; require.extensions['.ts'] = previous; });
  const endpoint = `http://127.0.0.1:${server.address().port}/admin/metrics`;
  const token = id => jwt.sign({ id, type:'access', sessionVersion:1 }, process.env.JWT_SECRET);
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal((await fetch(endpoint+'/trial-collections')).status, 401);
  assert.equal((await fetch(endpoint+'/trial-collections',{headers:{Authorization:`Bearer ${token(2)}`}})).status, 403);
  const trialCollections = await (await fetch(endpoint+'/trial-collections',{headers:{Authorization:`Bearer ${token(1)}`}})).json();
  assert.equal(trialCollections.users.length,1); assert.equal(trialCollections.users[0].id,6); assert.equal(trialCollections.users[0].collections,1);
  assert.equal((await fetch(endpoint,{headers:{Authorization:`Bearer ${token(2)}`}})).status, 403);
  assert.equal((await fetch(endpoint+'?period=bad',{headers:{Authorization:`Bearer ${token(1)}`}})).status, 400);
  const response = await fetch(endpoint,{headers:{Authorization:`Bearer ${token(1)}`}});
  assert.equal(response.status,200);
  const data = await response.json();
  assert.equal(data.trialWithCollections,1); assert.equal(data.total,5); assert.equal(data.internal,1); assert.equal(data.manual,1);
  assert.equal(data.noAccess,2); assert.equal(data.paidCandidates,1); assert.equal(data.yearlyCandidates,1); assert.equal(data.candidatesWithPayment,1);
  assert.equal(data.trialExpired,2); assert.equal(data.activated,2); assert.equal(data.five,1);
  assert.deepEqual(data.distribution,[3,1,0,1,0]);
  await pool.query("INSERT INTO users(id,email,role,session_version,created_at,email_verified_at,deleted_at,is_internal) VALUES (5,'sandbox@example.invalid','musician',1,NOW(),NULL,NULL,false); INSERT INTO subscriptions(id,user_id,plan_id,provider,status,created_at,current_period_end,cancel_at_period_end,price_amount,currency,provider_subscription_id) VALUES (5,5,2,'APPLE','ACTIVE',NOW(),NOW()+interval '1 day',false,69900,'MXN','Sandbox:example');");
  const sandboxData = await (await fetch(endpoint,{headers:{Authorization:`Bearer ${token(1)}`}})).json();
  assert.equal(sandboxData.paidCandidates,1);
  const results = await Promise.all([captureDailyMetrics(),captureDailyMetrics(),captureDailyMetrics()]);
  assert.equal(results.filter(r=>r.inserted).length,1);
  const rows = await pool.query('SELECT * FROM admin_metrics_daily_snapshots');
  assert.equal(rows.rowCount,1); assert.equal(rows.rows[0].payload.commercialStatus,'unavailable');
  assert.equal(rows.rows[0].payload.metrics.total,6); assert.equal('daily' in rows.rows[0].payload.metrics,false);
});
