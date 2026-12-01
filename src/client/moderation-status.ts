import {state} from './model.js';
import {moderationProblem,subscribeModerationProblems} from './moderation-api.js';
import type {ModerationOperation} from './moderation-api.js';

let checking=false;
const problemLabels:Partial<Record<ModerationOperation,string>>={
  access:'Moderatierechten niet bevestigd',
  'blocked-list':'Blokkeerlijst niet geladen',
  'muted-list':'Demplijst niet geladen',
  audit:'Moderatielog niet geladen'
};
function status():{text:string;warning:boolean} {
  if(!state.liveMode)return {text:'Moderatie: lokale test; er worden geen TikTok-acties uitgevoerd.',warning:false};
  if(!state.serverConnected||state.phase!=='connected')return {text:'Moderatie: verbind eerst met TikTok LIVE om de rechten te controleren.',warning:false};
  const problem=moderationProblem();
  if(problem)return {text:`${problemLabels[problem.operation]||'Moderatiefout'} · ${problem.message}`,warning:true};
  const access=state.moderation;
  if(!access)return {text:'Moderatierechten: nog niet gecontroleerd.',warning:false};
  if(!access.connected||!access.enabled)return {text:`Moderatie niet beschikbaar · ${access.reason}`,warning:true};
  return {text:`Moderatierechten: dempen ${access.mute?'beschikbaar':'niet beschikbaar'}, blokkeren ${access.ban?'beschikbaar':'niet beschikbaar'}.`,warning:!access.mute||!access.ban};
}

export function renderModerationStatus():void {
  const value=status();
  const banner=document.querySelector<HTMLElement>('#moderation-status');
  banner?.classList.toggle('hidden',!value.warning);
  document.querySelectorAll<HTMLElement>('[data-moderation-summary]').forEach(node=>{
    if(node.textContent!==value.text)node.textContent=value.text;
    node.dataset.tone=value.warning?'warning':'neutral';
  });
  document.querySelectorAll<HTMLButtonElement>('[data-recheck-moderation]').forEach(button=>{
    button.disabled=checking||!state.liveMode||!state.serverConnected||state.phase!=='connected';
    const text=checking?'Controleren…':'Moderatierechten controleren';
    if(button.textContent!==text)button.textContent=text;
  });
}

function bind(button:HTMLButtonElement,check:()=>Promise<void>):void {
  button.onclick=async()=>{
    if(checking||button.disabled)return;
    checking=true;renderModerationStatus();
    try{await check();}finally{checking=false;renderModerationStatus();}
  };
}

export function initializeModerationStatus(check:()=>Promise<void>):void {
  const button=document.querySelector<HTMLButtonElement>('#moderation-status [data-recheck-moderation]');
  if(button)bind(button,check);
  subscribeModerationProblems(renderModerationStatus);
  renderModerationStatus();
}

export function mountModerationStatus(root:HTMLElement,check:()=>Promise<void>):void {
  const section=document.createElement('section');
  section.className='moderation-connection';
  section.innerHTML='<h3>Moderatieverbinding</h3><p data-moderation-summary role="status"></p><button type="button" data-recheck-moderation>Moderatierechten controleren</button>';
  root.append(section);
  bind(section.querySelector('button')!,check);
  renderModerationStatus();
}
