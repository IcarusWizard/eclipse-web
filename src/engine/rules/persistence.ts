import { GameState, ChatMessage } from '../types/state';
import { TableMember, UserSession } from '../types/user';
import { isReplayAvailable, compactReplaySteps } from './replay';
import { createChildrenAncientBlueprint } from './shipValidation';
import { compareGameStateProgress, getEffectiveDecisionSeat, isIncomingStateStale, mergeCombatPlans, mergeCombatPlanDefaults } from './turnCheckpoints';
import type { AdminTurnCheckpointInfo } from './turnCheckpoints';
export type { AdminTurnCheckpointInfo };
import type { AppVersionInfo } from './appVersion';
export type { AppVersionInfo };

/**
 * Merges two chat message arrays by message id (falling back to sender/timestamp/text),
 * preserving chronological order so concurrent saves never overwrite messages from other seats.
 */
export function mergeChatMessages(a?: ChatMessage[], b?: ChatMessage[]): ChatMessage[] {
  const map = new Map<string, ChatMessage>();
  for (const list of [a, b]) {
    if (!Array.isArray(list)) continue;
    for (const msg of list) {
      if (!msg || !msg.text) continue;
      const key = msg.id || `${msg.senderPlayerId || 'sys'}:${msg.timestamp}:${msg.text}`;
      if (!map.has(key)) {
        map.set(key, msg);
      }
    }
  }
  return Array.from(map.values()).sort((x, y) => (x.timestamp || 0) - (y.timestamp || 0));
}

export interface SavedTableSummary {
  id: string;
  tableNumber: number;
  savedAt: number;
  round: number;
  maxRounds: number;
  phase: string;
  playerCount: number;
  playerNames: string[];
  activePlayerName: string;
  activePlayerIndex?: number;
  isGameStarted?: boolean;
  isLocalGame?: boolean;
  stateJson?: string;
  members?: TableMember[];
  hasReplay?: boolean;
  replayStepsCount?: number;
  expansions?: string[];
}

const ACTIVE_GAME_KEY = 'eclipse_active_game';
const SAVED_TABLES_KEY = 'eclipse_saved_tables';

class MemoryStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, val: string): void {
    this.store.set(key, val);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  clear(): void {
    this.store.clear();
  }
}

const fallbackStorage = new MemoryStorage();

export function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && (globalThis as any).localStorage) {
      return (globalThis as any).localStorage;
    }
  } catch {}
  return fallbackStorage;
}

/**
 * Returns true if a table ID follows a browser-local naming scheme (`local-*` or `local_*`).
 */
export function isLocalTableId(id?: string | null): boolean {
  if (!id || typeof id !== 'string') return false;
  const lower = id.trim().toLowerCase();
  return lower.startsWith('local-') || lower.startsWith('local_');
}

/**
 * Returns true when an identifier explicitly addresses a local table (`local-L101`, `local-101`, `L101`).
 */
export function isExplicitLocalTableToken(rawIdentifier?: string | null): boolean {
  if (!rawIdentifier || typeof rawIdentifier !== 'string') return false;
  const trimmed = rawIdentifier.trim();
  if (!trimmed) return false;
  if (isLocalTableId(trimmed)) return true;
  return /^l\d+$/i.test(trimmed);
}

/**
 * Allocates the next non-colliding table ID within its namespace:
 * - Local games: `local-L101`, `local-L102`, ... (only checks existing local games)
 * - Online server games: `galaxy-101`, `galaxy-102`, ... (only checks existing online games)
 */
export function allocateNextTableId(
  savedTables: Array<Pick<SavedTableSummary, 'id' | 'tableNumber' | 'isLocalGame'>>,
  isLocal: boolean
): { tableId: string; tableNumber: number } {
  const existingNums = new Set(
    savedTables
      .filter((t) => {
        const entryIsLocal = Boolean(t.isLocalGame || isLocalTableId(t.id));
        return entryIsLocal === isLocal;
      })
      .map((t) => t.tableNumber || parseInt(String(t.id || '').replace(/\D/g, ''), 10))
      .filter((n) => !isNaN(n) && n > 0)
  );
  let nextNum = 101;
  while (existingNums.has(nextNum)) {
    nextNum++;
  }
  return {
    tableId: isLocal ? `local-L${nextNum}` : `galaxy-${nextNum}`,
    tableNumber: nextNum,
  };
}

/**
 * Computes a deterministic 3-digit table number from game ID.
 */
export function getTableNumber(stateOrId: GameState | string): number {
  if (typeof stateOrId === 'string') {
    const num = parseInt(stateOrId.replace(/\D/g, ''), 10);
    if (!isNaN(num) && num > 0) return num;
    let hash = 0;
    for (let i = 0; i < stateOrId.length; i++) {
      hash = (hash << 5) - hash + stateOrId.charCodeAt(i);
      hash |= 0;
    }
    return 100 + (Math.abs(hash) % 900);
  }
  if ((stateOrId as any)?.tableNumber) {
    return (stateOrId as any).tableNumber;
  }
  const idStr = stateOrId?.id || '';
  let hash = 0;
  for (let i = 0; i < idStr.length; i++) {
    hash = (hash << 5) - hash + idStr.charCodeAt(i);
    hash |= 0;
  }
  return 100 + (Math.abs(hash) % 900);
}

/**
 * Formats the user-facing table label code:
 * - New local tables (`local-L101`) display as `L101`
 * - Existing legacy local tables (`local-801`) preserve `801`
 * - Online tables (`galaxy-192`) display as `192`
 */
export function getTableDisplayCode(
  stateOrSummary:
    | GameState
    | SavedTableSummary
    | { id?: string; tableNumber?: number; isLocalGame?: boolean }
    | string
): string {
  if (typeof stateOrSummary === 'string') {
    const trimmed = stateOrSummary.trim();
    const localMatch = /^local[-_]l(\d+)$/i.exec(trimmed) || /^l(\d+)$/i.exec(trimmed);
    if (localMatch) {
      return `L${localMatch[1]}`;
    }
    return String(getTableNumber(trimmed));
  }
  const idStr = String(stateOrSummary?.id || '').trim();
  const localMatch = /^local[-_]l(\d+)$/i.exec(idStr);
  if (localMatch) {
    return `L${localMatch[1]}`;
  }
  const num = stateOrSummary?.tableNumber || (idStr ? getTableNumber(idStr) : undefined);
  return num ? String(num) : idStr || '101';
}

/**
 * Returns the canonical `?table=` URL query value for sharing/rejoining a table.
 * Local games always produce a distinct local token (`local-L101` or legacy `local-192`)
 * so their join URLs never collide with numeric online table URLs (`?table=192`).
 */
export function getTableUrlToken(
  stateOrSummary: { id?: string; tableNumber?: number; isLocalGame?: boolean }
): string {
  const idStr = String(stateOrSummary?.id || '').trim();
  const isLocal = Boolean(stateOrSummary?.isLocalGame || isLocalTableId(idStr));
  if (isLocal) {
    if (isLocalTableId(idStr)) {
      return idStr;
    }
    const num = stateOrSummary?.tableNumber || getTableNumber(idStr);
    return `L${num}`;
  }
  return String(stateOrSummary?.tableNumber || getTableNumber(idStr));
}

/**
 * Strips heavy historical replay snapshots for localStorage to prevent QuotaExceededError (5MB browser limit),
 * while keeping hasReplay and replayStepsCount metadata intact.
 */
export function stripReplayForStorage(state: GameState): GameState {
  if (!state) return state;
  const hasReplay = isReplayAvailable(state);
  const replayStepsCount = state.replaySteps?.length || (state as any).replayStepsCount || 0;
  return {
    ...state,
    hasReplay,
    replayStepsCount,
    replaySteps: [],
  };
}

/**
 * Strips replay snapshots from existing saved table stateJsons to reclaim browser localStorage space.
 */
export function sanitizeTablesMapForStorage(tables: Record<string, SavedTableSummary>): Record<string, SavedTableSummary> {
  if (!tables) return {};
  for (const key of Object.keys(tables)) {
    const table = tables[key];
    if (table) {
      if (Array.isArray(table.members)) {
        table.members = table.members.filter((m) => m && m.seat !== 'spectator');
      }
      if (table.stateJson) {
        try {
          const parsed = JSON.parse(table.stateJson);
          if (parsed) {
            if (Array.isArray(parsed.members)) {
              parsed.members = parsed.members.filter((m: any) => m && m.seat !== 'spectator');
            }
            if (Array.isArray(parsed.replaySteps) && parsed.replaySteps.length > 0) {
              table.hasReplay = table.hasReplay ?? isReplayAvailable(parsed);
              table.replayStepsCount = table.replayStepsCount ?? parsed.replaySteps.length;
              table.stateJson = JSON.stringify(stripReplayForStorage(parsed));
            }
          }
        } catch {}
      }
    }
  }
  return tables;
}

/**
 * Safe wrapper for storage.setItem that gracefully catches QuotaExceededError and recovers
 * by pruning stateJson from older tables, ensuring localStorage operations never crash.
 */
export function safeSetStorageItem(storage: any, key: string, value: string): boolean {
  try {
    storage.setItem(key, value);
    return true;
  } catch (err: any) {
    console.warn(`Storage setItem failed for key "${key}":`, err?.message || err);
    try {
      if (key === SAVED_TABLES_KEY) {
        const tables: Record<string, SavedTableSummary> = JSON.parse(value);
        const entries = Object.entries(tables).sort(
          ([, a], [, b]) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0)
        );
        for (let i = 1; i < entries.length; i++) {
          delete entries[i][1].stateJson;
        }
        storage.setItem(SAVED_TABLES_KEY, JSON.stringify(Object.fromEntries(entries)));
        return true;
      }
      const raw = storage.getItem(SAVED_TABLES_KEY);
      if (raw) {
        const tables: Record<string, SavedTableSummary> = JSON.parse(raw);
        const entries = Object.entries(tables).sort(
          ([, a], [, b]) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0)
        );
        for (let i = 1; i < entries.length; i++) {
          delete entries[i][1].stateJson;
        }
        storage.setItem(SAVED_TABLES_KEY, JSON.stringify(Object.fromEntries(entries)));
        storage.setItem(key, value);
        return true;
      }
    } catch (retryErr) {
      console.error('Storage quota recovery failed:', retryErr);
    }
    return false;
  }
}

const INITIAL_GLOBAL_FETCH = typeof globalThis !== 'undefined' ? globalThis.fetch : undefined;

/**
 * Only perform server HTTP requests when running in a browser window, when a test
 * explicitly overrides globalThis.fetch, or when SERVER_BASE_URL is explicitly configured.
 * Prevents CLI unit tests from writing phantom tables into localhost:3000 server_data.
 */
function canPerformServerFetch(): boolean {
  if (typeof fetch === 'undefined') return false;
  if (typeof window !== 'undefined' && window.location?.origin) return true;
  if (typeof globalThis !== 'undefined' && globalThis.fetch !== INITIAL_GLOBAL_FETCH) return true;
  const proc = (globalThis as any).process;
  if (proc?.env?.SERVER_BASE_URL) return true;
  return false;
}

/**
 * Returns true if an online (non-local) table was created by or has a non-spectator seat held by a guest.
 */
export function isGuestCreatedOnlineTable(table: Partial<SavedTableSummary> & Record<string, any> | null | undefined): boolean {
  if (!table || table.isLocalGame) return false;
  if (table.creatorRole === 'guest') return true;
  if (typeof table.creatorUserId === 'string' && table.creatorUserId.startsWith('guest_')) return true;
  const members = Array.isArray(table.members) ? table.members : [];
  return members.some(
    (m: any) =>
      m &&
      m.seat !== 'spectator' &&
      (m.role === 'guest' || (typeof m.userId === 'string' && m.userId.startsWith('guest_')))
  );
}

export function resolveApiUrl(path: string): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return path;
  }
  const proc = (globalThis as any).process;
  if (proc) {
    const base = proc.env?.SERVER_BASE_URL || 'http://127.0.0.1:3000';
    return `${base}${path.startsWith('/') ? path : '/' + path}`;
  }
  return path;
}

function syncReplayStepsMetadata(state: GameState, minCount: number = 0): void {
  const existingCount = Math.max(Number((state as any).replayStepsCount) || 0, minCount);
  if (Array.isArray(state.replaySteps) && state.replaySteps.length > 0) {
    if (state.replaySteps[0]?.snapshot) {
      state.replaySteps = compactReplaySteps(state.replaySteps);
    }
    (state as any).hasReplay = isReplayAvailable(state);
    (state as any).replayStepsCount = Math.max(existingCount, state.replaySteps.length);
  } else if (existingCount > 0) {
    (state as any).replayStepsCount = existingCount;
  }
}

