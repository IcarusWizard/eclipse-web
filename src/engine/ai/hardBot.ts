/**
 * Hard Level Heuristic & 2-Ply Search AI Bot for Eclipse: Second Dawn
 *
 * Capabilities:
 *  - Fast state cloning (stripping replay/logs/chat) + per-decision memoized Monte Carlo combat sim cache
 *  - 2-ply lookahead combo search (UPGRADE->MOVE, RESEARCH->BUILD, TRADE->RESEARCH/BUILD, BUILD->MOVE, Pulsar chains)
 *  - Zero-information-cheating (never inspects unrevealed sectorDecks or discoveryBag)
 *  - GCDS-killer blueprint targeting & Tech-Track VP bracket snowballing
 *  - Active 4+ player Ambassador Diplomacy (stateless round-scoped log anti-loop) & Traitor-aware betrayal pricing
 *  - Leader-bashing evaluation via `computeCurrentScores`
 *  - Branch-and-bound exact shield-aware combat damage assignment, combat setup sim choices, and tactical retreats
 */

import {
  GameState,
  CombatDamageAssignment,
  CombatRoll,
  PendingDamageAssignment,
} from '../types/state';
import { GameAction, MoveStep } from '../types/actions';
import { PlayerState } from '../types/player';
import { SectorTile, ShipType, PlanetSlot, DiscoveryTile } from '../types/galaxy';
import { ShipBlueprint } from '../types/blueprints';
import { Technology } from '../types/tech';
import { SHIP_PARTS, isSpiralPhase2 } from '../rules/partData';
import {
  calculateTechCost,
  getTechTrackVPForPlayer,
  isSingleTechLineFaction,
  getTechTrackMaxSlots,
  getTotalTechSlotsMax,
} from '../rules/techData';
import {
  calculatePlayerRoundSummary,
  getIncomeForTrack,
  getUpkeepForDiscs,
  getTradeRateForResource,
} from '../rules/economyEngine';
import {
  calculateBlueprintStats,
  getRemainingShipSupply,
  getBaseBuildItemCost,
  isShipBlueprintValid,
  getShiftPortSlotIndex,
} from '../rules/shipValidation';
import {
  areSectorsConnected,
  getExplorableHexes,
  findLegalExploreRotations,
  areCoordsEqual,
  getHexDistance,
} from '../rules/hexMath';
import {
  CombatUnit,
  buildCombatUnitsForSector,
  getSectorDefenderOwnerId,
  sortUnitsByInitiative,
  getCombatShipTypeGroups,
  getActiveCombatGroup,
  getPendingSpiralShiftPlayerId,
  getPendingDivineInspirationPlayerId,
  getEffectiveWeaponHitDamage,
  isAntimatterSplitterRoll,
} from '../rules/combatEngine';
import {
  runCombatSimulation,
  createDefaultSimulatorSide,
  SimulatorSideConfig,
  SimulationResult,
} from '../rules/combatSimulator';
import { getMaxReputationTilesForPlayer } from '../rules/setup';
import { NeutralShipType } from '../rules/neutralShips';
import {
  validateAction,
  executeAction,
  canColonizePlanetSlot,
  getColonizeColonyShipCost,
  getColonizablePlanetsForPlayer,
  computeReachableMoveDestinations,
  findValidClaimSequence,
  getEligibleRetreatSectors,
  playerHasWormholeGenerator,
  coexistsPeacefullyWithNeutralAncients,
  canSentinelRerollCombatDie,
  canExchangeAmbassadors,
  getTraitorTilePenalty,
  computeCurrentScores,
  validateBuildItems,
  getMaxResearchActivations,
  getMaxUpgradeActivations,
  getMaxBuildActivations,
  getEffectiveMoveActivationLimit,
  getMaxInfluenceActivations,
  getInfluenceColonyShipRefreshes,
} from '../rules/gameReducer';
import {
  getPriorityActorId,
  buildSafeFallbackAction,
  handleSharedCombatSetup,
  pickSharedBlockingAction,
  assessSectorMonolithSafety,
  assessStandingStance,
} from './terranBot';

const BASIC_PART_IDS = ['nuclear_source', 'nuclear_drive', 'electron_computer', 'hull', 'ion_cannon'] as const;

const SHIP_THREAT_WEIGHT: Record<string, number> = {
  gcds: 36,
  dreadnought: 22,
  starbase: 15,
  cruiser: 12,
  guardian: 13,
  ancient: 9,
  interceptor: 6,
  orbital: 2,
};

interface SimContext {
  cache: Map<string, SimulationResult>;
  freshSimsUsed: number;
  maxFreshSims: number;
}

const TECH_TRACK_DEPTH_CURVE = [0, 14, 32, 58, 90, 128, 174, 232] as const;

function createSimContext(maxFreshSims = 26): SimContext {
  return {
    cache: new Map(),
    freshSimsUsed: 0,
    maxFreshSims,
  };
}

function serializeSimSide(side: SimulatorSideConfig): string {
  const countsKey = Object.entries(side.shipCounts || {})
    .filter(([, c]) => (c || 0) > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  if (side.isNpc) {
    return `npc:${side.factionId}:${side.npcVariant || 'default'}:${countsKey}`;
  }
  const bpKeys = Object.entries(side.shipCounts || {})
    .filter(([, c]) => (c || 0) > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([st]) => {
      const bp = side.blueprints?.[st];
      if (!bp) return `${st}=none`;
      const sl = bp.slots.map((s) => s?.id || '_').join('.');
      const ext = (bp.externalParts || []).map((p) => p.id).join('.');
      return `${st}=${sl}+${ext}`;
    })
    .join(';');
  return `p:${side.factionId}:${side.hasAntimatterSplitter ? 1 : 0}:${countsKey}:${bpKeys}`;
}

function runCachedCombatSim(
  ctx: SimContext,
  attacker: SimulatorSideConfig,
  defenders: SimulatorSideConfig[],
  iterations = 32,
  activeExpansions?: string[],
  allowIllegal = false
): SimulationResult | null {
  const key = `${serializeSimSide(attacker)}__VS__${defenders.map(serializeSimSide).join('|')}`;
  const cached = ctx.cache.get(key);
  if (cached) return cached;

  if (ctx.freshSimsUsed >= ctx.maxFreshSims) {
    return null;
  }
  ctx.freshSimsUsed += 1;
  const res = runCombatSimulation(attacker, defenders, iterations, {
    allowIllegalBlueprints: allowIllegal,
    activeExpansions,
  });
  ctx.cache.set(key, res);
  return res;
}

function clonePlayer(player: PlayerState): PlayerState {
  return JSON.parse(JSON.stringify(player)) as PlayerState;
}

/**
 * Strips heavy replay/log/chat arrays before simulating `executeAction` lookahead steps.
 */
function cloneStateForPlanning(state: GameState): GameState {
  return {
    ...state,
    log: [],
    replaySteps: [],
    chatMessages: [],
    pendingActionConfirmation: null,
  };
}

function getNetNeutralAncients(sector: SectorTile): number {
  return Math.max(
    sector.ancientsCount || 0,
    (sector.ships || []).filter((s) => s.ownerId === 'ancient').length
  );
}

function hasResearch(player: PlayerState, techId: string): boolean {
  return player.techTrack.researched.some((t) => t.id === techId);
}

function getOwnedSectors(state: GameState, playerId: string): SectorTile[] {
  return state.sectors.filter((s) => s.discOwner === playerId);
}

function getProjectedMoneyAfterDiscs(
  player: PlayerState,
  discsSpent: number,
  moneySpent = 0
): { moneyIncome: number; upkeepAfter: number; projectedMoney: number } {
  const moneyIncome = getIncomeForTrack(player.population.money.cubesOnBoard);
  const discsAfter = Math.max(0, player.influenceTrack.discsOnTrack - discsSpent);
  const upkeepAfter = getUpkeepForDiscs(discsAfter);
  return {
    moneyIncome,
    upkeepAfter,
    projectedMoney: player.resources.money - moneySpent + moneyIncome - upkeepAfter,
  };
}

function getTradeableMoneyReserve(
  player: PlayerState,
  spentScience = 0,
  spentMaterials = 0
): number {
  const sciRate = getTradeRateForResource(player, 'science');
  const matRate = getTradeRateForResource(player, 'material');
  const availSci = Math.max(0, player.resources.science - spentScience);
  const availMat = Math.max(0, player.resources.materials - spentMaterials);
  const fromSci = Math.floor(availSci / sciRate.spend) * sciRate.receive;
  const fromMat = Math.floor(availMat / matRate.spend) * matRate.receive;
  return fromSci + fromMat;
}

function getTradeReserveCap(
  player: PlayerState,
  state?: GameState,
  highValueAction = false
): number | undefined {
  if (!state || state.round >= (state.maxRounds || 8) - 1) return undefined;
  const worstSpend = Math.max(
    getTradeRateForResource(player, 'material').spend,
    getTradeRateForResource(player, 'science').spend
  );
  if (worstSpend >= 4) return highValueAction ? 1 : 0;
  if (worstSpend === 3) return highValueAction ? 2 : 1;
  return undefined;
}

function canAffordExtraDiscSafely(
  player: PlayerState,
  discsSpent = 1,
  minPostMoney = 0,
  allowTradeReserve = true,
  spentRes?: { money?: number; science?: number; materials?: number },
  state?: GameState,
  maxTradeCredits?: number
): boolean {
  if (player.influenceTrack.discsOnTrack < discsSpent) return false;
  const { projectedMoney } = getProjectedMoneyAfterDiscs(player, discsSpent, spentRes?.money || 0);
  if (projectedMoney >= minPostMoney) return true;
  if (!allowTradeReserve) return false;
  // Verify post-spend resources still cover Upkeep cleanly (respecting tradeRatio cap before endgame)
  const rawReserve = getTradeableMoneyReserve(
    player,
    spentRes?.science || 0,
    spentRes?.materials || 0
  );
  const cap =
    maxTradeCredits !== undefined
      ? (state && state.round >= (state.maxRounds || 8) - 1 ? undefined : maxTradeCredits)
      : getTradeReserveCap(player, state, false);
  const postTradeReserve = cap !== undefined ? Math.min(rawReserve, cap) : rawReserve;
  return projectedMoney + postTradeReserve >= Math.max(0, minPostMoney);
}

/**
 * Checks whether claiming `sector` remains solvent after immediately colonizing its open planets
 * with available ready Colony Ships (crucial for claiming 2-planet tiles with tight starting money).
 */
function canAffordSectorClaimAfterColonize(
  player: PlayerState,
  sector: SectorTile,
  discsSpent = 1,
  minPostMoney = 0,
  state?: GameState
): boolean {
  const highCap = getTradeReserveCap(player, state, true);
  if (canAffordExtraDiscSafely(player, discsSpent, minPostMoney, true, undefined, state, highCap)) return true;
  if (player.influenceTrack.discsOnTrack < discsSpent || player.colonyShips.ready <= 0) return false;

  const simPlayer = clonePlayer(player);
  const openPlanets = sector.planets.filter((p) => !p.colonizedBy);
  // Colonize money / wild / orbital slots first to project immediate income jump
  openPlanets.sort((a, b) => {
    const scoreA = a.resource === 'money' ? 3 : a.isOrbital || a.resource === 'any' ? 2 : 0;
    const scoreB = b.resource === 'money' ? 3 : b.isOrbital || b.resource === 'any' ? 2 : 0;
    return scoreB - scoreA;
  });

  for (const p of openPlanets) {
    if (simPlayer.colonyShips.ready <= 0) break;
    const prefRes: 'money' | 'science' | 'material' | null =
      p.isOrbital || p.resource === 'any'
        ? simPlayer.population.money.cubesOnBoard > 0
          ? 'money'
          : null
        : p.resource === 'money'
        ? 'money'
        : null;
    if (!prefRes || simPlayer.population[prefRes].cubesOnBoard <= 0) continue;
    if (!canColonizePlanetSlot(simPlayer, p, prefRes).canColonize) continue;
    const cost = getColonizeColonyShipCost(simPlayer, p, prefRes);
    if (simPlayer.colonyShips.ready < cost) continue;
    simPlayer.colonyShips.ready -= cost;
    simPlayer.population[prefRes].cubesOnBoard = Math.max(0, simPlayer.population[prefRes].cubesOnBoard - 1);
  }

  return canAffordExtraDiscSafely(simPlayer, discsSpent, minPostMoney, true, undefined, state, highCap);
}

/**
 * Simulates taking all beneficial free COLONIZE moves on a cloned planning state so ply-1/2
 * evaluation immediately prices newly unlocked planet cubes and income threshold jumps.
 */
function applyFreeColonizationsForEval(state: GameState, playerId: string): void {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.isEliminated || player.colonyShips.ready <= 0) return;
  for (let guard = 0; guard < 6 && player.colonyShips.ready > 0; guard++) {
    const targets = getColonizablePlanetsForPlayer(state, playerId);
    if (targets.length === 0) break;
    let bestTarget: { sectorId: string; planetIndex: number; res: 'money' | 'science' | 'material'; score: number } | null = null;
    const summary = calculatePlayerRoundSummary(player);
    for (const t of targets) {
      const sec = state.sectors.find((s) => s.id === t.sectorId);
      const planet = sec?.planets[t.planetIndex];
      if (!sec || !planet) continue;
      const res = getBestColonizableResource(state, player, planet);
      if (!res) continue;
      const cost = getColonizeColonyShipCost(player, planet, res);
      if (player.colonyShips.ready < cost) continue;
      const gain = getMarginalIncomeGain(player, res);
      const sc =
        gain * 10 +
        (res === 'money' && (summary.projectedMoney < 2 || summary.income.money <= 2 || (player.faction.tradeRatio || 2) >= 4)
          ? 75
          : res === 'material' && summary.income.materials <= 2
          ? 48
          : res === 'material' && summary.income.materials <= 4
          ? 38
          : res === 'science' && summary.income.science <= 4
          ? 32
          : 14);
      if (!bestTarget || sc > bestTarget.score) {
        bestTarget = { sectorId: t.sectorId, planetIndex: t.planetIndex, res, score: sc };
      }
    }
    if (!bestTarget) break;
    const sec = state.sectors.find((s) => s.id === bestTarget.sectorId)!;
    const planet = sec.planets[bestTarget.planetIndex]!;
    const cost = getColonizeColonyShipCost(player, planet, bestTarget.res);
    planet.colonizedBy = playerId;
    planet.colonizedResource = bestTarget.res;
    player.colonyShips.ready = Math.max(0, player.colonyShips.ready - cost);
    player.population[bestTarget.res].cubesOnBoard = Math.max(0, player.population[bestTarget.res].cubesOnBoard - 1);
  }
}

function getMarginalIncomeGain(player: PlayerState, resource: 'money' | 'science' | 'material'): number {
  const cur = player.population[resource].cubesOnBoard;
  if (cur <= 0) return -100;
  return getIncomeForTrack(cur - 1) - getIncomeForTrack(cur);
}

function getBestColonizableResource(
  state: GameState,
  player: PlayerState,
  planet: PlanetSlot
): 'money' | 'science' | 'material' | null {
  const candidates: ('money' | 'science' | 'material')[] =
    planet.isOrbital
      ? ['money', 'science']
      : planet.resource === 'any'
      ? ['money', 'science', 'material']
      : [planet.resource as 'money' | 'science' | 'material'];

  const summary = calculatePlayerRoundSummary(player);
  const moneyIncome = summary.income.money;
  const matIncome = summary.income.materials;
  const sciIncome = summary.income.science;
  const moneySurplus = moneyIncome - summary.upkeep;
  const remRounds = Math.max(0, state.maxRounds - state.round);
  let bestRes: 'money' | 'science' | 'material' | null = null;
  let bestScore = -Infinity;

  for (const res of candidates) {
    if (player.population[res].cubesOnBoard <= 0) continue;
    if (!canColonizePlanetSlot(player, planet, res).canColonize) continue;

    const gain = getMarginalIncomeGain(player, res);
    let score = gain * (8 + remRounds * 1.6);
    if (res === 'money') {
      if (summary.projectedMoney < 0) score += 85;
      else if (summary.projectedMoney < 2) score += 44;
      else if (moneyIncome <= 2 || (player.faction.tradeRatio || 2) >= 4) score += 36;
      else if (moneyIncome < 8) score += 28;
      else if (moneySurplus < 3) score += 24;
      else if (moneyIncome >= 10) score += 6;
      else score += 14;
    } else if (res === 'material') {
      score +=
        (matIncome <= 2 ? 52 : matIncome <= 4 ? 44 : matIncome <= 8 ? 28 : 18) +
        (hasResearch(player, 'monolith') ? 14 : 0);
    } else {
      score += sciIncome <= 4 ? 36 : sciIncome <= 8 ? 24 : remRounds <= 1 ? 8 : 16;
    }

    if (score > bestScore) {
      bestScore = score;
      bestRes = res;
    }
  }

  return bestRes;
}

function getOwnedUncolonizedAdvancedCounts(state: GameState, player: PlayerState): {
  money: number;
  science: number;
  material: number;
  any: number;
} {
  const counts = { money: 0, science: 0, material: 0, any: 0 };
  for (const sec of state.sectors) {
    if (sec.discOwner !== player.id) continue;
    for (const p of sec.planets) {
      if (p.colonizedBy || !p.isAdvanced) continue;
      if (p.resource === 'money') counts.money += 1;
      else if (p.resource === 'science') counts.science += 1;
      else if (p.resource === 'material') counts.material += 1;
      else if (p.resource === 'any') counts.any += 1;
    }
  }
  return counts;
}

function getUnlockedPartIds(player: PlayerState): string[] {
  const set = new Set<string>(BASIC_PART_IDS);
  for (const t of player.techTrack.researched) {
    if (t.unlocksPartId && SHIP_PARTS[t.unlocksPartId]) {
      set.add(t.unlocksPartId);
    }
  }
  for (const ancientId of player.unlockedAncientParts || []) {
    if (SHIP_PARTS[ancientId]) {
      set.add(ancientId);
    }
  }
  return Array.from(set);
}

function getWeaponDamageExpectation(bp: ShipBlueprint, computerBonus: number, targetShield = 0): number {
  let expectedDmg = 0;
  let missileDmg = 0;
  for (const sl of bp.slots) {
    if (!sl?.dice) continue;
    for (const d of sl.dice) {
      if (d.color === 'purple') {
        expectedDmg += d.count * 1.35;
        continue;
      }
      const neededRaw = Math.max(2, Math.min(6, 6 - computerBonus + targetShield));
      const pHit = (7 - neededRaw) / 6;
      const dmg = d.count * d.damagePerHit * pHit;
      if (d.isMissile) missileDmg += dmg;
      else expectedDmg += dmg;
    }
  }
  return expectedDmg + missileDmg * 0.85;
}

function evaluateBlueprintCombatHeuristic(
  bp: ShipBlueprint,
  stats: ReturnType<typeof calculateBlueprintStats>,
  shipType: ShipType,
  targetShield = 0
): number {
  let totalWeaponDice = 0;
  for (const sl of bp.slots) {
    if (sl?.dice) {
      for (const d of sl.dice) totalWeaponDice += d.count;
    }
  }
  if (totalWeaponDice === 0 && shipType !== 'orbital') {
    return -50;
  }
  const cannonScore = getWeaponDamageExpectation(bp, stats.computerBonus, targetShield) * 15;
  const hullScore = stats.totalHull * 8;
  const shieldScore = stats.shieldBonus * 9.5;
  const compScore = Math.min(4, stats.computerBonus) * 4.8 + Math.max(0, stats.computerBonus - 4) * 1.0;
  const initScore = stats.totalInitiative * 2.4;
  const driveScore = shipType === 'starbase' || shipType === 'orbital' ? 0 : Math.min(3, stats.totalDriveSpeed) * 4.5;
  const regenScore = (stats.hasMorphShield ? 7 : 0) + (stats.hasRegenerativeHull ? 6 : 0);
  const powerSurplus = Math.min(2, Math.max(0, stats.totalPowerProduced - stats.totalPowerConsumed)) * 0.4;
  return cannonScore + hullScore + shieldScore + compScore + initScore + driveScore + regenScore + powerSurplus;
}

