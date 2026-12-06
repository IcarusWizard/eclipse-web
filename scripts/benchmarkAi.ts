/**
 * Headless AI Benchmark: Compare AI difficulty tiers (`hard`, `normal`, `easy`)
 *
 * Usage:
 *   bun run scripts/benchmarkAi.ts --tierA=hard --tierB=normal --games=30 --players=4 --factions=terran
 */

import { createInitialGame } from '../src/engine/rules/setup';
import { computeCurrentScores, executeAction, validateAction } from '../src/engine/rules/gameReducer';
import {
  computeBotAction,
  getPriorityActorId,
  STANDARD_ALIEN_FACTION_IDS,
  TERRAN_FACTION_IDS,
} from '../src/engine/ai/terranBot';
import { BotDifficulty } from '../src/engine/types/player';
import { GameState } from '../src/engine/types/state';
import { GameAction } from '../src/engine/types/actions';

const MIXED_FACTION_IDS = [
  'terran_directorate',
  'orion_hegemony',
  'hydran_progress',
  'mechanema',
  'eridani_empire',
  'descendants_of_draco',
];

function parseDifficulty(val?: string): BotDifficulty | null {
  if (val === 'easy' || val === 'normal' || val === 'hard') return val;
  return null;
}

function parseCliArgs() {
  let games = 30;
  let players = 4;
  let factions: 'terran' | 'mixed' | 'aliens' = 'terran';
  let maxSteps = 4500;
  let tierA: BotDifficulty = 'hard';
  let tierB: BotDifficulty = 'normal';

  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--games=')) {
      const n = Number(arg.split('=')[1]);
      if (Number.isFinite(n) && n >= 1) games = Math.floor(n);
    } else if (arg.startsWith('--players=')) {
      const n = Number(arg.split('=')[1]);
      if (Number.isFinite(n) && n >= 2 && n <= 6) players = Math.floor(n);
    } else if (arg.startsWith('--factions=')) {
      const val = arg.split('=')[1];
      if (val === 'mixed' || val === 'terran' || val === 'aliens') factions = val;
    } else if (arg.startsWith('--max-steps=')) {
      const n = Number(arg.split('=')[1]);
      if (Number.isFinite(n) && n >= 500) maxSteps = Math.floor(n);
    } else if (arg.startsWith('--tierA=')) {
      const parsed = parseDifficulty(arg.split('=')[1]);
      if (parsed) tierA = parsed;
    } else if (arg.startsWith('--tierB=')) {
      const parsed = parseDifficulty(arg.split('=')[1]);
      if (parsed) tierB = parsed;
    }
  }
  return { games, players, factions, maxSteps, tierA, tierB };
}

interface TierStats {
  seats: number;
  wins: number; // Fractional credit for exact VP ties
  outrightWins: number;
  ties: number;
  totalVp: number;
  sectorsVp: number;
  repVp: number;
  ambassadorsVp: number;
  techsVp: number;
  monolithsVp: number;
  discoveriesVp: number;
  gcdsCaptures: number;
  bankruptcies: number;
  illegalActions: number;
  actionsTaken: number;
  totalBotMs: number;
  bestVp: number;
  bestBreakdown: {
    sectors: number;
    reputation: number;
    ambassadors: number;
    techs: number;
    monoliths: number;
    discoveries: number;
  } | null;
}

function emptyTierStats(): TierStats {
  return {
    seats: 0,
    wins: 0,
    outrightWins: 0,
    ties: 0,
    totalVp: 0,
    sectorsVp: 0,
    repVp: 0,
    ambassadorsVp: 0,
    techsVp: 0,
    monolithsVp: 0,
    discoveriesVp: 0,
    gcdsCaptures: 0,
    bankruptcies: 0,
    illegalActions: 0,
    actionsTaken: 0,
    totalBotMs: 0,
    bestVp: 0,
    bestBreakdown: null,
  };
}

interface FactionPerf {
  seats: number;
  totalVp: number;
  bestVp: number;
  wins: number;
  bankruptcies: number;
}

