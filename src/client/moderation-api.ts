export type ModerationOperation='mute'|'unmute'|'ban'|'unban'|'mute-ban'|'access'|'muted-list'|'blocked-list'|'audit';
type Payload=Record<string,unknown>;
export interface ModerationReply {
  value:Payload;
  reference:string;
  operation:ModerationOperation;
  response:Response;
  generation:number;
}
export interface ModerationProblem { operation:ModerationOperation; message:string; reference:string; at:string }
const problems=new Map<ModerationOperation,ModerationProblem>();
let generation=0;
const listeners=new Set<()=>void>();
export function moderationProblem():ModerationProblem|undefined {
  const latest=[...problems.values()].reverse();
  const problem=latest.find(item=>writes.has(item.operation))||problems.get('access')||latest[0];
  return problem&&{...problem};
}
export function subscribeModerationProblems(changed:()=>void):()=>void { listeners.add(changed);return ()=>listeners.delete(changed); }
export function resetModerationProblem():void { generation++;problems.clear();for(const changed of listeners)changed(); }
function remember(operation:ModerationOperation,reference:string,message:string,expected:number):Error {
  if(expected===generation){problems.delete(operation);problems.set(operation,{operation,reference,message,at:new Date().toISOString()});for(const changed of listeners)changed();}
  return new Error(message);
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const writes=new Set<ModerationOperation>(['mute','unmute','ban','unban','mute-ban']);
function contentType(response?:Response):'json'|'html'|'other'|'missing' {
  const type=response?.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  return !type?'missing':type==='application/json'||type.endsWith('+json')?'json':type==='text/html'?'html':'other';
}

function failed(operation:ModerationOperation,reference:string,kind:'network'|'http'|'invalid-response',expected:number,response?:Response):Error {
  const type=contentType(response);
  void fetch('/api/moderation/errors',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{'Content-Type':'application/json','X-Requested-With':'faynominaal'},
    body:JSON.stringify({reference,operation,kind,status:response?.status||0,contentType:type,redirected:response?.redirected===true})}).catch(()=>{});
  const status=response?`HTTP ${response.status}${type==='html'?', HTML-antwoord':''}`:'netwerkfout';
  const message=writes.has(operation)
    ?'De moderatie-uitkomst is niet bevestigd. Controleer het moderatielog of TikTok voordat je de actie herhaalt.'
    :'Moderatiegegevens konden niet worden geladen. Vernieuw de pagina en controleer je dashboardverbinding.';
  return remember(operation,reference,`${message} (${status}; referentie ${reference})`,expected);
}

export async function requestModeration(path:string,operation:ModerationOperation,input?:Payload):Promise<ModerationReply> {
  let reference:string=crypto.randomUUID();
  const expected=generation;
  let response:Response;
  try{
    response=await fetch(path,{redirect:'error',headers:{Accept:'application/json','X-Request-ID':reference,
      ...(input?{'Content-Type':'application/json','X-Requested-With':'faynominaal'}:{})},
      ...(input?{method:'POST',body:JSON.stringify(input)}:{})});
  }catch{throw failed(operation,reference,'network',expected);}
  const received=response.headers.get('X-Request-ID');
  if(received&&uuid.test(received))reference=received;
  let value:unknown;
  try{
    if(response.redirected||contentType(response)!=='json')throw new Error();
    value=await response.json();
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();
  }catch{throw failed(operation,reference,'invalid-response',expected,response);}
  return {value:value as Payload,response,reference,operation,generation:expected};
}

export function validateModerationReply(reply:ModerationReply,valid:boolean):void {
  if(!reply.response.ok){
    const message=reply.value.error;
    if(typeof message==='string'&&message.length>0&&message.length<=500&&!/[<>\u0000-\u001f]|JSON\.parse|Unexpected token/i.test(message)){
      throw remember(reply.operation,reply.reference,`${message} (HTTP ${reply.response.status}; referentie ${reply.reference})`,reply.generation);
    }
    throw failed(reply.operation,reply.reference,'http',reply.generation,reply.response);
  }
  if(!valid)throw failed(reply.operation,reply.reference,'invalid-response',reply.generation,reply.response);
  if(reply.generation===generation&&problems.delete(reply.operation))for(const changed of listeners)changed();
}
