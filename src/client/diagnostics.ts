import type {Diagnostics} from '../shared/diagnostics.js';

export function mountDiagnostics(root:HTMLElement):void {
  const section=document.createElement('section');
  section.innerHTML='<h3>Serverdiagnose</h3><p data-diagnostics role="status">Diagnose laden…</p><p data-moderation-diagnostics role="status"></p><button type="button">Diagnose vernieuwen</button>';
  root.append(section);
  const output=section.querySelector<HTMLElement>('[data-diagnostics]')!;
  const moderation=section.querySelector<HTMLElement>('[data-moderation-diagnostics]')!;
  const button=section.querySelector('button')!;
  async function refresh():Promise<void> {
    button.disabled=true;
    try {
      const response=await fetch('/api/diagnostics');
      if(!response.ok)throw new Error();
      const value=await response.json() as Diagnostics;
      if(!section.isConnected)return;
      output.textContent=`LIVE ontvangen: ${value.readiness.receive?'gereed':'niet verbonden'}. Bot verzenden: ${value.readiness.send?'gereed':'niet gereed'}. `
        +`Proces: ${Math.floor(value.uptimeSeconds/60)} minuten actief, ${value.rssMiB} MiB RAM. Herverbindingen: ${value.live.reconnects}. `
        +`Commands: ${value.commands.matched} herkend, ${value.commands.sent} door de API geaccepteerd, ${value.commands.rateLimited} overgeslagen door limieten, `
        +`${value.commands.roleDenied} zonder toegangsrol, ${value.commands.failed} fouten. `
        +(value.signer?`Signer: ${value.signer.requests} aanvragen, ${value.signer.failures} fouten, p95 ${value.signer.p95Ms??'—'} ms (laatste 100), ${value.signer.starts??0} workerstarts.`:'');
      const last=value.moderation?.lastFailure;
      const operations:Record<string,string>={access:'rechten controleren',mute:'dempen',unmute:'dempen opheffen',ban:'blokkeren',unban:'deblokkeren','mute-ban':'dempen en blokkeren','muted-list':'demplijst laden','blocked-list':'blokkeerlijst laden',audit:'moderatielog laden'};
      moderation.textContent=value.moderation
        ?`Moderatie: ${value.moderation.failures} fouten gemeld sinds serverstart.`+(last
          ?` Laatste melding: ${new Date(last.at).toLocaleString('nl-NL')} · ${operations[last.operation||'']||'moderatieaanvraag'} · ${last.status?`HTTP ${last.status}`:'netwerkfout'} · ${last.kind}${last.upstreamStatus?` · TikTok HTTP ${last.upstreamStatus}`:''}${last.apiCode!==undefined?` · API-code ${last.apiCode}`:''} · ${last.source==='dashboard'?'gemeld door dashboard':'server'} · referentie ${last.reference}. Zoek deze referentie in Coolify Logs.`:'')
        :'Moderatiefouten: deze server levert nog geen foutdiagnose.';
    }catch{output.textContent='Diagnose ophalen mislukt. Controleer de dashboardverbinding.';moderation.textContent='Moderatiefouten konden niet worden opgehaald.';}
    finally{button.disabled=false;}
  }
  button.onclick=()=>void refresh();void refresh();
}
