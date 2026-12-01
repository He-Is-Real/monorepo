import {
  countFailedLogWrite,
  logEntry,
  type ServiceFields,
  serviceFields,
  type Severity,
} from '../index';
import { isObject, merge } from './field-tree';
import { searchHash } from './keys';
import { emit } from './sinks';
import { clientKind } from './user-agent';
import type { Outcome } from './wide-event';

/** Who searched: written only as keyed hashes with the search-only key. */
export interface Searcher {
  ip?: string;
  email?: string;
  userId?: string;
  /** Plain: shared by many people. */
  role?: string;
  /** Plain (bot detection, Joel 23 Nov). */
  userAgent?: string;
}

export interface SearchEventInput {
  service: ServiceFields | string;
  /** The route template (`/v1/stories`), never the address with its terms. */
  route?: string;
  durationMs: number;
  outcome: Outcome;
  action?: string;
  search: {
    q?: string;
    tags?: string[];
    filters?: Record<string, unknown>;
    result_count?: number;
  };
  who: Searcher;
  db?: {
    calls: number;
    total_ms: number;
    slowest?: { name: string; ms: number };
  };
}

/**
 * The separate search event (Joel 24 Nov 2026): the terms, filters, result count,
 * timing and outcome plain; who searched only as `hs1:` hashes (`client.ip_hash`,
 * `user.email_hash`, `user.id_hash`), never plain, not on error. No `ref`, no trace field, no
 * session or token hash, no account age: nothing joins it to the request's own event.
 */
export function searchEntry(
  input: SearchEventInput,
  now: Date = new Date(),
): { severity: Severity; entry: Record<string, unknown> } {
  const { who } = input;
  const kind = clientKind(who.userAgent);
  const client: Record<string, unknown> = {
    ip_hash: who.ip ? searchHash(who.ip) : undefined,
    user_agent: who.userAgent,
    browser: kind.browser,
    os: kind.os,
    device: kind.device,
  };
  const user: Record<string, unknown> = {
    id_hash: who.userId ? searchHash(who.userId) : undefined,
    role: who.role,
    email_hash: who.email ? searchHash(who.email) : undefined,
  };
  const fields: Record<string, unknown> = {
    event: 'search',
    service:
      typeof input.service === 'string'
        ? serviceFields(input.service)
        : input.service,
  };
  merge(fields, {
    http: { route: input.route, duration_ms: input.durationMs },
    client,
    user,
    action: input.action ?? 'story.search',
    outcome: input.outcome,
    search: input.search,
    db: input.db,
    debug: { plain_content: false },
  });
  for (const group of ['client', 'user'] as const) {
    if (isObject(fields[group]) && !Object.keys(fields[group]).length) {
      delete fields[group];
    }
  }
  const count = input.search.result_count;
  const message = `search ${count ?? '?'} results in ${input.durationMs} ms`;
  const severity: Severity = input.outcome === 'error' ? 'ERROR' : 'INFO';
  return { severity, entry: logEntry(severity, message, fields, now) };
}

/** Writes the search event. Never throws. */
export function writeSearchEvent(input: SearchEventInput): void {
  try {
    const { severity, entry } = searchEntry(input);
    emit(severity, entry);
  } catch {
    countFailedLogWrite();
  }
}
