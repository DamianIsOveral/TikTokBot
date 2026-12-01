import type { ClientEvent, StatusEvent, Snapshot } from '../shared/events.js';
import { element, displayTime, toast } from './dom.js';
import { addSample, loadDemo } from './demo.js';
import { addMessage, resetMessages, state } from './model.js';
import type { Page } from './model.js';
import type { Category } from './filters.js';
import { createConnection, initializeStopButton } from './connection.js';
import { render, scheduleRender } from './render.js';
import { renderPage } from './pages.js';
import { requireUser, canManageBot, canOpenPage } from './auth.js';
import { showChatAccess } from './capabilities.js';
import { refreshModerationAccess } from './moderation.js';
import { createMessageActions } from './message-actions.js';
import { initializePreferences } from './preferences.js';
import { confirmLeave } from './unsaved.js';
import { notifyCommandRevision, checkCommandRevision } from './commands.js';
import { initializeCommandStatus } from './command-status.js';
import { applyGlobalFilters, initializeGlobalFilters } from './filters.js';
import { initializeLiveActivity, receiveLiveActivity, replaceLiveActivity, resetLiveActivity } from './live-activity.js';
import { initializeBranding, refreshBranding } from './branding.js';
import { initializeLayout } from './layout.js';
import { applyModerationFeedback, initializeModerationFeedback } from './moderation-feedback.js';
import {initializeUserAvatars} from './user-identity.js';
import {initializeModerationStatus} from './moderation-status.js';
import {resetModerationProblem} from './moderation-api.js';

function showViewers(count?:number):void {
  const available=state.liveMode&&state.serverConnected&&state.phase==='connected'&&Number.isSafeInteger(count)&&(count??-1)>=0;
  element('#viewer-metric').hidden=!available;
  element('#viewer-count').textContent=available?new Intl.NumberFormat('nl-NL').format(count!):'';
}

function updateMode(live: boolean): void {
  messageActions.close();
  state.liveMode = live;
  if(!live){state.moderation=undefined;resetModerationProblem();}
  if (!live) showViewers();
  if (!live) resetLiveActivity();
  if (!live) applyModerationFeedback(undefined);
  element<HTMLButtonElement>('#add').disabled = live;
  element<HTMLButtonElement>('#demo').disabled = !live;
  element('.demo span').textContent = live
    ? state.phase === 'connected' ? 'LIVE-chat van de server. De bot blijft werken als je dit dashboard sluit.'
      : 'Niet verbonden met TikTok LIVE. Er worden geen LIVE-berichten getoond.'
    : 'LOKALE TEST · Voorbeeldinhoud; deze knoppen voeren geen TikTok-acties uit.';
  element('#demo').textContent = live ? 'Lokale test' : 'Test afsluiten';
  element<HTMLButtonElement>('#demo').disabled = false;
  const badge = element('#connection-badge');
  badge.textContent = !live ? 'LOKALE TEST' : !state.serverConnected ? 'SERVER NIET BEREIKBAAR'
    : state.phase === 'connected' ? 'LIVE VERBONDEN' : state.phase === 'connecting' ? 'VERBINDEN…' : 'NIET VERBONDEN';
  badge.dataset.connected = String(live && state.serverConnected && state.phase === 'connected');
  if (state.page === 'Moderatie') renderPage(render);
}

function updateConnection(data: StatusEvent | Snapshot): void {
  element('#live-status').textContent = data.text;
  state.phase = data.phase || state.phase;
  const connect = element<HTMLButtonElement>('#connect');
  connect.disabled = !canManageBot() || state.phase === 'connecting';
  connect.textContent = state.phase === 'connected' ? 'Livechat tonen' : 'Verbinden';
  updateStopAvailability();
}

function updateStopAvailability():void {
  element<HTMLButtonElement>('#stop').disabled=!canManageBot()||!state.serverConnected||!['connecting','connected','error','disconnected'].includes(state.phase);
}