/**
 * Persists table state to the server storage API with keepalive: true so browser refreshes do not cancel it.
 */
export async function persistTableToServer(state: GameState): Promise<boolean> {
  if (!state || !state.id || state.isLocalGame) return true;
  if (isGuestCreatedOnlineTable(state as any)) return false;
  if (!canPerformServerFetch()) return false;
  try {
    syncReplayStepsMetadata(state);
    const body = JSON.stringify(state);
    const useKeepalive = body.length <= 64000;
    const res = await fetch(resolveApiUrl(`/api/tables/${state.id}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      ...(useKeepalive ? { keepalive: true } : {}),
    });
    if (res.status === 409) {
      try {
        const errPayload = await res.json();
        if (errPayload?.stale && errPayload?.table) {
          saveGameState(errPayload.table, true);
          broadcastGameState(errPayload.table);
        }
      } catch {}
      return false;
    }
    return res.ok;
  } catch (err) {
    return false;
  }
}

const SYNC_CHANNEL_NAME = 'eclipse_game_sync_v1';
let syncChannel: BroadcastChannel | null = null;

export function getSyncChannel(): BroadcastChannel | null {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      if (!syncChannel) {
        syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      }
      return syncChannel;
    }
  } catch {}
  return null;
}

export function broadcastGameState(state: GameState, stateJson?: string): void {
  try {
    const channel = getSyncChannel();
    if (channel) {
      const tableNumber = getTableNumber(state);
      channel.postMessage({
        type: 'ECLIPSE_GAME_SYNC',
        tableId: state.id,
        tableNumber,
        timestamp: Date.now(),
        stateJson: stateJson ?? JSON.stringify(state),
      });
    }
  } catch (err) {
    console.error('Failed to broadcast game state:', err);
  }
}

/**
 * Persists current GameState to localStorage and broadcasts update to other tabs.
 */
export function saveGameState(state: GameState, skipBroadcast: boolean = false): void {
  // When an action is unconfirmed, keep it strictly isolated to the acting player's local React state.
  // Other players / tabs only see the action after the player has confirmed it.
  // Never persist unconfirmed actions to shared localStorage (which triggers storage events to other tabs)
  // or broadcast / upload them.
  if (
    state.pendingActionConfirmation &&
    !state.pendingDiplomacyProposal &&
    state.pendingActionConfirmation.canRevert !== false
  ) {
    return;
  }

  const tableNumber = getTableNumber(state);
  (state as any).tableNumber = tableNumber;

  const now = Date.now();
  // Preserve authoritative server timestamp when caching a remotely synced state locally
  // so an idle tab never treats older synced game progress as newer than the server.
  if (!skipBroadcast || !state.savedAt) {
    state.savedAt = now;
  }

  // 1. Safe localStorage persistence (prunes replay snapshots to prevent 5MB QuotaExceededError)
  try {
    const storage = getStorage();

    // Update saved tables collection
    const existingRaw = storage.getItem(SAVED_TABLES_KEY);
    let tables: Record<string, SavedTableSummary> = existingRaw ? JSON.parse(existingRaw) : {};
    tables = sanitizeTablesMapForStorage(tables);

    const existingTable = tables[state.id];
    let members: TableMember[] = [];
    if (Array.isArray(state.members)) {
      members = [...state.members];
    } else if (existingTable?.members && Array.isArray(existingTable.members)) {
      members = [...existingTable.members];
    }
    // Spectator is a temporary seat; who has been the spectator should not be stored.
    members = members.filter((m) => m && m.seat !== 'spectator');
    state.members = members;

    // Retain existing historical replaySteps if current state object had stripped replaySteps
    if (existingTable?.stateJson) {
      try {
        const parsed = JSON.parse(existingTable.stateJson);
        if (parsed.replaySteps && Array.isArray(parsed.replaySteps) && parsed.replaySteps.length > 0) {
          if (!state.replaySteps || state.replaySteps.length === 0) {
            state.replaySteps = parsed.replaySteps;
          } else {
            const parsedSetup =
              parsed.replaySteps[0]?.actionType === 'GAME_SETUP' ||
              parsed.replaySteps[0]?.actionType === 'DRAFT_INITIALIZED';
            const stateSetup =
              state.replaySteps[0]?.actionType === 'GAME_SETUP' ||
              state.replaySteps[0]?.actionType === 'DRAFT_INITIALIZED';
            if (parsedSetup && !stateSetup) {
              const merged = [...parsed.replaySteps];
              for (const step of state.replaySteps) {
                const already = merged.some(
                  (s: any) =>
                    (s.timestamp === step.timestamp && s.actionType === step.actionType) ||
                    (s.stepIndex === step.stepIndex && s.actionType === step.actionType && s.round === step.round)
                );
                if (!already && step.actionType !== 'GAME_SETUP' && step.actionType !== 'DRAFT_INITIALIZED') {
                  merged.push({ ...step, stepIndex: merged.length });
                }
              }
              state.replaySteps = compactReplaySteps(merged);
            }
          }
        }
      } catch {}
    }

    syncReplayStepsMetadata(state, Number(existingTable?.replayStepsCount) || 0);

    const fullServerPayloadJson = JSON.stringify(state);

    const storageState = stripReplayForStorage(state);
    const storageStateJson = JSON.stringify(storageState);

    safeSetStorageItem(storage, ACTIVE_GAME_KEY, storageStateJson);
    const resolvedDecisionSeat = getEffectiveDecisionSeat(state);
    let effectiveActiveIndex =
      resolvedDecisionSeat >= 0
        ? resolvedDecisionSeat
        : typeof state.activePlayerIndex === 'number'
        ? state.activePlayerIndex
        : 0;
    if (state.pendingDiplomacyProposal?.targetId) {
      const dIdx = state.players.findIndex((p) => p.id === state.pendingDiplomacyProposal!.targetId);
      if (dIdx >= 0) effectiveActiveIndex = dIdx;
    } else if (state.phase === 'COMBAT_PHASE' && !(state as any).activeCombat && (state as any).combat?.activePlayerId) {
      const cIdx = state.players.findIndex((p) => p.id === (state as any).combat.activePlayerId);
      if (cIdx >= 0) effectiveActiveIndex = cIdx;
    }
    const activePlayer = state.players[effectiveActiveIndex] || state.players[state.activePlayerIndex];

    const hasReplay = isReplayAvailable(state);
    const replayStepsCount = state.replaySteps?.length || (state as any).replayStepsCount || 0;

    const isGameStarted =
      typeof (state as any).isGameStarted === 'boolean'
        ? (state as any).isGameStarted
        : (state.round > 1 || ((state as any).replaySteps && (state as any).replaySteps.length > 1) || replayStepsCount > 1);

    tables[state.id] = {
      id: state.id,
      tableNumber,
      savedAt: now,
      round: state.round,
      maxRounds: state.maxRounds,
      phase: state.phase,
      playerCount: state.players.length,
      playerNames: state.players.map((p) => `${p.name} (${p.faction.name})`),
      activePlayerName: activePlayer ? activePlayer.name : 'Unknown',
      activePlayerIndex: effectiveActiveIndex,
      isGameStarted,
      isLocalGame: Boolean(state.isLocalGame),
      stateJson: storageStateJson,
      members,
      hasReplay,
      replayStepsCount,
      expansions: state.expansions || [],
    };

    safeSetStorageItem(storage, SAVED_TABLES_KEY, JSON.stringify(tables));
  } catch (err) {
    console.error('Failed to update localStorage in saveGameState:', err);
  }

  // 2. Broadcast to other tabs (independent of localStorage)
  if (!skipBroadcast) {
    try {
      broadcastGameState(state);
    } catch (err) {
      console.warn('Failed to broadcast game state:', err);
    }
  }

  // 3. Persist to server API with keepalive: true if within 64KB limit (independent of localStorage)
  if (!skipBroadcast && canPerformServerFetch() && !state.isLocalGame && !isGuestCreatedOnlineTable(state as any)) {
    try {
      const serverPayload = JSON.stringify(state);
      const useKeepalive = serverPayload.length <= 64000;
      fetch(resolveApiUrl(`/api/tables/${state.id}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: serverPayload,
        ...(useKeepalive ? { keepalive: true } : {}),
      })
        .then(async (res) => {
          if (res.status === 409) {
            try {
              const errPayload = await res.json();
              if (errPayload?.stale && errPayload?.table) {
                saveGameState(errPayload.table, true);
                broadcastGameState(errPayload.table);
              }
            } catch {}
          }
        })
        .catch((err) => {
          console.warn('Failed to persist table to server:', err);
        });
    } catch (err) {
      console.warn('Failed to initiate server save:', err);
    }
  }
}

/**
 * Persists chat messages without overwriting the confirmed game state on storage/server
 * (used when the active player sends a chat message while an unconfirmed turn action is pending).
 */
