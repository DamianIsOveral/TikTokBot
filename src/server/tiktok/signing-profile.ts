import { fileURLToPath } from 'node:url';
import { validateModerationSigning } from './moderation-spec.ts';

export const signingSdkVersion = '1.0.0.422';
export const signingRevision = 'a94d9d26602163a0f4e0e88ce26c633c6f50a034';
const upstreamRoot = `https://raw.githubusercontent.com/nglmercer/tiktok-signer/${signingRevision}/packages/tiktok-live/`;
export const signingAssets = [
  {
    name: 'upstream/vendor/bootstrap.js',
    url: `${upstreamRoot}vendor/bootstrap.js`,
    sha256: '3a7ccf4b219e7d74689d1567c73cb528ccaa96ae6f43c0b23d8fb13a70e3ebd2'
  },
  {
    name: `webmssdk-${signingSdkVersion}.js`,
    url: `https://sf16-website-login.neutral.tiktokcdn-eu.com/obj/tiktok_web_login_static_eu/webmssdk/${signingSdkVersion}/webmssdk.js`,
    sha256: 'f7999f34fca0b5393a7fcdc63f47465e0dad81d953d96b9371b2006fc8f84826'
  },
  { name: 'upstream/src/signer.ts', url: `${upstreamRoot}src/signer.ts`,
    sha256: '6975527a294f0e3d9035ce4b9c02d200a826a23302342f3ac2affa694b40f031' },
  { name: 'upstream/src/http.ts', url: `${upstreamRoot}src/http.ts`,
    sha256: 'bf046d1b2ac97175a04e171813920a9203e6ccb22383db23d5bc2528e89a3143' },
  { name: 'upstream/src/session.ts', url: `${upstreamRoot}src/session.ts`,
    sha256: 'ba8aecb6f09ee4d3550a5aea8657816195bdfd379cd6ca398507a7b3b5870698' }
] as const;
export const signingDirectory = new URL('../../../.local-archive/signing-research/', import.meta.url);
export const signingUserAgent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const signingFields = ['X-Dynosaur', 'msToken', 'X-Bogus', 'X-Gnarly'] as const;
export const signingAssetPaths = signingAssets.map(asset => fileURLToPath(new URL(asset.name, signingDirectory)));

export interface SigningInput { url: string; userAgent: string; msToken?: string; cookie?: string; method?: 'POST'; body?: string;
  contentType?: 'application/json' | 'application/x-www-form-urlencoded' }
export interface SigningResult { signedUrl: string; signMs: number; rssMiB: number }
export type DirectRequestSigner = ((input: SigningInput) => Promise<SigningResult>)&{close?:()=>void;workerStats?:()=>{starts:number;restarts:number}};

export function assertSigningVersion(html: string): void {
  const versions = new Set([...html.matchAll(/\/webmssdk\/([\d.]{1,32})\/webmssdk\.js/g)].map(match => match[1]));
  if (versions.size !== 1 || !versions.has(signingSdkVersion)) {
    throw new Error('De LIVE-pagina gebruikt geen eenduidige, vastgelegde ondertekeningsversie.');
  }
}

export function validateSigningInput(input: SigningInput): void {
  const url = new URL(input.url);
  if (url.origin !== 'https://webcast.tiktok.com'
    || url.username || url.password || url.hash || input.url.length > 8192
    || signingFields.some(name => url.searchParams.has(name))
    || !input.userAgent || input.userAgent.length > 512 || /[\r\n]/.test(input.userAgent)
    || (input.cookie !== undefined && (typeof input.cookie !== 'string' || input.cookie.length > 8192 || /[\r\n\x00]/.test(input.cookie)))
    || (input.msToken !== undefined && (!/^[\w=+/-]{1,1024}$/.test(input.msToken)))) {
    throw new Error('Ongeldige invoer voor de lokale ondertekening.');
  }
  if (validateModerationSigning(url, input.method, input.body, input.contentType)) return;
  if (url.pathname !== '/webcast/room/chat/' || !/^\d{10,25}$/.test(url.searchParams.get('room_id') || '')
    || (input.contentType !== undefined && input.contentType !== 'application/json')) throw new Error('Onbekende chataanvraag.');
  if (input.method !== undefined || input.body !== undefined) {
    if (input.method !== 'POST' || typeof input.body !== 'string' || input.body.length > 4096) throw new Error('Ongeldige POST-context.');
    const body = JSON.parse(input.body);
    const fields = ['room_id', 'content', 'emotes_with_index', 'input_type', 'client_start_timestamp_millisecond'];
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).join(',') !== fields.join(',') || JSON.stringify(body) !== input.body
      || typeof body.room_id !== 'string' || typeof body.content !== 'string' || !body.content || body.content.length > 200
      || body.emotes_with_index !== '' || body.input_type !== 0
      || !Number.isSafeInteger(body.client_start_timestamp_millisecond) || body.client_start_timestamp_millisecond <= 0
      || fields.some(name => url.searchParams.getAll(name).length !== 1 || url.searchParams.get(name) !== String(body[name]))) {
      throw new Error('Chatbody en query komen niet overeen.');
    }
  }
}

export function validateSignedUrl(input: SigningInput, signedUrl: string): void {
  validateSigningInput(input);
  const prefix = `${input.url}&`;
  if (signedUrl.length > 16_384 || !signedUrl.startsWith(prefix)) throw new Error('Ongeldige ondertekening.');
  const added = new URLSearchParams(signedUrl.slice(prefix.length));
  if ([...added].length !== signingFields.length || signingFields.some(name => added.getAll(name).length !== 1)
    || signingFields.filter(name => name !== 'msToken').some(name => !added.get(name))) {
    throw new Error('Onvolledige ondertekening.');
  }
  if (input.msToken && added.get('msToken') !== input.msToken) throw new Error('Tokencontext is gewijzigd.');
}
