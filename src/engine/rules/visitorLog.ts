export type VisitorEventType =
  | 'page_visit'
  | 'session_visit'
  | 'login'
  | 'register'
  | 'table_join'
  | 'admin_login';

export interface VisitorLogEntry {
  timestamp: number;
  isoTime: string;
  ip: string;
  event: VisitorEventType;
  userId?: string;
  username?: string;
  displayName?: string;
  path?: string;
  tableId?: string;
  tableNumber?: number;
  userAgent?: string;
}

export const DEFAULT_VISITOR_DEDUPE_WINDOW_MS = 5 * 60 * 1000;

const DEDUPABLE_EVENTS = new Set<VisitorEventType>(['page_visit', 'session_visit']);

function normalizeIpValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice('::ffff:'.length);
  }
  return trimmed;
}

function readHeaderValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string
): string {
  if (!headers) return '';
  const lower = name.toLowerCase();
  const direct = headers[lower] ?? headers[name];
  if (Array.isArray(direct)) {
    return direct[0] || '';
  }
  return typeof direct === 'string' ? direct : '';
}

/**
 * Extracts and normalizes the client IP address from HTTP headers / socket remoteAddress.
 */
export function extractClientIp(
  headers: Record<string, string | string[] | undefined> | undefined,
  remoteAddress?: string | null
): string {
  const cfConnectingIp = normalizeIpValue(readHeaderValue(headers, 'cf-connecting-ip'));
  if (cfConnectingIp) return cfConnectingIp;

  const forwardedFor = readHeaderValue(headers, 'x-forwarded-for');
  if (forwardedFor) {
    const first = normalizeIpValue(forwardedFor.split(',')[0] || '');
    if (first) return first;
  }

  const realIp = normalizeIpValue(readHeaderValue(headers, 'x-real-ip'));
  if (realIp) return realIp;

  const socketIp = normalizeIpValue(remoteAddress || '');
  if (socketIp) return socketIp;

  return 'unknown';
}

/**
 * Determines whether a visitor event should be appended to disk.
 * Auth and table-join events are always recorded; repeated page/session pings
 * from the same (ip, userId, path, tableId) within `dedupeWindowMs` are skipped.
 */
export function shouldRecordVisitorEvent(
  dedupeMap: Map<string, number>,
  entry: Pick<VisitorLogEntry, 'ip' | 'event' | 'userId' | 'path' | 'tableId'>,
  now: number,
  dedupeWindowMs = DEFAULT_VISITOR_DEDUPE_WINDOW_MS
): boolean {
  if (!DEDUPABLE_EVENTS.has(entry.event)) {
    return true;
  }

  const key = [
    entry.event,
    entry.ip || 'unknown',
    entry.userId || 'guest',
    entry.path || '',
    entry.tableId || '',
  ].join('|');

  const lastRecordedAt = dedupeMap.get(key);
  if (lastRecordedAt !== undefined && now - lastRecordedAt < dedupeWindowMs) {
    return false;
  }

  dedupeMap.set(key, now);

  // Prevent unbounded growth of the in-memory dedupe map over long uptimes
  if (dedupeMap.size > 5000) {
    const cutoff = now - dedupeWindowMs;
    for (const [k, ts] of dedupeMap.entries()) {
      if (ts < cutoff) {
        dedupeMap.delete(k);
      }
    }
  }

  return true;
}

export type VisitorTimeRange = '24h' | '7d' | 'all';

export const VISITOR_RANGE_MS: Record<Exclude<VisitorTimeRange, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

export function resolveVisitorRangeSinceTimestamp(
  range?: string | null,
  now = Date.now()
): number | undefined {
  if (range === '24h' || range === '7d') {
    return now - VISITOR_RANGE_MS[range];
  }
  return undefined;
}

export function formatVisitorLogLine(entry: VisitorLogEntry): string {
  return JSON.stringify(entry);
}

export interface ParseVisitorHistoryOptions {
  limit?: number;
  search?: string;
  sinceTimestamp?: number;
}

function parseAndFilterVisitorLine(
  line: string,
  query: string,
  sinceTimestamp?: number
): { entry: VisitorLogEntry | null; parsedTimestamp?: number } {
  const trimmed = line.trim();
  if (!trimmed) return { entry: null };
  try {
    const parsed = JSON.parse(trimmed) as VisitorLogEntry;
    if (!parsed || typeof parsed.timestamp !== 'number' || typeof parsed.ip !== 'string') {
      return { entry: null };
    }
    if (sinceTimestamp !== undefined && parsed.timestamp < sinceTimestamp) {
      return { entry: null, parsedTimestamp: parsed.timestamp };
    }
    if (query) {
      const haystack = [
        parsed.ip,
        parsed.event,
        parsed.userId || '',
        parsed.username || '',
        parsed.displayName || '',
        parsed.path || '',
        parsed.tableId || '',
        parsed.tableNumber !== undefined ? String(parsed.tableNumber) : '',
        parsed.isoTime || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) {
        return { entry: null, parsedTimestamp: parsed.timestamp };
      }
    }
    return { entry: parsed, parsedTimestamp: parsed.timestamp };
  } catch {
    return { entry: null };
  }
}