export function persistChatOnlyUpdate(
  tableId: string,
  chatMessages: ChatMessage[],
  isLocalGame: boolean = false
): void {
  if (!tableId || !Array.isArray(chatMessages)) return;
  try {
    const storage = getStorage();
    const activeRaw = storage.getItem(ACTIVE_GAME_KEY);
    if (activeRaw) {
      const parsed = JSON.parse(activeRaw);
      if (parsed?.id === tableId) {
        parsed.chatMessages = mergeChatMessages(parsed.chatMessages, chatMessages);
        safeSetStorageItem(storage, ACTIVE_GAME_KEY, JSON.stringify(parsed));
      }
    }
    const tablesRaw = storage.getItem(SAVED_TABLES_KEY);
    if (tablesRaw) {
      const tables = JSON.parse(tablesRaw);
      if (tables?.[tableId]?.stateJson) {
        const tableState = JSON.parse(tables[tableId].stateJson);
        tableState.chatMessages = mergeChatMessages(tableState.chatMessages, chatMessages);
        tables[tableId].stateJson = JSON.stringify(tableState);
        safeSetStorageItem(storage, SAVED_TABLES_KEY, JSON.stringify(tables));
      }
    }
  } catch (err) {
    console.warn('Failed to update chat messages in localStorage:', err);
  }

  if (canPerformServerFetch() && !isLocalGame) {
    fetch(resolveApiUrl(`/api/tables/${encodeURIComponent(tableId)}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: tableId, chatOnly: true, chatMessages }),
    }).catch((err) => {
      console.warn('Failed to persist chat-only update to server:', err);
    });
  }
}

/**
 * Loads the active game state from localStorage or URL parameter ?table=XXX.
 */
export function loadActiveGameState(): GameState | null {
  try {
    // 1. Check URL query params for ?table=XXX
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const tableParam = params.get('table');
      if (tableParam) {
        const fromTable = loadTable(tableParam);
        if (fromTable) return fromTable;
        // Do not fall back to unrelated ACTIVE_GAME_KEY if URL explicitly requested a specific table
        return null;
      }
    }

    // 2. Check active game key
    const storage = getStorage();
    const raw = storage.getItem(ACTIVE_GAME_KEY);
    if (!raw) return null;

    const parsed: GameState = JSON.parse(raw);
    if (parsed && parsed.players && parsed.sectors && parsed.id) {
      if (!(parsed as any).tableNumber) {
        (parsed as any).tableNumber = getTableNumber(parsed);
      }
      if (!parsed.members || parsed.members.length === 0) {
        try {
          const savedRaw = storage.getItem(SAVED_TABLES_KEY);
          if (savedRaw) {
            const tables = JSON.parse(savedRaw);
            if (tables[parsed.id]?.members && tables[parsed.id].members.length > 0) {
              parsed.members = tables[parsed.id].members;
            }
          }
        } catch {}
      }
      return parsed;
    }
    return null;
  } catch (err) {
    console.error('Failed to load active game state from localStorage:', err);
    return null;
  }
}

/**
 * Sanitizes game state upon load to resolve any corrupted/deadlocked edge cases (Bug 114).
 * If a game was saved with pendingExploreActivations but the active player has already passed,
 * clear pendingExploreActivations and advance activePlayerIndex if not all players have passed.
 */
export function sanitizeLoadedGameState(state: GameState): GameState {
  if (!state || !state.players) return state;
  if (state.id?.startsWith('local-') || state.id?.startsWith('local_')) {
    state.isLocalGame = true;
  }
  if (state.isLocalGame) {
    if (Array.isArray(state.members)) {
      state.members = state.members.map((m) => ({
        ...m,
        seat: 'all',
      }));
    }
  } else {
    // Spectator is a temporary seat; who has been the spectator should not be stored.
    if (Array.isArray(state.members)) {
      state.members = state.members.filter((m) => m && m.seat !== 'spectator');
    }
  }
  if (state.phase === 'ACTION_PHASE' && state.pendingExploreActivations && state.pendingExploreActivations > 0) {
    const activeP = state.players[state.activePlayerIndex];
    if (activeP?.hasPassed || state.passedPlayerIds?.includes(activeP?.id)) {
      state.pendingExploreActivations = 0;
      const activePlayers = state.players.filter((p) => !p.isEliminated);
      const allPassed = (state.consecutivePasses || 0) >= activePlayers.length;
      if (!allPassed) {
        let nextIdx = (state.activePlayerIndex + 1) % state.players.length;
        let loops = 0;
        while (state.players[nextIdx]!.isEliminated && loops < state.players.length) {
          nextIdx = (nextIdx + 1) % state.players.length;
          loops++;
        }
        state.activePlayerIndex = nextIdx;
      }
    }
  }
  for (const p of state.players) {
    if (p?.faction?.id === 'kurita_prefecture') {
      (p.faction as any).researchActivations = 1;
      if (p.color?.toLowerCase() === '#e11d48') {
        (p as any).color = '#34d399';
      }
      if (p.faction.defaultColor?.toLowerCase() === '#e11d48') {
        (p.faction as any).defaultColor = '#34d399';
      }
    }
    if (p?.faction?.id === 'planta' && p.blueprints) {
      if (p.blueprints.interceptor) (p.blueprints.interceptor as any).baseInitiative = 0;
      if (p.blueprints.cruiser) (p.blueprints.cruiser as any).baseInitiative = 0;
      if (p.blueprints.dreadnought) (p.blueprints.dreadnought as any).baseInitiative = 0;
      if (p.blueprints.starbase) (p.blueprints.starbase as any).baseInitiative = 2;
    }
    if (
      p?.faction?.id === 'children_of_light' &&
      p.blueprints?.ancient &&
      state.round === 1 &&
      (p.actionsTakenThisRound || 0) === 0 &&
      Array.isArray(p.blueprints.ancient.slots) &&
      p.blueprints.ancient.slots.every((sl: any) => !sl)
    ) {
      const ancBp = createChildrenAncientBlueprint(state.neutralShipBlueprints?.ancient || 'default');
      p.blueprints.ancient = {
        ...ancBp,
        activeExpansions: state.expansions || [],
      };
    }
  }

  // Detect any newly wiped players (0 controlled sectors, 0 board ships, 0 Black Hole delayed ships, no pending resolution)
  // in legacy saves before board-wipeout elimination was added.
  if (
    Array.isArray(state.sectors) &&
    state.sectors.length > 0 &&
    state.phase !== 'DRAFT_PHASE' &&
    state.phase !== 'GAME_OVER' &&
    !state.activeCombat
  ) {
    for (const p of state.players) {
      if (!p || p.isEliminated) continue;
      const hasControlledSector = state.sectors.some((s) => s.discOwner === p.id);
      const hasShipsOnBoard = state.sectors.some(
        (s) => Array.isArray(s.ships) && s.ships.some((sh) => sh.ownerId === p.id)
      );
      const hasDelayedBlackHole = Boolean(
        state.galacticEvents?.blackHoleDelayedShips?.some((b) => b.ownerId === p.id)
      );
      const hasPendingResolution =
        state.pendingDiscovery?.playerId === p.id ||
        state.pendingCombatConquest?.winnerPlayerId === p.id ||
        state.pendingExploreControl?.playerId === p.id ||
        state.pendingActionConfirmation?.playerId === p.id ||
        state.pendingReputationDraw?.playerId === p.id ||
        Boolean(state.pendingPopulationReturnChoices?.some((c) => c.playerId === p.id));

      if (!hasControlledSector && !hasShipsOnBoard && !hasDelayedBlackHole && !hasPendingResolution) {
        p.isEliminated = true;
        if (!Array.isArray(state.log)) state.log = [];
        state.log.unshift({
          id: `log_${Date.now()}_eliminated_load_${p.id}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          playerId: p.id,
          message: `🚨 CIVILIZATION COLLAPSE: ${p.name} has no controlled sectors or ships remaining and is ELIMINATED from the galaxy!`,
          type: 'combat',
        });
      }
    }
  }

  // Self-heal eliminated players across legacy & ongoing saves so they never have to pass,
  // cannot refresh discs/colony ships, and can never claim the +2 first-passer credit bonus.
  const eliminatedIds = new Set(state.players.filter((p) => p?.isEliminated).map((p) => p.id));
  if (eliminatedIds.size > 0) {
    for (const p of state.players) {
      if (!p?.isEliminated) continue;
      p.hasPassed = true;
      p.autoPassReactions = false;
      p.forceAutoPassReactions = false;
      p.passInAdvance = false;
      p.isFirstPasser = false;
      if (p.resources) {
        p.resources.money = 0;
      }
      if (p.influenceTrack) {
        p.influenceTrack.discsOnTrack = 0;
      }
      if (p.colonyShips) {
        p.colonyShips.ready = 0;
      }
      p.actionsTakenThisRound = 0;
      p.ambassadorTiles = [];
      p.ambassadorCubes = {};
      if (state.upkeepReadyPlayers) {
        state.upkeepReadyPlayers[p.id] = true;
      }
    }

    // Idempotently dissolve Ambassador tiles held by surviving allies for eliminated factions
    // and return the ally's cube to its original/open population track without issuing a Traitor Tile.
    for (const ally of state.players) {
      if (!ally || ally.isEliminated) continue;
      const staleIds = Array.isArray(ally.ambassadorTiles)
        ? ally.ambassadorTiles.filter((id) => eliminatedIds.has(id))
        : [];
      if (staleIds.length > 0) {
        ally.ambassadorTiles = ally.ambassadorTiles.filter((id) => !eliminatedIds.has(id));
        for (const elimId of staleIds) {
          const preferred = ally.ambassadorCubes?.[elimId];
          if (ally.ambassadorCubes && elimId in ally.ambassadorCubes) {
            delete ally.ambassadorCubes[elimId];
          }
          if (ally.population) {
            const trackOrder: Array<'money' | 'science' | 'material'> = preferred
              ? [preferred, 'money', 'science', 'material']
              : ['money', 'science', 'material'];
            const openTrack = trackOrder.find((tr) => (ally.population[tr]?.cubesOnBoard ?? 11) < 11);
            if (openTrack) {
              ally.population[openTrack].cubesOnBoard = Math.min(
                11,
                ally.population[openTrack].cubesOnBoard + 1
              );
            }
          }
        }
      }
      if (ally.ambassadorCubes) {
        for (const elimId of eliminatedIds) {
          if (elimId in ally.ambassadorCubes) {
            delete ally.ambassadorCubes[elimId];
          }
        }
      }
    }

    if (
      state.pendingDiplomacyProposal &&
      (eliminatedIds.has(state.pendingDiplomacyProposal.initiatorId) ||
        eliminatedIds.has(state.pendingDiplomacyProposal.targetId))
    ) {
      state.pendingDiplomacyProposal = null;
    }
    if (Array.isArray(state.pendingAmbassadorCubeReturns)) {
      const remAmb = state.pendingAmbassadorCubeReturns.filter(
        (c) => !eliminatedIds.has(c.playerId) && !eliminatedIds.has(c.formerAllyId)
      );
      state.pendingAmbassadorCubeReturns = remAmb.length > 0 ? remAmb : null;
    }

    if (Array.isArray(state.passedPlayerIds)) {
      state.passedPlayerIds = state.passedPlayerIds.filter((id) => !eliminatedIds.has(id));
    }
    if (Array.isArray(state.turnOrder)) {
      state.turnOrder = state.turnOrder.filter((id) => !eliminatedIds.has(id));
    }
    if (state.firstPlayerPassedThisRound && eliminatedIds.has(state.firstPlayerPassedThisRound)) {
      const livingFirst = state.players.find((p) => !p.isEliminated && p.isFirstPasser);
      state.firstPlayerPassedThisRound = livingFirst?.id;
    }

    const firstLivingIdx = state.players.findIndex((p) => !p.isEliminated);
    if (firstLivingIdx !== -1) {
      if (typeof state.firstPlayerIndex !== 'number' || state.players[state.firstPlayerIndex]?.isEliminated) {
        const orderFirstIdx =
          Array.isArray(state.turnOrder) && state.turnOrder.length > 0
            ? state.players.findIndex((p) => p.id === state.turnOrder![0] && !p.isEliminated)
            : -1;
        state.firstPlayerIndex = orderFirstIdx !== -1 ? orderFirstIdx : firstLivingIdx;
      }

      if (state.phase === 'ACTION_PHASE' && state.players[state.activePlayerIndex]?.isEliminated) {
        let nextLivingIdx = -1;
        // Prefer advancing to the next living player who has not passed yet, following turnOrder if present
        const candidateIds: string[] = [];
        if (Array.isArray(state.turnOrder) && state.turnOrder.length > 0) {
          for (const id of state.turnOrder) {
            if (!eliminatedIds.has(id) && !candidateIds.includes(id)) candidateIds.push(id);
          }
        }
        const totalPlayers = state.players.length;
        const startOffset = Math.max(0, state.activePlayerIndex);
        for (let step = 1; step <= totalPlayers; step++) {
          const idx = (startOffset + step) % totalPlayers;
          const pl = state.players[idx];
          if (pl && !pl.isEliminated && !candidateIds.includes(pl.id)) {
            candidateIds.push(pl.id);
          }
        }
        const unpassedId = candidateIds.find((id) => {
          const pl = state.players.find((x) => x.id === id);
          return pl && !pl.hasPassed && !(state.passedPlayerIds || []).includes(id);
        });
        const targetId = unpassedId || candidateIds[0];
        if (targetId) {
          nextLivingIdx = state.players.findIndex((p) => p.id === targetId && !p.isEliminated);
        }
        state.activePlayerIndex = nextLivingIdx !== -1 ? nextLivingIdx : firstLivingIdx;
      }
    }
  }

  return state;
}

/**
 * Retrieves a saved table by its ID, `L`-prefixed local code (`L101` / `local-L101`), or numeric table number.
 */