function runBenchmark() {
  const { games, players: playerCount, factions, maxSteps, tierA, tierB } = parseCliArgs();
  const basePool =
    factions === 'aliens'
      ? [...STANDARD_ALIEN_FACTION_IDS]
      : factions === 'mixed'
      ? MIXED_FACTION_IDS
      : [...TERRAN_FACTION_IDS];

  const stats: Record<BotDifficulty, TierStats> = {
    easy: emptyTierStats(),
    normal: emptyTierStats(),
    hard: emptyTierStats(),
  };
  const factionStats: Record<string, FactionPerf> = {};
  const ensureFaction = (fid: string): FactionPerf => {
    if (!factionStats[fid]) {
      factionStats[fid] = { seats: 0, totalVp: 0, bestVp: 0, wins: 0, bankruptcies: 0 };
    }
    return factionStats[fid]!;
  };

  let completedGames = 0;
  let deadlocks = 0;
  const benchStart = performance.now();

  for (let g = 0; g < games; g++) {
    const selectedFactions: string[] = [];
    const factionShift = Math.floor(g / 2);
    for (let i = 0; i < playerCount; i++) {
      selectedFactions.push(basePool[(i + factionShift) % basePool.length]!);
    }
    const botSeats = Array.from({ length: playerCount }, () => true);
    const botDifficulties: BotDifficulty[] = Array.from({ length: playerCount }, (_, idx) =>
      (idx + g) % 2 === 0 ? tierA : tierB
    );
    let state: GameState = createInitialGame(playerCount, selectedFactions, [], undefined, false, botSeats, botDifficulties);

    const seatDifficulty = new Map<string, BotDifficulty>();
    state.players.forEach((p, idx) => {
      const diff: BotDifficulty = botDifficulties[idx] ?? tierA;
      p.isBot = true;
      p.botDifficulty = diff;
      seatDifficulty.set(p.id, diff);
      stats[diff].seats += 1;
    });

    let steps = 0;
    let stuck = false;
    while (state.phase !== 'GAME_OVER' && steps < maxSteps) {
      steps += 1;
      const actorId = getPriorityActorId(state);
      if (!actorId) {
        stuck = true;
        break;
      }
      const actor = state.players.find((p) => p.id === actorId);
      const diff: BotDifficulty = (actor && seatDifficulty.get(actor.id)) || tierA;

      const t0 = performance.now();
      const action: GameAction | null = computeBotAction(state, actorId);
      const dt = performance.now() - t0;

      stats[diff].actionsTaken += 1;
      stats[diff].totalBotMs += dt;

      if (!action) {
        stuck = true;
        console.error(
          `[Game ${g + 1}] NULL action for ${diff} (${actor?.id}, elim=${actor?.isEliminated}) at step=${steps}, round=${state.round}, phase=${state.phase}, ` +
            `activeCombat=${state.activeCombat ? `${state.activeCombat.stage}@${state.activeCombat.sectorId}(pendingDmg=${Boolean(state.activeCombat.pendingDamageAssignment)})` : 'null'}, ` +
            `conquest=${state.pendingCombatConquest ? `${state.pendingCombatConquest.sectorId}(conf=${state.pendingCombatConquest.bombardmentSummary?.isPendingConfirm},tgt=${state.pendingCombatConquest.bombardmentSummary?.isPendingTargetSelection})` : 'null'}, ` +
            `disc=${Boolean(state.pendingDiscovery)}, rep=${Boolean(state.pendingReputationDraw)}, popRet=${state.pendingPopulationReturnChoices?.length || 0}, ambRet=${state.pendingAmbassadorCubeReturns?.length || 0}`
        );
        break;
      }
      if (action.type === 'ABANDON_SECTOR_BANKRUPTCY') {
        stats[diff].bankruptcies += 1;
        if (actor?.faction.id) {
          ensureFaction(`${diff}:${actor.faction.id}`).bankruptcies += 1;
        }
      }

      const check = validateAction(state, action);
      if (!check.valid) {
        stats[diff].illegalActions += 1;
        stuck = true;
        console.error(
          `[Game ${g + 1}] Illegal action by ${diff} (${actor?.name}) on step ${steps}: ${action.type} -> ${check.error}`
        );
        break;
      }

      const res = executeAction(state, action);
      if (!res.success) {
        stats[diff].illegalActions += 1;
        stuck = true;
        console.error(
          `[Game ${g + 1}] Failed executeAction by ${diff} (${actor?.name}) on step ${steps}: ${action.type} -> ${res.error}`
        );
        break;
      }
      state = res.newState;
    }

    if (state.phase !== 'GAME_OVER' || stuck) {
      deadlocks += 1;
      console.error(
        `[Game ${g + 1}] Deadlock/timeout at step ${steps} (round=${state.round}, phase=${state.phase}, priority=${getPriorityActorId(state)})`
      );
      continue;
    }

    completedGames += 1;
    const scoreSummary = state.finalScores || computeCurrentScores(state).scores;

    let maxVp = -Infinity;
    for (const p of state.players) {
      const total = scoreSummary[p.id]?.total ?? 0;
      if (total > maxVp) maxVp = total;
    }
    const winners = state.players.filter((p) => (scoreSummary[p.id]?.total ?? 0) === maxVp);

    const centerSector = state.sectors.find((s) => s.sectorNumber === 1 || (s.coord.q === 0 && s.coord.r === 0));
    if (centerSector?.discOwner && !centerSector.hasGCDS) {
      const holderDiff = seatDifficulty.get(centerSector.discOwner);
      if (holderDiff) stats[holderDiff].gcdsCaptures += 1;
    }

    for (const p of state.players) {
      const diff = seatDifficulty.get(p.id) || 'normal';
      const bd = scoreSummary[p.id];
      const fKey = `${diff}:${p.faction.id}`;
      const fEntry = ensureFaction(fKey);
      fEntry.seats += 1;
      if (bd) {
        fEntry.totalVp += bd.total;
        if (bd.total > fEntry.bestVp) fEntry.bestVp = bd.total;
        stats[diff].totalVp += bd.total;
        stats[diff].sectorsVp += bd.sectors;
        stats[diff].repVp += bd.reputation;
        stats[diff].ambassadorsVp += bd.ambassadors;
        stats[diff].techsVp += bd.techs;
        stats[diff].monolithsVp += bd.monoliths;
        stats[diff].discoveriesVp += bd.discoveries;
        if (!stats[diff].bestBreakdown || bd.total > stats[diff].bestVp) {
          stats[diff].bestVp = bd.total;
          stats[diff].bestBreakdown = {
            sectors: bd.sectors,
            reputation: bd.reputation,
            ambassadors: bd.ambassadors,
            techs: bd.techs,
            monoliths: bd.monoliths,
            discoveries: bd.discoveries,
          };
        }
      }
    }

    for (const w of winners) {
      const wDiff = seatDifficulty.get(w.id) || 'normal';
      stats[wDiff].wins += 1 / winners.length;
      ensureFaction(`${wDiff}:${w.faction.id}`).wins += 1 / winners.length;
      if (winners.length === 1) stats[wDiff].outrightWins += 1;
      else stats[wDiff].ties += 1;
    }
  }

  const totalSec = ((performance.now() - benchStart) / 1000).toFixed(2);
  console.log(`\n=== Eclipse AI Benchmark (${completedGames}/${games} completed games, ${playerCount}P, ${factions}) in ${totalSec}s ===`);
  console.log(`Deadlocks / Timeouts: ${deadlocks}`);

  const printTier = (label: string, s: TierStats) => {
    const seats = Math.max(1, s.seats);
    const gamesCount = Math.max(1, completedGames);
    const winPct = ((s.wins / gamesCount) * 100).toFixed(1);
    const avgVp = (s.totalVp / seats).toFixed(2);
    const msPerAct = (s.totalBotMs / Math.max(1, s.actionsTaken)).toFixed(2);
    const peakBd = s.bestBreakdown
      ? `(sec=${s.bestBreakdown.sectors}, rep=${s.bestBreakdown.reputation}, amb=${s.bestBreakdown.ambassadors}, tech=${s.bestBreakdown.techs}, mono=${s.bestBreakdown.monoliths}, disc=${s.bestBreakdown.discoveries})`
      : '';
    console.log(
      `\n[${label.toUpperCase()}]` +
        `\n  Win Share:      ${winPct}% (${s.wins.toFixed(1)}/${completedGames}, outright=${s.outrightWins}, ties=${s.ties})` +
        `\n  Avg Total VP:   ${avgVp}  (sec=${(s.sectorsVp / seats).toFixed(1)}, rep=${(s.repVp / seats).toFixed(1)}, amb=${(s.ambassadorsVp / seats).toFixed(1)}, tech=${(s.techsVp / seats).toFixed(1)}, mono=${(s.monolithsVp / seats).toFixed(1)}, disc=${(s.discoveriesVp / seats).toFixed(1)})` +
        `\n  Peak Total VP:  ${s.bestVp}  ${peakBd}` +
        `\n  GCDS Holds:     ${s.gcdsCaptures} | Bankruptcies: ${s.bankruptcies} | Illegal: ${s.illegalActions}` +
        `\n  Speed:          ${msPerAct} ms/action (${s.actionsTaken} actions total)`
    );
  };

  printTier(tierA, stats[tierA]);
  printTier(tierB, stats[tierB]);

  if (factions !== 'terran') {
    console.log('\nPer-Faction Performance Breakdown:');
    for (const fId of basePool) {
      const parts: string[] = [];
      for (const t of [tierA, tierB]) {
        const fs = factionStats[`${t}:${fId}`];
        if (fs && fs.seats > 0) {
          const avg = (fs.totalVp / fs.seats).toFixed(1);
          const win = ((fs.wins / fs.seats) * 100).toFixed(0);
          parts.push(`${t}: ${avg} VP (win ${win}%, peak ${fs.bestVp}, bk ${fs.bankruptcies})`);
        }
      }
      if (parts.length > 0) {
        console.log(`  ${fId.padEnd(22)} ${parts.join(' | ')}`);
      }
    }
  }

  const winAPct = (stats[tierA].wins / Math.max(1, completedGames)) * 100;
  const winBPct = (stats[tierB].wins / Math.max(1, completedGames)) * 100;
  const vpDiff = stats[tierA].totalVp / Math.max(1, stats[tierA].seats) - stats[tierB].totalVp / Math.max(1, stats[tierB].seats);
  const winDiff = winAPct - winBPct;
  const tierAMs = stats[tierA].totalBotMs / Math.max(1, stats[tierA].actionsTaken);
  const maxMsBudget = tierA === 'hard' ? 30 : 50;
  const minVpDelta = tierA === 'hard' ? 3.5 : 4;

  const capA = tierA.charAt(0).toUpperCase() + tierA.slice(1);
  const capB = tierB.charAt(0).toUpperCase() + tierB.slice(1);
  console.log(
    `\nSummary Delta (${capA} - ${capB}): Win Rate ${winDiff >= 0 ? '+' : ''}${winDiff.toFixed(1)}pp | Avg VP ${vpDiff >= 0 ? '+' : ''}${vpDiff.toFixed(2)} | ${capA} ms/act=${tierAMs.toFixed(2)}ms`
  );

  const passedCriteria =
    deadlocks === 0 &&
    stats[tierA].illegalActions === 0 &&
    stats[tierB].illegalActions === 0 &&
    tierAMs < maxMsBudget &&
    (winDiff >= 15 || vpDiff >= minVpDelta);
  console.log(`Acceptance Criteria Status: ${passedCriteria ? 'PASS' : 'NEEDS TUNING'}`);
  if (!passedCriteria) {
    process.exitCode = 1;
  }
}

runBenchmark();