function onEvent(data: ClientEvent): void {
  if (data.type === 'viewers') {
    showViewers(data.count);
  } else if (data.type === 'moderation-changed') {
    if (state.liveMode && state.serverConnected && state.phase === 'connected') {
      applyModerationFeedback(data.value);
      render();
    }
  } else if (data.type === 'filters-changed') {
    applyGlobalFilters(data.value, render);
  } else if (data.type === 'activity') {
    if (state.liveMode && state.serverConnected && state.phase === 'connected') receiveLiveActivity(data);
  } else if (data.type === 'commands-changed') {
    notifyCommandRevision(data.revision);
  } else if (data.type === 'capabilities') {
    showChatAccess(data.value);
    render();
    if (state.phase === 'connected' && !state.moderation?.connected) void refreshModerationAccess().then(render);
  } else if (data.type === 'bot') {
    showBotStatus(data.text);
  } else if (data.type === 'transport') {
    state.moderation=undefined;
    resetModerationProblem();
    applyModerationFeedback(undefined);
    resetLiveActivity();
    state.serverConnected = false;
    showViewers();
    element('#live-status').textContent = data.text;
    element<HTMLButtonElement>('#connect').disabled = element<HTMLButtonElement>('#stop').disabled = true;
    if (state.liveMode) resetMessages();
    updateMode(state.liveMode);
    render();
  } else if (data.type === 'snapshot') {
    state.moderation=undefined;
    if (data.filters) applyGlobalFilters(data.filters, render);
    replaceLiveActivity(data.mode === 'live' && data.phase === 'connected' ? data.activity : []);
    checkCommandRevision();
    state.serverConnected = true;
    if (data.capabilities) showChatAccess(data.capabilities);
    showBotStatus(data.botStatus || '');
    updateConnection(data);
    updateMode(data.mode === 'live');
    showViewers(data.viewerCount);
    resetMessages();
    if (state.liveMode && state.phase === 'connected') {
      for (const message of data.messages) addMessage(message.user, message.text, displayTime(message.time), message);
    } else if (!state.liveMode) loadDemo();
    applyModerationFeedback(state.liveMode && state.phase === 'connected' ? data.moderation : undefined);
    render();
    if (state.phase === 'connected') void refreshModerationAccess().then(render);
  } else if (data.type === 'status') {
    if(data.phase!=='connected'){state.moderation=undefined;resetModerationProblem();}
    if (data.phase !== 'connected') showViewers();
    if (data.phase !== 'connected') applyModerationFeedback(undefined);
    if (data.phase !== 'connected') resetLiveActivity();
    state.moderation = undefined;
    updateConnection(data);
    if (data.phase === 'connecting') { showBotStatus(''); resetMessages(); updateMode(true); render(); }
    if (data.phase !== 'connecting') {
      if (state.liveMode && data.phase !== 'connected') resetMessages();
      updateMode(state.liveMode);
      render();
    }
    if (data.phase === 'connected') void refreshModerationAccess().then(render);
  } else if (data.type === 'chat' && state.liveMode) {
    addMessage(data.user, data.text, displayTime(data.time), data);
    scheduleRender();
  }
}

function showBotStatus(text: string): void {
  const node = element('#bot-status');
  node.textContent = text;
  node.classList.toggle('hidden', !text);
}