export function loadTable(tableIdentifier: string | number): GameState | null {
  try {
    const storage = getStorage();
    const raw = storage.getItem(SAVED_TABLES_KEY);
    const tables: Record<string, SavedTableSummary> = raw ? JSON.parse(raw) : {};
    const idStr = String(tableIdentifier).trim();
    const explicitLocal = isExplicitLocalTableToken(idStr);
    const explicitOnline = /^galaxy[-_]/i.test(idStr);
    const bareDigitsMatch = /^(?:galaxy[-_]|local[-_](?:l)?|l)?(\d+)$/i.exec(idStr);
    const num = bareDigitsMatch ? parseInt(bareDigitsMatch[1]!, 10) : parseInt(idStr, 10);

    const isSummaryLocal = (t?: { id?: string; isLocalGame?: boolean } | null): boolean =>
      Boolean(t && (t.isLocalGame || isLocalTableId(t.id)));

    const buildGameStateFromSummary = (summary?: SavedTableSummary | null): GameState | null => {
      if (!summary?.stateJson) return null;
      const parsed: GameState = JSON.parse(summary.stateJson);
      (parsed as any).tableNumber = summary.tableNumber;
      if (isSummaryLocal(summary)) {
        parsed.isLocalGame = true;
      }
      if (summary.members) {
        parsed.members = summary.members;
      }
      return sanitizeLoadedGameState(parsed);
    };

    const matchesLocalTarget = (candidate: { id?: string; tableNumber?: number; isLocalGame?: boolean }): boolean => {
      if (!isSummaryLocal(candidate)) return false;
      const cid = String(candidate.id || '');
      if (cid.toLowerCase() === idStr.toLowerCase()) return true;
      if (!isNaN(num)) {
        if (cid.toLowerCase() === `local-l${num}` || cid.toLowerCase() === `local_${num}` || cid.toLowerCase() === `local-${num}`) {
          return true;
        }
        return candidate.tableNumber === num;
      }
      return false;
    };

    // 1. Check SAVED_TABLES_KEY first respecting local vs online namespace separation
    let resultFromSummary: GameState | null = null;
    let matchedSummary: SavedTableSummary | undefined;

    if (explicitLocal) {
      const directLocalKey = Object.keys(tables).find((k) => k.toLowerCase() === idStr.toLowerCase());
      const prefixedLKey = !isNaN(num)
        ? Object.keys(tables).find((k) => k.toLowerCase() === `local-l${num}`)
        : undefined;
      const legacyLocalKey = !isNaN(num)
        ? Object.keys(tables).find((k) => k.toLowerCase() === `local-${num}`)
        : undefined;

      const directSummary =
        (directLocalKey && isSummaryLocal(tables[directLocalKey]) ? tables[directLocalKey] : undefined) ||
        (prefixedLKey ? tables[prefixedLKey] : undefined) ||
        (legacyLocalKey ? tables[legacyLocalKey] : undefined);

      if (directSummary?.stateJson) {
        matchedSummary = directSummary;
        resultFromSummary = buildGameStateFromSummary(directSummary);
      } else {
        const localCandidates = Object.values(tables).filter((t) => matchesLocalTarget(t));
        localCandidates.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
        if (localCandidates[0]?.stateJson) {
          matchedSummary = localCandidates[0];
          resultFromSummary = buildGameStateFromSummary(localCandidates[0]);
        }
      }
    } else {
      // Exact ID match (or explicit galaxy- prefix match)
      const galaxyId = `galaxy-${idStr}`;
      const directExact = tables[idStr];
      if (directExact?.stateJson && (!explicitOnline || !isSummaryLocal(directExact))) {
        matchedSummary = directExact;
        resultFromSummary = buildGameStateFromSummary(directExact);
      } else if (tables[galaxyId]?.stateJson) {
        matchedSummary = tables[galaxyId];
        resultFromSummary = buildGameStateFromSummary(tables[galaxyId]);
      } else {
        const allCandidates = Object.values(tables).filter((t) => {
          if (explicitOnline && isSummaryLocal(t)) return false;
          return t.id === idStr || (!isNaN(num) && t.tableNumber === num);
        });
        if (allCandidates.length > 0) {
          // Prefer exact ID, galaxy- prefix, non-local tables over legacy local tables, then newest savedAt
          allCandidates.sort((a, b) => {
            if (a.id === idStr) return -1;
            if (b.id === idStr) return 1;
            if (a.id === galaxyId) return -1;
            if (b.id === galaxyId) return 1;
            const aLocal = isSummaryLocal(a) ? 1 : 0;
            const bLocal = isSummaryLocal(b) ? 1 : 0;
            if (aLocal !== bLocal) return aLocal - bLocal;
            return (b.savedAt || 0) - (a.savedAt || 0);
          });
          matchedSummary = allCandidates[0];
          resultFromSummary = buildGameStateFromSummary(matchedSummary);
        }
      }
    }

    // 2. Check ACTIVE_GAME_KEY in case it holds a newer snapshot for the SAME table
    let activeState: GameState | null = null;
    const activeRaw = storage.getItem(ACTIVE_GAME_KEY);
    if (activeRaw) {
      try {
        const p = JSON.parse(activeRaw);
        if (p) {
          const activeIsLocal = isSummaryLocal(p);
          const matchesActive = explicitLocal
            ? matchesLocalTarget(p)
            : explicitOnline
              ? !activeIsLocal && (p.id === idStr || (!isNaN(num) && p.tableNumber === num))
              : (!activeIsLocal || !resultFromSummary) &&
                (p.id === idStr ||
                  p.id === `galaxy-${idStr}` ||
                  (!isNaN(num) && p.tableNumber === num));

          if (matchesActive) {
            activeState = sanitizeLoadedGameState(p);
          }
        }
      } catch {}
    }

    if (activeState && matchedSummary?.members && (!activeState.members || activeState.members.length === 0)) {
      activeState.members = matchedSummary.members;
    }

    if (activeState && resultFromSummary) {
      const activeSavedAt = Number(activeState.savedAt) || 0;
      const summarySavedAt = Number(resultFromSummary.savedAt) || 0;
      return activeSavedAt >= summarySavedAt ? activeState : resultFromSummary;
    }

    return activeState || resultFromSummary || null;
  } catch (err) {
    console.error(`Failed to load table ${tableIdentifier}:`, err);
    return null;
  }
}

/**
 * Retrieves a saved table by its 3-digit table number.
 */
export function loadTableByNumber(tableNumber: number): GameState | null {
  return loadTable(tableNumber);
}

/**
 * Lists all saved table summaries sorted by latest activity.
 */
export function listSavedTables(): SavedTableSummary[] {
  try {
    const storage = getStorage();
    const raw = storage.getItem(SAVED_TABLES_KEY);
    if (!raw) return [];
    const tables: Record<string, SavedTableSummary> = JSON.parse(raw);
    return Object.values(tables).sort((a, b) => b.savedAt - a.savedAt);
  } catch (err) {
    console.error('Failed to list saved tables:', err);
    return [];
  }
}

/**
 * Fetches a table from the server storage API by ID or tableNumber.
 * Supports conditional HTTP 304 caching via If-None-Match header.
 */
export async function fetchTableFromServer(
  tableIdentifier: string | number,
  includeReplay: boolean = false,
  ifNoneMatch?: string | number
): Promise<GameState | null> {
  try {
    if (!canPerformServerFetch()) return null;
    const replayParam = includeReplay ? 'includeReplay=true' : 'includeReplay=false';
    const url = resolveApiUrl(`/api/tables/${encodeURIComponent(String(tableIdentifier))}?${replayParam}`);
    const headers: Record<string, string> = {};
    if (ifNoneMatch) {
      headers['If-None-Match'] = String(ifNoneMatch);
    }
    const res = await fetch(url, { headers });
    if (res.status === 304) {
      return null;
    }
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.success && data.table) {
      return sanitizeLoadedGameState(data.table as GameState);
    }
  } catch {}
  return null;
}

/**
 * Fetches all saved table summaries from the server storage API along with reachability status.
 */
export async function fetchSavedTablesFromServerWithStatus(): Promise<{ ok: boolean; tables: SavedTableSummary[] }> {
  try {
    if (!canPerformServerFetch()) return { ok: false, tables: [] };
    const res = await fetch(resolveApiUrl('/api/tables'));
    if (!res.ok) return { ok: false, tables: [] };
    const data = await res.json();
    if (data && data.success && Array.isArray(data.tables)) {
      const sanitized = (data.tables as SavedTableSummary[]).filter(
        (t) => t && t.id && !isGuestCreatedOnlineTable(t)
      );
      return { ok: true, tables: sanitized };
    }
  } catch {}
  return { ok: false, tables: [] };
}

/**
 * Fetches all saved table summaries from the server storage API.
 */
export async function fetchSavedTablesFromServer(): Promise<SavedTableSummary[]> {
  const res = await fetchSavedTablesFromServerWithStatus();
  return res.tables;
}

function hasAuthoritativeStateTurnOverride(parsedState: any): boolean {
  if (!parsedState || !Array.isArray(parsedState.players)) return false;
  return Boolean(
    parsedState.activeCombat ||
      parsedState.pendingCombatConquest ||
      parsedState.pendingReputationDraw ||
      parsedState.pendingDiscovery ||
      (Array.isArray(parsedState.pendingDiscoveryQueue) && parsedState.pendingDiscoveryQueue.length > 0) ||
      parsedState.pendingExplore ||
      parsedState.pendingExploreControl ||
      parsedState.pendingBankruptcy ||
      parsedState.pendingHolyCommunion ||
      parsedState.pendingArtifactReward ||
      parsedState.pendingActionConfirmation ||
      parsedState.pendingDiplomacyProposal ||
      (Array.isArray(parsedState.pendingPopulationReturnChoices) && parsedState.pendingPopulationReturnChoices.length > 0) ||
      (Array.isArray(parsedState.pendingAmbassadorCubeReturns) && parsedState.pendingAmbassadorCubeReturns.length > 0) ||
      parsedState.phase === 'DRAFT_PHASE' ||
      parsedState.phase === 'COMBAT_PHASE' ||
      parsedState.phase === 'UPKEEP_PHASE'
  );
}

/**
 * Reconciles activePlayerIndex/activePlayerName on a SavedTableSummary when its embedded stateJson
 * matches the same round & phase and carries an authoritative combat/prompt/phase turn seat.
 */
function reconcileSummaryTurnFromStateJson(summary: SavedTableSummary): SavedTableSummary {
  if (!summary.stateJson) return summary;
  try {
    const parsedState = JSON.parse(summary.stateJson);
    if (
      !parsedState ||
      !Array.isArray(parsedState.players) ||
      (summary.round && (Number(parsedState.round) || 1) !== summary.round) ||
      (summary.phase && parsedState.phase !== summary.phase)
    ) {
      return summary;
    }
    if (!hasAuthoritativeStateTurnOverride(parsedState)) return summary;
    const effSeat = getEffectiveDecisionSeat(parsedState);
    if (effSeat < 0) return summary;
    const effName = parsedState.players[effSeat]?.name || summary.activePlayerName;
    if (summary.activePlayerIndex === effSeat && summary.activePlayerName === effName) {
      return summary;
    }
    return {
      ...summary,
      activePlayerIndex: effSeat,
      activePlayerName: effName,
    };
  } catch {
    return summary;
  }
}

/**
 * Merges local and remote table summaries, giving precedence to whichever has the newer savedAt timestamp,
 * while preserving vital local properties (e.g. stateJson, isGameStarted) and updating localStorage.
 * When options.pruneMissingRemote is true, non-local tables absent from remoteList are removed.
 */