function buildEnemySidesForSectorSim(
  state: GameState,
  sector: SectorTile,
  playerId: string,
  excludeAncients = false
): { defenders: SimulatorSideConfig[]; enemyValue: number; isNeutralOnly: boolean; defenderOwnerIds: string[] } {
  const defenders: SimulatorSideConfig[] = [];
  const defenderOwnerIds: string[] = [];
  let enemyValue = 0;
  let hasPlayerEnemy = false;

  const neutralAncients = excludeAncients ? 0 : getNetNeutralAncients(sector);
  if (neutralAncients > 0) {
    defenders.push(
      createDefaultSimulatorSide('ancient', {
        isNpc: true,
        npcVariant: state.neutralShipBlueprints?.ancient || 'default',
        shipCounts: { ancient: neutralAncients },
      })
    );
    defenderOwnerIds.push('ancient');
    enemyValue += neutralAncients * 9;
  }

  const guardians = (sector.ships || []).filter((s) => s.ownerId === 'guardian' || s.type === 'guardian').length;
  if (guardians > 0) {
    defenders.push(
      createDefaultSimulatorSide('guardian', {
        isNpc: true,
        npcVariant: state.neutralShipBlueprints?.guardian || 'default',
        shipCounts: { guardian: guardians },
      })
    );
    defenderOwnerIds.push('guardian');
    enemyValue += guardians * 15;
  }

  if (sector.hasGCDS || (sector.ships || []).some((s) => s.ownerId === 'gcds' || s.type === 'gcds')) {
    defenders.push(
      createDefaultSimulatorSide('gcds', {
        isNpc: true,
        npcVariant: state.neutralShipBlueprints?.gcds || 'default',
        shipCounts: { gcds: 1 },
      })
    );
    defenderOwnerIds.push('gcds');
    enemyValue += 34;
  }

  const enemyPlayerIds = Array.from(
    new Set(
      (sector.ships || [])
        .filter((s) => s.ownerId !== playerId && !['ancient', 'guardian', 'gcds'].includes(s.ownerId))
        .map((s) => s.ownerId)
    )
  );

  for (const eid of enemyPlayerIds) {
    const enemyPlayer = state.players.find((p) => p.id === eid);
    if (!enemyPlayer) continue;
    hasPlayerEnemy = true;
    defenderOwnerIds.push(eid);
    const counts: Record<string, number> = {};
    for (const s of sector.ships.filter((sh) => sh.ownerId === eid)) {
      counts[s.type] = (counts[s.type] || 0) + 1;
      enemyValue += SHIP_THREAT_WEIGHT[s.type] || 8;
    }
    defenders.push({
      factionId: enemyPlayer.faction.id,
      name: enemyPlayer.name,
      isNpc: false,
      shipCounts: counts,
      blueprints: enemyPlayer.blueprints,
      hasAntimatterSplitter: hasResearch(enemyPlayer, 'antimatter_splitter'),
    });
  }

  return { defenders, enemyValue, isNeutralOnly: !hasPlayerEnemy, defenderOwnerIds };
}

