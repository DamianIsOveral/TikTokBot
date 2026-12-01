import test from 'node:test';
import assert from 'node:assert/strict';

function mockDocument(t:test.TestContext,value:unknown):void {
  const original=Object.getOwnPropertyDescriptor(globalThis,'document');
  Object.defineProperty(globalThis,'document',{configurable:true,value});
  t.after(()=>{if(original)Object.defineProperty(globalThis,'document',original);else Reflect.deleteProperty(globalThis,'document');});
}

test('moderation access failure remains visible above chat and in Settings despite healthy chat, then recovers explicitly',async t=>{
  class Node {
    textContent='';disabled=false;dataset:Record<string,string>={};
    onclick:(()=>Promise<void>)|undefined;
    hidden=false;
    classList={toggle:(_name:string,hidden:boolean)=>{this.hidden=hidden;}};
  }
  const banner=new Node();const summary=new Node();const settings=new Node();const button=new Node();
  mockDocument(t,{querySelector:(selector:string)=>selector==='#moderation-status'?banner:button,
    querySelectorAll:(selector:string)=>selector==='[data-moderation-summary]'?[summary,settings]:[button]});
  const {state}=await import(new URL('../dist/browser/client/model.js',import.meta.url).href);
  const api=await import(new URL('../dist/browser/client/moderation-api.js',import.meta.url).href);
  const status=await import(new URL('../dist/browser/client/moderation-status.js',import.meta.url).href);
  const {refreshModerationAccess}=await import(new URL('../dist/browser/client/moderation.js',import.meta.url).href);
  state.liveMode=true;state.serverConnected=true;state.phase='connected';state.moderation=undefined;
  state.capabilities={chat:true,reason:'Botsessie gezond.'};api.resetModerationProblem();
  let fail=true;const requests:string[]=[];
  t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0])=>{
    requests.push(String(input));
    if(String(input).endsWith('/errors'))return new Response(null,{status:204});
    return fail?new Response('private proxy text',{status:502,headers:{'Content-Type':'text/html'}})
      :Response.json({connected:true,enabled:true,mute:true,ban:true,reason:'Rechten gecontroleerd.'});
  });
  status.initializeModerationStatus(refreshModerationAccess);
  assert.equal(banner.hidden,true);
  await button.onclick!();
  assert.equal(state.capabilities.chat,true);assert.equal(state.phase,'connected');
  assert.equal(banner.hidden,false);assert.equal(summary.textContent,settings.textContent);
  assert.match(summary.textContent,/Moderatierechten niet bevestigd.*HTTP 502, HTML-antwoord.*referentie/);
  assert.doesNotMatch(summary.textContent,/private proxy text/);
  assert.equal(summary.dataset.tone,'warning');
  assert.deepEqual(requests,['/api/moderation','/api/moderation/errors']);
  status.renderModerationStatus();assert.equal(requests.length,2);
  fail=false;await button.onclick!();
  assert.equal(banner.hidden,true);assert.equal(state.moderation.connected,true);
  assert.match(settings.textContent,/dempen beschikbaar, blokkeren beschikbaar/);
  assert.equal(button.disabled,false);
  fail=true;
  await assert.rejects(api.requestModeration('/api/moderation?list=blocked','blocked-list'));
  assert.match(summary.textContent,/^Blokkeerlijst niet geladen/);
  assert.equal(state.moderation.ban,true);
  fail=false;
  api.validateModerationReply(await api.requestModeration('/api/moderation?list=blocked','blocked-list'),true);
  assert.equal(banner.hidden,true);
  state.moderation={connected:true,enabled:true,mute:true,ban:false,reason:''};status.renderModerationStatus();
  assert.equal(banner.hidden,false);assert.match(summary.textContent,/blokkeren niet beschikbaar/);
  state.liveMode=false;status.renderModerationStatus();
  assert.equal(banner.hidden,true);assert.equal(button.disabled,true);
  assert.match(settings.textContent,/lokale test/);
  state.liveMode=true;state.moderation=undefined;api.resetModerationProblem();
  const feedback=await import(new URL('../dist/browser/client/moderation-feedback.js',import.meta.url).href);
  const responses:((response:Response)=>void)[]=[];
  t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0])=>String(input).endsWith('/errors')?new Response(null,{status:204}):new Promise<Response>(resolve=>responses.push(resolve)));
  const old=refreshModerationAccess();
  feedback.applyModerationFeedback(undefined);api.resetModerationProblem();
  const fresh=refreshModerationAccess();
  assert.equal(responses.length,2);
  responses[0]!(Response.json({connected:true,enabled:true,mute:true,ban:true,reason:'Oude rechten.'}));
  await old;assert.equal(state.moderation,undefined);
  const duplicate=refreshModerationAccess();assert.equal(responses.length,2);
  responses[1]!(Response.json({connected:true,enabled:true,mute:false,ban:true,reason:'Actuele rechten.'}));
  await Promise.all([fresh,duplicate]);
  assert.equal(state.moderation.reason,'Actuele rechten.');assert.equal(state.moderation.mute,false);
});

test('Settings diagnostics distinguishes moderation errors from command counters and labels dashboard reports',async t=>{
  class Node {
    innerHTML='';textContent='';isConnected=true;disabled=false;onclick:(()=>void)|undefined;
    querySelector(selector:string){return selector==='[data-diagnostics]'?output:selector==='[data-moderation-diagnostics]'?moderation:button;}
  }
  const section=new Node();const output=new Node();const moderation=new Node();const button=new Node();
  mockDocument(t,{createElement:()=>section});
  const {mountDiagnostics}=await import(new URL('../dist/browser/client/diagnostics.js',import.meta.url).href);
  const reference='00000000-0000-4000-8000-000000000001';
  let fail=false;
  t.mock.method(globalThis,'fetch',async()=>fail?new Response('',{status:502}):Response.json({uptimeSeconds:120,rssMiB:90,
    readiness:{receive:true,send:true},live:{reconnects:0},commands:{matched:0,sent:0,rateLimited:0,roleDenied:0,failed:0},signer:null,
    moderation:{failures:1,lastFailure:{at:new Date().toISOString(),reference,operation:'access',status:502,kind:'invalid-response',source:'dashboard'}}}));
  mountDiagnostics({append:()=>{}} as unknown as HTMLElement);
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.match(output.textContent,/Bot verzenden: gereed.*0 fouten/);
  assert.match(moderation.textContent,/Moderatie: 1 fouten gemeld.*rechten controleren.*HTTP 502.*gemeld door dashboard/);
  assert.ok(moderation.textContent.includes(reference));
  fail=true;button.onclick!();await new Promise<void>(resolve=>setImmediate(resolve));
  assert.match(moderation.textContent,/konden niet worden opgehaald/);
  assert.ok(!moderation.textContent.includes(reference));
});
