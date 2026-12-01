import { element, escapeHTML, toast } from './dom.js';
import { state } from './model.js';
import type { AuditEntry } from '../shared/moderation.js';
import type { ModerationFeedbackSnapshot } from '../shared/moderation-feedback.js';
import { activeDashboardMutes, applyModerationFeedback, moderationBadges, moderationGeneration, subscribeModerationFeedback } from './moderation-feedback.js';
import {moderationIdentity} from './moderation-identity.js';
import {requestModeration,validateModerationReply} from './moderation-api.js';
import {renderModerationStatus} from './moderation-status.js';

interface Access { connected: boolean; enabled: boolean; mute: boolean; ban: boolean; reason: string }
interface List { users: { userId: string; name: string; username?:string; displayName?:string; restoreAvailable?:boolean }[]; hasMore: boolean; cursor: string }
const actionNames = { mute: 'Dempen', unmute: 'Dempen opheffen', ban: 'Blokkeren', unban: 'Deblokkeren' };
let pendingAccess: {generation:number;promise:Promise<void>} | undefined;

export async function refreshModerationAccess(): Promise<void> {
  if (!state.liveMode || !state.serverConnected || state.phase !== 'connected') {
    state.moderation = { connected:false, enabled:false, mute:false, ban:false,
      reason: !state.liveMode ? 'Lokale test: er worden geen TikTok-acties uitgevoerd.' : 'Verbind eerst met TikTok LIVE.' };
    renderModerationStatus();
    return;
  }
  const generation = moderationGeneration();
  if (pendingAccess?.generation===generation) return pendingAccess.promise;
  const promise = (async () => { try {
    const reply=await requestModeration('/api/moderation','access');
    const access=reply.value as unknown as Access & {moderation?:ModerationFeedbackSnapshot};
    validateModerationReply(reply,['connected','enabled','mute','ban'].every(key=>typeof reply.value[key]==='boolean')&&typeof access.reason==='string');
    if (generation === moderationGeneration() && state.liveMode && state.serverConnected && state.phase === 'connected') {
      state.moderation = access;
      if (access.moderation) applyModerationFeedback(access.moderation, generation);
    }
  } catch (error) { if(generation!==moderationGeneration()||!state.liveMode||!state.serverConnected||state.phase!=='connected')return;
    state.moderation = { connected: false, enabled: false, mute: false, ban: false,
    reason: error instanceof Error && error.message.length < 500 && !/fetch|network|json/i.test(error.message)
      ? error.message : 'Moderatierechten konden niet worden gecontroleerd.' }; }
  })().finally(() => { if(pendingAccess?.promise===promise)pendingAccess = undefined;renderModerationStatus(); });
  pendingAccess={generation,promise};
  return promise;
}

async function action(input: Record<string, unknown>): Promise<void> {
  if (!state.liveMode || !state.serverConnected || state.phase !== 'connected') throw new Error('Sluit de lokale test af en verbind met TikTok LIVE.');
  const generation = moderationGeneration();
  const reply=await requestModeration('/api/moderation',input.action as 'mute'|'unmute'|'ban'|'unban'|'mute-ban',input);
  const result=reply.value as {moderation?:ModerationFeedbackSnapshot};
  if (result.moderation) applyModerationFeedback(result.moderation, generation);
  validateModerationReply(reply,reply.value.accepted===true);
}

export async function moderateMessage(actionName: 'mute' | 'ban' | 'mute-ban', messageId: number, duration: number): Promise<boolean> {
  try {
    await action({ action: actionName, messageId, ...(actionName !== 'ban' ? { duration } : {}) });
    const message = state.messages.find(item => item.id === messageId);
    toast(`@${message?.user || 'gebruiker'}: ${actionName === 'mute-ban' ? 'Dempen en blokkeren' : actionNames[actionName]}${actionName !== 'ban' ? duration === 0 ? ' voor deze LIVE' : ` (demptijd ${duration}s)` : ''} door TikTok geaccepteerd.`);
    return true;
  } catch (error) { toast(error instanceof Error ? error.message : 'Moderatie mislukt.'); return false; }
}

export async function restoreMessage(actionName: 'unmute' | 'unban', targetId: string): Promise<void> {
  await action({ action: actionName, targetId, recorded: true });
  toast(`${actionNames[actionName]} door TikTok geaccepteerd.`);
}