export function mergeTableSummaries(
  localList: SavedTableSummary[],
  remoteList: SavedTableSummary[],
  options?: { pruneMissingRemote?: boolean }
): SavedTableSummary[] {
  const pruneMissingRemote = Boolean(options?.pruneMissingRemote);
  const remoteIds = new Set(remoteList.filter((r) => r && r.id).map((r) => r.id));

  const map = new Map<string, SavedTableSummary>();
  for (const local of localList) {
    if (!local || !local.id) continue;
    if (isGuestCreatedOnlineTable(local)) continue;
    if (pruneMissingRemote && !local.isLocalGame && !remoteIds.has(local.id)) {
      continue;
    }
    map.set(local.id, local);
  }

  for (const remote of remoteList) {
    if (!remote || !remote.id) continue;
    if (isGuestCreatedOnlineTable(remote)) continue;
    const local = map.get(remote.id);
    if (!local) {
      map.set(remote.id, remote);
      continue;
    }

    const localSavedAt = Number(local.savedAt) || 0;
    const remoteSavedAt = Number(remote.savedAt) || 0;

    const isRemoteClearlyUnstarted =
      remote.isGameStarted === false &&
      (remote.round || 1) <= 1 &&
      (remote.replayStepsCount || 0) <= 1;
    const isGameStarted = isRemoteClearlyUnstarted
      ? false
      : remote.isGameStarted === true ||
        local.isGameStarted === true ||
        (remote.round || 1) > 1 ||
        (local.round || 1) > 1
      ? true
      : remote.isGameStarted === false || local.isGameStarted === false
      ? false
      : undefined;

    // Merge members by user ID and seat so players from both server and local are retained (spectators are never stored)
    const memberMap = new Map<string, TableMember>();
    for (const m of remote.members || []) {
      if (m && m.seat !== 'spectator') {
        const key = m.userId ? `user:${m.userId}` : `seat:${m.seat}`;
        memberMap.set(key, m);
      }
    }
    for (const m of local.members || []) {
      if (m && m.seat !== 'spectator') {
        const key = m.userId ? `user:${m.userId}` : `seat:${m.seat}`;
        const existing = memberMap.get(key);
        if (!existing || (Number(m.joinedAt) || 0) >= (Number(existing.joinedAt) || 0)) {
          memberMap.set(key, { ...(existing || {}), ...m });
        }
      }
    }
    const members = Array.from(memberMap.values()).filter((m) => m && m.seat !== 'spectator');

    const winner = remoteSavedAt >= localSavedAt ? remote : local;
    const base = remoteSavedAt >= localSavedAt ? local : remote;

    const remoteRound = Number(remote.round) || 1;
    const localRound = Number(local.round) || 1;
    const roundAhead =
      remoteRound > localRound
        ? remote
        : localRound > remoteRound
        ? local
        : winner;

    const round = Math.max(remoteRound, localRound);
    const maxRounds = Math.max(Number(remote.maxRounds) || 8, Number(local.maxRounds) || 8);
    const phase = roundAhead.phase || winner.phase || base.phase;
    const playerCount = Math.max(
      Number(remote.playerCount) || 0,
      Number(local.playerCount) || 0,
      (remote as any).players?.length || 0,
      (local as any).players?.length || 0
    );
    const playerNames =
      roundAhead.playerNames && roundAhead.playerNames.length > 0
        ? roundAhead.playerNames
        : winner.playerNames && winner.playerNames.length > 0
        ? winner.playerNames
        : base.playerNames && base.playerNames.length > 0
        ? base.playerNames
        : [];
    const activePlayerName =
      roundAhead.activePlayerName && roundAhead.activePlayerName !== 'Unknown'
        ? roundAhead.activePlayerName
        : winner.activePlayerName && winner.activePlayerName !== 'Unknown'
        ? winner.activePlayerName
        : base.activePlayerName && base.activePlayerName !== 'Unknown'
        ? base.activePlayerName
        : 'Unknown';
    const activePlayerIndex =
      typeof roundAhead.activePlayerIndex === 'number'
        ? roundAhead.activePlayerIndex
        : typeof winner.activePlayerIndex === 'number'
        ? winner.activePlayerIndex
        : typeof base.activePlayerIndex === 'number'
        ? base.activePlayerIndex
        : 0;

    // Avoid grafting an outdated local stateJson onto a newer remote summary unless round/phase/turn still align
    const canKeepBaseStateJson =
      Boolean(base.stateJson) &&
      (Number(base.round) || 1) === round &&
      (base.phase || phase) === phase &&
      (winner.activePlayerIndex === undefined || base.activePlayerIndex === activePlayerIndex);
    const mergedStateJson = winner.stateJson || (canKeepBaseStateJson ? base.stateJson : undefined);

    const hasReplay = Boolean(remote.hasReplay || local.hasReplay);
    const replayStepsCount = Math.max(
      Number(remote.replayStepsCount) || 0,
      Number(local.replayStepsCount) || 0
    );

    const isLocalGame = Boolean(local.isLocalGame || remote.isLocalGame);

    const expansions =
      (winner.expansions && winner.expansions.length > 0)
        ? winner.expansions
        : (base.expansions && base.expansions.length > 0)
        ? base.expansions
        : (local.expansions && local.expansions.length > 0)
        ? local.expansions
        : (remote.expansions && remote.expansions.length > 0)
        ? remote.expansions
        : [];

    map.set(remote.id, {
      ...base,
      ...winner,
      round,
      maxRounds,
      phase,
      playerCount,
      playerNames,
      activePlayerName,
      activePlayerIndex,
      isGameStarted,
      isLocalGame,
      members,
      hasReplay,
      replayStepsCount,
      expansions,
      stateJson: mergedStateJson,
    });
  }

  const merged = Array.from(map.values())
    .map(reconcileSummaryTurnFromStateJson)
    .sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0));

  // Sync merged summaries back into localStorage so local cache is never stale
  try {
    const storage = getStorage();
    const raw = storage.getItem(SAVED_TABLES_KEY);
    const storedMap: Record<string, SavedTableSummary> = raw ? JSON.parse(raw) : {};
    let updated = false;
    if (pruneMissingRemote) {
      for (const k of Object.keys(storedMap)) {
        const entry = storedMap[k];
        if (!entry || isGuestCreatedOnlineTable(entry) || (!entry.isLocalGame && !remoteIds.has(k))) {
          delete storedMap[k];
          updated = true;
        }
      }
    }
    for (const item of merged) {
      const existing = storedMap[item.id];
      if (!existing || (Number(item.savedAt) || 0) >= (Number(existing.savedAt) || 0)) {
        storedMap[item.id] = {
          ...(existing || {}),
          ...item,
          stateJson: item.stateJson || existing?.stateJson,
        };
        updated = true;
      }
    }
    if (updated) {
      sanitizeTablesMapForStorage(storedMap);
      safeSetStorageItem(storage, SAVED_TABLES_KEY, JSON.stringify(storedMap));
    }
  } catch {}

  return merged;
}

/**
 * Checks whether two lists of table summaries are structurally and semantically identical
 * regarding properties that affect lobby rendering (turn count, phase, round, players, members).
 */
export function areTableSummariesEqual(a: SavedTableSummary[], b: SavedTableSummary[]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const tA = a[i];
    const tB = b[i];
    if (tA.id !== tB.id) return false;
    if (tA.savedAt !== tB.savedAt) return false;
    if (tA.round !== tB.round) return false;
    if (tA.phase !== tB.phase) return false;
    if (tA.activePlayerIndex !== tB.activePlayerIndex) return false;
    if (tA.activePlayerName !== tB.activePlayerName) return false;
    if (tA.isGameStarted !== tB.isGameStarted) return false;
    if (tA.playerCount !== tB.playerCount) return false;
    const memA = (tA.members || []).filter((m) => m && m.seat !== 'spectator');
    const memB = (tB.members || []).filter((m) => m && m.seat !== 'spectator');
    if (memA.length !== memB.length) return false;
    for (let j = 0; j < memA.length; j++) {
      if (memA[j].userId !== memB[j].userId || memA[j].seat !== memB[j].seat) return false;
    }
  }
  return true;
}

/**
 * Broadcasts table cancellation event across tabs via BroadcastChannel.
 */
export function broadcastTableCancelled(tableId: string): void {
  const channel = getSyncChannel();
  if (channel) {
    channel.postMessage({
      type: 'ECLIPSE_TABLE_CANCELLED',
      tableId,
      timestamp: Date.now(),
    });
  }
}

/**
 * Removes a table from localStorage and server storage.
 */
export function deleteSavedTable(tableId: string): void {
  try {
    const storage = getStorage();
    let wasLocalGame = tableId.startsWith('local-') || tableId.startsWith('local_');
    const raw = storage.getItem(SAVED_TABLES_KEY);
    if (raw) {
      const tables: Record<string, SavedTableSummary> = JSON.parse(raw);
      if (tables[tableId]?.isLocalGame) {
        wasLocalGame = true;
      }
      delete tables[tableId];
      for (const k of Object.keys(tables)) {
        if (tables[k]?.id === tableId) {
          if (tables[k]?.isLocalGame) wasLocalGame = true;
          delete tables[k];
        }
      }
      storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
    }

    const activeRaw = storage.getItem(ACTIVE_GAME_KEY);
    if (activeRaw) {
      try {
        const parsedActive = JSON.parse(activeRaw);
        if (parsedActive?.id === tableId) {
          if (parsedActive?.isLocalGame) wasLocalGame = true;
          storage.removeItem(ACTIVE_GAME_KEY);
        }
      } catch {}
    }

    broadcastTableCancelled(tableId);

    if (canPerformServerFetch() && !wasLocalGame) {
      fetch(resolveApiUrl(`/api/tables/${encodeURIComponent(tableId)}`), { method: 'DELETE' }).catch(() => {});
    }
  } catch (err) {
    console.error('Failed to delete saved table:', err);
  }
}

/**
 * Returns a stable state fingerprint by stripping transient timestamps and metadata.
 */
export function getStateFingerprint(state: any): string {
  if (!state) return '';
  const { savedAt, replaySteps, hasReplay, replayStepsCount, members, ...rest } = state;
  const membersFp = (members || [])
    .map((m: any) => `${m.userId}:${m.seat}:${m.role}`)
    .sort()
    .join(';');
  const replayCount = replaySteps?.length ?? (replayStepsCount || 0);
  return `${JSON.stringify(rest)}|${membersFp}|${replayCount}`;
}

/**
 * Subscribes to real-time game state synchronization across tabs/windows and different IP addresses.
 * Combines BroadcastChannel (instant in-memory broadcast) with StorageEvent and server polling for multi-IP support.
 */
export function subscribeToGameSync(
  tableIdentifier: string | number,
  callback: (remoteState: GameState) => void
): () => void {
  const targetIdStr = String(tableIdentifier);
  const targetNum = parseInt(targetIdStr, 10);
  let lastKnownFingerprint: string | null = null;
  let lastKnownSavedAt: string | number | undefined = undefined;

  // Initialize with currently saved state if present
  const initial = loadTable(tableIdentifier);
  if (initial) {
    lastKnownFingerprint = getStateFingerprint(initial);
    lastKnownSavedAt = initial.savedAt;
  }

  const applyRemoteServerState = async (remote: GameState | null) => {
    if (!remote) return;
    const currentLocal = loadTable(targetIdStr);
    const remoteTime = Number(remote.savedAt) || 0;
    const localTime = Math.max(Number(currentLocal?.savedAt) || 0, Number(initial?.savedAt) || 0);
    const remoteAdminRestoredAt = Number(remote.adminRestoredAt) || 0;
    const localAdminRestoredAt = Math.max(
      Number(currentLocal?.adminRestoredAt) || 0,
      Number(initial?.adminRestoredAt) || 0
    );
    const isAdminForceRestore = remoteAdminRestoredAt > localAdminRestoredAt;

    // Anti-Regression Protection: Never overwrite newer local confirmed state with older server state
    // unless the server carried a newer admin turn restore epoch or local state is strictly behind.
    if (!isAdminForceRestore && isIncomingStateStale(remote, currentLocal)) {
      // Local state is strictly behind the remote server state (e.g., stale sleeping tab):
      // never push stale local state back to the server; adopt the newer remote state below.
    } else if (!isAdminForceRestore && localTime > remoteTime && compareGameStateProgress(currentLocal, remote) >= 0) {
      if (currentLocal) {
        const merged = mergeChatMessages(currentLocal.chatMessages, remote.chatMessages);
        const sameRound = (Number(currentLocal.round) || 1) === (Number(remote.round) || 1);
        const mergedPlans = sameRound
          ? mergeCombatPlans(currentLocal.combatPlans, remote.combatPlans)
          : currentLocal.combatPlans;
        const mergedDefaults = mergeCombatPlanDefaults(currentLocal.combatPlanDefaults, remote.combatPlanDefaults);
        const plansChanged =
          JSON.stringify(mergedPlans || null) !== JSON.stringify(currentLocal.combatPlans || null) ||
          JSON.stringify(mergedDefaults || null) !== JSON.stringify(currentLocal.combatPlanDefaults || null);
        if (merged.length !== (currentLocal.chatMessages?.length || 0) || plansChanged) {
          currentLocal.chatMessages = merged;
          currentLocal.combatPlans = mergedPlans;
          currentLocal.combatPlanDefaults = mergedDefaults;
          saveGameState(currentLocal, true);
          callback(currentLocal);
        }
        if (compareGameStateProgress(currentLocal, remote) > 0) {
          persistTableToServer(currentLocal).catch(() => {});
        }
      }
      return;
    }

    if (isAdminForceRestore && (!remote.replaySteps || remote.replaySteps.length === 0)) {
      const fullRemote = await fetchTableFromServer(targetIdStr, true);
      if (fullRemote) {
        remote = fullRemote;
      }
    }

    if (remote.savedAt) lastKnownSavedAt = remote.savedAt;
    remote.chatMessages = mergeChatMessages(currentLocal?.chatMessages, remote.chatMessages);
    if (!isAdminForceRestore && currentLocal && (Number(currentLocal.round) || 1) === (Number(remote.round) || 1)) {
      remote.combatPlans = mergeCombatPlans(currentLocal.combatPlans, remote.combatPlans);
    }
    if (!isAdminForceRestore && currentLocal) {
      remote.combatPlanDefaults = mergeCombatPlanDefaults(currentLocal.combatPlanDefaults, remote.combatPlanDefaults);
    }
    if (
      !isAdminForceRestore &&
      (!remote.replaySteps || remote.replaySteps.length === 0) &&
      (currentLocal?.replaySteps?.length || initial?.replaySteps?.length)
    ) {
      remote.replaySteps = currentLocal?.replaySteps || initial?.replaySteps || [];
    }
    const fp = getStateFingerprint(remote);
    if (fp !== lastKnownFingerprint || isAdminForceRestore) {
      lastKnownFingerprint = fp;
      saveGameState(remote, true);
      callback(remote);
    }
  };

  // 1. Check server storage immediately on subscribe for fast multi-device join (lightweight live state without 1MB+ replay history)
  fetchTableFromServer(targetIdStr, false, lastKnownSavedAt)
    .then(applyRemoteServerState)
    .catch(() => {});

  // 2. BroadcastChannel message listener (0ms instant cross-tab sync)
  const channel = getSyncChannel();
  const handleChannelMessage = (event: MessageEvent) => {
    try {
      const data = event.data;
      if (!data || data.type !== 'ECLIPSE_GAME_SYNC') return;
      const isExactId = targetIdStr.includes('-') || isNaN(targetNum);
      const matches = isExactId
        ? data.tableId === targetIdStr
        : data.tableId === targetIdStr ||
          data.tableId === `galaxy-${targetIdStr}` ||
          (!isNaN(targetNum) && data.tableNumber === targetNum);
      if (matches && data.stateJson) {
        const parsed: GameState = sanitizeLoadedGameState(JSON.parse(data.stateJson));
        if (parsed.savedAt) lastKnownSavedAt = parsed.savedAt;
        const fp = getStateFingerprint(parsed);
        if (fp !== lastKnownFingerprint) {
          lastKnownFingerprint = fp;
          callback(parsed);
        }
      }
    } catch (err) {
      console.error('Error handling sync message:', err);
    }
  };

  if (channel) {
    channel.addEventListener('message', handleChannelMessage);
  }

  // 2. Storage event listener (cross-tab localStorage change event)
  const handleStorageEvent = (event: StorageEvent) => {
    try {
      if (event.key === SAVED_TABLES_KEY || event.key === ACTIVE_GAME_KEY) {
        const latest = loadTable(targetIdStr);
        if (latest) {
          if (latest.savedAt) lastKnownSavedAt = latest.savedAt;
          const fp = getStateFingerprint(latest);
          if (fp !== lastKnownFingerprint) {
            lastKnownFingerprint = fp;
            callback(latest);
          }
        }
      }
    } catch (err) {
      console.error('Error handling storage sync:', err);
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorageEvent);
  }

  // 3. Periodic fallback poll check (server-side polling with 304 conditional caching)
  let isPolling = false;
  const poll = async () => {
    if (isPolling) return;
    // When the browser tab is hidden in the background, pause polling to conserve CPU/network
    if (typeof document !== 'undefined' && document.hidden) return;
    isPolling = true;
    try {
      const remote = await fetchTableFromServer(targetIdStr, false, lastKnownSavedAt);
      applyRemoteServerState(remote);
    } catch {} finally {
      isPolling = false;
    }
  };

  // Poll every 3 seconds for active players instead of aggressive 1000ms
  const pollInterval = setInterval(poll, 3000);

  // Resume check immediately whenever user switches back to this tab
  const handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && !document.hidden) {
      poll();
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  // Return unsubscribe cleanup handler
  return () => {
    if (channel) {
      channel.removeEventListener('message', handleChannelMessage);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorageEvent);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    clearInterval(pollInterval);
  };
}