/**
 * Parses newline-delimited JSONL visitor history entries, optionally filtering
 * by search text / start timestamp and returning newest entries first up to `limit`.
 */
export function parseVisitorHistoryLines(
  rawContent: string,
  options?: ParseVisitorHistoryOptions
): VisitorLogEntry[] {
  if (!rawContent || !rawContent.trim()) {
    return [];
  }

  const query = options?.search?.trim().toLowerCase() || '';
  const sinceTimestamp = options?.sinceTimestamp;
  const entries: VisitorLogEntry[] = [];

  for (const line of rawContent.split(/\r?\n/)) {
    const { entry } = parseAndFilterVisitorLine(line, query, sinceTimestamp);
    if (entry) {
      entries.push(entry);
    }
  }

  entries.sort((a, b) => b.timestamp - a.timestamp);

  const limit = options?.limit;
  if (typeof limit === 'number' && limit > 0) {
    return entries.slice(0, limit);
  }
  return entries;
}

/**
 * Scans an append-only JSONL byte source backwards from EOF in chunks so time-windowed
 * queries (`24h`, `7d`) and capped queries (`limit`) avoid reading old history into memory.
 */
export function scanVisitorBytesReverse(
  fileSize: number,
  readSlice: (start: number, length: number) => Uint8Array,
  options?: ParseVisitorHistoryOptions,
  chunkSize = 64 * 1024
): VisitorLogEntry[] {
  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    return [];
  }

  const query = options?.search?.trim().toLowerCase() || '';
  const sinceTimestamp = options?.sinceTimestamp;
  const limit = typeof options?.limit === 'number' && options.limit > 0 ? options.limit : undefined;
  const entries: VisitorLogEntry[] = [];
  const decoder = new TextDecoder('utf-8');

  let pos = fileSize;
  let trailingBytes: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  let consecutiveBeforeWindow = 0;
  let stopEarly = false;
  const windowToleranceMs = 60_000;

  while (pos > 0 && !stopEarly) {
    const start = Math.max(0, pos - chunkSize);
    const length = pos - start;
    const chunk = readSlice(start, length);
    pos = start;

    let combined: Uint8Array;
    if (trailingBytes.length > 0) {
      combined = new Uint8Array(chunk.length + trailingBytes.length);
      combined.set(chunk, 0);
      combined.set(trailingBytes, chunk.length);
    } else {
      combined = chunk;
    }

    // Collect newline positions (0x0a) so UTF-8 lines are never split mid-character
    let lineEnd = combined.length;
    for (let i = combined.length - 1; i >= 0; i--) {
      if (combined[i] === 0x0a) {
        const lineSlice = combined.subarray(i + 1, lineEnd);
        lineEnd = i;
        if (lineSlice.length > 0) {
          const line = decoder.decode(lineSlice);
          const { entry, parsedTimestamp } = parseAndFilterVisitorLine(line, query, sinceTimestamp);
          if (entry) {
            entries.push(entry);
            consecutiveBeforeWindow = 0;
            if (limit !== undefined && entries.length >= limit + 16) {
              stopEarly = true;
              break;
            }
          } else if (
            sinceTimestamp !== undefined &&
            parsedTimestamp !== undefined &&
            parsedTimestamp < sinceTimestamp - windowToleranceMs
          ) {
            consecutiveBeforeWindow++;
            if (consecutiveBeforeWindow >= 5) {
              stopEarly = true;
              break;
            }
          }
        }
      }
    }

    if (stopEarly) break;

    if (pos === 0) {
      if (lineEnd > 0) {
        const firstLine = decoder.decode(combined.subarray(0, lineEnd));
        const { entry } = parseAndFilterVisitorLine(firstLine, query, sinceTimestamp);
        if (entry) {
          entries.push(entry);
        }
      }
      trailingBytes = new Uint8Array(0);
    } else {
      trailingBytes = combined.slice(0, lineEnd);
    }
  }

  entries.sort((a, b) => b.timestamp - a.timestamp);
  if (limit !== undefined) {
    return entries.slice(0, limit);
  }
  return entries;
}