function getAvailablePulsarsForPlayer(state: GameState, playerId: string): { sector: SectorTile; currentSlot: string }[] {
  const result: { sector: SectorTile; currentSlot: string }[] = [];
  for (const sec of state.sectors) {
    if (
      Boolean(sec.isPulsar) &&
      !sec.isSupernovaExploded &&
      sec.discOwner === playerId &&
      !state.galacticEvents?.pulsars?.[sec.id]?.activatedThisRound
    ) {
      const currentSlot = state.galacticEvents?.pulsars?.[sec.id]?.currentSlot || sec.pulsarSlot || 'move';
      result.push({ sector: sec, currentSlot });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Full Strategic State Evaluator
// ---------------------------------------------------------------------------

function evaluateHardGameState(
  state: GameState,
  playerId: string,
  simCtx: SimContext,
  originalState?: GameState
): number {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.isEliminated) return -10000;

  const { scores } = computeCurrentScores(state);
  const myScore = scores[playerId]?.total ?? 0;
  const standing = assessStandingStance(state, player);

  // Compute leader & quadratic rival pressure (so stealing VP from the #1 leader strictly dominates hitting a #4 trailer)
  const rivals = state.players.filter((p) => p.id !== playerId && !p.isEliminated);
  const rivalVps = rivals.map((r) => ({ id: r.id, vp: scores[r.id]?.total ?? 0 }));
  const topRivalVp = rivalVps.length > 0 ? Math.max(...rivalVps.map((r) => r.vp)) : 0;

  const remRounds = Math.max(0, state.maxRounds - state.round);
  const activeCount = state.players.filter((p) => !p.isEliminated).length;
  const isTwoPlayer = activeCount === 2;
  const vpWeight = state.round >= state.maxRounds ? 48 : state.round === state.maxRounds - 1 ? 30 : state.round >= 5 ? 18 : 11;
  const rivalLeadWeight = isTwoPlayer
    ? vpWeight * 0.85
    : state.round >= state.maxRounds
    ? 28
    : state.round === state.maxRounds - 1
    ? 16
    : state.round >= 5
    ? 9
    : 2.5;

  let evalScore = myScore * vpWeight - topRivalVp * rivalLeadWeight;
  if (rivalVps.length > 1) {
    const weightedRivalSum = rivalVps.reduce(
      (sum, r) => sum + r.vp * (r.vp >= topRivalVp ? 1.5 : 0.4),
      0
    );
    evalScore -= weightedRivalSum * (rivalLeadWeight * 0.25);
  }

  // 1. Economic engine + zero-bankruptcy discipline
  const summary = calculatePlayerRoundSummary(player);
  const tradeReserve = getTradeableMoneyReserve(player);
  const effectiveBalance = summary.projectedMoney + tradeReserve;

  const worstSpend = Math.max(
    getTradeRateForResource(player, 'material').spend,
    getTradeRateForResource(player, 'science').spend
  );
  if (summary.projectedMoney < 0) {
    if (effectiveBalance < 0) {
      evalScore -=
        state.round >= state.maxRounds
          ? 36 + Math.abs(effectiveBalance) * 6
          : 110 + Math.abs(effectiveBalance) * 28;
    } else {
      const baseDefPen = state.round >= state.maxRounds ? 8 : worstSpend >= 4 ? 44 : worstSpend >= 3 ? 34 : 28;
      const perDefPen = state.round >= state.maxRounds ? 3 : worstSpend >= 4 ? 14 : worstSpend >= 3 ? 9 : 6;
      evalScore -= baseDefPen + Math.abs(summary.projectedMoney) * perDefPen;
    }
  } else {
    const bufferCap = player.faction.id === 'eridani_empire' && remRounds >= 3 ? 18 : 8;
    evalScore += Math.min(bufferCap, summary.projectedMoney) * 1.4;
  }

  // Discourage burning starting treasury down on heavy upkeep early (e.g., Eridani 11-disc trap)
  if (remRounds >= 3 && summary.projectedMoney >= 0 && player.resources.money >= 8) {
    const cashBurn = Math.max(0, summary.upkeep - summary.income.money);
    if (cashBurn > 6) {
      evalScore -= (cashBurn - 6) * (remRounds >= 5 ? 4.5 : 2.5);
    }
  }

  evalScore +=
    Math.min(14, summary.income.money) * (remRounds >= 1 ? 3.5 + remRounds * 0.7 : 0.6) +
    Math.max(0, summary.income.money - 14) * 0.8;
  evalScore +=
    summary.income.materials * (remRounds >= 1 ? 3.5 + remRounds * 0.8 : 1.2) -
    (summary.income.materials <= 4 && remRounds >= 2 ? 14 : 0);
  evalScore += summary.income.science * (remRounds >= 1 ? 3.1 + remRounds * 0.75 : 0.5);
  evalScore += Math.min(8, player.resources.materials) * (hasResearch(player, 'monolith') ? 2.4 : 1.3);
  evalScore += Math.min(8, player.resources.science) * (remRounds >= 1 ? 1.6 : 0.8);

  // Disc tempo & unspent Pulsars (avoid hoarding too many unused discs)
  if (remRounds >= 1) {
    evalScore += Math.min(6, player.influenceTrack.discsOnTrack) * (state.round <= 3 ? 1.5 : 0.9);
  }
  const unusedPulsars = getAvailablePulsarsForPlayer(state, playerId).length;
  evalScore += unusedPulsars * (12 + remRounds * 2);

  // 2. Tech track VP snowballing & strategic unlocks
  const singleLine = isSingleTechLineFaction(player.faction.id);
  const trackCounts: ('military' | 'grid' | 'nano')[] = ['military', 'grid', 'nano'];
  const researchedIds = new Set(player.techTrack.researched.map((t) => t.id));

  const depthCurveScale = remRounds >= 2 ? 1.0 : remRounds === 1 ? 0.55 : 0.0;
  for (const tr of trackCounts) {
    const cnt = singleLine ? Math.min(7, Math.floor(researchedIds.size / 3)) : Math.min(7, player.techTrack[`${tr}Count`]);
    evalScore += (TECH_TRACK_DEPTH_CURVE[cnt] ?? 232) * depthCurveScale;
  }

  const advCounts = getOwnedUncolonizedAdvancedCounts(state, player);
  const techUtilScale = remRounds >= 2 ? 1.0 : remRounds === 1 ? 0.45 : 0.0;
  const lowDiscBoost = player.influenceTrack.totalDiscs <= 12 && remRounds >= 2 ? 26 : 0;
  if (researchedIds.has('quantum_grid')) {
    evalScore += ((remRounds >= 3 ? 48 : remRounds >= 2 ? 32 : 10) + lowDiscBoost) * techUtilScale;
  }
  if (researchedIds.has('advanced_robotics')) {
    evalScore += ((remRounds >= 3 ? 34 : remRounds >= 2 ? 22 : 8) + Math.round(lowDiscBoost * 0.85)) * techUtilScale;
  }
  const ownedForMono = getOwnedSectors(state, playerId);
  const hasSafeMonoSite = ownedForMono.some(
    (sec) =>
      !sec.structures?.monolith &&
      !sec.hasMonolith &&
      !sec.ships.some((sh) => sh.ownerId !== playerId) &&
      !assessSectorMonolithSafety(state, player, sec).isExposed
  );
  if (researchedIds.has('monolith')) {
    evalScore +=
      remRounds >= 4
        ? 22
        : remRounds >= 2
        ? hasSafeMonoSite
          ? 44
          : 16
        : hasSafeMonoSite && (player.resources.materials >= 6 || player.resources.money >= 12)
        ? 48
        : 10;
  }
  if (researchedIds.has('plasma_cannon')) evalScore += 28 * techUtilScale;
  if (researchedIds.has('positron_computer')) evalScore += 26 * techUtilScale;
  if (researchedIds.has('gluon_computer')) evalScore += 30 * techUtilScale;
  if (researchedIds.has('antimatter_cannon')) evalScore += 34 * techUtilScale;
  if (researchedIds.has('improved_hull')) evalScore += 26 * techUtilScale;
  if (researchedIds.has('sentient_hull')) evalScore += 28 * techUtilScale;
  if (researchedIds.has('plasma_missile')) evalScore += 26 * techUtilScale;
  if (researchedIds.has('fusion_source')) evalScore += 22 * techUtilScale;
  if (researchedIds.has('tachyon_source')) evalScore += 26 * techUtilScale;
  if (researchedIds.has('fusion_drive')) evalScore += 18 * techUtilScale;
  if (researchedIds.has('wormhole_generator')) evalScore += 20 * techUtilScale;
  if (researchedIds.has('nanorobots')) evalScore += (remRounds >= 2 ? 22 : 6) * techUtilScale;
  if (researchedIds.has('orbital')) evalScore += (remRounds >= 3 ? 18 : 4) * techUtilScale;
  if (researchedIds.has('starbase')) evalScore += 18 * techUtilScale;
  if (researchedIds.has('advanced_economy')) evalScore += 18 * techUtilScale;
  if (researchedIds.has('advanced_mining')) evalScore += 18 * techUtilScale;
  if (researchedIds.has('advanced_labs')) evalScore += 16 * techUtilScale;
  if (researchedIds.has('metasynthesis')) evalScore += 30 * techUtilScale;

  // Blueprint chassis quality bonus (rewards upgrading cruisers/dreadnoughts over spamming bare ships)
  const bpScale = remRounds >= 1 ? 1.0 : 0.35;
  const crBp = player.blueprints.cruiser;
  const dnBp = player.blueprints.dreadnought;
  const intBp = player.blueprints.interceptor;
  if (crBp) {
    const crPwr = evaluateBlueprintCombatHeuristic(crBp, calculateBlueprintStats(crBp, state.expansions), 'cruiser');
    evalScore += crPwr * 0.65 * bpScale;
  }
  if (dnBp) {
    const dnPwr = evaluateBlueprintCombatHeuristic(dnBp, calculateBlueprintStats(dnBp, state.expansions), 'dreadnought');
    evalScore += dnPwr * 0.45 * bpScale;
  }
  if (intBp) {
    const intPwr = evaluateBlueprintCombatHeuristic(intBp, calculateBlueprintStats(intBp, state.expansions), 'interceptor');
    evalScore += intPwr * 0.25 * bpScale;
  }

  // Colonizable habitats waiting in controlled sectors
  for (const sec of state.sectors) {
    if (sec.discOwner !== playerId) continue;
    for (const p of sec.planets) {
      if (p.colonizedBy) continue;
      if (!p.isAdvanced || canColonizePlanetSlot(player, p).canColonize) {
        evalScore += player.colonyShips.ready > 0 ? 7 + remRounds * 1.4 : 3.5;
      } else {
        evalScore += 1.5;
      }
    }
  }
  evalScore -= (advCounts.money + advCounts.science + advCounts.material + advCounts.any) * 0.5;

  // 3. Fleet combat power, frontline staging & pending battle EV
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const gcdsSec = state.sectors.find((s) => s.hasGCDS || s.sectorNumber === 1);
  const leaderId = rivalVps.sort((a, b) => b.vp - a.vp)[0]?.id;

  let deployedMobileCombatValue = 0;
  for (const sec of state.sectors) {
    const myShips = sec.ships.filter((s) => s.ownerId === playerId);
    if (myShips.length === 0) continue;

    const hasEnemyPlayerShips = sec.ships.some(
      (s) => s.ownerId !== playerId && !['ancient', 'guardian', 'gcds'].includes(s.ownerId)
    );
    const hasNeutrals = getNetNeutralAncients(sec) > 0 || sec.ships.some((s) => s.ownerId === 'guardian') || sec.hasGCDS;
    const isPendingCombat =
      hasEnemyPlayerShips ||
      (hasNeutrals && (!peacefulAncients || sec.hasGCDS || sec.ships.some((s) => s.ownerId === 'guardian')));

    let localFleetCost = 0;
    let localCombatPower = 0;
    const shipCounts: Record<string, number> = {};
    for (const sh of myShips) {
      shipCounts[sh.type] = (shipCounts[sh.type] || 0) + 1;
      const st = sh.type as ShipType;
      const bp = player.blueprints[st];
      const cost = getBaseBuildItemCost(player, st);
      localFleetCost += cost;
      if (bp) {
        const stats = calculateBlueprintStats(bp, state.expansions);
        const pwr = evaluateBlueprintCombatHeuristic(bp, stats, st);
        localCombatPower += pwr;
        if (st !== 'starbase' && st !== 'orbital') {
          // Diminishing returns on bare starter Interceptors so Hard prefers tech/Upgrades/Cruisers
          const weight = st === 'interceptor' && (shipCounts.interceptor || 0) > 3 && !bp.slots.some((s) => s && !(BASIC_PART_IDS as readonly string[]).includes(s.id)) ? 0.35 : 1.0;
          deployedMobileCombatValue += pwr * weight;
        }
      }
    }

    if (isPendingCombat) {
      const { defenders } = buildEnemySidesForSectorSim(state, sec, playerId, peacefulAncients);
      if (defenders.length > 0) {
        const sim = runCachedCombatSim(
          simCtx,
          {
            factionId: player.faction.id,
            name: player.name,
            isNpc: false,
            shipCounts,
            blueprints: player.blueprints,
            hasAntimatterSplitter: researchedIds.has('antimatter_splitter'),
          },
          defenders,
          28,
          state.expansions
        );

        const winRate = sim ? sim.attackerWinRate / 100 : 0.4;
        const emptyRepSlots = Math.max(0, getMaxReputationTilesForPlayer(player) - (player.reputationTiles?.length || 0));
        const enemyCount = defenders.reduce(
          (sum, d) => sum + Object.values(d.shipCounts || {}).reduce((a, b) => a + (b || 0), 0),
          0
        );
        const repEvVp =
          emptyRepSlots > 0
            ? sec.hasGCDS
              ? 3.5
              : hasEnemyPlayerShips
              ? Math.min(3.0, 1.4 + enemyCount * 0.5)
              : 2.0
            : 0.4;
        const secRewardVp =
          sec.victoryPoints +
          (player.faction.id === 'planta' && sec.discOwner !== playerId ? 1 : 0) +
          (sec.structures?.monolith ? 3 : 0) +
          (sec.hasDiscovery && !sec.discoveryClaimed ? 2 : 0) +
          repEvVp;
        const isLeaderOwned = Boolean(sec.discOwner && sec.discOwner === leaderId);
        const leaderSwing = isLeaderOwned ? sec.victoryPoints * (rivalLeadWeight * 0.85) : sec.discOwner ? sec.victoryPoints * 4 : 0;

        const minProfitableWin = Math.max(0.45, Math.min(0.68, 0.54 - standing.aggressionFactor * 0.08));
        const attackMult = 1 + standing.aggressionFactor * 0.25;
        const lossRiskMult = 1 - standing.aggressionFactor * 0.35;

        if (winRate >= minProfitableWin) {
          evalScore +=
            winRate *
            (secRewardVp * (vpWeight * 0.96) + leaderSwing + (sec.hasGCDS && winRate >= 0.58 ? 52 : 28)) *
            attackMult;
          evalScore -= (1 - winRate) * (localFleetCost * 2.4 + 12) * lossRiskMult;
        } else {
          // Heavily penalize losing/coinflip fights
          evalScore -= (1 - winRate) * (localCombatPower * 0.9 + localFleetCost * 4.5 + 24) * lossRiskMult;
        }
      }
    } else if (
      (sec.discOwner && sec.discOwner !== playerId) ||
      (sec.isBlackHole && sec.discoveryTile && !sec.discoveryClaimed)
    ) {
      // Uncontested capture of enemy sector or Black Hole discovery claim (100% win odds at Combat Phase!)
      const isBrokenAlly = Boolean(sec.discOwner && (player.ambassadorTiles || []).includes(sec.discOwner));
      const secVpGain =
        sec.victoryPoints +
        (player.faction.id === 'planta' ? 1 : 0) +
        (sec.structures?.monolith ? 3 : 0) +
        (sec.hasDiscovery && !sec.discoveryClaimed ? 2 : 0) +
        (sec.discoveryTile && !sec.discoveryClaimed && sec.isBlackHole ? 2 : 0);
      const isLeaderOwned = Boolean(sec.discOwner && sec.discOwner === leaderId);
      const leaderSwing = isLeaderOwned
        ? secVpGain * (rivalLeadWeight * 1.1)
        : sec.discOwner
        ? secVpGain * (rivalLeadWeight * 0.35)
        : 0;
      const traitorPen = isBrokenAlly ? Math.abs(getTraitorTilePenalty(player)) * vpWeight + 16 : 0;
      evalScore += secVpGain * (vpWeight * 0.95) + leaderSwing + 12 - traitorPen;
    } else if (gcdsSec && gcdsSec.hasGCDS && !sec.ships.some((s) => s.ownerId !== playerId)) {
      // Bonus for concentrating warships near GCDS / frontline targets
      const distToCenter = getHexDistance(sec.coord, gcdsSec.coord);
      if (distToCenter === 1 && sec.discOwner === playerId) {
        const heavyShips = myShips.filter((sh) => sh.type === 'cruiser' || sh.type === 'dreadnought').length;
        evalScore += localCombatPower * 0.16 + (state.round >= 3 && state.round <= 7 && heavyShips >= 2 ? 32 : 0);
      }
    }
  }

  if (gcdsSec && !gcdsSec.hasGCDS && gcdsSec.discOwner === playerId) {
    evalScore += 32;
  }

  const mobileCombatWeight =
    (remRounds >= 2 ? 0.34 : remRounds === 1 ? 0.24 : 0.12) + 0.06 * Math.max(0, standing.aggressionFactor);
  evalScore += deployedMobileCombatValue * mobileCombatWeight;

  // Penalize undefended/exposed Monoliths that enemies can capture for +3 VP
  const monoExposeScale = standing.stance === 'ahead' ? 1.25 : standing.stance === 'behind' ? 0.85 : 1.0;
  for (const sec of ownedForMono) {
    const hasMono = Boolean(sec.structures?.monolith || sec.hasMonolith);
    const colPop = player.faction.id === 'planta' ? sec.planets.filter((p) => p.colonizedBy === playerId).length : 0;
    const safety = hasMono || (standing.stance === 'ahead' && sec.victoryPoints >= 2) || colPop >= 2
      ? assessSectorMonolithSafety(state, player, sec)
      : null;
    if (hasMono && safety?.isExposed) {
      evalScore -= (3 + sec.victoryPoints * 0.5) * vpWeight * 0.85 * monoExposeScale;
    }
    if (
      standing.stance === 'ahead' &&
      sec.victoryPoints >= 2 &&
      !sec.ships.some((sh) => sh.ownerId === playerId) &&
      safety?.isExposed
    ) {
      evalScore -= sec.victoryPoints * vpWeight * 0.28;
    }
    if (
      player.faction.id === 'planta' &&
      colPop >= 2 &&
      !sec.ships.some((sh) => sh.ownerId === playerId) &&
      safety &&
      safety.directThreat > 0 &&
      safety.localDefensePower === 0
    ) {
      evalScore -= remRounds >= 2 ? 12 + remRounds * 4 : 10;
    }
  }

  // 4. Diplomacy & Traitor penalty check
  if (state.traitorPlayerId === playerId) {
    const penalty = Math.abs(getTraitorTilePenalty(player));
    evalScore -= penalty * vpWeight * 0.9;
  }
  const allAllyCount = (player.ambassadorTiles || []).filter((id) => !id.startsWith('minor_species_')).length;
  if (allAllyCount > 0 && remRounds >= 2) {
    evalScore += allAllyCount * 6;
  }

  // First-passer initiative/money value bonus if comparing against original state on PASS
  if (originalState && state.firstPlayerPassedThisRound === playerId && originalState.firstPlayerPassedThisRound !== playerId) {
    evalScore += state.expansions?.includes('turn_order') ? 10 : 5;
  }

  return evalScore;
}

// ---------------------------------------------------------------------------
// Candidate Generator for Search (PLY 1 & PLY 2)
// ---------------------------------------------------------------------------

function generateResearchCandidates(state: GameState, player: PlayerState, limit = 4): GameAction[] {
  if (!canAffordExtraDiscSafely(player, 1, 0, true, undefined, state)) return [];
  const maxRes = getMaxResearchActivations(player);
  const researchedSet = new Set(player.techTrack.researched.map((t) => t.id));
  const advCounts = getOwnedUncolonizedAdvancedCounts(state, player);
  const singleLine = isSingleTechLineFaction(player.faction.id);

  // Check rival shields to weight computers
  let maxEnemyShield = 0;
  for (const p of state.players) {
    if (p.id === player.id || p.isEliminated) continue;
    for (const st of ['cruiser', 'dreadnought', 'interceptor'] as ShipType[]) {
      const bp = p.blueprints[st];
      if (bp) maxEnemyShield = Math.max(maxEnemyShield, calculateBlueprintStats(bp, state.expansions).shieldBonus);
    }
  }

  const counts = {
    military: player.techTrack.militaryCount,
    grid: player.techTrack.gridCount,
    nano: player.techTrack.nanoCount,
  };
  const deepestTrackCount = Math.max(counts.military, counts.grid, counts.nano);

  const uniqueSupply = new Map<string, Technology>();
  for (const t of state.techSupply) {
    if (!researchedSet.has(t.id) && !uniqueSupply.has(t.id)) {
      if (player.faction.id === 'mega_war_inc' && t.id === 'monolith') continue;
      uniqueSupply.set(t.id, t);
    }
  }

  const ownedForMonoRes = getOwnedSectors(state, player.id);
  const hasSafeMonoSiteRes = ownedForMonoRes.some(
    (sec) =>
      !sec.structures?.monolith &&
      !sec.hasMonolith &&
      !sec.ships.some((sh) => sh.ownerId !== player.id) &&
      !assessSectorMonolithSafety(state, player, sec).isExposed
  );
  const ownShipCountRes = state.sectors.reduce(
    (sum, sec) =>
      sum + sec.ships.filter((sh) => sh.ownerId === player.id && sh.type !== 'starbase' && sh.type !== 'orbital').length,
    0
  );

  const scoredSingles: { tech: Technology; track: 'military' | 'grid' | 'nano'; cost: number; prio: number }[] = [];
  for (const tech of uniqueSupply.values()) {
    const track: 'military' | 'grid' | 'nano' =
      tech.category === 'military' || tech.category === 'grid' || tech.category === 'nano'
        ? tech.category
        : counts.military >= counts.grid && counts.military >= counts.nano && counts.military < 7
        ? 'military'
        : counts.grid >= counts.nano && counts.grid < 7
        ? 'grid'
        : 'nano';
    const trackCnt = singleLine ? researchedSet.size : counts[track];
    if (!singleLine && trackCnt >= getTechTrackMaxSlots(track, player.faction.id)) continue;
    if (singleLine && researchedSet.size >= getTotalTechSlotsMax(player.faction.id)) continue;

    const cost = calculateTechCost(tech, trackCnt, track, player.faction.id);
    if (cost > player.resources.science) continue;

    const curVP = getTechTrackVPForPlayer(track, trackCnt, player.faction.id);
    const nextVP = getTechTrackVPForPlayer(track, trackCnt + 1, player.faction.id);
    const vpGain = Math.max(0, nextVP - curVP) + (tech.victoryPoints || 0);
    const depthSlope =
      (TECH_TRACK_DEPTH_CURVE[Math.min(7, trackCnt + 1)] ?? 232) - (TECH_TRACK_DEPTH_CURVE[Math.min(7, trackCnt)] ?? 0);
    const deepestTrackBonus = !singleLine && counts[track] === deepestTrackCount && counts[track] >= 2 ? 12 : 0;

    let prio = vpGain * (state.round >= state.maxRounds - 1 ? 30 : 12) + depthSlope * 0.65 + deepestTrackBonus - cost * 1.25;
    const lowDiscResBoost = player.influenceTrack.totalDiscs <= 12 && state.round < state.maxRounds ? 28 : 0;
    const summaryRes = calculatePlayerRoundSummary(player);
    if (tech.id === 'quantum_grid') prio += (state.round <= 5 ? 62 : 20) + lowDiscResBoost;
    else if (tech.id === 'monolith') {
      prio +=
        (state.round <= 4
          ? 24
          : hasSafeMonoSiteRes && (state.round >= 7 || ownShipCountRes >= 2)
          ? state.round >= 7
            ? 74
            : 56
          : 20) + (player.faction.id === 'mechanema' ? 12 : 0);
    }
    else if (tech.id === 'plasma_cannon') prio += 54;
    else if (tech.id === 'positron_computer') prio += 48 + maxEnemyShield * 10;
    else if (tech.id === 'gluon_computer') prio += 52 + maxEnemyShield * 12;
    else if (tech.id === 'improved_hull') prio += 48;
    else if (tech.id === 'sentient_hull') prio += 50;
    else if (tech.id === 'antimatter_cannon') prio += researchedSet.has('fusion_source') || researchedSet.has('tachyon_source') ? 60 : 38;
    else if (tech.id === 'plasma_missile') prio += 50;
    else if (tech.id === 'advanced_labs') prio += 34 + advCounts.science * 22 + advCounts.any * 12;
    else if (tech.id === 'advanced_mining') {
      prio +=
        36 +
        advCounts.material * 22 +
        advCounts.any * 12 +
        (player.faction.id === 'mechanema' && (advCounts.material > 0 || advCounts.any > 0 || summaryRes.income.materials <= 4) ? 14 : 0);
    }
    else if (tech.id === 'advanced_economy') {
      prio +=
        36 +
        advCounts.money * 24 +
        advCounts.any * 12 +
        ((player.faction.id === 'orion_hegemony' && summaryRes.income.money <= 4) ||
        (player.faction.id === 'eridani_empire' && summaryRes.income.money <= 6)
          ? 22
          : 0);
    }
    else if (tech.id === 'metasynthesis') prio += 48 + (advCounts.money + advCounts.science + advCounts.material + advCounts.any) * 12;
    else if (tech.id === 'advanced_robotics') prio += (state.round <= 5 ? 48 : 16) + Math.round(lowDiscResBoost * 0.85);
    else if (tech.id === 'fusion_source' || tech.id === 'tachyon_source') prio += 42;
    else if (tech.id === 'starbase') prio += state.round >= 3 ? 38 : 24;
    else if (tech.id === 'wormhole_generator') prio += 40;
    else if (tech.id === 'nanorobots') prio += state.round <= 6 ? 40 : 14;
    else if (tech.id === 'orbital') prio += state.round <= 5 ? 36 : 10;

    scoredSingles.push({ tech, track, cost, prio });
  }

  scoredSingles.sort((a, b) => b.prio - a.prio);
  const actions: GameAction[] = [];

  for (const s of scoredSingles) {
    if (!canAffordExtraDiscSafely(player, 1, 0, true, { science: s.cost }, state)) continue;
    const act: GameAction = {
      type: 'RESEARCH',
      playerId: player.id,
      researches: [{ techId: s.tech.id, targetTrack: s.track }],
      techId: s.tech.id,
      targetTrack: s.track,
    };
    if (validateAction(state, act).valid) {
      actions.push(act);
      if (actions.length >= limit) break;
    }
  }

  if (maxRes >= 2 && scoredSingles.length >= 2) {
    const comboCandidates: { act: GameAction; score: number }[] = [];
    for (let i = 0; i < Math.min(4, scoredSingles.length); i++) {
      const first = scoredSingles[i]!;
      const remSci = player.resources.science - first.cost;
      if (remSci <= 0) continue;
      for (const tech2 of uniqueSupply.values()) {
        if (tech2.id === first.tech.id) continue;
        const tr2: 'military' | 'grid' | 'nano' =
          tech2.category === 'military' || tech2.category === 'grid' || tech2.category === 'nano'
            ? tech2.category
            : counts.military >= counts.grid && counts.military >= counts.nano && counts.military < 7
            ? 'military'
            : counts.grid >= counts.nano && counts.grid < 7
            ? 'grid'
            : 'nano';
        const nextTrackCnt = singleLine
          ? researchedSet.size + 1
          : counts[tr2] + (first.track === tr2 ? 1 : 0);
        if (!singleLine && nextTrackCnt >= getTechTrackMaxSlots(tr2, player.faction.id)) continue;
        if (singleLine && nextTrackCnt >= getTotalTechSlotsMax(player.faction.id)) continue;

        const cost2 = calculateTechCost(tech2, nextTrackCnt, tr2, player.faction.id);
        if (cost2 > remSci) continue;
        if (!canAffordExtraDiscSafely(player, 1, 0, true, { science: first.cost + cost2 }, state)) continue;

        const existingScore = scoredSingles.find((x) => x.tech.id === tech2.id)?.score ?? (30 - cost2);
        const comboAct: GameAction = {
          type: 'RESEARCH',
          playerId: player.id,
          researches: [
            { techId: first.tech.id, targetTrack: first.track },
            { techId: tech2.id, targetTrack: tr2 },
          ],
        };
        if (validateAction(state, comboAct).valid) {
          comboCandidates.push({ act: comboAct, score: first.score + existingScore * 0.8 + 14 });
        }
      }
    }
    comboCandidates.sort((a, b) => b.score - a.score);
    for (const c of comboCandidates.slice(0, 2).reverse()) {
      actions.unshift(c.act);
    }
  }

  return actions.slice(0, limit);
}

function generateUpgradeCandidates(
  state: GameState,
  player: PlayerState,
  pulsarSectorId?: string,
  limit = 2
): { actions: GameAction[]; unmountedReadyBonus: boolean } {
  if (!pulsarSectorId && !canAffordExtraDiscSafely(player, 1, 0, true, undefined, state)) {
    return { actions: [], unmountedReadyBonus: false };
  }
  const maxUp = pulsarSectorId ? 1 : getMaxUpgradeActivations(player);
  if (maxUp <= 0) return { actions: [], unmountedReadyBonus: false };

  const unlockedIds = getUnlockedPartIds(player);
  const nonBasicUnlocked = unlockedIds.filter((id) => !(BASIC_PART_IDS as readonly string[]).includes(id));
  const hasMuon = Boolean(player.unlockedAncientParts?.includes('muon_source'));

  const mountedSet = new Set<string>();
  for (const bp of Object.values(player.blueprints)) {
    bp.slots.forEach((s) => s && mountedSet.add(s.id));
    bp.externalParts?.forEach((s) => mountedSet.add(s.id));
  }
  const unmountedCombatCount = nonBasicUnlocked.filter((id) => {
    if (mountedSet.has(id)) return false;
    const cat = SHIP_PARTS[id]?.category;
    return cat === 'cannon' || cat === 'missile' || cat === 'computer' || cat === 'shield' || cat === 'hull' || id === 'muon_source';
  }).length;

  const fleetCounts = new Map<ShipType, number>();
  for (const sec of state.sectors) {
    for (const s of sec.ships) {
      if (s.ownerId === player.id) {
        fleetCounts.set(s.type as ShipType, (fleetCounts.get(s.type as ShipType) || 0) + 1);
      }
    }
  }

  // Max rival/GCDS shield on board
  const maxEnemyShield = state.players
    .filter((p) => p.id !== player.id && !p.isEliminated)
    .reduce((maxS, p) => {
      for (const st of ['cruiser', 'dreadnought', 'interceptor'] as ShipType[]) {
        const bp = p.blueprints[st];
        if (bp) maxS = Math.max(maxS, calculateBlueprintStats(bp, state.expansions).shieldBonus);
      }
      return maxS;
    }, 0);

  const prioritizedParts = [...unlockedIds]
    .filter((id) => {
      const part = SHIP_PARTS[id];
      if (!part) return false;
      if ((BASIC_PART_IDS as readonly string[]).includes(id) && nonBasicUnlocked.length === 0) return false;
      return true;
    })
    .sort((a, b) => {
      const pA = SHIP_PARTS[a]!;
      const pB = SHIP_PARTS[b]!;
      const vA =
        pA.computerBonus * 10 +
        pA.shieldBonus * 10 +
        pA.hullBonus * 8 +
        pA.powerProduced * 4 +
        (pA.dice?.reduce((s, d) => s + d.count * d.damagePerHit * 8, 0) || 0);
      const vB =
        pB.computerBonus * 10 +
        pB.shieldBonus * 10 +
        pB.hullBonus * 8 +
        pB.powerProduced * 4 +
        (pB.dice?.reduce((s, d) => s + d.count * d.damagePerHit * 8, 0) || 0);
      return vB - vA;
    })
    .slice(0, 10);

  const candidates: { upgrades: { shipType: ShipType; slotIndex: number; partId: string | null; isExternal?: boolean }[]; score: number }[] = [];
  const shipClasses: ShipType[] = ['cruiser', 'dreadnought', 'interceptor', 'starbase'];

  for (const st of shipClasses) {
    const bp = player.blueprints[st];
    if (!bp) continue;
    if (st === 'starbase' && !hasResearch(player, 'starbase')) continue;
    if (st === 'dreadnought' && player.faction.id === 'rho_indi_syndicate') continue;
    if (st === 'cruiser' && player.faction.id === 'children_of_light') continue;

    const deployed = fleetCounts.get(st) || 0;
    if (deployed === 0 && st === 'starbase') continue;
    const dnReadyBonus =
      st === 'dreadnought' &&
      state.round >= 3 &&
      (player.resources.materials >= 6 || calculatePlayerRoundSummary(player).income.materials >= 6)
        ? 0.5
        : 0;
    const fleetWeight = 1 + Math.min(3, deployed) + (st === 'cruiser' ? 0.5 : 0) + dnReadyBonus;

    const baseStats = calculateBlueprintStats(bp, state.expansions);
    const baseEval = evaluateBlueprintCombatHeuristic(bp, baseStats, st, maxEnemyShield);

    if (hasMuon && !bp.externalParts?.some((p) => p.id === 'muon_source')) {
      const testBp: ShipBlueprint = {
        ...bp,
        slots: [...bp.slots],
        externalParts: [...(bp.externalParts || []), SHIP_PARTS.muon_source!],
      };
      if (isShipBlueprintValid(testBp, state.expansions)) {
        candidates.push({
          upgrades: [{ shipType: st, slotIndex: -1, partId: 'muon_source', isExternal: true }],
          score: (15 + (st === 'cruiser' ? 6 : 3)) * fleetWeight,
        });
      }
    }

    const singles: { slotIndex: number; partId: string; bp: ShipBlueprint; delta: number }[] = [];
    for (let sIdx = 0; sIdx < bp.maxSlots; sIdx++) {
      if (bp.slots[sIdx]?.id === 'shift_port') continue;
      for (const pId of prioritizedParts) {
        if (pId === 'muon_source' || bp.slots[sIdx]?.id === pId) continue;
        const testBp: ShipBlueprint = { ...bp, slots: [...bp.slots] };
        testBp.slots[sIdx] = SHIP_PARTS[pId]!;
        const stats = calculateBlueprintStats(testBp, state.expansions);
        if (st !== 'starbase' && !bp.noDrives && stats.totalDriveSpeed <= 0) continue;

        const delta = evaluateBlueprintCombatHeuristic(testBp, stats, st, maxEnemyShield) - baseEval;
        if (stats.isValid && delta > 3) {
          candidates.push({
            upgrades: [{ shipType: st, slotIndex: sIdx, partId: pId }],
            score: delta * fleetWeight,
          });
        }
        if (delta > 2 || SHIP_PARTS[pId]!.powerProduced >= 6) {
          singles.push({ slotIndex: sIdx, partId: pId, bp: testBp, delta });
        }
      }
    }

    if (maxUp >= 2 && player.faction.id !== 'the_horde') {
      singles.sort((a, b) => b.delta - a.delta);
      const powerSingles = singles.filter((s) => (SHIP_PARTS[s.partId]?.powerProduced || 0) >= 6).slice(0, 2);
      const s1Pool = [...singles.slice(0, 5), ...powerSingles].filter(
        (item, idx, arr) => arr.findIndex((x) => x.slotIndex === item.slotIndex && x.partId === item.partId) === idx
      );
      const p2Pool = Array.from(new Set([...prioritizedParts.slice(0, 7), ...powerSingles.map((p) => p.partId)]));
      const topPairs: Array<{
        s1: { slotIndex: number; partId: string };
        s2: { slotIndex: number; partId: string };
        bp: ShipBlueprint;
        delta: number;
      }> = [];
      for (const s1 of s1Pool) {
        for (let s2 = 0; s2 < bp.maxSlots; s2++) {
          if (s2 === s1.slotIndex || bp.slots[s2]?.id === 'shift_port') continue;
          for (const p2Id of p2Pool) {
            if (p2Id === 'muon_source' || s1.bp.slots[s2]?.id === p2Id) continue;
            const pairBp: ShipBlueprint = { ...s1.bp, slots: [...s1.bp.slots] };
            pairBp.slots[s2] = SHIP_PARTS[p2Id]!;
            const pStats = calculateBlueprintStats(pairBp, state.expansions);
            if (st !== 'starbase' && !bp.noDrives && pStats.totalDriveSpeed <= 0) continue;
            const delta = evaluateBlueprintCombatHeuristic(pairBp, pStats, st, maxEnemyShield) - baseEval;
            if (pStats.isValid) {
              if (delta > 8) {
                candidates.push({
                  upgrades: [
                    { shipType: st, slotIndex: s1.slotIndex, partId: s1.partId },
                    { shipType: st, slotIndex: s2, partId: p2Id },
                  ],
                  score: delta * fleetWeight + 7,
                });
              }
              if (maxUp >= 3 && (delta > 5 || SHIP_PARTS[p2Id]!.powerProduced >= 6)) {
                topPairs.push({
                  s1: { slotIndex: s1.slotIndex, partId: s1.partId },
                  s2: { slotIndex: s2, partId: p2Id },
                  bp: pairBp,
                  delta,
                });
              }
            } else if (maxUp >= 3 && (SHIP_PARTS[p2Id]!.powerProduced >= 6 || delta > 5)) {
              topPairs.push({
                s1: { slotIndex: s1.slotIndex, partId: s1.partId },
                s2: { slotIndex: s2, partId: p2Id },
                bp: pairBp,
                delta,
              });
            }
          }
        }
      }

      if (maxUp >= 3 && topPairs.length > 0) {
        topPairs.sort((a, b) => b.delta - a.delta);
        const thirdParts = p2Pool.slice(0, 6);
        for (const pair of topPairs.slice(0, 3)) {
          for (let s3 = 0; s3 < bp.maxSlots; s3++) {
            if (s3 === pair.s1.slotIndex || s3 === pair.s2.slotIndex || bp.slots[s3]?.id === 'shift_port') continue;
            for (const p3Id of thirdParts) {
              if (p3Id === 'muon_source' || pair.bp.slots[s3]?.id === p3Id) continue;
              const triBp: ShipBlueprint = { ...pair.bp, slots: [...pair.bp.slots] };
              triBp.slots[s3] = SHIP_PARTS[p3Id]!;
              const tStats = calculateBlueprintStats(triBp, state.expansions);
              if (!tStats.isValid) continue;
              if (st !== 'starbase' && !bp.noDrives && tStats.totalDriveSpeed <= 0) continue;
              const delta = evaluateBlueprintCombatHeuristic(triBp, tStats, st, maxEnemyShield) - baseEval;
              if (delta > 12) {
                candidates.push({
                  upgrades: [
                    { shipType: st, slotIndex: pair.s1.slotIndex, partId: pair.s1.partId },
                    { shipType: st, slotIndex: pair.s2.slotIndex, partId: pair.s2.partId },
                    { shipType: st, slotIndex: s3, partId: p3Id },
                  ],
                  score: delta * fleetWeight + 12,
                });
              }
            }
          }
        }
      }
    }
  }

  // Cross-class multi-upgrades (especially useful for Mechanema Upgrade 3)
  if (maxUp >= 2) {
    const bestSingleByClass = new Map<ShipType, (typeof candidates)[0]>();
    const bestPairByClass = new Map<ShipType, (typeof candidates)[0]>();
    for (const c of candidates) {
      if (c.upgrades.length === 1) {
        const st = c.upgrades[0]!.shipType;
        const cur = bestSingleByClass.get(st);
        if (!cur || c.score > cur.score) bestSingleByClass.set(st, c);
      } else if (c.upgrades.length === 2 && c.upgrades[0]!.shipType === c.upgrades[1]!.shipType) {
        const st = c.upgrades[0]!.shipType;
        const cur = bestPairByClass.get(st);
        if (!cur || c.score > cur.score) bestPairByClass.set(st, c);
      }
    }
    const singleList = Array.from(bestSingleByClass.values()).sort((a, b) => b.score - a.score);
    if (singleList.length >= 2) {
      candidates.push({
        upgrades: [...singleList[0]!.upgrades, ...singleList[1]!.upgrades],
        score: singleList[0]!.score + singleList[1]!.score * 0.72 + 4,
      });
    }
    if (maxUp >= 3) {
      if (singleList.length >= 3) {
        candidates.push({
          upgrades: [...singleList[0]!.upgrades, ...singleList[1]!.upgrades, ...singleList[2]!.upgrades],
          score: singleList[0]!.score + singleList[1]!.score * 0.7 + singleList[2]!.score * 0.6 + 6,
        });
      }
      for (const pair of bestPairByClass.values()) {
        const other = singleList.find((s) => s.upgrades[0]!.shipType !== pair.upgrades[0]!.shipType);
        if (other) {
          candidates.push({
            upgrades: [...pair.upgrades, ...other.upgrades],
            score: pair.score + other.score * 0.7 + 6,
          });
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const actions: GameAction[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const key = c.upgrades.map((u) => `${u.shipType}:${u.slotIndex}:${u.partId}`).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const act: GameAction = {
      type: 'UPGRADE',
      playerId: player.id,
      upgrades: c.upgrades,
      pulsarSectorId,
    };
    if (validateAction(state, act).valid) {
      actions.push(act);
      if (actions.length >= limit) break;
    }
  }

  return {
    actions,
    unmountedReadyBonus:
      unmountedCombatCount >= 2 ||
      ((player.faction.id === 'mechanema' || player.faction.id === 'eridani_empire') &&
        unmountedCombatCount >= 1 &&
        state.round <= 2),
  };
}

function generateBuildCandidates(
  state: GameState,
  player: PlayerState,
  pulsarSectorId?: string,
  limit = 3
): GameAction[] {
  if (!pulsarSectorId && !canAffordExtraDiscSafely(player, 1, 0, true, undefined, state)) return [];
  const owned = getOwnedSectors(state, player.id);
  if (owned.length === 0) return [];

  const maxBuilds = pulsarSectorId ? 1 : getMaxBuildActivations(player);
  const remSupply = getRemainingShipSupply(state.sectors, player.id, player.faction.id);
  const gcdsSec = state.sectors.find((s) => s.hasGCDS || s.sectorNumber === 1);
  const isEndgame = state.round >= state.maxRounds - 1;

  // Frontline sector: prefer direct wormhole connection to live Center/GCDS first, then closest hex distance
  const hasWormholeGen = playerHasWormholeGenerator(player);
  const frontline = [...owned].sort((a, b) => {
    const connA =
      gcdsSec && gcdsSec.hasGCDS && areSectorsConnected(a, gcdsSec, hasWormholeGen, state.warpedUniverse?.conduits)
        ? 0
        : 1;
    const connB =
      gcdsSec && gcdsSec.hasGCDS && areSectorsConnected(b, gcdsSec, hasWormholeGen, state.warpedUniverse?.conduits)
        ? 0
        : 1;
    if (connA !== connB) return connA - connB;
    const dA = gcdsSec ? getHexDistance(a.coord, gcdsSec.coord) : 0;
    const dB = gcdsSec ? getHexDistance(b.coord, gcdsSec.coord) : 0;
    return dA - dB;
  })[0]!;

  const ownedWithSafety = owned.map((s) => ({
    sec: s,
    isHome: s.id === `home_sector_${player.id}`,
    safety: assessSectorMonolithSafety(state, player, s),
  }));
  const ownMobileCount = state.sectors.reduce(
    (sum, s) =>
      sum + s.ships.filter((sh) => sh.ownerId === player.id && sh.type !== 'starbase' && sh.type !== 'orbital').length,
    0
  );
  const exposedMonos = ownedWithSafety
    .filter((e) => (e.sec.structures?.monolith || e.sec.hasMonolith) && e.safety.isExposed)
    .sort((a, b) => b.sec.victoryPoints - a.sec.victoryPoints);

  const safeRearList = [...ownedWithSafety]
    .filter(
      (e) =>
        !e.sec.structures?.monolith &&
        !e.sec.hasMonolith &&
        !e.sec.ships.some((sh) => sh.ownerId !== player.id) &&
        !e.safety.isExposed &&
        (state.round > 5 || (e.safety.isSafe && ownMobileCount >= 2))
    )
    .sort(
      (a, b) =>
        (a.safety.directThreat === 0 && a.safety.nearThreat === 0 ? 0 : 1) -
          (b.safety.directThreat === 0 && b.safety.nearThreat === 0 ? 0 : 1) ||
        b.safety.localDefensePower - b.safety.directThreat - (a.safety.localDefensePower - a.safety.directThreat) ||
        (a.isHome ? 0 : 1) - (b.isHome ? 0 : 1) ||
        b.safety.nearestEnemyDist - a.safety.nearestEnemyDist
    );
  const safeRearEntry = safeRearList[0];
  const safeRear = safeRearEntry?.sec;

  const candidateBundles: { items: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith' }[]; prio: number }[] = [];
  const mat = player.resources.materials;
  const standing = assessStandingStance(state, player);
  const aheadMonoBoost = standing.stance === 'ahead' ? 10 : 0;
  const behindHeavyBoost = standing.stance === 'behind' ? 14 : 0;
  const aheadStarbaseBoost = standing.stance === 'ahead' ? 16 : 0;

  // Bundle 0: Defend existing threatened/exposed Monolith sector with Starbase + heavy warships
  if (exposedMonos.length > 0) {
    const threatSec = exposedMonos[0]!.sec;
    const defItems: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith' }[] = [];
    let remDefMat = mat;
    let dRemDn = remSupply.dreadnought || 0;
    let dRemCr = remSupply.cruiser || 0;
    let dRemInt = remSupply.interceptor || 0;
    let dRemSb = remSupply.starbase || 0;

    if (
      hasResearch(player, 'starbase') &&
      player.faction.id !== 'the_exiles' &&
      dRemSb > 0 &&
      remDefMat >= getBaseBuildItemCost(player, 'starbase')
    ) {
      defItems.push({ sectorId: threatSec.id, itemType: 'starbase' });
      remDefMat -= getBaseBuildItemCost(player, 'starbase');
      dRemSb -= 1;
    }
    while (defItems.length < maxBuilds) {
      if (
        player.blueprints.dreadnought &&
        player.faction.id !== 'rho_indi_syndicate' &&
        dRemDn > 0 &&
        remDefMat >= getBaseBuildItemCost(player, 'dreadnought')
      ) {
        defItems.push({ sectorId: threatSec.id, itemType: 'dreadnought' });
        remDefMat -= getBaseBuildItemCost(player, 'dreadnought');
        dRemDn -= 1;
      } else if (
        player.blueprints.cruiser &&
        player.faction.id !== 'children_of_light' &&
        dRemCr > 0 &&
        remDefMat >= getBaseBuildItemCost(player, 'cruiser')
      ) {
        defItems.push({ sectorId: threatSec.id, itemType: 'cruiser' });
        remDefMat -= getBaseBuildItemCost(player, 'cruiser');
        dRemCr -= 1;
      } else if (
        player.blueprints.interceptor &&
        dRemInt > 0 &&
        remDefMat >= getBaseBuildItemCost(player, 'interceptor')
      ) {
        defItems.push({ sectorId: threatSec.id, itemType: 'interceptor' });
        remDefMat -= getBaseBuildItemCost(player, 'interceptor');
        dRemInt -= 1;
      } else {
        break;
      }
    }
    if (defItems.length > 0) {
      candidateBundles.push({ items: defItems, prio: 92 });
    }
  }

  // Bundle 1: Triple / Double Monolith (+6..9 VP!) or Monolith (+ Cruiser/Interceptor escorts up to maxBuilds)
  if (hasResearch(player, 'monolith') && player.faction.id !== 'mega_war_inc' && safeRear && safeRearEntry) {
    const mCost = getBaseBuildItemCost(player, 'monolith');
    if (maxBuilds >= 3 && safeRearList.length >= 3 && mat >= mCost * 3) {
      candidateBundles.push({
        items: [
          { sectorId: safeRearList[0]!.sec.id, itemType: 'monolith' },
          { sectorId: safeRearList[1]!.sec.id, itemType: 'monolith' },
          { sectorId: safeRearList[2]!.sec.id, itemType: 'monolith' },
        ],
        prio: (isEndgame ? 138 : 96) + aheadMonoBoost,
      });
    }
    if (maxBuilds >= 2 && safeRearList.length >= 2 && mat >= mCost * 2) {
      const dblItems: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith' }[] = [
        { sectorId: safeRearList[0]!.sec.id, itemType: 'monolith' },
        { sectorId: safeRearList[1]!.sec.id, itemType: 'monolith' },
      ];
      if (maxBuilds >= 3) {
        const rem2 = mat - mCost * 2;
        for (const st of ['cruiser', 'interceptor'] as ShipType[]) {
          if (player.blueprints[st] && (remSupply[st] || 0) > 0 && rem2 >= getBaseBuildItemCost(player, st)) {
            dblItems.push({ sectorId: frontline.id, itemType: st });
            break;
          }
        }
      }
      candidateBundles.push({
        items: dblItems,
        prio: (isEndgame ? 125 : 88) + aheadMonoBoost,
      });
    }
    if (mat >= mCost) {
      const items: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith' }[] = [
        { sectorId: safeRear.id, itemType: 'monolith' },
      ];
      let rem = mat - mCost;
      let remMCr = remSupply.cruiser || 0;
      let remMInt = remSupply.interceptor || 0;
      while (items.length < maxBuilds) {
        const escortSecId =
          items.length === 1 && safeRearEntry.safety.nearThreat > 0 && safeRearEntry.safety.localDefensePower === 0
            ? safeRear.id
            : frontline.id;
        if (player.blueprints.cruiser && remMCr > 0 && rem >= getBaseBuildItemCost(player, 'cruiser')) {
          items.push({ sectorId: escortSecId, itemType: 'cruiser' });
          rem -= getBaseBuildItemCost(player, 'cruiser');
          remMCr -= 1;
        } else if (player.blueprints.interceptor && remMInt > 0 && rem >= getBaseBuildItemCost(player, 'interceptor')) {
          items.push({ sectorId: escortSecId, itemType: 'interceptor' });
          rem -= getBaseBuildItemCost(player, 'interceptor');
          remMInt -= 1;
        } else {
          break;
        }
      }
      candidateBundles.push({ items, prio: (isEndgame ? 105 : 74) + aheadMonoBoost });
    }
  }

  // Bundle 2: Heavy fleet focus (Dreadnought / Cruisers; avoid spamming naked Interceptors past Round 2)
  const intUpgraded = Boolean(
    player.blueprints.interceptor?.slots.some((s) => s && !(BASIC_PART_IDS as readonly string[]).includes(s.id)) ||
      (player.blueprints.interceptor?.externalParts?.length || 0) > 0
  );
  const heavyItems: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith' }[] = [];
  let remMatH = mat;
  let remDn = remSupply.dreadnought || 0;
  let remCr = remSupply.cruiser || 0;
  let remInt = remSupply.interceptor || 0;
  for (let i = 0; i < maxBuilds; i++) {
    if (
      player.blueprints.dreadnought &&
      player.faction.id !== 'rho_indi_syndicate' &&
      remDn > 0 &&
      remMatH >= getBaseBuildItemCost(player, 'dreadnought')
    ) {
      heavyItems.push({ sectorId: frontline.id, itemType: 'dreadnought' });
      remMatH -= getBaseBuildItemCost(player, 'dreadnought');
      remDn -= 1;
    } else if (
      player.blueprints.cruiser &&
      player.faction.id !== 'children_of_light' &&
      remCr > 0 &&
      remMatH >= getBaseBuildItemCost(player, 'cruiser')
    ) {
      heavyItems.push({ sectorId: frontline.id, itemType: 'cruiser' });
      remMatH -= getBaseBuildItemCost(player, 'cruiser');
      remCr -= 1;
    } else if (
      player.blueprints.interceptor &&
      remInt > 0 &&
      remMatH >= getBaseBuildItemCost(player, 'interceptor') &&
      (state.round <= 2 || intUpgraded || heavyItems.length > 0)
    ) {
      heavyItems.push({ sectorId: frontline.id, itemType: 'interceptor' });
      remMatH -= getBaseBuildItemCost(player, 'interceptor');
      remInt -= 1;
    }
  }
  if (heavyItems.length > 0) {
    candidateBundles.push({ items: heavyItems, prio: (isEndgame ? 45 : 70) + behindHeavyBoost });
  }

  // Bundle 3: Swarm Cruisers / Interceptors OR Starbase + escorts OR Orbital
  if (hasResearch(player, 'starbase') && player.faction.id !== 'the_exiles' && (remSupply.starbase || 0) > 0) {
    const sbCost = getBaseBuildItemCost(player, 'starbase');
    const border = [...owned].sort((a, b) => b.victoryPoints - a.victoryPoints)[0]!;
    if (mat >= sbCost) {
      const sbItems: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith' }[] = [
        { sectorId: border.id, itemType: 'starbase' },
      ];
      let sbRem = mat - sbCost;
      let sRemCr = remSupply.cruiser || 0;
      let sRemInt = remSupply.interceptor || 0;
      while (sbItems.length < maxBuilds) {
        if (player.blueprints.cruiser && sRemCr > 0 && sbRem >= getBaseBuildItemCost(player, 'cruiser')) {
          sbItems.push({ sectorId: frontline.id, itemType: 'cruiser' });
          sbRem -= getBaseBuildItemCost(player, 'cruiser');
          sRemCr -= 1;
        } else if (player.blueprints.interceptor && sRemInt > 0 && sbRem >= getBaseBuildItemCost(player, 'interceptor')) {
          sbItems.push({ sectorId: frontline.id, itemType: 'interceptor' });
          sbRem -= getBaseBuildItemCost(player, 'interceptor');
          sRemInt -= 1;
        } else {
          break;
        }
      }
      candidateBundles.push({
        items: sbItems,
        prio: 50 + aheadStarbaseBoost + (player.faction.id === 'planta' ? 8 : 0),
      });
    }
  }
  if (hasResearch(player, 'orbital') && state.round <= 5 && safeRear && !safeRear.structures?.orbital && !safeRear.hasOrbital) {
    const oCost = getBaseBuildItemCost(player, 'orbital');
    if (mat >= oCost) {
      candidateBundles.push({ items: [{ sectorId: safeRear.id, itemType: 'orbital' }], prio: 46 });
    }
  }

  candidateBundles.sort((a, b) => b.prio - a.prio);
  const actions: GameAction[] = [];
  const seen = new Set<string>();
  for (const b of candidateBundles) {
    const bundleMatCost = b.items.reduce(
      (sum, it) => sum + getBaseBuildItemCost(player, it.itemType, Boolean(it.upgradeFromShipId)),
      0
    );
    if (!pulsarSectorId && !canAffordExtraDiscSafely(player, 1, 0, true, { materials: bundleMatCost }, state)) continue;
    if (!validateBuildItems(state, player, b.items).valid) continue;
    const key = b.items.map((i) => `${i.sectorId}:${i.itemType}`).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const act: GameAction = { type: 'BUILD', playerId: player.id, items: b.items, pulsarSectorId };
    if (validateAction(state, act).valid) {
      actions.push(act);
      if (actions.length >= limit) break;
    }
  }
  return actions;
}

function findShortestReachableMovePath(
  state: GameState,
  playerId: string,
  shipId: string,
  fromSectorId: string,
  toSectorId: string,
  priorMoves: MoveStep[],
  activationIndex: number
): MoveStep[] | null {
  if (fromSectorId === toSectorId) return null;
  const visited = new Set<string>([fromSectorId]);
  const queue: { secId: string; path: MoveStep[] }[] = [{ secId: fromSectorId, path: [] }];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const options = computeReachableMoveDestinations(
      state,
      playerId,
      shipId,
      [...priorMoves, ...cur.path],
      activationIndex
    );
    for (const opt of options) {
      if (opt.subsector) continue;
      if (opt.sectorId === toSectorId) {
        return [
          ...cur.path,
          { shipId, fromSectorId: cur.secId, toSectorId: opt.sectorId, activationIndex },
        ];
      }
      if (!visited.has(opt.sectorId) && cur.path.length < 3) {
        visited.add(opt.sectorId);
        queue.push({
          secId: opt.sectorId,
          path: [...cur.path, { shipId, fromSectorId: cur.secId, toSectorId: opt.sectorId, activationIndex }],
        });
      }
    }
  }
  return null;
}

function generateMoveCandidates(
  state: GameState,
  player: PlayerState,
  simCtx: SimContext,
  pulsarSectorId?: string,
  limit = 4
): GameAction[] {
  const moveTradeCap = getTradeReserveCap(player, state, true);
  if (!pulsarSectorId && !canAffordExtraDiscSafely(player, 1, 0, true, undefined, state, moveTradeCap)) return [];
  const maxActs = pulsarSectorId ? 1 : getEffectiveMoveActivationLimit(player);
  if (maxActs <= 0) return [];

  const isEndgame = state.round >= state.maxRounds - 1;
  const isRoundFinal = state.round === state.maxRounds;
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const hasWormholeGen = playerHasWormholeGenerator(player);
  const standing = assessStandingStance(state, player);
  const leaderId = standing.leaderId;

  const mobileUnits: { shipId: string; shipType: ShipType; sector: SectorTile; power: number }[] = [];
  for (const sec of state.sectors) {
    for (const s of sec.ships) {
      if (s.ownerId === player.id && s.type !== 'starbase' && s.type !== 'orbital') {
        const st = s.type as ShipType;
        const bp = player.blueprints[st];
        const power = bp ? evaluateBlueprintCombatHeuristic(bp, calculateBlueprintStats(bp, state.expansions), st) : 12;
        mobileUnits.push({ shipId: s.id, shipType: st, sector: sec, power });
      }
    }
  }
  if (mobileUnits.length === 0) return [];

  const reachMap = new Map<string, Set<string>>();
  for (const u of mobileUnits) {
    const direct = computeReachableMoveDestinations(state, player.id, u.shipId, [], 0);
    if (direct.length === 0) continue;
    const targetIds = new Set(direct.filter((d) => !d.subsector).map((d) => d.sectorId));
    const bp = player.blueprints[u.shipType];
    const spd = bp ? calculateBlueprintStats(bp, state.expansions).totalDriveSpeed : 1;
    if (spd >= 2) {
      for (const sec of state.sectors) {
        if (sec.id !== u.sector.id && !targetIds.has(sec.id) && getHexDistance(u.sector.coord, sec.coord) <= spd + 1) {
          if (findShortestReachableMovePath(state, player.id, u.shipId, u.sector.id, sec.id, [], 0)) {
            targetIds.add(sec.id);
          }
        }
      }
    }
    if (targetIds.size > 0) reachMap.set(u.shipId, targetIds);
  }

  const targetPool: { sec: SectorTile; preScore: number }[] = [];
  for (const sec of state.sectors) {
    const attackers = mobileUnits.filter((u) => reachMap.get(u.shipId)?.has(sec.id));
    if (attackers.length === 0) continue;

    const { defenders, enemyValue, isNeutralOnly } = buildEnemySidesForSectorSim(
      state,
      sec,
      player.id,
      peacefulAncients
    );
    const isAlly = Boolean(sec.discOwner && (player.ambassadorTiles || []).includes(sec.discOwner));
    const hasEnemyPlayer =
      (sec.discOwner && sec.discOwner !== player.id && !isAlly) ||
      sec.ships.some((s) => s.ownerId !== player.id && s.ownerId !== 'ancient');
    const isLeaderSec = Boolean(sec.discOwner && sec.discOwner === leaderId);

    const emptyRepSlots = Math.max(0, getMaxReputationTilesForPlayer(player) - (player.reputationTiles?.length || 0));

    if (defenders.length > 0 && !(isNeutralOnly && peacefulAncients && !hasEnemyPlayer)) {
      const catchUpBonus =
        standing.aggressionFactor > 0 && (sec.hasGCDS || isLeaderSec)
          ? Math.round(standing.aggressionFactor * 20)
          : 0;
      const vpGain =
        sec.victoryPoints * (isEndgame ? 18 : 11) +
        (sec.structures?.monolith ? 36 : 0) +
        (sec.hasGCDS ? 64 : 0) +
        (emptyRepSlots > 0 ? (sec.hasGCDS ? 24 : 16) : 4) +
        (isLeaderSec ? sec.victoryPoints * (state.round >= 5 ? 16 : 6) : 0) +
        (sec.hasDiscovery && !sec.discoveryClaimed ? 14 : 0) +
        (isAlly ? (isRoundFinal ? -8 : -48) : 0) +
        catchUpBonus +
        (hasEnemyPlayer ? 12 : 8);
      targetPool.push({ sec, preScore: vpGain - enemyValue * 0.2 });
    } else if ((sec.discOwner && sec.discOwner !== player.id && !isAlly) || (sec.isBlackHole && sec.discoveryTile && !sec.discoveryClaimed)) {
      const catchUpCaptureBonus =
        standing.aggressionFactor > 0 && isLeaderSec ? Math.round(standing.aggressionFactor * 20) : 0;
      const vpGain =
        sec.victoryPoints * (isEndgame ? 20 : 12) +
        (sec.structures?.monolith ? 36 : 0) +
        (isLeaderSec ? sec.victoryPoints * (state.round >= 5 ? 18 : 6) : 0) +
        catchUpCaptureBonus +
        (sec.discoveryTile && !sec.discoveryClaimed ? 16 : 0);
      targetPool.push({ sec, preScore: vpGain + 14 });
    } else if (sec.discOwner === player.id) {
      // Defensive reinforcement or staging toward Center/leader
      const connected = state.sectors.filter(
        (o) => o.id !== sec.id && areSectorsConnected(sec, o, hasWormholeGen, state.warpedUniverse?.conduits)
      );
      const adjEnemy = connected.some((o) => o.ships.some((sh) => sh.ownerId !== player.id && sh.ownerId !== 'ancient'));
      const adjGcds = connected.some((o) => o.hasGCDS);
      const adjTarget = connected.some(
        (o) => o.hasGCDS || (!peacefulAncients && getNetNeutralAncients(o) > 0 && o.victoryPoints >= 2) || o.discOwner === leaderId
      );
      const hasMono = Boolean(sec.structures?.monolith || sec.hasMonolith);
      const aheadDefBoost = standing.stance === 'ahead' ? 16 : 0;
      if (hasMono && assessSectorMonolithSafety(state, player, sec).isExposed) {
        targetPool.push({ sec, preScore: 48 + sec.victoryPoints * 6 + 38 + aheadDefBoost });
      } else if (adjEnemy && sec.victoryPoints >= 2) {
        targetPool.push({ sec, preScore: 22 + sec.victoryPoints * 5 + aheadDefBoost });
      } else if (adjGcds && !isRoundFinal) {
        targetPool.push({ sec, preScore: 30 });
      } else if (adjTarget && !isRoundFinal) {
        targetPool.push({ sec, preScore: 18 });
      }
    }
  }

  targetPool.sort((a, b) => b.preScore - a.preScore);
  const actions: GameAction[] = [];

  for (const t of targetPool.slice(0, 6)) {
    const eligible = mobileUnits
      .filter((u) => reachMap.get(u.shipId)?.has(t.sec.id))
      .sort((a, b) => b.power - a.power);
    if (eligible.length === 0) continue;

    const { defenders, isNeutralOnly } = buildEnemySidesForSectorSim(state, t.sec, player.id, peacefulAncients);
    const chosen = eligible.slice(0, defenders.length > 0 ? maxActs : 1);
    const moves: MoveStep[] = [];
    const moved: typeof eligible = [];
    for (let i = 0; i < chosen.length; i++) {
      const u = chosen[i]!;
      const path = findShortestReachableMovePath(state, player.id, u.shipId, u.sector.id, t.sec.id, moves, i);
      if (path) {
        moves.push(...path);
        moved.push(u);
      }
    }
    if (moves.length === 0) continue;

    // Gate hopeless suicide assaults using fast cached sim
    if (defenders.length > 0) {
      const counts: Record<string, number> = {};
      for (const u of moved) counts[u.shipType] = (counts[u.shipType] || 0) + 1;
      for (const s of t.sec.ships) {
        if (s.ownerId === player.id) counts[s.type] = (counts[s.type] || 0) + 1;
      }
      const sim = runCachedCombatSim(
        simCtx,
        {
          factionId: player.faction.id,
          name: player.name,
          isNpc: false,
          shipCounts: counts,
          blueprints: player.blueprints,
          hasAntimatterSplitter: hasResearch(player, 'antimatter_splitter'),
        },
        defenders,
        32,
        state.expansions
      );
      const emptyRepSlots = Math.max(0, getMaxReputationTilesForPlayer(player) - (player.reputationTiles?.length || 0));
      const winProb = sim ? sim.attackerWinRate / 100 : 0;
      const baseMinWin = isNeutralOnly
        ? t.sec.hasGCDS
          ? 0.60
          : isEndgame
          ? 0.58
          : emptyRepSlots > 0
          ? 0.65
          : 0.70
        : isEndgame
        ? 0.55
        : 0.64;
      const stanceDelta = -standing.aggressionFactor * 0.09;
      const minWin = Math.max(0.46, Math.min(0.84, baseMinWin + stanceDelta));
      if (sim && winProb < minWin) continue;
    }

    const act: GameAction = { type: 'MOVE', playerId: player.id, moves, pulsarSectorId };
    if (validateAction(state, act).valid) {
      actions.push(act);
      if (actions.length >= limit) break;
    }
  }

  return actions;
}

function generateInfluenceCandidates(state: GameState, player: PlayerState, limit = 2): GameAction[] {
  const maxInf = getMaxInfluenceActivations(player);
  if (maxInf <= 0 || player.influenceTrack.discsOnTrack <= 0) return [];

  const summary = calculatePlayerRoundSummary(player);
  const hasWormholeGen = playerHasWormholeGenerator(player);
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const isEndgame = state.round >= state.maxRounds - 1;
  const actions: GameAction[] = [];

  const claimable = state.sectors
    .filter((s) => {
      if (s.discOwner || s.isNebula || s.isBlackHole || s.isSupernovaExploded || s.hasGCDS) return false;
      const anc = getNetNeutralAncients(s);
      if (anc > 0 && !peacefulAncients) return false;
      if (s.ships.some((sh) => sh.ownerId !== player.id && (!peacefulAncients || sh.ownerId !== 'ancient'))) return false;
      return true;
    })
    .map((s) => {
      const openPlanets = s.planets.filter((p) => !p.colonizedBy && (!p.isAdvanced || canColonizePlanetSlot(player, p).canColonize)).length;
      const val =
        s.victoryPoints * 12 +
        (player.faction.id === 'planta' ? 11 : 0) +
        (peacefulAncients ? getNetNeutralAncients(s) * 8 : 0) +
        (s.isPulsar ? 14 : 0) +
        openPlanets * 10 +
        (s.hasArtifact && player.hasArtifactCodex ? 10 : 0);
      return { sec: s, val };
    })
    .sort((a, b) => b.val - a.val);

  // Claim up to maxInf rich sectors (using 2 + chosenClaimIds.length exact disc accounting, or post-colonize solvency on 1st claim)
  if (player.influenceTrack.discsOnTrack >= 2 || (isEndgame && player.influenceTrack.discsOnTrack >= 1)) {
    const seqIds: string[] = [];
    for (const c of claimable) {
      if (seqIds.length >= maxInf) break;
      if (c.val < 12) continue;
      const canAfford =
        seqIds.length === 0
          ? canAffordSectorClaimAfterColonize(player, c.sec, 2, 0, state)
          : canAffordExtraDiscSafely(player, 2 + seqIds.length, 0, true, undefined, state);
      if (!canAfford) break;
      const validSeq = findValidClaimSequence(
        [...seqIds, c.sec.id],
        state.sectors,
        player.id,
        [],
        hasWormholeGen,
        state.warpedUniverse?.conduits,
        player.faction.id === 'descendants_of_draco',
        player
      );
      if (validSeq) seqIds.push(c.sec.id);
    }
    if (seqIds.length > 0) {
      const canRefresh = getInfluenceColonyShipRefreshes(player) > 0 && player.colonyShips.ready < player.colonyShips.total;
      const act: GameAction = {
        type: 'INFLUENCE',
        playerId: player.id,
        claimSectors: seqIds,
        refreshColonyShips: canRefresh ? true : undefined,
      };
      if (validateAction(state, act).valid) actions.push(act);
    }
  }

  // Refresh-only colony ships when holding >= 2 open colonizable habitats
  if (
    actions.length === 0 &&
    getInfluenceColonyShipRefreshes(player) > 0 &&
    player.colonyShips.ready <= 1 &&
    player.colonyShips.total - player.colonyShips.ready >= 2 &&
    canAffordExtraDiscSafely(player, 1, 0, true, undefined, state)
  ) {
    const openOwnedPlanets = getOwnedSectors(state, player.id).reduce(
      (cnt, s) =>
        cnt + s.planets.filter((p) => !p.colonizedBy && (!p.isAdvanced || canColonizePlanetSlot(player, p).canColonize)).length,
      0
    );
    if (openOwnedPlanets >= 2) {
      const refAct: GameAction = { type: 'INFLUENCE', playerId: player.id, refreshColonyShips: true };
      if (validateAction(state, refAct).valid) actions.push(refAct);
    }
  }

  // Abandon weak empty hexes -> claim richer OR relieve upkeep
  const discardCandidates = getOwnedSectors(state, player.id)
    .filter((s) => {
      if (s.id === `home_sector_${player.id}`) return false;
      if (s.structures?.monolith || s.hasMonolith || s.victoryPoints >= 2 || s.isPulsar || s.sectorNumber === 1) return false;
      if (s.ships.some((sh) => sh.ownerId === player.id)) return false;
      return true;
    })
    .map((s) => {
      let ret: 'money' | 'science' | 'material' = 'money';
      let cubePenalty = 0;
      let moneyCubes = 0;
      for (const p of s.planets) {
        if (p.colonizedBy === player.id && p.colonizedResource) {
          if (p.colonizedResource === 'money') moneyCubes += 1;
          cubePenalty += p.colonizedResource === 'money' ? 12 : 5;
          ret = p.colonizedResource;
        }
      }
      return { sec: s, cost: s.victoryPoints * 11 + (player.faction.id === 'planta' ? 11 : 0) + cubePenalty, ret, moneyCubes };
    })
    .sort((a, b) => a.cost - b.cost);

  if (discardCandidates.length > 0) {
    const ab = discardCandidates[0]!;
    if (
      maxInf >= 2 &&
      claimable.length > 0 &&
      claimable[0]!.val >= ab.cost + 12 &&
      canAffordExtraDiscSafely(player, 1, 0, true, undefined, state) &&
      !(ab.moneyCubes > 0 && summary.projectedMoney < 2)
    ) {
      const swapSeq = findValidClaimSequence(
        [claimable[0]!.sec.id],
        state.sectors,
        player.id,
        [ab.sec.id],
        hasWormholeGen,
        state.warpedUniverse?.conduits,
        player.faction.id === 'descendants_of_draco',
        player
      );
      if (swapSeq) {
        const swapAct: GameAction = {
          type: 'INFLUENCE',
          playerId: player.id,
          abandonSectors: [ab.sec.id],
          abandonReturnTrack: { [ab.sec.id]: ab.ret },
          claimSectors: swapSeq,
          refreshColonyShips: player.colonyShips.ready < player.colonyShips.total ? true : undefined,
        };
        if (validateAction(state, swapAct).valid) actions.push(swapAct);
      }
    }
    const nonMoneyCandidates = discardCandidates.filter((c) => c.moneyCubes === 0);
    if (summary.projectedMoney < -1 && state.round < state.maxRounds && maxInf >= 2 && nonMoneyCandidates.length >= 2) {
      const c0 = nonMoneyCandidates[0]!;
      const c1 = nonMoneyCandidates[1]!;
      const reliefAct: GameAction = {
        type: 'INFLUENCE',
        playerId: player.id,
        abandonSectors: [c0.sec.id, c1.sec.id],
        abandonReturnTrack: { [c0.sec.id]: c0.ret, [c1.sec.id]: c1.ret },
      };
      if (validateAction(state, reliefAct).valid) actions.push(reliefAct);
    }
  }

  return actions.slice(0, limit);
}

function generateExploreCandidate(
  state: GameState,
  player: PlayerState,
  isSecondActivation = false
): { action: GameAction; staticVal: number } | null {
  if (!isSecondActivation && !canAffordExtraDiscSafely(player, 1, 0, true, undefined, state)) return null;
  const targets = getExplorableHexes(
    state.sectors,
    player.id,
    playerHasWormholeGenerator(player),
    state.sectorDecks,
    state.warpedUniverse?.conduits,
    state.warpedUniverse?.warpSectors
  );
  if (targets.length === 0) return null;

  const isEndgame = state.round >= state.maxRounds - 1;
  const activePlayers = state.players.filter((p) => !p.isEliminated).length;
  const ownedCnt = getOwnedSectors(state, player.id).length;
  const wantMoreSpace = activePlayers === 2 ? ownedCnt < 9 : ownedCnt < 6;

  let bestT: (typeof targets)[0] | null = null;
  let bestVal = -Infinity;
  for (const t of targets) {
    // Public ring value only (never peeks inside sectorDecks!)
    const base = t.ring === 1 ? 58 : t.ring === 2 ? 50 : 34;
    const adj =
      (state.round === 1 && t.ring === 3 ? 6 : 0) +
      (wantMoreSpace && state.round <= 5 ? 10 : 0) -
      (isEndgame ? 20 : 0);
    const val =
      base +
      adj +
      (player.faction.id === 'descendants_of_draco' ? 8 : 0) +
      (player.faction.id === 'planta' ? 10 : 0);
    const act: GameAction = {
      type: 'START_EXPLORE',
      playerId: player.id,
      fromCoord: t.from,
      targetCoord: t.target,
      ...(isSecondActivation ? { isSecondActivation: true } : {}),
    };
    if (val > bestVal && validateAction(state, act).valid) {
      bestVal = val;
      bestT = t;
    }
  }
  if (!bestT) return null;
  return {
    action: {
      type: 'START_EXPLORE',
      playerId: player.id,
      fromCoord: bestT.from,
      targetCoord: bestT.target,
      ...(isSecondActivation ? { isSecondActivation: true } : {}),
    },
    staticVal: bestVal,
  };
}

function generateProactiveTradeCandidates(
  state: GameState,
  player: PlayerState,
  simCtx: SimContext
): { tradeAction: GameAction; targetFollowUp: GameAction; priorityUnlock: boolean }[] {
  const results: { tradeAction: GameAction; targetFollowUp: GameAction; priorityUnlock: boolean }[] = [];
  const summary = calculatePlayerRoundSummary(player);
  const upkeepAfter1Disc = getUpkeepForDiscs(Math.max(0, player.influenceTrack.discsOnTrack - 1));
  const minMoneyKeep = Math.max(0, upkeepAfter1Disc - summary.income.money);
  const isEndgame = state.round >= state.maxRounds - 1;
  const singleLine = isSingleTechLineFaction(player.faction.id);

  type ResKey = 'money' | 'science' | 'materials';
  const toKey = (r: ResKey): 'money' | 'science' | 'material' => (r === 'materials' ? 'material' : r);
  const sources: ResKey[] = ['money', 'science', 'materials'];

  // Check if trading unlocks unaffordable top RESEARCH or BUILD (without burning scarce Science in early/mid game)
  for (const toRes of ['science', 'materials'] as const) {
    let perTargetCount = 0;
    let maxGain = 0;
    const viable: { fromRes: ResKey; spend: number; receive: number; maxBatches: number }[] = [];
    for (const fromRes of sources) {
      if (fromRes === toRes) continue;
      const rate = getTradeRateForResource(player, toKey(fromRes));
      const keep = fromRes === 'money' ? minMoneyKeep : fromRes === 'science' && toRes === 'materials' && !isEndgame ? 6 : 2;
      const batches = Math.floor(Math.max(0, player.resources[fromRes] - keep) / rate.spend);
      if (batches > 0) {
        maxGain += batches * rate.receive;
        viable.push({ fromRes, spend: rate.spend, receive: rate.receive, maxBatches: batches });
      }
    }
    if (maxGain <= 0) continue;

    const boostedP = clonePlayer(player);
    boostedP.resources[toRes] += maxGain;
    const boostedState: GameState = {
      ...state,
      players: state.players.map((p) => (p.id === player.id ? boostedP : p)),
    };

    const followUps =
      toRes === 'science'
        ? generateResearchCandidates(boostedState, boostedP, 3)
        : generateBuildCandidates(boostedState, boostedP, undefined, 2);

    viable.sort((a, b) => a.spend / a.receive - b.spend / b.receive);
    for (const follow of followUps) {
      // Must NOT already be affordable directly without trade
      if (validateAction(state, follow).valid) continue;

      let requiredCost = 0;
      let priorityUnlock = false;
      if (follow.type === 'RESEARCH') {
        const list = follow.researches || (follow.techId ? [{ techId: follow.techId, targetTrack: follow.targetTrack }] : []);
        const cMap = {
          military: player.techTrack.militaryCount,
          grid: player.techTrack.gridCount,
          nano: player.techTrack.nanoCount,
        };
        let sTotal = player.techTrack.researched.length;
        for (const item of list) {
          const t = state.techSupply.find((x) => x.id === item.techId);
          if (!t) continue;
          const tr = (item.targetTrack || (t.category === 'military' || t.category === 'grid' || t.category === 'nano' ? t.category : 'nano')) as 'military' | 'grid' | 'nano';
          const cnt = singleLine ? sTotal++ : cMap[tr]++;
          requiredCost += calculateTechCost(t, cnt, tr, player.faction.id);
          if (
            t.id === 'monolith' ||
            t.id === 'quantum_grid' ||
            t.id === 'plasma_cannon' ||
            t.id === 'positron_computer' ||
            t.id === 'improved_hull' ||
            cnt >= 3
          ) {
            priorityUnlock = true;
          }
        }
      } else if (follow.type === 'BUILD') {
        for (const it of follow.items) {
          requiredCost += getBaseBuildItemCost(player, it.itemType, Boolean(it.upgradeFromShipId));
          if (it.itemType === 'monolith') priorityUnlock = true;
        }
      }

      const deficit = requiredCost - player.resources[toRes];
      if (deficit <= 0) continue;

      for (const src of viable) {
        if (!isEndgame && src.spend >= 4 && !priorityUnlock) {
          continue;
        }
        // Guard against destructive 2:1 Science -> Materials burns in Rounds 1-6 unless building a Monolith or topping up 1-2 mats for heavy ships
        if (!isEndgame && src.fromRes === 'science' && toRes === 'materials') {
          const isMonolith = follow.type === 'BUILD' && follow.items.some((i) => i.itemType === 'monolith');
          const isHeavyShipTopUp =
            follow.type === 'BUILD' &&
            deficit <= 2 &&
            follow.items.some((i) => i.itemType === 'cruiser' || i.itemType === 'dreadnought');
          if (!isMonolith && !isHeavyShipTopUp) continue;
        }

        const batches = Math.ceil(deficit / src.receive);
        if (batches > src.maxBatches) continue;
        const spendAmt = batches * src.spend;
        if (!isEndgame && src.fromRes === 'science' && (player.resources.science - spendAmt < 6 || (src.spend >= 4 && toRes === 'materials'))) {
          const isMonolith = follow.type === 'BUILD' && follow.items.some((i) => i.itemType === 'monolith');
          if (!isMonolith) continue;
        }

        const tradeAct: GameAction = {
          type: 'TRADE',
          playerId: player.id,
          fromResource: src.fromRes,
          toResource: toRes,
          amount: spendAmt,
        };
        if (!validateAction(state, tradeAct).valid) continue;

        const simPost = executeAction(cloneStateForPlanning(state), tradeAct);
        if (simPost.success && validateAction(simPost.newState, follow).valid) {
          const postTradePlayer = simPost.newState.players.find((p) => p.id === player.id);
          const followSpent =
            follow.type === 'RESEARCH' ? { science: requiredCost } : { materials: requiredCost };
          if (postTradePlayer && !canAffordExtraDiscSafely(postTradePlayer, 1, 0, true, followSpent, simPost.newState)) {
            continue;
          }
          const isHeavyMoneyToMat =
            src.fromRes === 'money' &&
            toRes === 'materials' &&
            follow.type === 'BUILD' &&
            follow.items.some((i) => i.itemType === 'cruiser' || i.itemType === 'dreadnought');
          results.push({
            tradeAction: tradeAct,
            targetFollowUp: follow,
            priorityUnlock: priorityUnlock || isHeavyMoneyToMat,
          });
          perTargetCount += 1;
          break;
        }
      }
      if (perTargetCount >= 2) break;
    }
  }

  void simCtx;
  return results.sort((a, b) => Number(b.priorityUnlock) - Number(a.priorityUnlock)).slice(0, 4);
}

// ---------------------------------------------------------------------------
// Pending, Explore, Discovery, Diplomacy & Combat Tactics
// ---------------------------------------------------------------------------

function handleHardDiplomacyProposal(state: GameState, player: PlayerState, initiatorId: string): GameAction {
  const check = canExchangeAmbassadors(state, initiatorId, player.id);
  const { scores } = computeCurrentScores(state);
  const myVp = scores[player.id]?.total ?? 0;
  const initVp = scores[initiatorId]?.total ?? 0;

  // Reject if invalid, if endgame and initiator is leading ahead of us, or if we have strong attack fleet ready right next to them
  const isEndgame = state.round >= state.maxRounds - 1;
  const shouldDecline = !check.canExchange || (isEndgame && initVp >= myVp + 2) || initVp >= myVp + 5;

  if (shouldDecline) {
    return {
      type: 'RESPOND_DIPLOMACY',
      playerId: player.id,
      accept: false,
    };
  }

  const tracks: ('money' | 'science' | 'material')[] = ['money', 'science', 'material'];
  const bestCube =
    tracks
      .filter((tr) => player.population[tr].cubesOnBoard > 0)
      .sort((a, b) => getMarginalIncomeGain(player, b) - getMarginalIncomeGain(player, a))[0] || 'money';

  return {
    type: 'RESPOND_DIPLOMACY',
    playerId: player.id,
    accept: true,
    targetCube: bestCube,
  };
}

function findHardProactiveDiplomacyAction(state: GameState, player: PlayerState): GameAction | null {
  if (state.players.length < 4 || state.phase !== 'ACTION_PHASE' || state.round > 6) return null;
  if (player.hasPassed || state.passedPlayerIds.includes(player.id)) return null;

  const { scores } = computeCurrentScores(state);
  const myVp = scores[player.id]?.total ?? 0;

  // Pick best non-leader eligible ally that hasn't already had a diplomacy log this round (strict anti-loop!)
  const candidates: { target: PlayerState; score: number }[] = [];
  for (const other of state.players) {
    if (other.id === player.id || other.isEliminated) continue;
    const otherVp = scores[other.id]?.total ?? 0;
    if (otherVp >= myVp + 4) continue; // Don't gift VP to runaway leader

    const alreadyTriedThisRound = state.log.some(
      (entry) =>
        entry.round === state.round &&
        entry.message.includes(player.name) &&
        entry.message.includes(other.name) &&
        (entry.message.includes('Ambassador') || entry.message.includes('Diplomatic'))
    );
    if (alreadyTriedThisRound) continue;

    if (!canExchangeAmbassadors(state, player.id, other.id).canExchange) continue;
    candidates.push({ target: other, score: 10 - (otherVp - myVp) });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  const target = candidates[0]!.target;

  const tracks: ('money' | 'science' | 'material')[] = ['money', 'science', 'material'];
  const summary = calculatePlayerRoundSummary(player);
  const bestCube =
    tracks
      .filter((tr) => player.population[tr].cubesOnBoard > 0)
      .sort((a, b) => {
        const gainDiff = getMarginalIncomeGain(player, b) - getMarginalIncomeGain(player, a);
        const penA = a === 'money' && summary.projectedMoney < 2 ? -2 : 0;
        const penB = b === 'money' && summary.projectedMoney < 2 ? -2 : 0;
        return gainDiff + (penB - penA);
      })[0] || 'money';

  const act: GameAction = {
    type: 'PROPOSE_DIPLOMACY',
    playerId: player.id,
    targetPlayerId: target.id,
    initiatorCube: bestCube,
  };
  return validateAction(state, act).valid ? act : null;
}

function handleHardPendingExplore(state: GameState, player: PlayerState): GameAction {
  const pe = state.pendingExplore!;
  const tiles = pe.tiles && pe.tiles.length > 0 ? pe.tiles : [pe.tile];
  const hasWormholeGen = playerHasWormholeGenerator(player);
  const sourceSector = state.sectors.find((s) => areCoordsEqual(s.coord, pe.fromCoord));
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const isEndgame = state.round >= state.maxRounds - 1;

  const mobileCount = state.sectors.reduce(
    (sum, s) => sum + s.ships.filter((sh) => sh.ownerId === player.id && sh.type !== 'starbase' && sh.type !== 'orbital').length,
    0
  );

  let best: { idx: number; rot: number; score: number; tile: SectorTile } | null = null;
  tiles.forEach((tile, idx) => {
    const legalRots = sourceSector
      ? findLegalExploreRotations(sourceSector, tile, pe.targetCoord, hasWormholeGen, state.sectors, player.id, state.warpedUniverse?.conduits)
      : [0, 1, 2, 3, 4, 5];
    for (const rot of legalRots) {
      const testTile: SectorTile = { ...tile, coord: pe.targetCoord, rotation: rot };
      let score = testTile.victoryPoints * 9 + (player.faction.id === 'planta' ? 10 : 0);
      if (testTile.hasArtifact) score += 6;
      if (testTile.hasDiscovery) score += isEndgame ? 11 : 10;
      if (testTile.isPulsar) score += 12;

      for (const p of testTile.planets) {
        score += !p.isAdvanced || canColonizePlanetSlot(player, p).canColonize ? 12 : 3;
      }

      const anc = testTile.ancientsCount || 0;
      if (anc > 0) {
        if (peacefulAncients) {
          score += anc * 13;
        } else {
          score -= anc >= 2 && mobileCount < 4 && state.round <= 2 ? 22 : anc * 4;
        }
      }

      let ownConn = 0;
      let rivalThreatConn = 0;
      for (const s of state.sectors) {
        if (getHexDistance(s.coord, pe.targetCoord) !== 1) continue;
        if (!areSectorsConnected(testTile, s, hasWormholeGen, state.warpedUniverse?.conduits)) continue;
        if (s.discOwner === player.id) ownConn += 1;
        else if (s.ships.some((sh) => sh.ownerId !== player.id && sh.ownerId !== 'ancient')) rivalThreatConn += 1;
      }
      score += ownConn * 7 - rivalThreatConn * 12;
      if (!best || score > best.score) best = { idx, rot, score, tile: testTile };
    }
  });

  if (!best) {
    return {
      type: 'EXPLORE',
      playerId: player.id,
      fromCoord: pe.fromCoord,
      targetCoord: pe.targetCoord,
      rotation: 0,
      discard: true,
      claimInfluence: false,
      isSecondActivation: pe.isSecondActivation,
    };
  }

  const chosen = best.tile;
  const openPlanets = chosen.planets.filter((p) => !p.isAdvanced || canColonizePlanetSlot(player, p).canColonize).length;
  const anc = chosen.ancientsCount || 0;
  const isTrap =
    !(peacefulAncients && anc > 0) &&
    ((anc >= 2 && !peacefulAncients && mobileCount < 3 && openPlanets < 2) ||
      (best.score < 8 && openPlanets === 0 && !chosen.hasDiscovery && state.round <= 5));

  const canClaim =
    !isTrap &&
    player.influenceTrack.discsOnTrack > 0 &&
    (anc === 0 || peacefulAncients) &&
    (openPlanets > 0 || chosen.victoryPoints >= 2 || Boolean(chosen.isPulsar) || (peacefulAncients && anc > 0)) &&
    canAffordSectorClaimAfterColonize(player, chosen, pe.isSecondActivation ? 1 : 2, 0, state);

  return {
    type: 'EXPLORE',
    playerId: player.id,
    fromCoord: pe.fromCoord,
    targetCoord: pe.targetCoord,
    rotation: best.rot,
    chosenTileIndex: best.idx,
    discard: isTrap,
    claimInfluence: canClaim,
    isSecondActivation: pe.isSecondActivation,
  };
}

function handleHardPendingDiscovery(state: GameState, player: PlayerState): GameAction {
  const pd = state.pendingDiscovery!;
  const pdSector = state.sectors.find((s) => s.id === pd.sectorId);
  const options = pd.discoveryOptions && pd.discoveryOptions.length > 0 ? pd.discoveryOptions : [pd.discovery];
  const isEndgame = state.round >= state.maxRounds - 1;
  const standing = assessStandingStance(state, player);
  const vpThresh =
    (isEndgame ? 30 : state.round >= 5 ? 24 : 18) +
    (standing.stance === 'ahead' ? 4 : standing.stance === 'behind' && state.round <= 6 ? -2 : 0);
  const summary = calculatePlayerRoundSummary(player);

  let bestDisc = options[0]!;
  let bestPlan: { take: boolean; equipType?: ShipType; equipSlot?: number; chosenRes?: 'money' | 'science' | 'materials'; orbRes?: 'money' | 'science'; score: number } = {
    take: false,
    score: vpThresh,
  };

  for (const d of options) {
    const rw = d.immediateReward || {};
    let candidate = { take: false, score: vpThresh } as typeof bestPlan;

    if (rw.grantStructure === 'monolith') {
      if (!pdSector || !assessSectorMonolithSafety(state, player, pdSector).isExposed) {
        candidate = { take: true, score: 45 };
      }
    } else if (d.shipPartId && player.faction.id !== 'mega_war_inc') {
      const part = SHIP_PARTS[d.shipPartId];
      if (part) {
        const isMuon = d.shipPartId === 'muon_source';
        let bestEq: { st: ShipType; slot?: number; gain: number } | null = null;
        for (const st of ['cruiser', 'dreadnought', 'interceptor'] as ShipType[]) {
          const bp = player.blueprints[st];
          if (!bp) continue;
          if (isMuon) {
            if (bp.externalParts?.some((p) => p.id === 'muon_source')) continue;
            const tBp = { ...bp, slots: [...bp.slots], externalParts: [...(bp.externalParts || []), part] };
            if (isShipBlueprintValid(tBp, state.expansions)) {
              const g = 24 + (st === 'cruiser' ? 6 : 2);
              if (!bestEq || g > bestEq.gain) bestEq = { st, gain: g };
            }
          } else {
            const baseEval = evaluateBlueprintCombatHeuristic(bp, calculateBlueprintStats(bp, state.expansions), st);
            for (let i = 0; i < bp.maxSlots; i++) {
              if (bp.slots[i]?.id === 'shift_port' || bp.slots[i]?.id === d.shipPartId) continue;
              const tBp = { ...bp, slots: [...bp.slots] };
              tBp.slots[i] = part;
              const tStats = calculateBlueprintStats(tBp, state.expansions);
              if (!tStats.isValid || (!bp.noDrives && tStats.totalDriveSpeed <= 0)) continue;
              const delta = evaluateBlueprintCombatHeuristic(tBp, tStats, st) - baseEval + 6;
              if (delta > 12 && (!bestEq || delta > bestEq.gain)) bestEq = { st, slot: i, gain: delta };
            }
          }
        }
        if (bestEq && state.round <= 6 && bestEq.gain >= vpThresh) {
          candidate = { take: true, equipType: bestEq.st, equipSlot: bestEq.slot, score: bestEq.gain };
        }
      }
    } else if (rw.grantShipType || d.id === 'disc_ancient_cruiser') {
      const st = (rw.grantShipType || 'cruiser') as ShipType;
      const supply = getRemainingShipSupply(state.sectors, player.id, player.faction.id);
      if (player.blueprints[st] && (supply[st] || 0) > 0 && state.round <= state.maxRounds - 1) {
        const val = st === 'dreadnought' ? 32 : st === 'cruiser' ? (state.round <= 6 ? 25 : 16) : 14;
        if (val >= vpThresh) candidate = { take: true, score: val };
      }
    } else if (rw.grantStructure === 'orbital' && state.round <= 3) {
      candidate = { take: true, orbRes: summary.projectedMoney < 3 ? 'money' : 'science', score: 22 };
    } else if (rw.ancientTech && state.round <= 4) {
      candidate = { take: true, score: 23 };
    } else if (rw.choose3Resource && (summary.projectedMoney < 0 || state.round <= 2)) {
      const bestRes: 'money' | 'science' | 'materials' = summary.projectedMoney < 2 ? 'money' : 'materials';
      candidate = { take: true, chosenRes: bestRes, score: summary.projectedMoney < 0 ? 36 : 20 };
    }

    if (candidate.score > bestPlan.score) {
      bestPlan = candidate;
      bestDisc = d;
    }
  }

  const sector = state.sectors.find((s) => s.id === pd.sectorId);
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  let claimInfluence: boolean | undefined = undefined;
  if (pd.fromExplore && sector && !sector.discOwner && (!(sector.ancientsCount || 0) || peacefulAncients)) {
    const openP = sector.planets.filter((p) => !p.isAdvanced || canColonizePlanetSlot(player, p).canColonize).length;
    claimInfluence =
      player.influenceTrack.discsOnTrack > 0 &&
      (openP > 0 || sector.victoryPoints >= 2 || Boolean(sector.isPulsar) || (peacefulAncients && (sector.ancientsCount || 0) > 0)) &&
      canAffordSectorClaimAfterColonize(player, sector, 1, 0, state);
  }

  const act: GameAction = {
    type: 'DISCOVERY_CHOICE',
    playerId: player.id,
    sectorId: pd.sectorId,
    chosenDiscoveryId: pd.discoveryOptions ? bestDisc.id : undefined,
    keepForVictoryPoints: !bestPlan.take,
    claimInfluence,
    equipShipType: bestPlan.take ? bestPlan.equipType : undefined,
    equipSlotIndex: bestPlan.take ? bestPlan.equipSlot : undefined,
    chosenResource: bestPlan.take ? bestPlan.chosenRes : undefined,
    colonizeOrbitalResource: bestPlan.take ? bestPlan.orbRes : undefined,
  };
  if (validateAction(state, act).valid) return act;

  return {
    type: 'DISCOVERY_CHOICE',
    playerId: player.id,
    sectorId: pd.sectorId,
    chosenDiscoveryId: pd.discoveryOptions ? bestDisc.id : undefined,
    keepForVictoryPoints: true,
    claimInfluence,
  };
}

function handleHardPendingExploreControl(state: GameState, player: PlayerState): GameAction {
  const pec = state.pendingExploreControl!;
  const sector = state.sectors.find((s) => s.id === pec.sectorId);
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  if (!sector || player.influenceTrack.discsOnTrack <= 0 || sector.isNebula || sector.isBlackHole) {
    return { type: 'EXPLORE_CONTROL', playerId: player.id, sectorId: pec.sectorId, claimInfluence: false };
  }
  const canCol =
    player.colonyShips.ready > 0 &&
    sector.planets.some((p) => !p.colonizedBy && canColonizePlanetSlot(player, p).canColonize);
  const want =
    (!(sector.ancientsCount || 0) || peacefulAncients) &&
    (canCol || sector.victoryPoints >= 2 || Boolean(sector.isPulsar) || (peacefulAncients && (sector.ancientsCount || 0) > 0)) &&
    canAffordSectorClaimAfterColonize(player, sector, 1, 0, state);
  return { type: 'EXPLORE_CONTROL', playerId: player.id, sectorId: pec.sectorId, claimInfluence: want };
}

function handleHardPendingCombatConquest(state: GameState, player: PlayerState): GameAction {
  const pc = state.pendingCombatConquest!;
  if (pc.bombardmentSummary?.isPendingConfirm) {
    return {
      type: 'CONFIRM_BOMBARDMENT',
      playerId: player.id,
      sectorId: pc.sectorId,
    };
  }
  if (pc.bombardmentSummary?.isPendingTargetSelection) {
    const secTargets = state.sectors.find((s) => s.id === pc.sectorId);
    const eligibleIndices = (secTargets?.planets || [])
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => {
        if (!p.colonizedBy || p.colonizedBy === player.id) return false;
        const owner = state.players.find((pl) => pl.id === p.colonizedBy);
        return owner?.faction.id !== 'planta';
      })
      .slice(0, pc.bombardmentSummary.totalDamage)
      .map(({ idx }) => idx);
    return {
      type: 'SELECT_BOMBARDMENT_TARGETS',
      playerId: player.id,
      sectorId: pc.sectorId,
      targetPlanetIndices: eligibleIndices,
    };
  }
  const sector = state.sectors.find((s) => s.id === pc.sectorId);
  if (!sector) {
    return { type: 'COMBAT_CONQUEST', playerId: player.id, sectorId: pc.sectorId, claimInfluence: false };
  }
  const canClaim = pc.canClaimInfluence !== false && !sector.isNebula && !sector.isBlackHole && !sector.isSupernovaExploded;
  const hasSacrificeableSec =
    state.round >= state.maxRounds &&
    sector.victoryPoints >= 3 &&
    getOwnedSectors(state, player.id).some(
      (s) => s.id !== sector.id && s.id !== `home_sector_${player.id}` && s.victoryPoints <= 1 && !s.structures?.monolith
    );
  const claimInfluence =
    sector.discOwner === player.id ||
    (canClaim &&
      player.influenceTrack.discsOnTrack > 0 &&
      (canAffordSectorClaimAfterColonize(player, sector, 1, 0, state) ||
        (hasSacrificeableSec && canAffordSectorClaimAfterColonize(player, sector, 1, -4, state))));

  const colonizePlanetIndices: number[] = [];
  const planetResourceChoices: Record<number, 'money' | 'science' | 'material'> = {};
  if (claimInfluence) {
    const simPlayer = clonePlayer(player);
    const open = sector.planets
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => !p.colonizedBy);
    for (const { p, idx } of open) {
      if (simPlayer.colonyShips.ready <= 0) break;
      const res = getBestColonizableResource(state, simPlayer, p);
      if (!res) continue;
      const cost = getColonizeColonyShipCost(simPlayer, p, res);
      if (simPlayer.colonyShips.ready < cost) continue;
      colonizePlanetIndices.push(idx);
      planetResourceChoices[idx] = res;
      simPlayer.colonyShips.ready -= cost;
      simPlayer.population[res].cubesOnBoard = Math.max(0, simPlayer.population[res].cubesOnBoard - 1);
    }
  }

  return {
    type: 'COMBAT_CONQUEST',
    playerId: player.id,
    sectorId: pc.sectorId,
    claimInfluence: sector.discOwner === player.id ? false : claimInfluence,
    colonizePlanetIndices: colonizePlanetIndices.length > 0 ? colonizePlanetIndices : undefined,
    planetResourceChoices: Object.keys(planetResourceChoices).length > 0 ? planetResourceChoices : undefined,
  };
}

function handleHardPendingArtifactReward(state: GameState, player: PlayerState, totalResources: number): GameAction {
  let money = 0;
  let science = 0;
  let materials = 0;
  let rem = Math.max(0, Math.floor(totalResources / 5) * 5);

  const summary = calculatePlayerRoundSummary(player);
  const moneyNeed = Math.max(0, -summary.projectedMoney + 2);
  while (rem >= 5 && money < moneyNeed) {
    money += 5;
    rem -= 5;
  }
  while (rem >= 5) {
    if (player.resources.materials + materials <= player.resources.science + science + 1) {
      materials += 5;
    } else {
      science += 5;
    }
    rem -= 5;
  }
  return { type: 'ALLOCATE_ARTIFACT_REWARD', playerId: player.id, resources: { money, science, materials } };
}

function handleHardPendingBankruptcy(state: GameState, player: PlayerState): GameAction {
  const projectedDeficit = Math.max(0, -calculatePlayerRoundSummary(player).projectedMoney);
  const deficit = Math.max(
    1,
    state.pendingBankruptcy?.deficit ?? (projectedDeficit > 0 ? projectedDeficit : -player.resources.money)
  );
  for (const fromRes of ['materials', 'science'] as const) {
    const rate = getTradeRateForResource(player, fromRes === 'materials' ? 'material' : 'science');
    const maxB = Math.floor(player.resources[fromRes] / rate.spend);
    if (maxB <= 0) continue;
    const batches = Math.min(maxB, Math.ceil(deficit / rate.receive));
    const act: GameAction = {
      type: 'TRADE',
      playerId: player.id,
      fromResource: fromRes,
      toResource: 'money',
      amount: batches * rate.spend,
    };
    if (validateAction(state, act).valid) return act;
  }

  const owned = getOwnedSectors(state, player.id);
  const scored = owned
    .filter((s) => s.id !== `home_sector_${player.id}` || owned.length === 1)
    .map((sec) => {
      let moneyCubes = 0;
      let otherCubes = 0;
      let pref: 'money' | 'science' | 'material' = 'money';
      for (const p of sec.planets) {
        if (p.colonizedBy === player.id && p.colonizedResource) {
          if (p.colonizedResource === 'money') moneyCubes += 1;
          else otherCubes += 1;
          pref = p.colonizedResource;
        }
      }
      const sacCost =
        sec.victoryPoints * 14 +
        (sec.structures?.monolith ? 42 : 0) +
        moneyCubes * 28 +
        otherCubes * 6 +
        sec.ships.filter((s) => s.ownerId === player.id).length * 4;
      return { sec, sacCost, pref, moneyCubes };
    })
    .sort((a, b) => a.sacCost - b.sacCost);

  const chosenIds: string[] = [];
  const abandonReturnTrack: Record<string, 'money' | 'science' | 'material'> = {};
  let simMoney = player.resources.money;
  let simDiscs = player.influenceTrack.discsOnTrack;
  let simMoneyCubes = player.population.money.cubesOnBoard;
  const hasNonMoneyPositive = scored.some((e) => e.moneyCubes === 0);

  for (const { sec, pref, moneyCubes } of scored) {
    if (simMoney >= 0 && chosenIds.length > 0) break;
    const nextDiscs = Math.min(player.influenceTrack.totalDiscs, simDiscs + 1);
    const nextMoneyCubes = Math.min(11, simMoneyCubes + moneyCubes);
    const savedUpkeep = getUpkeepForDiscs(simDiscs) - getUpkeepForDiscs(nextDiscs);
    const lostIncome = getIncomeForTrack(simMoneyCubes) - getIncomeForTrack(nextMoneyCubes);
    const netDelta = savedUpkeep - lostIncome;
    if (netDelta <= 0 && hasNonMoneyPositive && moneyCubes > 0 && chosenIds.length === 0) {
      continue;
    }
    if (netDelta <= 0 && chosenIds.length > 0) continue;

    chosenIds.push(sec.id);
    abandonReturnTrack[sec.id] = pref;
    simMoney += netDelta;
    simDiscs = nextDiscs;
    simMoneyCubes = nextMoneyCubes;
    if (simMoney >= 0) break;
  }
  if (chosenIds.length === 0) {
    for (const { sec, pref } of scored) {
      chosenIds.push(sec.id);
      abandonReturnTrack[sec.id] = pref;
      break;
    }
  }
  if (chosenIds.length === 0 && owned.length > 0) {
    chosenIds.push(owned[0]!.id);
    abandonReturnTrack[owned[0]!.id] = 'money';
  }
  return { type: 'ABANDON_SECTOR_BANKRUPTCY', playerId: player.id, sectorIds: chosenIds, abandonReturnTrack };
}

/**
 * Exact combinatorial branch-and-bound shield-aware combat damage assignment.
 */
function assignExactOptimalDamage(
  pending: PendingDamageAssignment,
  enemyUnitsOrig: CombatUnit[],
  enemyPriorityScore: (u: CombatUnit) => number
): CombatDamageAssignment[] {
  const enemies = enemyUnitsOrig.filter((u) => u.currentDamage < u.maxHull).map((u) => ({ ...u }));
  if (enemies.length === 0) {
    return pending.rolls.map((_, idx) => ({ rollIndex: idx, targetShipId: '' }));
  }

  const canHitTarget = (roll: CombatRoll, target: CombatUnit): boolean => {
    if (roll.dieColor === 'purple') return roll.damage > 0;
    if (roll.roll === 6) return true;
    if (roll.roll === 1) return false;
    return roll.roll + pending.computerBonus - target.shieldBonus >= 6;
  };

  // Handle Antimatter Splitter rolls separately first (exact lethal split)
  const assignmentsMap = new Map<number, CombatDamageAssignment>();
  const nonSplitRolls: { roll: CombatRoll; rollIndex: number; dmg: number }[] = [];

  pending.rolls.forEach((roll, rollIndex) => {
    if (isAntimatterSplitterRoll(pending.hasAntimatterSplitter, roll, pending.isMissile)) {
      const valid = enemies.filter((u) => u.currentDamage < u.maxHull && canHitTarget(roll, u));
      if (valid.length > 0) {
        let rem = roll.damage;
        const splits: { targetShipId: string; damage: number }[] = [];
        while (rem > 0) {
          const cur = enemies.filter((u) => u.currentDamage < u.maxHull && canHitTarget(roll, u));
          if (cur.length === 0) break;
          cur.sort((a, b) => {
            const rA = a.maxHull - a.currentDamage;
            const rB = b.maxHull - b.currentDamage;
            const kA = rA <= rem ? 1 : 0;
            const kB = rB <= rem ? 1 : 0;
            if (kA !== kB) return kB - kA;
            return enemyPriorityScore(b) - enemyPriorityScore(a) || rA - rB;
          });
          const pick = cur[0]!;
          const take = Math.min(rem, pick.maxHull - pick.currentDamage);
          pick.currentDamage += take;
          rem -= take;
          splits.push({ targetShipId: pick.id, damage: take });
        }
        assignmentsMap.set(rollIndex, {
          rollIndex,
          targetShipId: splits[0]?.targetShipId || valid[0]!.id,
          splitAssignments: splits,
        });
        return;
      }
    }

    const canAny = enemies.some((u) => canHitTarget(roll, u));
    if (!canAny) {
      assignmentsMap.set(rollIndex, { rollIndex, targetShipId: enemies[0]!.id });
      return;
    }

    const dmg = Math.max(roll.damage, getEffectiveWeaponHitDamage(roll.dieColor, roll.roll, roll.damage, false));
    if (dmg <= 0) {
      assignmentsMap.set(rollIndex, { rollIndex, targetShipId: enemies[0]!.id });
      return;
    }
    nonSplitRolls.push({ roll, rollIndex, dmg });
  });

  // Sort non-split rolls by fewest eligible targets first for fast pruning
  nonSplitRolls.sort((a, b) => {
    const cA = enemies.filter((e) => canHitTarget(a.roll, e)).length;
    const cB = enemies.filter((e) => canHitTarget(b.roll, e)).length;
    return cA - cB || b.dmg - a.dmg;
  });

  const aliveForSearch = enemies.filter((e) => e.currentDamage < e.maxHull);

  if (nonSplitRolls.length > 0 && nonSplitRolls.length <= 7 && aliveForSearch.length > 0 && aliveForSearch.length <= 6) {
    const remHp = aliveForSearch.map((e) => e.maxHull - e.currentDamage);
    const eScores = aliveForSearch.map((e) => enemyPriorityScore(e));

    // Precompute eligibility matrix [roll][enemy]
    const elig: number[][] = nonSplitRolls.map(({ roll }) =>
      aliveForSearch.map((e, eIdx) => (canHitTarget(roll, e) ? eIdx : -1)).filter((x) => x >= 0)
    );

    let bestScore = -1e9;
    let bestPick: number[] = new Array(nonSplitRolls.length).fill(0);
    const curPick: number[] = new Array(nonSplitRolls.length).fill(0);
    let nodesVisited = 0;

    const scoreTerminal = (hpLeft: number[]): number => {
      let killedVal = 0;
      let wastePen = 0;
      let dmgVal = 0;
      for (let i = 0; i < hpLeft.length; i++) {
        if (hpLeft[i]! <= 0) {
          killedVal += eScores[i]! * 100;
          wastePen += Math.abs(hpLeft[i]!) * 4;
        } else {
          const initHp = aliveForSearch[i]!.maxHull - aliveForSearch[i]!.currentDamage;
          const dealt = initHp - hpLeft[i]!;
          dmgVal += dealt * (eScores[i]! * 2.5) + (dealt > 0 ? Math.max(0, 6 - hpLeft[i]!) * 2 : 0);
        }
      }
      return killedVal - wastePen + dmgVal;
    };

    const dfs = (depth: number, hpLeft: number[]) => {
      if (++nodesVisited > 4500) return;
      if (depth === nonSplitRolls.length) {
        const sc = scoreTerminal(hpLeft);
        if (sc > bestScore) {
          bestScore = sc;
          bestPick = [...curPick];
        }
        return;
      }

      const dmg = nonSplitRolls[depth]!.dmg;
      const candIdxs = elig[depth]!;
      const seenEquiv = new Set<string>();
      let anyAliveTried = false;

      for (const eIdx of candIdxs) {
        if (hpLeft[eIdx]! <= 0) continue;
        anyAliveTried = true;
        const unit = aliveForSearch[eIdx]!;
        const eqKey = `${unit.type}:${hpLeft[eIdx]}:${unit.shieldBonus}:${eScores[eIdx]!.toFixed(1)}`;
        if (seenEquiv.has(eqKey)) continue;
        seenEquiv.add(eqKey);

        curPick[depth] = eIdx;
        const prev = hpLeft[eIdx]!;
        hpLeft[eIdx] = prev - dmg;
        dfs(depth + 1, hpLeft);
        hpLeft[eIdx] = prev;
      }

      if (!anyAliveTried) {
        curPick[depth] = candIdxs[0] ?? 0;
        dfs(depth + 1, hpLeft);
      }
    };

    dfs(0, [...remHp]);
    nonSplitRolls.forEach(({ roll, rollIndex }, d) => {
      const fallbackTarget = enemies.find((u) => canHitTarget(roll, u)) || enemies[0]!;
      const targetUnit = (elig[d]!.length > 0 ? aliveForSearch[bestPick[d]!] : undefined) || fallbackTarget;
      assignmentsMap.set(rollIndex, { rollIndex, targetShipId: targetUnit.id });
    });
  } else {
    // Sorted fallback if large battle
    for (const { roll, rollIndex, dmg } of nonSplitRolls) {
      const pool = enemies.filter((u) => u.currentDamage < u.maxHull && canHitTarget(roll, u));
      const hittable = pool.length > 0 ? pool : enemies.filter((u) => canHitTarget(roll, u));
      const fallbackPool = hittable.length > 0 ? [...hittable] : [...enemies];
      fallbackPool.sort((a, b) => {
        const hpA = a.maxHull - a.currentDamage;
        const hpB = b.maxHull - b.currentDamage;
        const kA = hpA <= dmg ? 1 : 0;
        const kB = hpB <= dmg ? 1 : 0;
        if (kA !== kB) return kB - kA;
        return enemyPriorityScore(b) - enemyPriorityScore(a) || hpA - hpB;
      });
      const chosen = fallbackPool[0]!;
      chosen.currentDamage += dmg;
      assignmentsMap.set(rollIndex, { rollIndex, targetShipId: chosen.id });
    }
  }

  return pending.rolls.map((_, idx) => assignmentsMap.get(idx) || { rollIndex: idx, targetShipId: enemies[0]?.id || '' });
}

function handleHardActiveCombat(state: GameState, player: PlayerState, simCtx: SimContext): GameAction {
  const combat = state.activeCombat!;
  const combatSec = state.sectors.find((s) => s.id === combat.sectorId);

  // Sim-guided Spiral Shift Port or Divine Inspiration before falling back to shared setup
  if (combatSec && getPendingSpiralShiftPlayerId(state.players, combatSec, combat) === player.id) {
    const phase2 = isSpiralPhase2(player.techTrack.researched);
    const choices: Partial<Record<ShipType, import('../types/state').ShiftPortMode>> = {};
    for (const st of ['interceptor', 'cruiser', 'dreadnought', 'starbase'] as ShipType[]) {
      const bp = player.blueprints[st];
      if (bp && getShiftPortSlotIndex(bp) !== -1 && combatSec.ships.some((sh) => sh.ownerId === player.id && sh.type === st)) {
        // Prefer cannon if enemy low-shield, computer vs shielded, hull if fragile
        const modes: ('cannon' | 'computer' | 'hull')[] = phase2 ? ['cannon', 'computer', 'hull'] : ['cannon', 'hull'];
        let bestM: 'cannon' | 'computer' | 'hull' = 'cannon';
        let bestScore = -Infinity;
        for (const m of modes) {
          const sc = m === 'cannon' ? 3 : m === 'computer' ? 2.5 : 2;
          if (sc > bestScore) {
            bestScore = sc;
            bestM = m;
          }
        }
        choices[st] = bestM;
      }
    }
    const shiftAct: GameAction = { type: 'CONFIGURE_SPIRAL_SHIFT_PORT', playerId: player.id, sectorId: combat.sectorId, choices };
    if (validateAction(state, shiftAct).valid) return shiftAct;
  }

  if (combatSec && getPendingDivineInspirationPlayerId(state.players, combatSec, combat) === player.id) {
    return { type: 'SET_DIVINE_INSPIRATION', playerId: player.id, sectorId: combat.sectorId, choice: 'hit' };
  }

  const setupAction = handleSharedCombatSetup(state, player);
  if (setupAction) return setupAction;

  if (combat.stage === 'resolved') {
    return { type: 'RESOLVE_COMBAT_STEP', playerId: player.id, sectorId: combat.sectorId, concludeCombat: true };
  }

  const activeSub = combatSec?.isNebula ? combat.subsector : undefined;
  const scopedSec =
    combatSec && combatSec.isNebula && activeSub
      ? { ...combatSec, ships: combatSec.ships.filter((s) => (s.subsector ?? 1) === activeSub) }
      : combatSec;
  const units = scopedSec
    ? buildCombatUnitsForSector(
        scopedSec,
        state.players,
        combat.participatingPlayerIds,
        state.neutralShipBlueprints,
        state.expansions,
        combat.spiralShiftModes,
        combat.divineInspirationChoice
      )
    : [];

  const enemyUnits = units.filter((u) => u.ownerId !== player.id && u.currentDamage < u.maxHull);
  const unitScore = (u: CombatUnit): number => (SHIP_THREAT_WEIGHT[u.type] || 8) + u.weapons.reduce((acc, w) => acc + w.count * w.damage, 0) * 2.4;

  // Rerolls + Exact Combinatorial Damage Assignment
  if (combat.pendingDamageAssignment && combat.pendingDamageAssignment.attackerOwnerId === player.id) {
    const pending = combat.pendingDamageAssignment;
    const isSentinelCan = player.faction.id === 'the_sentinels' && canSentinelRerollCombatDie(player, combat);
    const isLyraCan = player.faction.id === 'enlightened_of_lyra' && player.colonyShips.ready >= 1;

    if (isSentinelCan || isLyraCan) {
      let bestIdx = -1;
      let bestVal = 0;
      const minShield = enemyUnits.length > 0 ? Math.min(...enemyUnits.map((e) => e.shieldBonus)) : 0;
      pending.rolls.forEach((r, idx) => {
        if (r.shipOwner !== player.id) return;
        const hitsAny = enemyUnits.some((t) =>
          r.dieColor === 'purple' ? r.damage > 0 : r.roll === 6 || (r.roll !== 1 && r.roll + pending.computerBonus - t.shieldBonus >= 6)
        );
        if (hitsAny) return;
        const baseDmg = r.damage > 0 ? r.damage : r.dieColor === 'red' ? 4 : r.dieColor === 'blue' ? 3 : r.dieColor === 'orange' ? 2 : 1;
        const neededRaw = Math.max(2, Math.min(6, 6 - pending.computerBonus + minShield));
        const ev = baseDmg * (r.dieColor === 'purple' ? 0.5 : (7 - neededRaw) / 6);
        if (isLyraCan && !isSentinelCan && ev < ((combatSec?.victoryPoints || 0) >= 2 ? 0.65 : 1.05)) return;
        if (ev > bestVal) {
          bestVal = ev;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0) {
        const rerollAct: GameAction = { type: 'REROLL_COMBAT_DIE', playerId: player.id, rollIndex: bestIdx };
        if (validateAction(state, rerollAct).valid) return rerollAct;
      }
    }

    return {
      type: 'RESOLVE_COMBAT_STEP',
      playerId: player.id,
      sectorId: combat.sectorId,
      damageAssignments: assignExactOptimalDamage(pending, enemyUnits, unitScore),
    };
  }

  // Retreat check during regular round for doomed fleets
  const defenderId = combat.defenderOwnerId || (combatSec ? getSectorDefenderOwnerId(combatSec, state.players) : undefined);
  const alive = sortUnitsByInitiative(units.filter((u) => u.currentDamage < u.maxHull), defenderId);
  const groups = getCombatShipTypeGroups(alive, defenderId);
  const activeGroup = getActiveCombatGroup(combat, groups);

  if (
    combatSec &&
    activeGroup &&
    activeGroup.ownerId === player.id &&
    combat.stage === 'regular' &&
    state.round < state.maxRounds &&
    activeGroup.type !== 'starbase' &&
    activeGroup.type !== 'orbital'
  ) {
    const eligibleRetreats = getEligibleRetreatSectors(state, combatSec, player.id);
    if (eligibleRetreats.length > 0 && !combat.retreatAttemptedPlayerIds?.includes(player.id)) {
      const myCounts: Record<string, number> = {};
      for (const u of units) {
        if (u.ownerId === player.id && u.currentDamage < u.maxHull) myCounts[u.type] = (myCounts[u.type] || 0) + 1;
      }
      const { defenders } = buildEnemySidesForSectorSim(state, combatSec, player.id);
      if (defenders.length > 0) {
        const sim = runCachedCombatSim(
          simCtx,
          {
            factionId: player.faction.id,
            name: player.name,
            isNpc: false,
            shipCounts: myCounts,
            blueprints: player.blueprints,
            hasAntimatterSplitter: hasResearch(player, 'antimatter_splitter'),
          },
          defenders,
          24,
          state.expansions,
          true
        );
        const fleetCost = Object.entries(myCounts).reduce((s, [st, cnt]) => s + getBaseBuildItemCost(player, st as ShipType) * cnt, 0);
        const hasKills = (combat.destroyedShips || []).some((d) => d.killerId === player.id && d.ownerId !== player.id);
        const winProb = sim ? sim.attackerWinRate / 100 : 1;
        const standing = assessStandingStance(state, player);
        const retreatThresh =
          standing.stance === 'ahead' ? 0.24 : standing.stance === 'behind' ? 0.10 : 0.15;
        if ((player.faction.id !== 'kurita_prefecture' || !hasKills) && sim && winProb < retreatThresh && fleetCost >= 4) {
          const dest = [...eligibleRetreats].sort((a, b) => b.victoryPoints - a.victoryPoints)[0]!;
          const retreatAct: GameAction = {
            type: 'RESOLVE_COMBAT_STEP',
            playerId: player.id,
            sectorId: combat.sectorId,
            retreatShipIds: activeGroup.shipIds.slice(0),
            retreatDestinationSectorId: dest.id,
          };
          if (validateAction(state, retreatAct).valid) return retreatAct;
        }
      }
    }
  }

  const canRerollNow =
    (player.faction.id === 'the_sentinels' && canSentinelRerollCombatDie(player, combat)) ||
    (player.faction.id === 'enlightened_of_lyra' && player.colonyShips.ready >= 1);
  const wantManual = Boolean(
    activeGroup && activeGroup.ownerId === player.id && (canRerollNow || enemyUnits.length >= 2 || hasResearch(player, 'antimatter_splitter'))
  );

  const stepAct: GameAction = {
    type: 'RESOLVE_COMBAT_STEP',
    playerId: player.id,
    sectorId: combat.sectorId,
    autoAssign: !wantManual,
  };
  if (validateAction(state, stepAct).valid) {
    return stepAct;
  }
  return {
    type: 'RESOLVE_COMBAT_STEP',
    playerId: player.id,
    sectorId: combat.sectorId,
    autoAssign: true,
  };
}

// ---------------------------------------------------------------------------
// 2-Ply Combo Lookahead Action Selector
// ---------------------------------------------------------------------------

function findFreeHardColonizeAction(state: GameState, player: PlayerState): GameAction | null {
  if (player.colonyShips.ready <= 0) return null;
  const targets = getColonizablePlanetsForPlayer(state, player.id);
  if (targets.length === 0) return null;

  const summary = calculatePlayerRoundSummary(player);
  let bestAct: GameAction | null = null;
  let bestScore = -Infinity;

  for (const t of targets) {
    const sec = state.sectors.find((s) => s.id === t.sectorId);
    const planet = sec?.planets[t.planetIndex];
    if (!sec || !planet) continue;
    const res = getBestColonizableResource(state, player, planet);
    if (!res) continue;
    const gain = getMarginalIncomeGain(player, res);
    let score = gain * 10;
    if (res === 'money' && (summary.projectedMoney < 2 || summary.income.money <= 2 || (player.faction.tradeRatio || 2) >= 4)) {
      score += 80;
    } else if (res === 'material') {
      score += summary.income.materials <= 2 ? 32 : 16;
    } else if (res === 'science') {
      score += 15;
    }
    if (score > bestScore) {
      const act: GameAction = {
        type: 'COLONIZE',
        playerId: player.id,
        sectorId: t.sectorId,
        planetIndex: t.planetIndex,
        chosenResource: res,
      };
      if (validateAction(state, act).valid) {
        bestScore = score;
        bestAct = act;
      }
    }
  }
  return bestAct;
}

function handleHardUpkeepPhase(state: GameState, player: PlayerState): GameAction {
  const col = findFreeHardColonizeAction(state, player);
  if (col) return col;
  const summary = calculatePlayerRoundSummary(player);
  if (summary.projectedMoney < 0) {
    const saveTrade = handleHardPendingBankruptcy(state, player);
    if (saveTrade.type === 'TRADE' && validateAction(state, saveTrade).valid) {
      return saveTrade;
    }
  }
  return { type: 'READY_FOR_UPKEEP', playerId: player.id };
}

function gatherPly2FollowUps(state: GameState, player: PlayerState, simCtx: SimContext): GameAction[] {
  const followUps: GameAction[] = [];
  const col = findFreeHardColonizeAction(state, player);
  if (col) followUps.push(col);

  followUps.push(...generateResearchCandidates(state, player, 1));
  followUps.push(...generateUpgradeCandidates(state, player, undefined, 1).actions);
  followUps.push(...generateBuildCandidates(state, player, undefined, 1));
  followUps.push(...generateMoveCandidates(state, player, simCtx, undefined, 2));
  followUps.push(...generateInfluenceCandidates(state, player, 1));
  return followUps;
}

function handleHardActionPhase(state: GameState, player: PlayerState, simCtx: SimContext): GameAction {
  const isPassed = player.hasPassed || state.passedPlayerIds.includes(player.id);

  if (state.pendingExploreActivations && state.pendingExploreActivations > 0) {
    const exp = generateExploreCandidate(state, player, true);
    if (exp && exp.staticVal > 22) return exp.action;
    const fin: GameAction = { type: 'FINISH_EXPLORE', playerId: player.id };
    if (validateAction(state, fin).valid) return fin;
  }

  // Passed players: prevent bankruptcy if needed, only react for high-value threats/wins
  if (isPassed) {
    const passedSummary = calculatePlayerRoundSummary(player);
    if (passedSummary.projectedMoney < 0) {
      const saveAct = handleHardPendingBankruptcy(state, player);
      if (saveAct.type === 'TRADE' && validateAction(state, saveAct).valid) return saveAct;
    }
    if (player.influenceTrack.discsOnTrack <= 1 || !canAffordExtraDiscSafely(player, 1, 2, false)) {
      return { type: 'PASS', playerId: player.id };
    }
    const baseEval = evaluateHardGameState(state, player.id, simCtx);
    const reactCands = [
      ...generateMoveCandidates(state, player, simCtx, undefined, 2),
      ...generateBuildCandidates(state, player, undefined, 1),
    ];
    let bestReact: { act: GameAction; val: number } | null = null;
    for (const act of reactCands) {
      const sim = executeAction(cloneStateForPlanning(state), act);
      if (!sim.success) continue;
      const val = evaluateHardGameState(sim.newState, player.id, simCtx);
      if (val > baseEval + 18 && (!bestReact || val > bestReact.val)) {
        bestReact = { act, val };
      }
    }
    return bestReact ? bestReact.act : { type: 'PASS', playerId: player.id };
  }

  // 1. Free Colonize & safe free 4P Diplomacy (strictly anti-looped!)
  const freeCol = findFreeHardColonizeAction(state, player);
  if (freeCol) return freeCol;

  const freeDip = findHardProactiveDiplomacyAction(state, player);
  if (freeDip) return freeDip;

  // Check if player MUST trade to avoid imminent bankruptcy when 0 discs or passing
  const summary = calculatePlayerRoundSummary(player);
  const pulsars = getAvailablePulsarsForPlayer(state, player.id);

  if (player.influenceTrack.discsOnTrack <= 0 && pulsars.length === 0) {
    if (summary.projectedMoney < 0) {
      const saveAct = handleHardPendingBankruptcy(state, player);
      if (saveAct.type === 'TRADE' && validateAction(state, saveAct).valid) return saveAct;
    }
    return { type: 'PASS', playerId: player.id };
  }

  // 2. Build focused candidate pool (regular disc + free Pulsar actions + PASS + proactive TRADE)
  const pool: { action: GameAction; bonus: number }[] = [];

  for (const act of generateResearchCandidates(state, player, 4)) {
    pool.push({ action: act, bonus: 0 });
  }

  const upg = generateUpgradeCandidates(state, player, undefined, 2);
  for (const act of upg.actions) {
    // Round 1 newly-unlocked combat parts (Test 280 & early timing) receive modest readiness bonus
    pool.push({ action: act, bonus: state.round <= 2 && upg.unmountedReadyBonus ? 28 : 4 });
  }

  for (const act of generateBuildCandidates(state, player, undefined, 3)) {
    pool.push({ action: act, bonus: 0 });
  }

  for (const act of generateMoveCandidates(state, player, simCtx, undefined, 4)) {
    pool.push({ action: act, bonus: 0 });
  }

  for (const act of generateInfluenceCandidates(state, player, 2)) {
    pool.push({ action: act, bonus: 0 });
  }

  const expCand = generateExploreCandidate(state, player);
  if (expCand) {
    // Expected unexplored sector utility weighted cleanly into state-eval scale
    const ownedCnt = getOwnedSectors(state, player.id).length;
    const isTwoP = state.players.filter((p) => !p.isEliminated).length === 2;
    const expScale =
      state.round <= 2 && ownedCnt <= 4
        ? 1.30
        : state.round <= 5 && (isTwoP ? ownedCnt < 8 : ownedCnt < 6)
        ? 0.82
        : 0.25;
    pool.push({ action: expCand.action, bonus: expCand.staticVal * expScale });
  }

  // Free Pulsar candidates (0 disc cost!)
  for (const pul of pulsars.slice(0, 1)) {
    if (pul.currentSlot !== 'build') {
      for (const act of generateBuildCandidates(state, player, pul.sector.id, 1)) {
        pool.push({ action: act, bonus: 14 });
      }
    }
    if (pul.currentSlot !== 'upgrade') {
      for (const act of generateUpgradeCandidates(state, player, pul.sector.id, 1).actions) {
        pool.push({ action: act, bonus: 12 });
      }
    }
    if (pul.currentSlot !== 'move') {
      for (const act of generateMoveCandidates(state, player, simCtx, pul.sector.id, 1)) {
        pool.push({ action: act, bonus: 14 });
      }
    }
  }

  const passAction: GameAction = { type: 'PASS', playerId: player.id };
  const passSim = executeAction(cloneStateForPlanning(state), passAction);
  const passEval = passSim.success
    ? evaluateHardGameState(passSim.newState, player.id, simCtx, state)
    : evaluateHardGameState(state, player.id, simCtx);

  // 3. Ply-1 rollouts (including automatic post-action free colonizations)
  const ply1Results: { action: GameAction; stateAfter1: GameState; eval1: number }[] = [];
  for (const { action, bonus } of pool) {
    if (action.type === 'START_EXPLORE') {
      // Avoid invoking `START_EXPLORE` RNG cleanly: use base + exploration expected value
      const afterDiscPlayer = clonePlayer(player);
      afterDiscPlayer.influenceTrack.discsOnTrack = Math.max(0, afterDiscPlayer.influenceTrack.discsOnTrack - 1);
      const discState: GameState = {
        ...cloneStateForPlanning(state),
        players: state.players.map((p) => (p.id === player.id ? afterDiscPlayer : p)),
      };
      const eval1 = evaluateHardGameState(discState, player.id, simCtx) + bonus;
      ply1Results.push({ action, stateAfter1: discState, eval1 });
      continue;
    }

    const sim = executeAction(cloneStateForPlanning(state), action);
    if (!sim.success) continue;
    applyFreeColonizationsForEval(sim.newState, player.id);
    const eval1 = evaluateHardGameState(sim.newState, player.id, simCtx, state) + bonus;
    ply1Results.push({ action, stateAfter1: sim.newState, eval1 });
  }

  ply1Results.sort((a, b) => b.eval1 - a.eval1);

  // 4. Selective 2-Ply Expansion on top 4 direct non-Explore candidates
  const myIdx = state.players.findIndex((p) => p.id === player.id);
  let bestDirectAction: GameAction = passAction;
  let bestDirectScore = passEval;

  let expandedCount = 0;
  for (const item of ply1Results) {
    let combinedScore = item.eval1;
    if (
      item.action.type !== 'START_EXPLORE' &&
      expandedCount < 4 &&
      item.stateAfter1.phase === 'ACTION_PHASE'
    ) {
      expandedCount += 1;
      const ply2Player = item.stateAfter1.players[myIdx];
      if (ply2Player && !ply2Player.isEliminated && ply2Player.influenceTrack.discsOnTrack > 0) {
        const ply2Input: GameState = {
          ...item.stateAfter1,
          activePlayerIndex: myIdx,
        };
        const followUps = gatherPly2FollowUps(ply2Input, ply2Player, simCtx);
        let maxEval2 = item.eval1;
        for (const fAct of followUps) {
          const sim2 = executeAction(cloneStateForPlanning(ply2Input), fAct);
          if (!sim2.success) continue;
          applyFreeColonizationsForEval(sim2.newState, player.id);
          const e2 = evaluateHardGameState(sim2.newState, player.id, simCtx, state);
          if (e2 > maxEval2) maxEval2 = e2;
        }
        combinedScore = 0.35 * item.eval1 + 0.65 * Math.max(item.eval1, maxEval2);
      }
    }

    if (combinedScore > bestDirectScore) {
      bestDirectScore = combinedScore;
      bestDirectAction = item.action;
    }
  }

  // 5. Evaluate Proactive 2-Ply TRADE (strict anti-loop: must unlock non-affordable follow-up clearly exceeding direct play)
  const tradeCands = generateProactiveTradeCandidates(state, player, simCtx);
  for (const { tradeAction, targetFollowUp, priorityUnlock } of tradeCands) {
    const simTrade = executeAction(cloneStateForPlanning(state), tradeAction);
    if (!simTrade.success) continue;
    const simFollow = executeAction(cloneStateForPlanning(simTrade.newState), targetFollowUp);
    if (!simFollow.success) continue;
    applyFreeColonizationsForEval(simFollow.newState, player.id);

    const hurdle = priorityUnlock ? 4 : 8;
    const evalTradeFollow = evaluateHardGameState(simFollow.newState, player.id, simCtx, state) - 2;
    if (evalTradeFollow > bestDirectScore + hurdle) {
      return tradeAction;
    }
  }

  // Emergency upkeep trade if passing with negative money
  if (bestDirectAction.type === 'PASS' && summary.projectedMoney < 0) {
    const emergencyTrade = handleHardPendingBankruptcy(state, player);
    if (emergencyTrade.type === 'TRADE' && validateAction(state, emergencyTrade).valid) {
      return emergencyTrade;
    }
  }

  return bestDirectAction;
}

function pickHardCandidateAction(state: GameState, player: PlayerState): GameAction | null {
  if (state.pendingAmbassadorCubeReturns && state.pendingAmbassadorCubeReturns[0]?.playerId === player.id) {
    return pickSharedBlockingAction(state, player);
  }
  if (state.pendingDiplomacyProposal?.targetId === player.id) {
    return handleHardDiplomacyProposal(state, player, state.pendingDiplomacyProposal.initiatorId);
  }
  if (state.pendingActionConfirmation?.playerId === player.id) {
    return { type: 'CONFIRM_TURN_ACTION', playerId: player.id };
  }
  if (state.pendingExplore?.playerId === player.id) {
    return handleHardPendingExplore(state, player);
  }
  if (state.pendingReputationDraw?.playerId === player.id) {
    return pickSharedBlockingAction(state, player);
  }
  if (state.pendingCombatConquest?.winnerPlayerId === player.id) {
    return handleHardPendingCombatConquest(state, player);
  }
  if (state.pendingDiscovery?.playerId === player.id) {
    return handleHardPendingDiscovery(state, player);
  }
  const shared = pickSharedBlockingAction(state, player);
  if (shared) return shared;
  if (state.pendingExploreControl?.playerId === player.id) {
    return handleHardPendingExploreControl(state, player);
  }
  if (state.pendingArtifactReward?.playerId === player.id) {
    return handleHardPendingArtifactReward(state, player, state.pendingArtifactReward.totalResources);
  }
  if (state.pendingBankruptcy?.playerId === player.id) {
    return handleHardPendingBankruptcy(state, player);
  }
  if (state.phase === 'COMBAT_PHASE' && state.activeCombat) {
    return handleHardActiveCombat(state, player, createSimContext(10));
  }
  if (state.phase === 'UPKEEP_PHASE') {
    return handleHardUpkeepPhase(state, player);
  }
  if (state.phase === 'ACTION_PHASE' && state.players[state.activePlayerIndex]?.id === player.id) {
    return handleHardActionPhase(state, player, createSimContext(26));
  }
  return null;
}

/**
 * Computes the next legal `GameAction` for a Hard-level bot.
 */
export function computeHardBotAction(state: GameState, targetPlayerId?: string): GameAction | null {
  const actorId = targetPlayerId || getPriorityActorId(state);
  if (!actorId) return null;

  const player = state.players.find((p) => p.id === actorId);
  if (!player || !player.isBot || player.isEliminated) return null;

  const candidate = pickHardCandidateAction(state, player);
  if (candidate && validateAction(state, candidate).valid) {
    return candidate;
  }

  return buildSafeFallbackAction(state, player);
}