export function mountModeration(): void {
  const root = document.createElement('div');
  root.className = 'moderation-page';
  root.innerHTML = `<div class="moderation-heading"><div><h2>Moderatie</h2>
    <p>Beheer dempingen en blokkeringen van deze LIVE.</p></div><button data-refresh>Vernieuwen</button></div>
    <p class="moderation-status" data-state role="status">Rechten controleren…</p>
    <div class="moderation-lists">
      <section class="moderation-panel" aria-labelledby="muted-title"><div class="moderation-panel-heading">
        <h3 id="muted-title">Gedempte gebruikers</h3><span class="moderation-count" data-count-muted>—</span></div>
        <div class="dashboard-mutes" data-dashboard-mutes hidden></div><div class="moderation-source">TikTok-lijst · huidige pagina</div>
        <div class="moderation-list-body" data-muted></div></section>
      <section class="moderation-panel" aria-labelledby="blocked-title"><div class="moderation-panel-heading">
        <h3 id="blocked-title">Geblokkeerde gebruikers</h3><span class="moderation-count" data-count-blocked>—</span></div>
        <div class="moderation-source">TikTok-lijst · huidige pagina</div>
        <div class="moderation-list-body" data-blocked></div></section>
    </div>
    <p class="moderation-note">Dempen geldt voor de gekozen tijd of de gehele LIVE. Een blokkering hef je apart op.
      Andere moderators kunnen niet worden gedempt of geblokkeerd.</p>
    <section class="moderation-panel moderation-audit" aria-labelledby="audit-title">
      <div class="moderation-panel-heading"><div><h3 id="audit-title">Moderatielog</h3>
        <p>Laatste 100 acties · vernieuwt elke 15 seconden</p></div></div>
      <div class="moderation-audit-scroll" data-audit></div></section>`;
  element('#otherpage').replaceChildren(root);
  let busy = false;
  const pages = { muted: 0, blocked: 0 };
  const cursors: Record<'muted' | 'blocked', string[]> = { muted: [''], blocked: [''] };
  const find = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  let trackedKey = '';
  function paintDashboardMutes() {
    const entries = activeDashboardMutes();
    const key = JSON.stringify(entries) + String(state.moderation?.mute);
    if (key === trackedKey) return;
    trackedKey = key;
    const node = find('[data-dashboard-mutes]');
    node.hidden = entries.length === 0;
    node.innerHTML = `<h4>Via dashboard gedempt (${entries.length})</h4><p>Door TikTok geaccepteerd. Verwachte eindtijd; acties buiten dit dashboard worden niet gevolgd.</p><ul>`
      + entries.map(entry => `<li><div>${moderationIdentity(entry.userId,entry.name,entry.displayName,entry.name)}<span class="moderation-feedback" data-moderation-user="${escapeHTML(entry.userId)}" data-moderation-axis="mute">${moderationBadges(entry.userId,'mute')}</span></div>
        <button data-tracked-unmute="${escapeHTML(entry.userId)}" ${!state.moderation?.mute ? 'disabled' : ''}>Dempen opheffen</button></li>`).join('') + '</ul>';
  }
  subscribeModerationFeedback(paintDashboardMutes, () => root.isConnected);
  find('[data-dashboard-mutes]').addEventListener('click', async event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-tracked-unmute]') : null;
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      await action({action:'unmute',targetId:button.dataset.trackedUnmute,page:0,cursor:''});
      toast('Dempen opheffen door TikTok geaccepteerd.');
      await loadList('muted');
    } catch(error) { toast(error instanceof Error ? error.message : 'Herstellen mislukt.'); button.disabled=false; }
    await loadAudit();
  });
  paintDashboardMutes();

  async function loadAudit() {
    try {
      const reply=await requestModeration('/api/moderation/audit','audit');
      const result=reply.value as {entries:AuditEntry[]};
      validateModerationReply(reply,Array.isArray(result.entries));
      if (!root.isConnected) return;
      const statusNames = { pending: 'Uitkomst nog niet bevestigd', accepted: 'Geaccepteerd', rejected: 'Geweigerd', uncertain: 'Uitkomst onbekend' };
      find('[data-audit]').innerHTML = result.entries.length ? `<table class="moderation-audit-table">
        <thead><tr><th>Tijd</th><th>Beheerder</th><th>Actie en gebruiker</th><th>Resultaat</th></tr></thead><tbody>`
        + result.entries.map(entry => `<tr>
          <td><time datetime="${escapeHTML(entry.at)}">${escapeHTML(new Date(entry.at).toLocaleTimeString('nl-NL'))}
            <small>${escapeHTML(new Date(entry.at).toLocaleDateString('nl-NL'))}</small></time></td>
          <td><strong>${escapeHTML(entry.actor.name)}</strong><small>${escapeHTML(entry.actor.id)}</small></td>
          <td><strong>${escapeHTML(actionNames[entry.action])}${entry.action === 'mute'
            ? entry.duration === 0 ? ' · gehele LIVE' : ` · ${entry.duration}s` : ''}</strong>
            <span>${moderationIdentity(entry.target.id,entry.target.name,entry.target.displayName,
              entry.action === 'mute' || entry.action === 'ban' ? entry.target.name : undefined)}</span><small>${escapeHTML(entry.target.id)}</small></td>
          <td><span class="moderation-result" data-result="${escapeHTML(entry.status)}">${escapeHTML(statusNames[entry.status])}</span>
            ${entry.reason ? `<small>${escapeHTML(entry.reason)}</small>` : ''}</td></tr>`).join('')
        + '</tbody></table>' : '<p class="moderation-empty">Nog geen moderatieacties.</p>';
    } catch { if (root.isConnected) find('[data-audit]').textContent = 'Moderatielog laden mislukt.'; }
  }

  async function loadList(kind: 'muted' | 'blocked') {
    const node = find(`[data-${kind}]`);
    const empty = (text: string) => {
      const message = document.createElement('p');
      message.className = 'moderation-empty';
      message.textContent = text;
      node.replaceChildren(message);
      find(`[data-count-${kind}]`).textContent = '—';
      find(`[data-count-${kind}]`).removeAttribute('aria-label');
    };
    if (!state.liveMode || !state.serverConnected || state.phase !== 'connected' || !state.moderation?.connected) {
      empty(!state.liveMode ? 'Niet beschikbaar in de lokale test.' : 'Niet verbonden met TikTok LIVE.'); return;
    }
    const page = pages[kind];
    const cursor = cursors[kind][page] || '';
    try {
      const query = new URLSearchParams({ list: kind, page: String(page), cursor });
      const generation = moderationGeneration();
      const reply=await requestModeration(`/api/moderation?${query}`,kind==='muted'?'muted-list':'blocked-list');
      const result=reply.value as unknown as Access & {list?:List;moderation?:ModerationFeedbackSnapshot};
      if (result.moderation) applyModerationFeedback(result.moderation, generation);
      validateModerationReply(reply,!!result.list&&Array.isArray(result.list.users)&&typeof result.list.hasMore==='boolean'&&typeof result.list.cursor==='string');
      if(!result.list)return;
      if (!root.isConnected) return;
      const restore = kind === 'muted' ? 'unmute' : 'unban';
      const users = document.createElement('ul');
      users.className = 'moderation-users';
      users.setAttribute('aria-label', kind === 'muted' ? 'Gedempte gebruikers' : 'Geblokkeerde gebruikers');
      users.tabIndex = 0;
      find(`[data-count-${kind}]`).textContent = String(result.list.users.length) + (kind === 'muted' ? ' in TikTok' : '');
      find(`[data-count-${kind}]`).setAttribute('aria-label', `${result.list.users.length} gebruikers op deze TikTok-pagina`);
      for (const user of result.list.users) {
        const row = document.createElement('li');
        row.className = 'moderation-user';
        const label = document.createElement('span');
        label.innerHTML = moderationIdentity(user.userId,user.name,user.displayName,user.username);
        label.title = user.username ? `@${user.username}` : user.name || user.userId;
        const button = document.createElement('button');
        button.textContent = actionNames[restore];
        button.setAttribute('aria-label', `${actionNames[restore]}: ${user.displayName || user.name || user.userId}${user.username ? ` (@${user.username})` : ''}`);
        button.disabled = user.restoreAvailable === false || !state.liveMode || !result.enabled || !(kind === 'muted' ? result.mute : result.ban);
        if (user.restoreAvailable === false) {
          const hint = document.createElement('small');
          hint.className = 'moderation-restore-hint';
          hint.textContent = 'Alleen herstellen in TikTok';
          hint.title = 'TikTok geeft geen volledige gebruikersgegevens voor dit account.';
          label.append(hint);
        }
        button.onclick = async () => {
          button.disabled = true;
          try {
            await action({ action: restore, targetId: user.userId, page, cursor });
            toast('Herstelactie door TikTok geaccepteerd.');
            await loadList(kind);
          } catch (error) { toast(error instanceof Error ? error.message : 'Herstellen mislukt.'); button.disabled = false; }
          await loadAudit();
        };
        row.append(label, button); users.append(row);
      }
      if (!result.list.users.length) {
        const message = document.createElement('li');
        message.className = 'moderation-empty';
        message.textContent = page === 0 ? kind === 'muted' ? 'Geen gedempte gebruikers.' : 'Geen geblokkeerde gebruikers.' : 'Geen gebruikers op deze pagina.';
        users.append(message);
      }
      const controls = document.createElement('div');
      controls.className = 'moderation-pagination';
      const pageLabel = document.createElement('span');
      pageLabel.textContent = `Pagina ${page + 1}`;
      controls.append(pageLabel);
      for (const [label, next, disabled] of [['Vorige', page - 1, page === 0], ['Volgende', page + 1, !result.list.hasMore || page >= 49]] as const) {
        const button = document.createElement('button'); button.textContent = label; button.disabled = disabled;
        button.onclick = () => { if (next > page) cursors[kind][next] = result.list!.cursor; pages[kind] = next; void loadList(kind); };
        controls.append(button);
      }
      node.replaceChildren(users, controls);
    } catch (error) { if (root.isConnected) empty(error instanceof Error ? error.message : 'Lijst laden mislukt.'); }
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    const button = find('[data-refresh]') as HTMLButtonElement;
    button.disabled = true;
    await refreshModerationAccess();
    if (!root.isConnected) { busy = false; return; }
    find('[data-state]').textContent = state.moderation?.reason || 'Niet verbonden.';
    await Promise.allSettled([loadList('muted'), loadList('blocked'), loadAudit()]);
    button.disabled = false;
    busy = false;
  }
  find('[data-refresh]').onclick = () => { void refresh(); };
  const timer = setInterval(() => { if (!root.isConnected) clearInterval(timer); else void loadAudit(); }, 15_000);
  void refresh();
}