/**
 * Checks if a specific table seat is already taken by another user.
 */
export function isSeatTaken(
  members: TableMember[] | undefined,
  seat: number | 'all' | 'spectator',
  currentUserId?: string
): { isTaken: boolean; occupant?: TableMember } {
  if (typeof seat !== 'number' || !members || !Array.isArray(members)) {
    return { isTaken: false };
  }
  const occupant = members.find((m) => m.seat === seat && m.userId !== currentUserId);
  return {
    isTaken: !!occupant,
    occupant,
  };
}

/**
 * Registers a user or guest as a member of a table (with their seat and role),
 * persisting to both local storage and server.
 * Returns { success: false, error } if the seat is already taken by another user.
 */
/**
 * Checks if a user role is authorized to use the hotseat function.
 * Only administrators are allowed to use hotseat in online games.
 * In local games, hotseat is enabled for all users.
 */
export function canUserUseHotseat(role?: UserRole | string | null, isLocalGame?: boolean): boolean {
  if (isLocalGame) return true;
  return role === 'admin';
}

/**
 * Resolves the automatic seat assignment for an authenticated player entering
 * an online waiting room via an invitation link or after logging in.
 * Returns their existing numeric seat, the requested open preferredSeat,
 * the first open non-bot seat, or 'spectator' if full / guest.
 */
export function resolveInviteSeatForUser(
  tableState: Pick<GameState, 'players' | 'members' | 'isLocalGame'>,
  user: Pick<UserSession, 'id' | 'role'> | null | undefined,
  preferredSeat?: number | null
): number | 'all' | 'spectator' {
  if (tableState.isLocalGame) return 'all';
  if (!user || user.role === 'guest') return 'spectator';

  const members = tableState.members || [];
  const players = tableState.players || [];

  const existing = members.find(
    (m) => m.userId === user.id && typeof m.seat === 'number' && m.seat >= 0 && m.seat < players.length
  );
  if (existing && typeof existing.seat === 'number' && !players[existing.seat]?.isBot) {
    return existing.seat;
  }

  if (
    typeof preferredSeat === 'number' &&
    preferredSeat >= 0 &&
    preferredSeat < players.length &&
    !players[preferredSeat]?.isBot &&
    !isSeatTaken(members, preferredSeat, user.id).isTaken
  ) {
    return preferredSeat;
  }

  for (let idx = 0; idx < players.length; idx++) {
    if (players[idx]?.isBot) continue;
    if (!isSeatTaken(members, idx, user.id).isTaken) {
      return idx;
    }
  }

  return 'spectator';
}

export async function registerTableMember(
  tableId: string,
  member: TableMember,
  isLocalGame?: boolean,
  enforceGuestRestriction?: boolean
): Promise<{ success: boolean; error?: string; members?: TableMember[] }> {
  try {
    const storage = getStorage();
    const raw = storage.getItem(SAVED_TABLES_KEY);
    const tables: Record<string, SavedTableSummary> = raw ? JSON.parse(raw) : {};

    const table = tables[tableId];
    const isLocal = Boolean(
      table?.isLocalGame ||
      tableId.startsWith('local-') ||
      tableId.startsWith('local_') ||
      (!table && isLocalGame)
    );

    if (isLocal) {
      member.seat = 'all';
      const curMembers: TableMember[] = [{ ...member, seat: 'all' }];
      if (table) {
        table.isLocalGame = true;
        table.members = curMembers;
        if (table.stateJson) {
          try {
            const parsed = JSON.parse(table.stateJson);
            parsed.isLocalGame = true;
            parsed.members = curMembers;
            table.stateJson = JSON.stringify(parsed);
            saveGameState(parsed, true);
          } catch {}
        }
        storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
      }
      return { success: true, members: curMembers };
    }

    // Only administrators are allowed to use the hotseat function in online games
    if (member.seat === 'all' && !canUserUseHotseat(member.role, isLocal)) {
      return {
        success: false,
        error: 'Only administrators are allowed to use the hotseat function.',
      };
    }

    const isGuestMember =
      member.role === 'guest' || (typeof member.userId === 'string' && member.userId.startsWith('guest_'));
    if (enforceGuestRestriction && !isLocal && isGuestMember && member.seat !== 'spectator') {
      return {
        success: false,
        error: 'Guest players can only join online multiplayer games as a spectator. Please log in or register to take a player seat.',
      };
    }

    const isGameRunning = Boolean(
      table?.isGameStarted === true ||
      (table && table.round > 1) ||
      (table && (table as any).replayStepsCount > 1)
    );

    // Lock seats once an online game has started
    if (isGameRunning && !isLocal && member.role !== 'admin') {
      const curMembers = table?.members || [];
      const existing = curMembers.find((m) => m.userId === member.userId);

      if (member.seat === 'spectator') {
        if (existing && typeof existing.seat === 'number') {
          let isEliminated = false;
          if (table?.stateJson) {
            try {
              const parsed = JSON.parse(table.stateJson);
              if (parsed.players?.[existing.seat]?.isEliminated) {
                isEliminated = true;
              }
            } catch {}
          }
          if (!isEliminated) {
            return {
              success: false,
              error: 'Seats are locked once the game has started.',
            };
          }
        }
      } else if (typeof member.seat === 'number') {
        if (!existing || existing.seat !== member.seat) {
          return {
            success: false,
            error: 'Seats are locked once the game has started.',
          };
        }
      }
    }

    // A spectator is a temporary seat; who has been the spectator should not be stored.
    // If the user previously occupied a permanent player seat, vacate it; otherwise, do not store them.
    if (member.seat === 'spectator') {
      let curMembers: TableMember[] = (table?.members ? [...table.members] : []).filter(
        (m) => m && m.seat !== 'spectator'
      );
      const prevIdx = curMembers.findIndex((m) => m.userId === member.userId);
      if (prevIdx >= 0) {
        const leavingMember = curMembers[prevIdx];
        curMembers.splice(prevIdx, 1);
        if (table) {
          table.members = curMembers;
          table.savedAt = Date.now();
          if (table.stateJson) {
            try {
              const parsed = JSON.parse(table.stateJson);
              parsed.members = curMembers;
              if (leavingMember && typeof leavingMember.seat === 'number' && parsed.players?.[leavingMember.seat]) {
                parsed.players[leavingMember.seat].name =
                  parsed.players[leavingMember.seat].faction?.name || `Player ${leavingMember.seat + 1}`;
              }
              table.stateJson = JSON.stringify(parsed);
              saveGameState(parsed, true);
            } catch {}
          }
          storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
        }
      }

      if (!isLocal && canPerformServerFetch()) {
        const res = await fetch(resolveApiUrl(`/api/tables/${encodeURIComponent(tableId)}/join`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ member }),
        }).catch(() => null);

        if (res && res.ok) {
          const data = await res.json().catch(() => ({}));
          if (data && data.members && Array.isArray(data.members)) {
            curMembers = data.members.filter((m: any) => m && m.seat !== 'spectator');
            if (tables[tableId]) {
              tables[tableId].members = curMembers;
              storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
            }
          }
        }
      }

      return { success: true, members: curMembers };
    }

    let curMembers: TableMember[] = (table?.members ? [...table.members] : []).filter(
      (m) => m && m.seat !== 'spectator'
    );

    // Check if the requested seat is already taken by another user
    if (typeof member.seat === 'number') {
      const seatCheck = isSeatTaken(curMembers, member.seat, member.userId);
      if (seatCheck.isTaken && seatCheck.occupant && member.role !== 'admin') {
        const occName = seatCheck.occupant.username || seatCheck.occupant.name || 'another player';
        return {
          success: false,
          error: `Seat ${member.seat + 1} is already occupied by ${occName}.`,
        };
      }
      if (seatCheck.isTaken && member.role === 'admin') {
        // Admin takeover: detach previous occupant of this seat
        curMembers = curMembers.filter((m) => m && m.seat !== member.seat);
      }
    }

    if (table) {
      const existingIdx = curMembers.findIndex((m) => m.userId === member.userId);
      if (existingIdx >= 0) {
        curMembers[existingIdx] = {
          ...curMembers[existingIdx],
          ...member,
          joinedAt: curMembers[existingIdx].joinedAt || Date.now(),
        };
      } else {
        curMembers.push({
          ...member,
          joinedAt: Date.now(),
        });
      }
      table.members = curMembers.filter((m) => m && m.seat !== 'spectator');
      if (table.stateJson) {
        try {
          const parsed = JSON.parse(table.stateJson);
          parsed.members = table.members;
          table.stateJson = JSON.stringify(parsed);
        } catch {}
      }
      storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
      const activeRaw = storage.getItem(ACTIVE_GAME_KEY);
      if (activeRaw) {
        try {
          const active = JSON.parse(activeRaw);
          if (active && (active.id === tableId || active.id === `galaxy-${tableId}`)) {
            active.members = table.members;
            storage.setItem(ACTIVE_GAME_KEY, JSON.stringify(active));
          }
        } catch {}
      }
    } else {
      const loaded = loadTable(tableId);
      const effLoadedSeat = loaded ? getEffectiveDecisionSeat(loaded) : -1;
      const effLoadedIndex = effLoadedSeat >= 0 ? effLoadedSeat : loaded?.activePlayerIndex ?? 0;
      tables[tableId] = {
        id: tableId,
        tableNumber: parseInt(tableId.replace(/\D/g, ''), 10) || 101,
        savedAt: loaded?.savedAt || Date.now(),
        round: loaded?.round || 1,
        maxRounds: loaded?.maxRounds || 8,
        phase: loaded?.phase || 'ACTION_PHASE',
        playerCount: loaded?.players?.length || 2,
        playerNames: loaded?.players?.map((p) => `${p.name} (${p.faction?.name || ''})`) || [],
        activePlayerName: loaded?.players?.[effLoadedIndex]?.name || 'Unknown',
        activePlayerIndex: effLoadedIndex,
        isGameStarted: loaded ? (loaded as any).isGameStarted : undefined,
        isLocalGame: Boolean(isLocal || loaded?.isLocalGame || tableId.startsWith('local-') || tableId.startsWith('local_')),
        members: [{ ...member, joinedAt: Date.now() }],
      };
      curMembers = tables[tableId].members!;
      storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
    }

    if (!isLocal && canPerformServerFetch()) {
      const res = await fetch(resolveApiUrl(`/api/tables/${encodeURIComponent(tableId)}/join`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member }),
      }).catch(() => null);

      if (res) {
        if (res.status === 409) {
          const data = await res.json().catch(() => ({}));
          return {
            success: false,
            error:
              data.error ||
              `Seat ${typeof member.seat === 'number' ? member.seat + 1 : member.seat} is already occupied.`,
          };
        }
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (data && data.members && Array.isArray(data.members)) {
            curMembers = data.members.filter((m: any) => m && m.seat !== 'spectator');
            if (tables[tableId]) {
              tables[tableId].members = curMembers;
              storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
            }
          }
        }
      }
    }

    return { success: true, members: curMembers };
  } catch (err: any) {
    console.error('Failed to register table member:', err);
    return { success: false, error: err?.message || 'Failed to register table member' };
  }
}

