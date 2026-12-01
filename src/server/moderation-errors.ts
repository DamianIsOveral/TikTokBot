import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ModerationDiagnostics, ModerationFailure } from '../shared/diagnostics.ts';
import { allowMutation } from './http/security.ts';
import { readJson } from './http/json.ts';
import { DirectTikTokError } from './tiktok/direct-client.ts';
import { CommandError } from './command-validation.ts';
import { OperationBusyError } from './operation-queue.ts';
import { AuditOutcomeUnknownError } from './moderation-action.ts';

const operations = ['mute', 'unmute', 'ban', 'unban', 'mute-ban', 'access', 'muted-list', 'blocked-list', 'audit'] as const;
export function moderationReference(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
export type ModerationOperation = typeof operations[number];
export function moderationOperation(value: unknown): ModerationOperation | undefined {
  return typeof value === 'string' && operations.includes(value as ModerationOperation) ? value as ModerationOperation : undefined;
}
type RecordFailure = (failure: ModerationFailure) => void;

export function createModerationDiagnostics() {
  const recent = new Set<string>();
  const referenceLimit = 100;
  let failures = 0;
  let lastFailure: ModerationFailure | undefined;
  const record: RecordFailure = failure => {
    const key = failure.reference.toLowerCase();
    if (recent.has(key)) {
      if(lastFailure?.reference.toLowerCase()===key&&lastFailure.source==='dashboard'&&failure.source==='server')lastFailure={...failure};
      return;
    }
    recent.add(key);
    if (recent.size > referenceLimit) recent.delete(recent.values().next().value!);
    failures++;
    lastFailure = {...failure};
  };
  const snapshot = (): ModerationDiagnostics => lastFailure ? { failures, lastFailure: { ...lastFailure } } : { failures };
  return { record, snapshot };
}

function log(value: Omit<ModerationFailure, 'at'>, record?: RecordFailure, details?: Record<string, unknown>): void {
  const at = new Date().toISOString();
  console.error(JSON.stringify({ timestamp: at, event: 'moderation-request-failed', ...value, ...details }));
  record?.({ at, ...value });
}
export function logModerationFailure(reference: string, operation: ModerationOperation | undefined, status: number,
  error?: unknown, partial = false, record?: RecordFailure): void {
  const kind = error instanceof DirectTikTokError ? error.kind : error instanceof CommandError ? 'validation'
    : error instanceof OperationBusyError ? 'busy' : error instanceof AuditOutcomeUnknownError ? 'audit-outcome-unknown'
      : error === undefined ? 'http' : 'unknown';
  const safeNumber = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
  log({ source: 'server', reference, operation, status, kind,
    ...(error instanceof DirectTikTokError ? { upstreamStatus: safeNumber(error.status), apiCode: safeNumber(error.apiCode) } : {})
  }, record, partial ? { partial: true, completed: ['mute'] } : undefined);
}
export function createModerationErrorReports(record?: RecordFailure) {
  let windowStart = 0;
  let count = 0;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!allowMutation(req, res)) return;
    const now = Date.now();
    if (now - windowStart >= 60_000) { windowStart = now; count = 0; }
    if (++count > 20) { req.resume(); res.writeHead(429).end(); return; }
    try {
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
      const report = body as Record<string, unknown>;
      const fields = ['reference', 'operation', 'kind', 'status', 'contentType', 'redirected'];
      const { reference, kind, status, contentType, redirected } = report;
      const operation = moderationOperation(report.operation);
      if (Object.keys(report).length !== fields.length || Object.keys(report).some(key => !fields.includes(key))
        || !moderationReference(reference)
        || !operation || typeof kind !== 'string' || !['network', 'http', 'invalid-response'].includes(kind)
        || typeof status !== 'number' || !Number.isInteger(status) || status < 0 || status > 599
        || typeof contentType !== 'string' || !['json', 'html', 'other', 'missing'].includes(contentType) || typeof redirected !== 'boolean') throw new Error();
      log({ source: 'dashboard', reference, operation, kind, status }, record, { contentType, redirected });
      res.writeHead(204).end();
    } catch { res.writeHead(400).end(JSON.stringify({ error: 'Ongeldig moderatiefoutrapport.' })); }
  };
}