const connection = createConnection(onEvent);
const messageActions = createMessageActions(render);
initializeUserAvatars();
initializePreferences(render);
initializeLayout();
initializeModerationStatus(async()=>{await refreshModerationAccess();render();});
element('#demo').onclick = () => {
  if (state.liveMode) { updateMode(false); loadDemo(); render(); }
  else { resetMessages(); updateMode(true); connection.subscribe(); render(); }
};
element('#connect').onclick = async () => {
  if (!canManageBot()) return;
  element<HTMLButtonElement>('#connect').disabled = true;
  try { await connection.connect(); }
  catch { toast('Verbinden mislukt. Controleer de serververbinding.'); }
  finally { element<HTMLButtonElement>('#connect').disabled = !canManageBot() || state.phase === 'connecting'; }
};
initializeStopButton(()=>connection.stop(),updateStopAvailability);
element('#add').onclick = () => { addSample(); render(); };
element('#search').addEventListener('input', render);
element('#sort').addEventListener('change', render);
element('#chat').addEventListener('click', event => {
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-menu]') : null;
  if (!button) return;
  const box = button.getBoundingClientRect();
  void messageActions.open(Number(button.dataset.menu), { x:box.right, y:box.top });
});
element('#chat').addEventListener('contextmenu', event => {
  const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-message]') : null;
  if (!row) return;
  event.preventDefault();
  void messageActions.open(Number(row.dataset.message), { x:event.clientX, y:event.clientY });
});
element('#tabs').addEventListener('click', event => {
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-filter]') : null;
  if (!button) return;
  state.filter = button.dataset.filter as Category | 'Alle';
  document.querySelectorAll('[data-filter]').forEach(node => node.classList.toggle('selected', node === button));
  render();
});
element('#reviews').addEventListener('click', async event => {
  const trigger = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-menu]') : null;
  if (trigger) {
    const box=trigger.getBoundingClientRect();
    await messageActions.open(Number(trigger.dataset.menu),{x:box.right,y:box.top},'reviews');
    return;
  }
  const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-action]') : null;
  const message = state.messages.find(item => item.id === Number(button?.dataset.id));
  if (!button || !message || message.resolved) return;
  const duration = Number(button.parentElement?.querySelector('select')?.value || 30);
  const action = button.dataset.action;
  if (action !== 'mute' && action !== 'ban' && action !== 'mute-ban' && action !== 'ignore') return;
  button.disabled = true;
  await messageActions.perform(action, message.id, duration);
});
element('#reviews').addEventListener('change',event=>{
  const select=event.target instanceof HTMLSelectElement ? event.target : null;
  const message=state.messages.find(item=>item.id===Number(select?.dataset.reviewDuration));
  const duration=Number(select?.value);
  if(message && [0,5,30,60,300].includes(duration)) message.reviewDuration=duration;
});
document.querySelectorAll<HTMLButtonElement>('[data-page]').forEach(button => {
  button.onclick = async () => {
    if (!canOpenPage(button.dataset.page || '') || state.page === button.dataset.page || !await confirmLeave()) return;
    state.page = button.dataset.page as Page;
    document.querySelectorAll('[data-page]').forEach(node => node.classList.toggle('active', node === button));
    element('#chatpage').classList.toggle('hidden', state.page !== 'Livechat');
    element('#otherpage').classList.toggle('hidden', state.page === 'Livechat');
    if (state.page !== 'Livechat') renderPage(render);
    element('#otherpage').scrollTop = 0;
  };
});

document.addEventListener('dashboard-permissions-changed', () => {
  updateConnection({type:'status',text:element('#live-status').textContent||'',phase:state.phase});
  if (canOpenPage(state.page)) return;
  state.page='Livechat';
  element('#chatpage').classList.remove('hidden');
  element('#otherpage').classList.add('hidden');
  element('#otherpage').replaceChildren();
  document.querySelectorAll<HTMLElement>('[data-page]').forEach(button=>button.classList.toggle('active',button.dataset.page==='Livechat'));
  toast('Je dashboardrol is gewijzigd. De beschikbare pagina’s zijn aangepast.');
});

if (await requireUser()) {
  initializeModerationFeedback();
  initializeCommandStatus();
  initializeLiveActivity();
  initializeBranding();
  void initializeGlobalFilters(render).catch(() => toast('Gedeelde filters konden niet worden geladen. Controleer de dashboardverbinding.'));
  updateMode(true);
  render();
  connection.subscribe();
  void connection.config().then(config => {
  state.username = config.username;
  state.botUsername = config.botUsername;
  element('#channel').textContent = `@${config.username}`;
  refreshBranding();
  if (state.page === 'Instellingen') renderPage(render);
  }).catch(() => {});
}