/**
 * Administrator Reassign Seat: Directly assigns a registered user to a seat.
 * Replaces any previous occupant of that seat, updating state.members, state.players[seat].name,
 * and persisting across localStorage and server API.
 */
export async function adminReassignTableSeat(
  tableId: string,
  seatIndex: number,
  targetUser: { id: string; username: string; name?: string; role?: string; email?: string; emailNotifications?: boolean },
  adminUser: { id: string; role: string },
  isLocal?: boolean
): Promise<{ success: boolean; members?: TableMember[]; error?: string }> {
  try {
    const storage = getStorage();
    const raw = storage.getItem(SAVED_TABLES_KEY);
    const tables: Record<string, SavedTableSummary> = raw ? JSON.parse(raw) : {};
    const table = tables[tableId];

    let curMembers: TableMember[] = (table?.members ? [...table.members] : []).filter(
      (m) => m && m.seat !== seatIndex && m.userId !== targetUser.id && m.seat !== 'spectator'
    );

    const newMember: TableMember = {
      userId: targetUser.id,
      username: targetUser.username,
      name: targetUser.name || targetUser.username,
      role: (targetUser.role as any) || 'user',
      email: targetUser.email,
      emailNotifications: targetUser.emailNotifications !== false,
      seat: seatIndex,
      joinedAt: Date.now(),
    };
    curMembers.push(newMember);

    if (table) {
      table.members = curMembers;
      if (table.stateJson) {
        try {
          const parsed = JSON.parse(table.stateJson);
          parsed.members = curMembers;
          if (parsed.players && parsed.players[seatIndex]) {
            parsed.players[seatIndex].name = targetUser.username || targetUser.name;
          }
          table.stateJson = JSON.stringify(parsed);
          saveGameState(parsed, true);
        } catch {}
      }
      storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
      const activeRaw = storage.getItem(ACTIVE_GAME_KEY);
      if (activeRaw) {
        try {
          const active = JSON.parse(activeRaw);
          if (active && (active.id === tableId || active.id === `galaxy-${tableId}`)) {
            active.members = curMembers;
            if (active.players && active.players[seatIndex]) {
              active.players[seatIndex].name = targetUser.username || targetUser.name;
            }
            storage.setItem(ACTIVE_GAME_KEY, JSON.stringify(active));
          }
        } catch {}
      }
    }

    if (!isLocal && canPerformServerFetch()) {
      const res = await fetch(resolveApiUrl(`/api/tables/${encodeURIComponent(tableId)}/admin/reassign-seat`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adminUserId: adminUser.id,
          seat: seatIndex,
          targetUser,
        }),
      }).catch(() => null);

      if (res && res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data && data.members) {
          curMembers = data.members.filter((m: any) => m && m.seat !== 'spectator');
        }
      }
    }

    const channel = getSyncChannel();
    if (channel) {
      channel.postMessage({
        type: 'ECLIPSE_GAME_SYNC',
        tableId,
        timestamp: Date.now(),
      });
    }

    return { success: true, members: curMembers };
  } catch (err: any) {
    console.error('Failed to admin reassign seat:', err);
    return { success: false, error: err?.message || 'Failed to reassign seat' };
  }
}

/**
 * Administrator manually sends a turn reminder email to the registered user in a given seat.
 */
