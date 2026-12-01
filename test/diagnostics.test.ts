import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import type {AddressInfo} from 'node:net';
import {randomUUID} from 'node:crypto';
import {readConfig} from '../src/server/config.ts';
import {createTestApp,authenticatedFetch,signIn} from './auth-fixture.ts';
import {createCommandStore} from '../src/server/command-store.ts';

test('readiness/diagnostiek vereisen Discord, tonen tellers zonder secrets en veranderen liveness niet',async t=>{
  let connector!:Fake;
  class Fake extends EventEmitter {
    constructor(){super();connector=this;}
    async connect(){}
    async disconnect(){}
    async sendMessage(){}
  }
  const config=readConfig({BOT_ENABLED:'true',EULER_API_KEY:'PRIVATE_KEY',TIKTOK_SESSION_ID:'PRIVATE_SESSION',TIKTOK_TARGET_IDC:'test'});
  const store=createCommandStore(undefined,{revision:0,commands:[{trigger:'!test',responses:['Antwoord'],enabled:true,cooldownSeconds:60}]});
  const app=createTestApp(config,async()=>({TikTokLiveConnection:Fake}),store);
  await new Promise<void>(resolve=>app.server.listen(0,'127.0.0.1',resolve));t.after(()=>app.close());
  config.port=(app.server.address() as AddressInfo).port;
  const base=`http://127.0.0.1:${config.port}`;
  for(const path of ['/api/readiness','/api/diagnostics'])assert.equal((await fetch(base+path)).status,401);
  const request=authenticatedFetch(await signIn(config));
  const before=await (await request(base+'/api/readiness')).json();assert.equal(before.receive,false);assert.equal(before.send,false);
  await request(base+'/api/connect',{method:'POST',headers:{Origin:base,'X-Requested-With':'faynominaal'}});
  await new Promise(resolve=>setImmediate(resolve));
  connector.emit('chat',{content:'!test',user:{uniqueId:'viewer'}});
  await new Promise(resolve=>setTimeout(resolve,10));
  connector.emit('chat',{content:'!test',user:{uniqueId:'other'}});
  const result=await(await request(base+'/api/diagnostics')).json();
  assert.equal(result.readiness.receive,true);assert.equal(result.readiness.send,true);
  assert.equal(result.commands.matched,2);assert.equal(result.commands.sent,1);assert.equal(result.commands.rateLimited,1);
  assert.ok(!/PRIVATE|sessionid|Cookie|room\/chat/.test(JSON.stringify(result)));
  assert.equal((await request(base+'/api/diagnostics',{method:'POST'})).status,405);
  const health=await(await fetch(base+'/health')).json();assert.equal(health.ok,true);
});

test('diagnostics retain a correlated moderation access failure per app alongside a healthy bot session', async t => {
  const logs: string[] = [];
  t.mock.method(console, 'error', (value: string) => { logs.push(value); });
  const config = readConfig({ TIKTOK_CHAT_TRANSPORT: 'direct', TIKTOK_MODERATION_ENABLED: 'true', BOT_ENABLED: 'true',
    EULER_API_KEY: 'PRIVATE_KEY', TIKTOK_SESSION_ID: 'PRIVATE_SESSION', TIKTOK_TARGET_IDC: 'test',
    TIKTOK_MS_TOKEN: 'PRIVATE_TOKEN', TIKTOK_VERIFY_FP: 'verify_PRIVATE' });
  const roomId = '7300000000000000001';
  class Fake extends EventEmitter {
    roomId = roomId;
    constructor() { super(); }
    async connect() {}
    async disconnect() {}
    async sendMessage() { assert.fail('Unexpected chat send'); }
  }
  let upstreamFailures = 0;
  const app = createTestApp(config, async () => ({ TikTokLiveConnection: Fake }), undefined, undefined, undefined, {
    createSigner: async () => async () => { throw new Error('Unexpected signing'); },
    request: async input => {
      const { pathname } = new URL(String(input));
      if (pathname === '/passport/web/account/info/') {
        return Response.json({ data: { username: config.botUsername, user_id: 123 } });
      }
      assert.equal(pathname, `/@${config.username}`);
      upstreamFailures++;
      return Response.json({ status_code: 1234, message: 'PRIVATE_UPSTREAM_BODY' }, { status: 503 });
    }
  });
  const separateConfig = readConfig({});
  const separateApp = createTestApp(separateConfig);
  const listen = async (target: typeof app, settings: typeof config) => {
    await new Promise<void>(resolve => target.server.listen(0, '127.0.0.1', resolve));
    t.after(() => target.close());
    settings.port = (target.server.address() as AddressInfo).port;
    return { base: `http://127.0.0.1:${settings.port}`, request: authenticatedFetch(await signIn(settings)) };
  };
  const { base, request } = await listen(app, config);
  const other = await listen(separateApp, separateConfig);
  const read = async () => (await request(base + '/api/diagnostics')).json();
  assert.deepEqual((await read()).moderation, { failures: 0 });
  const headers = { Origin: base, 'X-Requested-With': 'faynominaal' };
  assert.equal((await request(base + '/api/connect', { method: 'POST', headers })).status, 202);
  const reference = randomUUID();
  const error = await request(base + '/api/moderation', { headers: { 'X-Request-ID': reference } });
  assert.equal(error.status, 502);
  assert.equal(error.headers.get('X-Request-ID'), reference);
  assert.equal((await error.json()).reference, reference);
  assert.equal(upstreamFailures, 1);
  const response = await request(base + '/api/diagnostics');
  const diagnostics = await response.json();
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(diagnostics.moderation, { failures: 1, lastFailure: { at: JSON.parse(logs[0]!).timestamp,
    reference, operation: 'access', source: 'server', status: 502, kind: 'rejected', upstreamStatus: 503, apiCode: 1234 } });
  assert.equal(diagnostics.readiness.session.state, 'healthy');
  assert.equal(diagnostics.commands.failed, 0);
  assert.doesNotMatch(JSON.stringify(diagnostics), new RegExp(`PRIVATE|sessionid|Cookie|${roomId}`));
  const report = await request(base + '/api/moderation/errors', { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ reference, operation: 'access', kind: 'invalid-response', status: 502, contentType: 'html', redirected: false }) });
  assert.equal(report.status, 204);
  assert.deepEqual((await read()).moderation, diagnostics.moderation);
  assert.deepEqual((await (await other.request(other.base + '/api/diagnostics')).json()).moderation, { failures: 0 });
  assert.equal((await (await request(base + '/api/readiness')).json()).moderation, undefined);
  assert.equal((await (await request(base + '/api/command-status')).json()).moderation, undefined);
});