export async function adminSendTableReminder(
  tableId: string,
  seatIndex: number,
  adminUser: { id: string; role: string },
  isLocal?: boolean
): Promise<{
  success: boolean;
  mock?: boolean;
  email?: string;
  username?: string;
  messageId?: string;
  error?: string;
}> {
  if (isLocal) {
    return { success: false, error: 'Email reminders are only available for online multiplayer tables.' };
  }
  if (!adminUser?.id || adminUser.role !== 'admin') {
    return { success: false, error: 'Only administrators can send manual turn reminders.' };
  }
  if (!canPerformServerFetch()) {
    return { success: false, error: 'Server fetch unavailable in this environment.' };
  }

  try {
    const res = await fetch(resolveApiUrl(`/api/tables/${encodeURIComponent(tableId)}/admin/send-reminder`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adminUserId: adminUser.id,
        seat: seatIndex,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      return {
        success: false,
        error: data?.error || `Failed to send reminder email (HTTP ${res.status}).`,
      };
    }
    return {
      success: true,
      mock: Boolean(data.mock),
      email: data.email,
      username: data.username,
      messageId: data.messageId,
    };
  } catch (err: any) {
    console.error('Failed to send manual reminder:', err);
    return { success: false, error: err?.message || 'Failed to send reminder email.' };
  }
}

/**
 * Administrator fetches available start-of-turn rollback checkpoints for an online table.
 */
export async function adminGetTurnCheckpoints(
  tableId: string,
  adminUser: { id: string; role: string },
  isLocal?: boolean
): Promise<{
  success: boolean;
  currentTurn?: AdminTurnCheckpointInfo | null;
  previousTurn?: AdminTurnCheckpointInfo | null;
  error?: string;
}> {
  if (isLocal) {
    return { success: false, error: 'Server turn rollback is only available for online multiplayer tables.' };
  }
  if (!adminUser?.id || adminUser.role !== 'admin') {
    return { success: false, error: 'Only administrators can inspect turn checkpoints.' };
  }
  if (!canPerformServerFetch()) {
    return { success: false, error: 'Server fetch unavailable in this environment.' };
  }
  try {
    const res = await fetch(
      resolveApiUrl(
        `/api/tables/${encodeURIComponent(tableId)}/admin/turn-checkpoints?adminUserId=${encodeURIComponent(adminUser.id)}`
      )
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      return { success: false, error: data?.error || `Failed to load checkpoints (HTTP ${res.status}).` };
    }
    return {
      success: true,
      currentTurn: data.currentTurn || null,
      previousTurn: data.previousTurn || null,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to load turn checkpoints.' };
  }
}

/**
 * Administrator restores an online table back to the start of the current player's turn
 * or the previous player's turn, keeping live chat messages and table members intact.
 */
export async function adminRevertTableTurn(
  tableId: string,
  target: 'current' | 'previous',
  adminUser: { id: string; role: string },
  isLocal?: boolean
): Promise<{
  success: boolean;
  table?: GameState;
  currentTurn?: AdminTurnCheckpointInfo | null;
  previousTurn?: AdminTurnCheckpointInfo | null;
  error?: string;
}> {
  if (isLocal) {
    return { success: false, error: 'Server turn rollback is only available for online multiplayer tables.' };
  }
  if (!adminUser?.id || adminUser.role !== 'admin') {
    return { success: false, error: 'Only administrators can revert player turns.' };
  }
  if (!canPerformServerFetch()) {
    return { success: false, error: 'Server fetch unavailable in this environment.' };
  }
  try {
    const res = await fetch(resolveApiUrl(`/api/tables/${encodeURIComponent(tableId)}/admin/revert-turn`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adminUserId: adminUser.id,
        target,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success || !data.table) {
      return { success: false, error: data?.error || `Failed to revert turn (HTTP ${res.status}).` };
    }
    const sanitized = sanitizeLoadedGameState(data.table as GameState);
    saveGameState(sanitized, false);
    return {
      success: true,
      table: sanitized,
      currentTurn: data.currentTurn || null,
      previousTurn: data.previousTurn || null,
    };
  } catch (err: any) {
    console.error('Failed to revert turn:', err);
    return { success: false, error: err?.message || 'Failed to revert turn.' };
  }
}

/**
 * Fetches the active server client/build version without HTTP caching.
 */
export async function fetchServerAppVersion(): Promise<AppVersionInfo | null> {
  if (!canPerformServerFetch()) return null;
  try {
    const res = await fetch(resolveApiUrl(`/api/version?_t=${Date.now()}`), {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && data.success && data.version) {
      return {
        version: String(data.version),
        entryScript: data.entryScript || null,
        mode: data.mode,
      };
    }
  } catch {}
  return null;
}

/**
 * Sends a presence heartbeat for the signed-in user and returns online status map for table members.
 */
export interface ServiceVisitPayload {
  userId?: string;
  username?: string;
  displayName?: string;
  path?: string;
  tableId?: string;
  tableNumber?: number;
}

export async function reportServiceVisit(payload: ServiceVisitPayload): Promise<boolean> {
  if (!canPerformServerFetch()) return false;
  try {
    const res = await fetch(resolveApiUrl('/api/visit'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function pingTablePresence(
  userId: string,
  tableId: string
): Promise<Record<string, boolean> | null> {
  if (!canPerformServerFetch() || !userId || !tableId) return null;
  try {
    const res = await fetch(resolveApiUrl('/api/presence'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, tableId }),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && data.success && data.onlineByUserId && typeof data.onlineByUserId === 'object') {
      return data.onlineByUserId as Record<string, boolean>;
    }
  } catch {}
  return null;
}

/**
 * Fetches current online presence map for all members of a table (read-only, safe for guests/spectators).
 */
export async function fetchTablePresence(tableId: string): Promise<Record<string, boolean> | null> {
  if (!canPerformServerFetch() || !tableId) return null;
  try {
    const res = await fetch(resolveApiUrl(`/api/presence/table?tableId=${encodeURIComponent(tableId)}&_t=${Date.now()}`), {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && data.success && data.onlineByUserId && typeof data.onlineByUserId === 'object') {
      return data.onlineByUserId as Record<string, boolean>;
    }
  } catch {}
  return null;
}

/**
 * Vacates a user's seat and detaches them from the table members list.
 */
export async function leaveTable(
  tableId: string,
  userId: string
): Promise<{ success: boolean; members?: TableMember[]; error?: string }> {
  try {
    const storage = getStorage();
    const raw = storage.getItem(SAVED_TABLES_KEY);
    const tables: Record<string, SavedTableSummary> = raw ? JSON.parse(raw) : {};
    const table = tables[tableId];

    const isGameRunning = Boolean(
      table?.isGameStarted === true ||
      (table && table.round > 1) ||
      (table && (table as any).replayStepsCount > 1)
    );

    if (isGameRunning && !tables[tableId]?.isLocalGame) {
      const curMembers = table?.members || [];
      const leavingMember = curMembers.find((m) => m.userId === userId);
      let isEliminated = false;
      if (leavingMember && typeof leavingMember.seat === 'number' && table?.stateJson) {
        try {
          const parsed = JSON.parse(table.stateJson);
          if (parsed.players?.[leavingMember.seat]?.isEliminated) {
            isEliminated = true;
          }
        } catch {}
      }
      if (!isEliminated) {
        return {
          success: false,
          error: 'Seats are locked once the game has started.',
        };
      }
    }

    let updatedMembers: TableMember[] = [];
    if (table) {
      const curMembers = table.members || [];
      const leavingMember = curMembers.find((m) => m.userId === userId);
      updatedMembers = curMembers.filter((m) => m.userId !== userId);
      table.members = updatedMembers;
      table.savedAt = Date.now();

      if (table.stateJson) {
        try {
          const parsed = JSON.parse(table.stateJson);
          parsed.members = updatedMembers;
          if (leavingMember && typeof leavingMember.seat === 'number' && parsed.players?.[leavingMember.seat]) {
            parsed.players[leavingMember.seat].name =
              parsed.players[leavingMember.seat].faction?.name || `Player ${leavingMember.seat + 1}`;
          }
          table.stateJson = JSON.stringify(parsed);
          saveGameState(parsed);
        } catch {}
      }
      storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
    }

    // Call server endpoint if available
    if (canPerformServerFetch() && !tables[tableId]?.isLocalGame) {
      try {
        const res = await fetch(resolveApiUrl(`/api/tables/${encodeURIComponent(tableId)}/leave`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.members) {
            updatedMembers = data.members;
            if (tables[tableId]) {
              tables[tableId].members = updatedMembers;
              storage.setItem(SAVED_TABLES_KEY, JSON.stringify(tables));
            }
          }
        }
      } catch {}
    }

    const channel = getSyncChannel();
    if (channel) {
      channel.postMessage({
        type: 'ECLIPSE_GAME_SYNC',
        tableId,
        timestamp: Date.now(),
      });
    }

    return { success: true, members: updatedMembers };
  } catch (err: any) {
    console.error('Failed to leave table:', err);
    return { success: false, error: err?.message || 'Failed to leave table' };
  }
}

/**
 * Filters a list of tables based on the current user's role:
 * - Admin sees all tables.
 * - Regular users & guests see only tables where they are a registered member.
 */
export function filterTablesForUser(
  tables: SavedTableSummary[],
  user: UserSession
): SavedTableSummary[] {
  if (user.role === 'admin') {
    return tables;
  }
  return tables.filter((t) => {
    if (!t.members || t.members.length === 0) {
      return false;
    }
    return t.members.some((m) => m.userId === user.id && m.seat !== 'spectator');
  });
}

export const getUserTables = filterTablesForUser;

/**
 * Returns true if the table is a browser-local hotseat game (not hosted on the multiplayer server).
 */
export function isTableLocalGame(
  table: Partial<SavedTableSummary> | { id?: string; isLocalGame?: boolean } | null | undefined
): boolean {
  if (!table) return false;
  return Boolean(
    table.isLocalGame ||
      (typeof table.id === 'string' && (table.id.startsWith('local-') || table.id.startsWith('local_')))
  );
}

/**
 * Determines whether the given user is allowed to delete a table:
 * - Browser-local hotseat games can be deleted by any user on that browser.
 * - Online multiplayer tables stored on the server can only be deleted by an admin.
 */
export function canUserDeleteTable(
  table: Partial<SavedTableSummary> | { id?: string; isLocalGame?: boolean } | null | undefined,
  user: Pick<UserSession, 'role'> | null | undefined
): boolean {
  if (!table) return false;
  if (isTableLocalGame(table)) return true;
  return user?.role === 'admin';
}

/**
 * Returns the personal tables shown in "My Games" / "My Tables":
 * - Any browser-local hotseat games on this device
 * - Online multiplayer tables where the logged-in user holds a seat (excluding invalid guest-created online tables)
 */
export function getPersonalTablesForUser(
  tables: SavedTableSummary[],
  user: UserSession
): SavedTableSummary[] {
  if (user.role === 'guest') {
    return tables.filter((t) => isTableLocalGame(t));
  }
  const memberIds = new Set(filterTablesForUser(tables, user).map((t) => t.id));
  return tables.filter(
    (t) => isTableLocalGame(t) || (!isGuestCreatedOnlineTable(t) && memberIds.has(t.id))
  );
}

export type TableStatusCategory = 'need_players' | 'running' | 'done';

/**
 * Returns the set of occupied player seats (0-indexed) for a table.
 */
export function getTableOccupiedSeats(table: SavedTableSummary): Set<number> {
  const occupied = new Set<number>();
  const pCount = table.playerCount || (table as any).players?.length || 2;
  if (Array.isArray(table.members)) {
    for (const m of table.members) {
      if (!m || m.seat === 'spectator') continue;
      if (m.seat === 'all') {
        for (let i = 0; i < pCount; i++) occupied.add(i);
      } else if (typeof m.seat === 'number' && m.seat >= 0 && m.seat < pCount) {
        occupied.add(m.seat);
      }
    }
  }
  return occupied;
}

/**
 * Categorizes a table into:
 * - 'need_players': Game not over and has 1 or more open player seats
 * - 'running': Game not over and all player seats are occupied
 * - 'done': Game is completed (phase === 'GAME_OVER')
 */
export function getTableStatusCategory(table: SavedTableSummary): TableStatusCategory {
  if (table.phase === 'GAME_OVER') {
    return 'done';
  }
  if ((table as any).isGameStarted === false) {
    return 'need_players';
  }
  const occupied = getTableOccupiedSeats(table);
  const pCount = table.playerCount || (table as any).players?.length || 2;
  if (
    !table.isLocalGame &&
    table.phase === 'DRAFT_PHASE' &&
    (table.round || 1) <= 1 &&
    ((table as any).replayStepsCount || 0) <= 1 &&
    occupied.size < pCount
  ) {
    return 'need_players';
  }
  if ((table as any).isGameStarted === true) {
    return 'running';
  }
  if (table.round > 1 || ((table as any).replayStepsCount && (table as any).replayStepsCount > 1)) {
    return 'running';
  }
  if (occupied.size < pCount) {
    return 'need_players';
  }
  return 'running';
}

/**
 * Checks if it is currently the specified user's turn to take an action at this table.
 */
export function isPlayerTurnAtTable(
  table: SavedTableSummary,
  user: UserSession | null
): boolean {
  if (!user || !table) return false;
  if (table.phase === 'GAME_OVER') return false;
  if (table.isGameStarted === false) return false;
  if (getTableStatusCategory(table) === 'need_players') return false;

  const myMembership = (table.members || []).find((m) => m.userId === user.id && m.seat !== 'spectator');
  if (!myMembership) return false;

  const mySeat = myMembership.seat;
  if (mySeat === 'all') {
    return true; // Admin in hotseat mode controls all active seats
  }
  if (typeof mySeat !== 'number' || mySeat < 0) {
    return false; // Spectator or unassigned seat
  }

  // 1. If a diplomatic proposal or combat/phase decision is pending in stateJson, that target player must act first
  if (table.stateJson) {
    try {
      const parsed = JSON.parse(table.stateJson);
      if (parsed.pendingDiplomacyProposal?.targetId) {
        const dIdx = parsed.players?.findIndex((p: any) => p.id === parsed.pendingDiplomacyProposal.targetId);
        if (typeof dIdx === 'number' && dIdx >= 0) {
          return dIdx === mySeat;
        }
      }
      if (table.phase === 'COMBAT_PHASE' && parsed.combat?.activePlayerId) {
        const cIdx = parsed.players?.findIndex((p: any) => p.id === parsed.combat.activePlayerId);
        if (typeof cIdx === 'number' && cIdx >= 0) {
          return cIdx === mySeat;
        }
      }
      const sameTimeline =
        (!table.phase || parsed.phase === table.phase) &&
        (!table.round || (Number(parsed.round) || 1) === table.round);
      if (sameTimeline && hasAuthoritativeStateTurnOverride(parsed)) {
        const effectiveSeat = getEffectiveDecisionSeat(parsed);
        if (effectiveSeat >= 0) {
          return effectiveSeat === mySeat;
        }
      }
    } catch {}
  }

  // 2. If activePlayerIndex is directly stored on summary
  if (typeof table.activePlayerIndex === 'number') {
    return table.activePlayerIndex === mySeat;
  }

  // 3. If stateJson is available, read active player index from state
  if (table.stateJson) {
    try {
      const parsed = JSON.parse(table.stateJson);
      const effectiveFromState = getEffectiveDecisionSeat(parsed);
      let effectiveSeat = effectiveFromState >= 0 ? effectiveFromState : parsed.activePlayerIndex;
      if (parsed.phase === 'COMBAT_PHASE' && parsed.combat?.activePlayerId) {
        const cIdx = parsed.players?.findIndex((p: any) => p.id === parsed.combat.activePlayerId);
        if (typeof cIdx === 'number' && cIdx >= 0) effectiveSeat = cIdx;
      }
      if (typeof effectiveSeat === 'number') {
        return effectiveSeat === mySeat;
      }
    } catch {}
  }

  // 3. Fallback: compare activePlayerName with playerNames[mySeat]
  if (table.activePlayerName && Array.isArray(table.playerNames) && table.playerNames[mySeat]) {
    const seatPlayerName = table.playerNames[mySeat].trim().toLowerCase();
    const cleanActive = table.activePlayerName.trim().toLowerCase();
    return seatPlayerName.includes(cleanActive) || cleanActive.includes(seatPlayerName.split(' ')[0]);
  }

  return false;
}

/**
 * Retrieves the array of active expansion IDs for a table summary.
 * Checks both table.expansions and parses table.stateJson fallback.
 */
export function getTableExpansions(table: SavedTableSummary): string[] {
  if (Array.isArray(table.expansions) && table.expansions.length > 0) {
    return table.expansions;
  }
  if (table.stateJson) {
    try {
      const parsed = JSON.parse(table.stateJson);
      if (Array.isArray(parsed.expansions)) return parsed.expansions;
    } catch {}
  }
  return table.expansions || [];
}

export interface SeatDisplayInfo {
  seatNumber: number;
  playerName: string;
  factionName: string;
  isDrafting: boolean;
  isOccupied: boolean;
  isMySeat: boolean;
  occupant?: TableMember;
}

/**
 * Returns structured information for every seat of a table for display in the lobby.
 * Reports seat number, player faction (or still drafting), and player name (Bug 221).
 */
export function getTableSeatsInfo(table: SavedTableSummary, currentUserId?: string): SeatDisplayInfo[] {
  let parsedState: any = null;
  if (table.stateJson) {
    try {
      parsedState = JSON.parse(table.stateJson);
    } catch {}
  }

  const pCount = table.playerCount || parsedState?.players?.length || 2;
  const isDraftMode = Boolean(parsedState?.isDraftMode);
  const isWaitingToStart = getTableStatusCategory(table) === 'need_players';

  return Array.from({ length: pCount }).map((_, sIdx) => {
    const occupant = (table.members || []).find((m) => m.seat === sIdx);
    const parsedPlayer = parsedState?.players?.[sIdx];
    const isOccupied = !table.isLocalGame && Boolean(occupant);
    const isMySeat = Boolean(!table.isLocalGame && occupant && currentUserId && occupant.userId === currentUserId);

    let playerName = occupant?.name || occupant?.username || parsedPlayer?.name || `Player ${sIdx + 1}`;
    if (!isOccupied && !parsedPlayer) {
      playerName = 'Open Seat';
    }

    let factionName = '';
    let isDrafting = false;

    if (parsedPlayer) {
      const isUnassigned =
        !parsedPlayer.faction ||
        parsedPlayer.faction.id === 'unassigned' ||
        parsedPlayer.faction.id === 'drafting' ||
        !parsedPlayer.faction.name ||
        parsedPlayer.faction.name.toLowerCase().includes('unassigned');
      if (parsedPlayer.factionDrafted === false || isUnassigned) {
        if (!isWaitingToStart) {
          isDrafting = true;
          factionName = 'Still drafting';
        }
      } else if (parsedPlayer.faction?.name) {
        factionName = parsedPlayer.faction.name;
      }
    }

    if (!factionName) {
      const rawName = table.playerNames?.[sIdx];
      if (rawName) {
        const match = rawName.match(/\(([^)]*)\)/);
        if (match && match[1] && match[1].trim()) {
          const inParen = match[1].trim();
          if (
            inParen.toLowerCase().includes('draft') ||
            inParen.toLowerCase().includes('unassigned') ||
            /^player\s*\d+$/i.test(inParen)
          ) {
            if (!isWaitingToStart) {
              isDrafting = true;
              factionName = 'Still drafting';
            }
          } else {
            factionName = inParen;
          }
        } else if (isDraftMode && !isWaitingToStart) {
          isDrafting = true;
          factionName = 'Still drafting';
        }
      } else if (isDraftMode && !isWaitingToStart) {
        isDrafting = true;
        factionName = 'Still drafting';
      }
    }

    if (!factionName) {
      if (isWaitingToStart) {
        factionName = isOccupied ? 'Seated' : 'Open';
      } else {
        factionName = isOccupied ? 'Still drafting' : 'Open';
        if (isOccupied) isDrafting = true;
      }
    }

    return {
      seatNumber: sIdx + 1,
      playerName,
      factionName,
      isDrafting,
      isOccupied,
      isMySeat,
      occupant,
    };
  });
}



