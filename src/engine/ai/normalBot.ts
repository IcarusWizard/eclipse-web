/**
 * Normal Level Heuristic AI Bot for Eclipse: Second Dawn
 *
 * Improvements over Level 1 (`terranBot.ts`):
 *  - Threat-aware & Monte-Carlo-guided Ship Blueprint Upgrades (incl. external Muon Source)
 *  - Context-aware Research planning (planet techs, shield counters, VP bracket awareness)
 *  - Proactive, strictly anti-loop Trade to unlock high-EV Research / Frontline Build / Monoliths
 *  - Multi-target Move convergence, 1-turn Staging, and Defensive Reinforcement
 *  - Influence disc recycling (abandoning weak empty hexes to relieve upkeep / claim rich hexes)
 *  - Smart Combat Retreats, Sentinel/Lyra Die Rerolls, and Shield-Aware Manual Damage Assignment
 *  - Endgame Round 7-8 VP Pivot (Monoliths, Tech VP brackets, +2 VP Discoveries, GCDS / Leader attacks)
 */

import {
  GameState,
  CombatDamageAssignment,
  CombatRoll,
  PendingDamageAssignment,
} from '../types/state';
import { GameAction, MoveStep } from '../types/actions';
import { PlayerState } from '../types/player';
import { SectorTile, HexEdge, ShipType, PlanetSlot, DiscoveryTile } from '../types/galaxy';
import { ShipBlueprint, ShipPart } from '../types/blueprints';
import { Technology } from '../types/tech';
import { SHIP_PARTS } from '../rules/partData';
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
  SHIP_LIMITS,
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
  getEffectiveWeaponHitDamage,
  isAntimatterSplitterRoll,
} from '../rules/combatEngine';
import {
  runCombatSimulation,
  createDefaultSimulatorSide,
  SimulatorSideConfig,
} from '../rules/combatSimulator';
import { NeutralShipType } from '../rules/neutralShips';
import {
  validateAction,
  canColonizePlanetSlot,
  getColonizeColonyShipCost,
  getColonizablePlanetsForPlayer,
  computeReachableMoveDestinations,
  findValidClaimSequence,
  getEligibleRetreatSectors,
  playerHasWormholeGenerator,
  coexistsPeacefullyWithNeutralAncients,
  canSentinelRerollCombatDie,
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

interface ScoredAction {
  action: GameAction;
  score: number;
}

const BASIC_PART_IDS = ['nuclear_source', 'nuclear_drive', 'electron_computer', 'hull', 'ion_cannon'] as const;

const SHIP_THREAT_WEIGHT: Record<string, number> = {
  gcds: 30,
  dreadnought: 20,
  starbase: 14,
  cruiser: 12,
  guardian: 12,
  ancient: 8,
  interceptor: 6,
  orbital: 2,
};

function clonePlayer(player: PlayerState): PlayerState {
  return JSON.parse(JSON.stringify(player)) as PlayerState;
}

function getNetNeutralAncients(sector: SectorTile): number {
  return Math.max(
    sector.ancientsCount || 0,
    (sector.ships || []).filter((s) => s.ownerId === 'ancient').length
  );
}

function getOwnedSectors(state: GameState, playerId: string): SectorTile[] {
  return state.sectors.filter((s) => s.discOwner === playerId);
}

function getProjectedMoneyAfterDiscs(player: PlayerState, discsSpent: number, moneySpent = 0): {
  moneyIncome: number;
  upkeepAfter: number;
  projectedMoney: number;
} {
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
  return Math.floor(availSci / sciRate.spend) * sciRate.receive + Math.floor(availMat / matRate.spend) * matRate.receive;
}

function getNormalTradeReserveCap(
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

function canAffordExtraDisc(
  player: PlayerState,
  discsSpent = 1,
  minProjectedMoney = 0,
  allowTradeReserve = false,
  spentRes?: { money?: number; science?: number; materials?: number },
  state?: GameState,
  maxTradeCredits?: number
): boolean {
  if (player.influenceTrack.discsOnTrack < discsSpent) return false;
  const remainingAfter = Math.max(0, player.influenceTrack.discsOnTrack - discsSpent);
  const { moneyIncome, upkeepAfter, projectedMoney } = getProjectedMoneyAfterDiscs(
    player,
    discsSpent,
    spentRes?.money || 0
  );
  if (
    player.faction.id === 'eridani_empire' &&
    state &&
    state.round <= 3 &&
    upkeepAfter > moneyIncome + 9 &&
    remainingAfter < 5
  ) {
    return false;
  }
  if (projectedMoney >= minProjectedMoney) return true;
  if (!allowTradeReserve) return false;
  const rawReserve = getTradeableMoneyReserve(
    player,
    spentRes?.science || 0,
    spentRes?.materials || 0
  );
  const cap =
    maxTradeCredits !== undefined
      ? (state && state.round >= (state.maxRounds || 8) - 1 ? undefined : maxTradeCredits)
      : getNormalTradeReserveCap(player, state, false);
  const reserve = cap !== undefined ? Math.min(rawReserve, cap) : rawReserve;
  return projectedMoney + reserve >= Math.max(0, minProjectedMoney);
}

function canNormalAffordSectorClaim(
  state: GameState,
  player: PlayerState,
  sector: SectorTile,
  discsSpent = 1
): boolean {
  const highCap = getNormalTradeReserveCap(player, state, true);
  if (canAffordExtraDisc(player, discsSpent, 0, true, undefined, state, highCap)) return true;
  if (player.influenceTrack.discsOnTrack < discsSpent || player.colonyShips.ready <= 0) return false;

  const simPlayer = clonePlayer(player);
  const openPlanets = [...sector.planets]
    .filter((p) => !p.colonizedBy)
    .sort((a, b) => {
      const wA = a.resource === 'money' ? 3 : a.isOrbital || a.resource === 'any' ? 2 : 0;
      const wB = b.resource === 'money' ? 3 : b.isOrbital || b.resource === 'any' ? 2 : 0;
      return wB - wA;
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

  return canAffordExtraDisc(simPlayer, discsSpent, 0, true, undefined, state, highCap);
}

function hasResearch(player: PlayerState, techId: string): boolean {
  return player.techTrack.researched.some((t) => t.id === techId);
}

function hasMetasynthesis(player: PlayerState): boolean {
  return hasResearch(player, 'metasynthesis');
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
  const isEndgame = state.round >= state.maxRounds - 1;
  let bestRes: 'money' | 'science' | 'material' | null = null;
  let bestScore = -Infinity;

  const moneyInc = getIncomeForTrack(player.population.money.cubesOnBoard);
  const lowMoneyOrSlowTradeBoost = moneyInc <= 2 || (player.faction.tradeRatio || 2) >= 4 ? 14 : moneyInc <= 3 ? 8 : 0;

  for (const res of candidates) {
    if (player.population[res].cubesOnBoard <= 0) continue;
    if (!canColonizePlanetSlot(player, planet, res).canColonize) continue;

    const gain = getMarginalIncomeGain(player, res);
    let score = gain * 10;
    if (res === 'money') {
      if (summary.projectedMoney < 0) score += 60;
      else if (summary.projectedMoney < 4) score += 28;
      else score += 14;
      score += lowMoneyOrSlowTradeBoost;
    } else if (res === 'material') {
      score += isEndgame ? 18 : 20;
    } else {
      score += isEndgame ? 10 : 18;
    }

    if (score > bestScore) {
      bestScore = score;
      bestRes = res;
    }
  }

  return bestRes;
}

function scoreNormalSectorValue(state: GameState, player: PlayerState, sector: SectorTile): number {
  const isEndgame = state.round >= state.maxRounds - 1;
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  let score = sector.victoryPoints * (isEndgame ? 16 : 10);
  if (player.faction.id === 'planta') score += 10;

  if (sector.sectorNumber === 1 || (sector.coord.q === 0 && sector.coord.r === 0)) {
    score += isEndgame ? 20 : 12;
  }
  if (sector.hasArtifact) {
    score += 7;
    if (player.hasArtifactCodex) score += 12;
    if (hasResearch(player, 'artifact_key')) score += 6;
  }
  if (sector.isPulsar) {
    score += isEndgame ? 5 : 13;
  }
  if (sector.hasDiscovery && !sector.discoveryClaimed) {
    score += isEndgame ? 12 : 10;
  }
  if (sector.hasRareWarpPortal || sector.hasDiscoveryWarpPortal) {
    score += isEndgame ? 14 : 8;
  }
  if (sector.structures?.monolith) {
    score += 36;
  }

  const summary = calculatePlayerRoundSummary(player);
  const netNewDiscCost = sector.discOwner === player.id ? 0 : Math.max(0, getUpkeepForDiscs(Math.max(0, player.influenceTrack.discsOnTrack - 1)) - summary.upkeep);

  for (const planet of sector.planets) {
    if (planet.colonizedBy === player.id) {
      score += isEndgame ? 4 : 10;
      continue;
    }
    if (planet.colonizedBy && planet.colonizedBy !== player.id) {
      // Enemy population we can bombard/conquer denies rival income
      score += 5;
      continue;
    }
    if (!planet.isAdvanced || hasMetasynthesis(player)) {
      score += isEndgame ? 3 : 11;
    } else {
      const canNow = canColonizePlanetSlot(player, planet).canColonize;
      score += canNow ? (isEndgame ? 3 : 10) : (isEndgame ? 0 : 4);
    }
  }

  const ancientCount = getNetNeutralAncients(sector);
  if (ancientCount > 0 && sector.discOwner !== player.id) {
    score += peacefulAncients ? ancientCount * 9 : -ancientCount * 2;
  }

  if (sector.discOwner !== player.id) {
    if (summary.projectedMoney - netNewDiscCost < 0) {
      score -= 14 + netNewDiscCost * 2;
    } else {
      score -= netNewDiscCost * 0.9;
    }
  }

  return score;
}

/**
 * Finds the best legal ship blueprint slot (or external slot for muon_source) for a discovery part.
 */
function findBestNormalEquipTarget(
  state: GameState,
  player: PlayerState,
  partId: string
): { shipType: ShipType; slotIndex?: number; powerGain: number } | null {
  if (player.faction.id === 'mega_war_inc') return null;
  const part = SHIP_PARTS[partId];
  if (!part) return null;

  const isMuon = partId === 'muon_source';
  const fleetCounts = new Map<ShipType, number>();
  for (const sec of state.sectors) {
    for (const s of sec.ships) {
      if (s.ownerId === player.id) {
        fleetCounts.set(s.type as ShipType, (fleetCounts.get(s.type as ShipType) || 0) + 1);
      }
    }
  }

  const priorityOrder: ShipType[] = ['cruiser', 'dreadnought', 'interceptor', 'starbase'];
  let best: { shipType: ShipType; slotIndex?: number; powerGain: number } | null = null;

  for (const st of priorityOrder) {
    const bp = player.blueprints[st];
    if (!bp) continue;
    const countWeight = 1 + Math.min(3, fleetCounts.get(st) || 0);

    if (isMuon) {
      if (bp.externalParts?.some((p) => p.id === 'muon_source')) continue;
      const testBp: ShipBlueprint = {
        ...bp,
        slots: [...bp.slots],
        externalParts: [...(bp.externalParts || []), part],
      };
      if (!isShipBlueprintValid(testBp, state.expansions)) continue;
      const gain = (12 + countWeight * 4) * (st === 'cruiser' || st === 'dreadnought' ? 1.2 : 1.0);
      if (!best || gain > best.powerGain) {
        best = { shipType: st, powerGain: gain };
      }
      continue;
    }

    for (let idx = 0; idx < bp.maxSlots; idx++) {
      const existing = bp.slots[idx];
      if (existing?.id === 'shift_port') continue;
      if (existing?.id === partId) continue;
      if (existing && (existing.id === 'nuclear_drive' || existing.id === 'fusion_drive' || existing.id === 'tachyon_drive')) {
        if (part.category !== 'drive') continue;
      }

      const testBp: ShipBlueprint = { ...bp, slots: [...bp.slots] };
      testBp.slots[idx] = part;
      const stats = calculateBlueprintStats(testBp, state.expansions);
      if (!stats.isValid) continue;
      if (st !== 'starbase' && st !== 'orbital' && stats.totalDriveSpeed <= 0 && !bp.noDrives) continue;

      const curStats = calculateBlueprintStats(bp, state.expansions);
      const curCombat = evaluateBlueprintCombatHeuristic(bp, curStats, st);
      const nextCombat = evaluateBlueprintCombatHeuristic(testBp, stats, st);
      const delta = (nextCombat - curCombat) * countWeight;
      if (delta > 3 && (!best || delta > best.powerGain)) {
        best = { shipType: st, slotIndex: idx, powerGain: delta };
      }
    }
  }

  return best;
}

function getWeaponDamageExpectation(
  bp: ShipBlueprint,
  computerBonus: number,
  targetShield = 0
): number {
  let expectedDmg = 0;
  let missileDmg = 0;
  for (const sl of bp.slots) {
    if (!sl?.dice) continue;
    for (const d of sl.dice) {
      if (d.color === 'purple') {
        // Rift cannon averages 50% hit (~1.67 dmg - ~0.33 self)
        expectedDmg += d.count * 1.3;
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
  const cannonScore = getWeaponDamageExpectation(bp, stats.computerBonus, targetShield) * 14;
  const hullScore = stats.totalHull * 7.5;
  const shieldScore = stats.shieldBonus * 9;
  const compScore = Math.min(4, stats.computerBonus) * 4.5 + Math.max(0, stats.computerBonus - 4) * 1.0;
  const initScore = stats.totalInitiative * 2.2;
  const driveScore = shipType === 'starbase' || shipType === 'orbital' ? 0 : Math.min(3, stats.totalDriveSpeed) * 4.5;
  const regenScore = (stats.hasMorphShield ? 6 : 0) + (stats.hasRegenerativeHull ? 5 : 0);
  const powerSurplus = Math.min(2, Math.max(0, stats.totalPowerProduced - stats.totalPowerConsumed)) * 0.5;
  return cannonScore + hullScore + shieldScore + compScore + initScore + driveScore + regenScore + powerSurplus;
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

// ---------------------------------------------------------------------------
// Pending State Handlers
// ---------------------------------------------------------------------------

function handleNormalPendingExplore(state: GameState, player: PlayerState): GameAction {
  const pe = state.pendingExplore!;
  const tiles = pe.tiles && pe.tiles.length > 0 ? pe.tiles : [pe.tile];
  const hasWormholeGen = playerHasWormholeGenerator(player);
  const sourceSector = state.sectors.find((s) => areCoordsEqual(s.coord, pe.fromCoord));
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const isEndgame = state.round >= state.maxRounds - 1;
  const myFleetValue = state.sectors.reduce((sum, s) => {
    const mobile = s.ships.filter((sh) => sh.ownerId === player.id && sh.type !== 'starbase' && sh.type !== 'orbital');
    return sum + mobile.reduce((a, b) => a + (b.type === 'dreadnought' ? 3 : b.type === 'cruiser' ? 2 : 1), 0);
  }, 0);

  let bestOption: {
    chosenTileIndex: number;
    rotation: number;
    score: number;
    tile: SectorTile;
  } | null = null;

  tiles.forEach((tile, idx) => {
    const legalRots = sourceSector
      ? findLegalExploreRotations(
          sourceSector,
          tile,
          pe.targetCoord,
          hasWormholeGen,
          state.sectors,
          player.id,
          state.warpedUniverse?.conduits
        )
      : [0, 1, 2, 3, 4, 5];

    const rotsToTry = legalRots.length > 0 ? legalRots : [];
    for (const rot of rotsToTry) {
      const testTile: SectorTile = { ...tile, coord: pe.targetCoord, rotation: rot };
      let score = testTile.victoryPoints * 8 + (player.faction.id === 'planta' ? 10 : 0);
      if (testTile.hasArtifact) score += 6;
      if (testTile.hasDiscovery) score += isEndgame ? 11 : 10;
      if (testTile.isPulsar) score += 10;

      for (const p of testTile.planets) {
        if (!p.isAdvanced || canColonizePlanetSlot(player, p).canColonize) {
          score += 11;
        } else {
          score += 3;
        }
      }

      const ancients = testTile.ancientsCount || 0;
      if (ancients > 0) {
        if (peacefulAncients) {
          score += ancients * 11;
        } else if (ancients >= 2 && myFleetValue < 4 && state.round <= 2) {
          score -= 18;
        } else {
          score -= ancients * 4;
        }
      }

      // Wormhole edge orientation scoring
      let ownEdges = 0;
      let hostileExposedEdges = 0;
      let emptyExpandEdges = 0;
      for (const sec of state.sectors) {
        if (getHexDistance(sec.coord, pe.targetCoord) !== 1) continue;
        const connected = areSectorsConnected(testTile, sec, hasWormholeGen, state.warpedUniverse?.conduits);
        if (!connected) continue;
        if (sec.discOwner === player.id) ownEdges += 1;
        else if (sec.ships.some((sh) => sh.ownerId !== player.id && sh.ownerId !== 'ancient')) {
          hostileExposedEdges += 1;
        }
      }
      // Count open edges facing unexplored hexes
      for (let e = 0; e < 6; e++) {
        const w = testTile.wormholes[((e - rot) % 6 + 6) % 6];
        if (w) emptyExpandEdges += 1;
      }

      score += ownEdges * 6 + emptyExpandEdges * 1.5 - hostileExposedEdges * 11;
      if (!bestOption || score > bestOption.score) {
        bestOption = { chosenTileIndex: idx, rotation: rot, score, tile: testTile };
      }
    }
  });

  if (!bestOption) {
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

  // Discard trap tiles early (too many Ancients with weak fleet & little upside, or 0 colonizable & 0 discovery)
  const chosen = bestOption.tile;
  const openPlanets = chosen.planets.filter((p) => !p.isAdvanced || canColonizePlanetSlot(player, p).canColonize).length;
  const ancients = chosen.ancientsCount || 0;
  const isTrap =
    (ancients >= 2 && !peacefulAncients && myFleetValue < 3 && openPlanets < 2) ||
    (bestOption.score < 8 && openPlanets === 0 && !chosen.hasDiscovery && state.round <= 5);

  if (isTrap) {
    return {
      type: 'EXPLORE',
      playerId: player.id,
      fromCoord: pe.fromCoord,
      targetCoord: pe.targetCoord,
      rotation: bestOption.rotation,
      chosenTileIndex: bestOption.chosenTileIndex,
      discard: true,
      claimInfluence: false,
      isSecondActivation: pe.isSecondActivation,
    };
  }

  const canSafeClaim =
    player.influenceTrack.discsOnTrack > 0 &&
    (ancients === 0 || peacefulAncients) &&
    (openPlanets > 0 || chosen.victoryPoints >= 2 || Boolean(chosen.isPulsar) || (peacefulAncients && ancients > 0)) &&
    canNormalAffordSectorClaim(state, player, chosen, pe.isSecondActivation ? 1 : 2);

  return {
    type: 'EXPLORE',
    playerId: player.id,
    fromCoord: pe.fromCoord,
    targetCoord: pe.targetCoord,
    rotation: bestOption.rotation,
    chosenTileIndex: bestOption.chosenTileIndex,
    discard: false,
    claimInfluence: canSafeClaim,
    isSecondActivation: pe.isSecondActivation,
  };
}

function scoreSingleDiscoveryReward(
  state: GameState,
  player: PlayerState,
  disc: DiscoveryTile,
  sector?: SectorTile
): { takeReward: boolean; equipTarget?: { shipType: ShipType; slotIndex?: number; powerGain: number }; chosenResource?: 'money' | 'science' | 'materials'; colonizeOrbitalResource?: 'money' | 'science'; rewardScore: number } {
  const isEndgame = state.round >= state.maxRounds - 1;
  const standing = assessStandingStance(state, player);
  const vpThreshold =
    (isEndgame ? 26 : 16) +
    (standing.stance === 'ahead' ? 4 : standing.stance === 'behind' && state.round <= 6 ? -2 : 0);
  const reward = disc.immediateReward || {};
  const summary = calculatePlayerRoundSummary(player);

  if (reward.grantStructure === 'monolith') {
    if (sector && assessSectorMonolithSafety(state, player, sector).isExposed) {
      return { takeReward: false, rewardScore: vpThreshold };
    }
    return { takeReward: true, rewardScore: 36 };
  }
  if (disc.shipPartId) {
    const equip = findBestNormalEquipTarget(state, player, disc.shipPartId);
    if (equip && !isEndgame) {
      const partBonus = equip.powerGain + 10;
      if (partBonus >= vpThreshold) {
        return { takeReward: true, equipTarget: equip, rewardScore: partBonus };
      }
    } else if (player.faction.id === 'mega_war_inc' && !isEndgame && state.round <= 4) {
      return { takeReward: true, rewardScore: 18 };
    }
    if (equip && state.round <= 6) {
      return { takeReward: true, equipTarget: equip, rewardScore: equip.powerGain + 10 };
    }
    return { takeReward: false, rewardScore: vpThreshold };
  }

  if (reward.grantShipType || disc.id === 'disc_ancient_cruiser') {
    const st = (reward.grantShipType || 'cruiser') as ShipType;
    const supply = getRemainingShipSupply(state.sectors, player.id, player.faction.id);
    if (player.blueprints[st] && (supply[st] || 0) > 0 && state.round <= state.maxRounds - 1) {
      const val = st === 'dreadnought' ? 26 : st === 'cruiser' ? 21 : 13;
      if (val >= vpThreshold) return { takeReward: true, rewardScore: val };
    }
    return { takeReward: false, rewardScore: vpThreshold };
  }

  if (reward.grantStructure === 'orbital') {
    if (!isEndgame && state.round <= 5) {
      const orbRes = summary.projectedMoney < 3 ? 'money' : 'science';
      return { takeReward: true, colonizeOrbitalResource: orbRes, rewardScore: 20 };
    }
    return { takeReward: false, rewardScore: vpThreshold };
  }

  if (reward.ancientTech && !isEndgame) {
    return { takeReward: true, rewardScore: 20 };
  }

  if (reward.warpPortal) {
    return { takeReward: isEndgame || state.sectors.filter((s) => s.discOwner === player.id).length >= 3, rewardScore: isEndgame ? 28 : 14 };
  }

  if (reward.artifactCodex) {
    const artCount = state.sectors.filter((s) => s.discOwner === player.id && s.hasArtifact).length;
    const val = artCount * 11 + (state.round <= 5 ? 10 : 4);
    return { takeReward: val >= vpThreshold, rewardScore: val };
  }

  if (reward.ancientMight) {
    return { takeReward: !isEndgame && state.round <= 5 ? false : true, rewardScore: (player.reputationTiles?.length || 0) * 7 };
  }

  if (reward.choose3Resource) {
    const bestRes: 'money' | 'science' | 'materials' =
      summary.projectedMoney < 2 ? 'money' : player.resources.materials < 4 ? 'materials' : 'science';
    const val = (summary.projectedMoney < 0 ? 32 : 17) - (isEndgame ? 6 : 0);
    return { takeReward: val >= vpThreshold, chosenResource: bestRes, rewardScore: val };
  }

  const totalRes = (reward.money || 0) + (reward.science || 0) + (reward.materials || 0);
  if (totalRes > 0) {
    const urgentMoney = (reward.money || 0) > 0 && summary.projectedMoney < 0;
    const val = totalRes * (isEndgame ? 1.5 : 2.3) + (urgentMoney ? 20 : 0);
    return { takeReward: val >= vpThreshold, rewardScore: val };
  }

  return { takeReward: false, rewardScore: vpThreshold };
}

function handleNormalPendingDiscovery(state: GameState, player: PlayerState): GameAction {
  const pd = state.pendingDiscovery!;
  const options = pd.discoveryOptions && pd.discoveryOptions.length > 0 ? pd.discoveryOptions : [pd.discovery];
  const pdSector = state.sectors.find((s) => s.id === pd.sectorId);

  let chosenDisc = options[0]!;
  let bestEval = scoreSingleDiscoveryReward(state, player, chosenDisc, pdSector);
  for (let i = 1; i < options.length; i++) {
    const cand = options[i]!;
    const ev = scoreSingleDiscoveryReward(state, player, cand, pdSector);
    if (ev.rewardScore > bestEval.rewardScore) {
      chosenDisc = cand;
      bestEval = ev;
    }
  }

  const sector = state.sectors.find((s) => s.id === pd.sectorId);
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  let claimInfluence: boolean | undefined = undefined;
  if (pd.fromExplore && sector && !sector.discOwner && (!(sector.ancientsCount || 0) || peacefulAncients)) {
    const openPlanets = sector.planets.filter((p) => !p.isAdvanced || canColonizePlanetSlot(player, p).canColonize).length;
    claimInfluence =
      player.influenceTrack.discsOnTrack > 0 &&
      (openPlanets > 0 || sector.victoryPoints >= 2 || Boolean(sector.isPulsar) || (peacefulAncients && (sector.ancientsCount || 0) > 0)) &&
      canNormalAffordSectorClaim(state, player, sector, 1);
  }

  const action: GameAction = {
    type: 'DISCOVERY_CHOICE',
    playerId: player.id,
    sectorId: pd.sectorId,
    chosenDiscoveryId: pd.discoveryOptions ? chosenDisc.id : undefined,
    keepForVictoryPoints: !bestEval.takeReward,
    claimInfluence,
    equipShipType: bestEval.takeReward ? bestEval.equipTarget?.shipType : undefined,
    equipSlotIndex: bestEval.takeReward ? bestEval.equipTarget?.slotIndex : undefined,
    chosenResource: bestEval.takeReward ? bestEval.chosenResource : undefined,
    colonizeOrbitalResource: bestEval.takeReward ? bestEval.colonizeOrbitalResource : undefined,
  };

  if (validateAction(state, action).valid) return action;

  return {
    type: 'DISCOVERY_CHOICE',
    playerId: player.id,
    sectorId: pd.sectorId,
    chosenDiscoveryId: pd.discoveryOptions ? chosenDisc.id : undefined,
    keepForVictoryPoints: true,
    claimInfluence,
  };
}

function handleNormalPendingExploreControl(state: GameState, player: PlayerState): GameAction {
  const pec = state.pendingExploreControl!;
  const sector = state.sectors.find((s) => s.id === pec.sectorId);
  if (!sector || player.influenceTrack.discsOnTrack <= 0 || sector.isNebula || sector.isBlackHole) {
    return {
      type: 'EXPLORE_CONTROL',
      playerId: player.id,
      sectorId: pec.sectorId,
      claimInfluence: false,
    };
  }

  const val = scoreNormalSectorValue(state, player, sector);
  const canColonizeAny =
    player.colonyShips.ready > 0 &&
    sector.planets.some((p) => !p.colonizedBy && canColonizePlanetSlot(player, p).canColonize);
  const keepThreshold = state.round >= state.maxRounds - 1 ? 12 : 10;
  const want =
    (canColonizeAny || sector.victoryPoints >= 2 || Boolean(sector.isPulsar) || (sector.hasArtifact && Boolean(player.hasArtifactCodex))) &&
    (!(sector.ancientsCount || 0) || coexistsPeacefullyWithNeutralAncients(player)) &&
    canNormalAffordSectorClaim(state, player, sector, 1) &&
    val >= keepThreshold;

  return {
    type: 'EXPLORE_CONTROL',
    playerId: player.id,
    sectorId: pec.sectorId,
    claimInfluence: want,
  };
}

function handleNormalPendingCombatConquest(state: GameState, player: PlayerState): GameAction {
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
    return {
      type: 'COMBAT_CONQUEST',
      playerId: player.id,
      sectorId: pc.sectorId,
      claimInfluence: false,
    };
  }

  const canClaim = pc.canClaimInfluence !== false && !sector.isNebula && !sector.isBlackHole && !sector.isSupernovaExploded;
  const val = scoreNormalSectorValue(state, player, sector);
  const summary = calculatePlayerRoundSummary(player);
  const isFinal = state.round >= state.maxRounds;
  const claimInfluence =
    sector.discOwner === player.id ||
    (canClaim &&
      player.influenceTrack.discsOnTrack > 0 &&
      (val >= 10 || sector.victoryPoints >= 2 || sector.sectorNumber === 1) &&
      (canNormalAffordSectorClaim(state, player, sector, 1) ||
        (isFinal && sector.victoryPoints >= 3 && summary.projectedMoney >= -3)));

  const colonizePlanetIndices: number[] = [];
  const planetResourceChoices: Record<number, 'money' | 'science' | 'material'> = {};

  if (claimInfluence) {
    let simPlayer = clonePlayer(player);
    // Prioritize money when projected money is thin, otherwise highest marginal income
    const rankedPlanets = sector.planets
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => !p.colonizedBy)
      .sort((a, b) => {
        const resA = getBestColonizableResource(state, simPlayer, a.p);
        const resB = getBestColonizableResource(state, simPlayer, b.p);
        const prioA = resA === 'money' && summary.projectedMoney < 3 ? 2 : resA ? 1 : 0;
        const prioB = resB === 'money' && summary.projectedMoney < 3 ? 2 : resB ? 1 : 0;
        return prioB - prioA;
      });

    for (const { p, idx } of rankedPlanets) {
      if (simPlayer.colonyShips.ready <= 0) break;
      const res = getBestColonizableResource(state, simPlayer, p);
      if (!res) continue;
      const shipCost = getColonizeColonyShipCost(simPlayer, p, res);
      if (simPlayer.colonyShips.ready < shipCost) continue;
      colonizePlanetIndices.push(idx);
      planetResourceChoices[idx] = res;
      simPlayer.colonyShips.ready -= shipCost;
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

function handleNormalPendingArtifactReward(state: GameState, player: PlayerState, totalResources: number): GameAction {
  let money = 0;
  let science = 0;
  let materials = 0;
  let remaining = Math.max(0, Math.floor(totalResources / 5) * 5);

  const summary = calculatePlayerRoundSummary(player);
  const moneyNeeded = Math.max(0, -summary.projectedMoney + 2);
  while (remaining >= 5 && money < moneyNeeded) {
    money += 5;
    remaining -= 5;
  }

  // Check if +5 science unlocks an immediate high-value tech
  if (remaining >= 5) {
    const directRes = findBestNormalResearchAction(state, player);
    const boostedSciPlayer = clonePlayer(player);
    boostedSciPlayer.resources.science += remaining;
    const boostedRes = findBestNormalResearchAction(state, boostedSciPlayer);
    if (boostedRes && (!directRes || boostedRes.score > directRes.score + 12)) {
      const neededSci = Math.min(remaining, Math.ceil(remaining / 5) * 5);
      science += Math.min(remaining, neededSci >= 5 ? 5 : 0);
      remaining -= Math.min(remaining, neededSci >= 5 ? 5 : 0);
    }
  }

  // Distribute remaining favoring materials for fleet/Monoliths or science
  while (remaining >= 5) {
    if (player.resources.materials + materials <= player.resources.science + science + 2) {
      materials += 5;
    } else {
      science += 5;
    }
    remaining -= 5;
  }

  return {
    type: 'ALLOCATE_ARTIFACT_REWARD',
    playerId: player.id,
    resources: { money, science, materials },
  };
}

function handleNormalPendingBankruptcy(state: GameState, player: PlayerState): GameAction {
  const deficit = Math.max(1, state.pendingBankruptcy?.deficit ?? -player.resources.money);
  // First try trading surplus materials/science into money to save owned sectors!
  for (const fromRes of ['materials', 'science'] as const) {
    const tradeKey = fromRes === 'materials' ? 'material' : 'science';
    const rate = getTradeRateForResource(player, tradeKey);
    const maxBatches = Math.floor(player.resources[fromRes] / rate.spend);
    if (maxBatches <= 0) continue;
    const neededBatches = Math.min(maxBatches, Math.ceil(deficit / rate.receive));
    const tradeAct: GameAction = {
      type: 'TRADE',
      playerId: player.id,
      fromResource: fromRes,
      toResource: 'money',
      amount: neededBatches * rate.spend,
    };
    if (validateAction(state, tradeAct).valid) {
      return tradeAct;
    }
  }

  const owned = getOwnedSectors(state, player.id);
  const scored = owned
    .filter((s) => s.id !== `home_sector_${player.id}` || owned.length === 1)
    .map((sec) => {
      let moneyCubes = 0;
      let otherCubes = 0;
      let preferredTrack: 'money' | 'science' | 'material' = 'money';
      for (const p of sec.planets) {
        if (p.colonizedBy === player.id) {
          if (p.colonizedResource === 'money') moneyCubes += 1;
          else otherCubes += 1;
          if (p.colonizedResource) preferredTrack = p.colonizedResource;
        }
      }
      const shipValue = sec.ships.filter((s) => s.ownerId === player.id).length * 4;
      const sacCost =
        sec.victoryPoints * 12 +
        (sec.structures?.monolith ? 35 : 0) +
        moneyCubes * 14 +
        otherCubes * 6 +
        shipValue;
      return { sec, sacCost, preferredTrack };
    })
    .sort((a, b) => a.sacCost - b.sacCost);

  const chosenIds: string[] = [];
  const abandonReturnTrack: Record<string, 'money' | 'science' | 'material'> = {};
  const simMoney = player.resources.money;
  let simDiscs = player.influenceTrack.discsOnTrack;
  let simMoneyCubes = player.population.money.cubesOnBoard;

  for (const { sec, preferredTrack } of scored) {
    const projected = simMoney + getIncomeForTrack(simMoneyCubes) - getUpkeepForDiscs(simDiscs);
    if (projected >= 0 && chosenIds.length > 0) break;
    chosenIds.push(sec.id);
    abandonReturnTrack[sec.id] = preferredTrack;
    simDiscs = Math.min(player.influenceTrack.totalDiscs, simDiscs + 1);
    for (const p of sec.planets) {
      if (p.colonizedBy === player.id && p.colonizedResource === 'money') {
        simMoneyCubes = Math.min(12, simMoneyCubes + 1);
      }
    }
  }

  if (chosenIds.length === 0 && owned.length > 0) {
    chosenIds.push(owned[0]!.id);
    abandonReturnTrack[owned[0]!.id] = 'money';
  }

  return {
    type: 'ABANDON_SECTOR_BANKRUPTCY',
    playerId: player.id,
    sectorIds: chosenIds,
    abandonReturnTrack,
  };
}

// ---------------------------------------------------------------------------
// Combat Tactics: Retreat, Rerolls, Shield-Aware Damage Assignment
// ---------------------------------------------------------------------------

function assignSalvoOptimalDamage(
  pending: PendingDamageAssignment,
  enemyUnitsOrig: CombatUnit[],
  enemyPriorityScore: (u: CombatUnit) => number
): CombatDamageAssignment[] {
  const enemyUnits = enemyUnitsOrig.map((u) => ({ ...u })).filter((u) => u.currentDamage < u.maxHull);
  const assignments: CombatDamageAssignment[] = [];

  if (enemyUnits.length === 0) {
    return pending.rolls.map((_, idx) => ({ rollIndex: idx, targetShipId: '' }));
  }

  const canHitTarget = (roll: CombatRoll, target: CombatUnit): boolean => {
    if (roll.dieColor === 'purple') return roll.damage > 0;
    if (roll.roll === 6) return true;
    if (roll.roll === 1) return false;
    return roll.roll + pending.computerBonus - target.shieldBonus >= 6;
  };

  // Sort rolls: assign borderline rolls (hit fewer targets) FIRST so we don't accidentally
  // kill low-shield targets with natural 6s while stronger shields survive!
  const indexedRolls = pending.rolls.map((roll, rollIndex) => {
    const eligCount = enemyUnits.filter((t) => canHitTarget(roll, t)).length;
    return { roll, rollIndex, eligCount };
  });

  indexedRolls.sort((a, b) => {
    if (a.eligCount !== b.eligCount) return a.eligCount - b.eligCount;
    return b.roll.damage - a.roll.damage;
  });

  for (const { roll, rollIndex } of indexedRolls) {
    const alive = enemyUnits.filter((u) => u.currentDamage < u.maxHull);
    const pool = alive.length > 0 ? alive : enemyUnits;
    const validHits = pool.filter((t) => canHitTarget(roll, t));

    if (
      isAntimatterSplitterRoll(pending.hasAntimatterSplitter, roll, pending.isMissile) &&
      validHits.length > 0
    ) {
      let remDmg = roll.damage;
      const splitAssignments: { targetShipId: string; damage: number }[] = [];
      while (remDmg > 0) {
        const curValid = enemyUnits.filter((u) => u.currentDamage < u.maxHull && canHitTarget(roll, u));
        if (curValid.length === 0) break;
        curValid.sort((a, b) => {
          const remA = a.maxHull - a.currentDamage;
          const remB = b.maxHull - b.currentDamage;
          const killA = remA <= remDmg ? 1 : 0;
          const killB = remB <= remDmg ? 1 : 0;
          if (killA !== killB) return killB - killA;
          const prioDiff = enemyPriorityScore(b) - enemyPriorityScore(a);
          if (Math.abs(prioDiff) > 0.01) return prioDiff;
          return remA - remB;
        });
        const chosen = curValid[0]!;
        const take = Math.min(remDmg, chosen.maxHull - chosen.currentDamage);
        chosen.currentDamage += take;
        remDmg -= take;
        splitAssignments.push({ targetShipId: chosen.id, damage: take });
      }
      assignments.push({
        rollIndex,
        targetShipId: splitAssignments[0]?.targetShipId || validHits[0]!.id,
        splitAssignments: splitAssignments.length > 0 ? splitAssignments : undefined,
      });
      continue;
    }

    if (validHits.length === 0) {
      // Miss on all valid alive targets
      assignments.push({ rollIndex, targetShipId: pool[0]!.id });
      continue;
    }

    const hitDamage = getEffectiveWeaponHitDamage(roll.dieColor, roll.roll, roll.damage, false);
    const dmg = Math.max(roll.damage, hitDamage);

    validHits.sort((a, b) => {
      const hpA = a.maxHull - a.currentDamage;
      const hpB = b.maxHull - b.currentDamage;
      const killsA = hpA <= dmg ? 1 : 0;
      const killsB = hpB <= dmg ? 1 : 0;
      if (killsA !== killsB) return killsB - killsA;

      if (killsA === 1 && killsB === 1) {
        // Both are kills: prefer killing highest-threat ship with minimal overkill!
        const wasteA = dmg - hpA;
        const wasteB = dmg - hpB;
        const scoreA = enemyPriorityScore(a) - wasteA * 2.5;
        const scoreB = enemyPriorityScore(b) - wasteB * 2.5;
        if (Math.abs(scoreB - scoreA) > 0.01) return scoreB - scoreA;
      }

      // Neither is an immediate kill: concentrate fire on highest-threat target closest to dying
      const scoreA = enemyPriorityScore(a) * 1.4 - hpA * 4;
      const scoreB = enemyPriorityScore(b) * 1.4 - hpB * 4;
      return scoreB - scoreA;
    });

    const chosen = validHits[0]!;
    chosen.currentDamage += dmg;
    assignments.push({ rollIndex, targetShipId: chosen.id });
  }

  assignments.sort((a, b) => a.rollIndex - b.rollIndex);
  return assignments;
}

function handleNormalActiveCombat(state: GameState, player: PlayerState): GameAction {
  const setupAction = handleSharedCombatSetup(state, player);
  if (setupAction) return setupAction;

  const combat = state.activeCombat!;
  if (combat.stage === 'resolved') {
    return {
      type: 'RESOLVE_COMBAT_STEP',
      playerId: player.id,
      sectorId: combat.sectorId,
      concludeCombat: true,
    };
  }

  const sec = state.sectors.find((s) => s.id === combat.sectorId);
  const activeSub = sec?.isNebula ? combat.subsector : undefined;
  const scopedSec =
    sec && sec.isNebula && activeSub
      ? { ...sec, ships: sec.ships.filter((s) => (s.subsector ?? 1) === activeSub) }
      : sec;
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
  const unitScore = (u: CombatUnit): number => {
    const weaponPower = u.weapons.reduce((acc, w) => acc + w.count * w.damage, 0);
    return (SHIP_THREAT_WEIGHT[u.type] || 8) + weaponPower * 2.2;
  };

  // Pending damage assignment & Sentinel/Lyra reroll check
  if (combat.pendingDamageAssignment && combat.pendingDamageAssignment.attackerOwnerId === player.id) {
    const pending = combat.pendingDamageAssignment;
    const isSentinelCan = player.faction.id === 'the_sentinels' && canSentinelRerollCombatDie(player, combat);
    const isLyraCan = player.faction.id === 'enlightened_of_lyra' && player.colonyShips.ready >= 1;

    if (isSentinelCan || isLyraCan) {
      let bestRerollIdx = -1;
      let bestRerollVal = 0;
      const minEnemyShield = enemyUnits.length > 0 ? Math.min(...enemyUnits.map((e) => e.shieldBonus)) : 0;

      pending.rolls.forEach((r, idx) => {
        if (r.shipOwner !== player.id) return;
        const canHitAny = enemyUnits.some((t) => {
          if (r.dieColor === 'purple') return r.damage > 0;
          if (r.roll === 6) return true;
          if (r.roll === 1) return false;
          return r.roll + pending.computerBonus - t.shieldBonus >= 6;
        });
        if (canHitAny) return;

        const baseDmg =
          r.damage > 0
            ? r.damage
            : r.dieColor === 'red'
            ? 4
            : r.dieColor === 'blue'
            ? 3
            : r.dieColor === 'orange'
            ? 2
            : 1;
        const neededRaw = Math.max(2, Math.min(6, 6 - pending.computerBonus + minEnemyShield));
        const pHit = r.dieColor === 'purple' ? 0.5 : (7 - neededRaw) / 6;
        const expectedVal = baseDmg * pHit;

        if (isLyraCan && !isSentinelCan) {
          // Only spend a Colony Ship for impactful dice (>= 2 dmg with good hit odds or crucial fight)
          const minEv = (sec?.victoryPoints || 0) >= 2 || enemyUnits.some((e) => e.type === 'gcds') ? 0.65 : 1.05;
          if (expectedVal < minEv) return;
        }
        if (expectedVal > bestRerollVal) {
          bestRerollVal = expectedVal;
          bestRerollIdx = idx;
        }
      });

      if (bestRerollIdx >= 0) {
        const rerollAct: GameAction = {
          type: 'REROLL_COMBAT_DIE',
          playerId: player.id,
          rollIndex: bestRerollIdx,
        };
        if (validateAction(state, rerollAct).valid) return rerollAct;
      }
    }

    const damageAssignments = assignSalvoOptimalDamage(pending, enemyUnits, unitScore);
    return {
      type: 'RESOLVE_COMBAT_STEP',
      playerId: player.id,
      sectorId: combat.sectorId,
      damageAssignments,
    };
  }

  // Check active group to see if we should retreat instead of getting wiped out
  const defenderId = combat.defenderOwnerId || (sec ? getSectorDefenderOwnerId(sec, state.players) : undefined);
  const alive = sortUnitsByInitiative(
    units.filter((u) => u.currentDamage < u.maxHull),
    defenderId
  );
  const groups = getCombatShipTypeGroups(alive, defenderId);
  const activeGroup = getActiveCombatGroup(combat, groups);

  if (
    sec &&
    activeGroup &&
    activeGroup.ownerId === player.id &&
    combat.stage === 'regular' &&
    state.round < state.maxRounds &&
    activeGroup.type !== 'starbase' &&
    activeGroup.type !== 'orbital'
  ) {
    const eligibleRetreats = getEligibleRetreatSectors(state, sec, player.id);
    if (eligibleRetreats.length > 0 && !combat.retreatAttemptedPlayerIds?.includes(player.id)) {
      const myCounts: Record<string, number> = {};
      for (const u of units) {
        if (u.ownerId === player.id && u.currentDamage < u.maxHull) {
          myCounts[u.type] = (myCounts[u.type] || 0) + 1;
        }
      }
      const mySimSide: SimulatorSideConfig = {
        factionId: player.faction.id,
        name: player.name,
        isNpc: false,
        shipCounts: myCounts,
        blueprints: player.blueprints,
        hasAntimatterSplitter: hasResearch(player, 'antimatter_splitter'),
      };
      const defSideMap = buildEnemySimSidesFromUnits(state, units, player.id);
      if (defSideMap.length > 0) {
        const sim = runCombatSimulation(mySimSide, defSideMap, 24, {
          allowIllegalBlueprints: true,
          activeExpansions: state.expansions,
        });
        const fleetCost = Object.entries(myCounts).reduce(
          (sum, [st, cnt]) => sum + getBaseBuildItemCost(player, st as ShipType) * cnt,
          0
        );
        // Kurita loses all battle reputation if retreating
        const hasKillsAlready = (combat.destroyedShips || []).some((d) => d.killerId === player.id && d.ownerId !== player.id);
        const allowKurita = player.faction.id !== 'kurita_prefecture' || !hasKillsAlready;
        const winProb = sim.attackerWinRate / 100;
        const standing = assessStandingStance(state, player);
        const retreatThresh =
          standing.stance === 'ahead' ? 0.24 : standing.stance === 'behind' ? 0.10 : 0.15;
        if (allowKurita && winProb < retreatThresh && fleetCost >= 4) {
          // Pick safest / highest value retreat destination
          const bestRetreatSec = [...eligibleRetreats].sort(
            (a, b) => scoreNormalSectorValue(state, player, b) - scoreNormalSectorValue(state, player, a)
          )[0]!;
          const retreatShipIds = activeGroup.shipIds.slice(0);
          const retreatAct: GameAction = {
            type: 'RESOLVE_COMBAT_STEP',
            playerId: player.id,
            sectorId: combat.sectorId,
            retreatShipIds,
            retreatDestinationSectorId: bestRetreatSec.id,
          };
          if (validateAction(state, retreatAct).valid) return retreatAct;
        }
      }
    }
  }

  // Decide whether to pause for manual assignment / reroll vs fast autoAssign
  const hasVariedTargets =
    enemyUnits.length >= 2 &&
    (new Set(enemyUnits.map((e) => e.shieldBonus)).size > 1 ||
      new Set(enemyUnits.map((e) => e.maxHull - e.currentDamage)).size > 1);
  const canRerollNow =
    (player.faction.id === 'the_sentinels' && canSentinelRerollCombatDie(player, combat)) ||
    (player.faction.id === 'enlightened_of_lyra' && player.colonyShips.ready >= 1);
  const hasSplitter = hasResearch(player, 'antimatter_splitter');
  const wantManual = Boolean(
    activeGroup && activeGroup.ownerId === player.id && (canRerollNow || hasVariedTargets || hasSplitter)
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

function buildEnemySimSidesFromUnits(
  state: GameState,
  units: CombatUnit[],
  myPlayerId: string
): SimulatorSideConfig[] {
  const byOwner = new Map<string, Record<string, number>>();
  for (const u of units) {
    if (u.ownerId === myPlayerId || u.currentDamage >= u.maxHull) continue;
    const rec = byOwner.get(u.ownerId) || {};
    rec[u.type] = (rec[u.type] || 0) + 1;
    byOwner.set(u.ownerId, rec);
  }
  const sides: SimulatorSideConfig[] = [];
  for (const [ownerId, counts] of byOwner.entries()) {
    if (ownerId === 'ancient' || ownerId === 'guardian' || ownerId === 'gcds') {
      const npcType = ownerId as NeutralShipType;
      sides.push(
        createDefaultSimulatorSide(npcType, {
          isNpc: true,
          npcVariant: state.neutralShipBlueprints?.[npcType] || 'default',
          shipCounts: { [npcType]: counts[npcType] || 1 },
        })
      );
    } else {
      const p = state.players.find((pl) => pl.id === ownerId);
      if (p) {
        sides.push({
          factionId: p.faction.id,
          name: p.name,
          isNpc: false,
          shipCounts: counts,
          blueprints: p.blueprints,
          hasAntimatterSplitter: hasResearch(p, 'antimatter_splitter'),
        });
      }
    }
  }
  return sides;
}

// ---------------------------------------------------------------------------
// Action Phase Decision Engines
// ---------------------------------------------------------------------------

function findBestNormalColonizeAction(state: GameState, player: PlayerState): GameAction | null {
  if (player.colonyShips.ready <= 0) return null;
  const targets = getColonizablePlanetsForPlayer(state, player.id);
  if (targets.length === 0) return null;

  const summary = calculatePlayerRoundSummary(player);
  let bestAction: GameAction | null = null;
  let bestScore = -Infinity;

  for (const t of targets) {
    const sector = state.sectors.find((s) => s.id === t.sectorId);
    const planet = sector?.planets[t.planetIndex];
    if (!sector || !planet) continue;

    const res = getBestColonizableResource(state, player, planet);
    if (!res) continue;
    const cost = getColonizeColonyShipCost(player, planet, res);
    if (player.colonyShips.ready < cost) continue;

    const gain = getMarginalIncomeGain(player, res);
    let score = gain * 10;
    if (res === 'money' && summary.projectedMoney < 2) score += 60;
    else if (res === 'material') score += 16;
    else if (res === 'science') score += 15;
    else score += 12;

    if (score > bestScore) {
      bestScore = score;
      bestAction = {
        type: 'COLONIZE',
        playerId: player.id,
        sectorId: t.sectorId,
        planetIndex: t.planetIndex,
        chosenResource: res,
      };
    }
  }

  return bestAction && validateAction(state, bestAction).valid ? bestAction : null;
}

function findBestNormalExploreAction(
  state: GameState,
  player: PlayerState,
  isSecondActivation = false
): ScoredAction | null {
  if (!isSecondActivation && !canAffordExtraDisc(player, 1, 0, true, undefined, state)) return null;
  const hasWormholeGen = playerHasWormholeGenerator(player);
  const targets = getExplorableHexes(
    state.sectors,
    player.id,
    hasWormholeGen,
    state.sectorDecks,
    state.warpedUniverse?.conduits,
    state.warpedUniverse?.warpSectors
  );
  if (targets.length === 0) return null;

  const ownedCount = getOwnedSectors(state, player.id).length;
  const isEndgame = state.round >= state.maxRounds - 1;
  const fleetPower = state.sectors.reduce(
    (s, sec) => s + sec.ships.filter((sh) => sh.ownerId === player.id && sh.type !== 'starbase').length,
    0
  );

  let bestTarget: (typeof targets)[0] | null = null;
  let bestScore = -Infinity;

  for (const t of targets) {
    let score = t.ring === 1 ? 56 : t.ring === 2 ? 48 : 34;
    // Early game prefers Ring 1/2 if reachable safely; Ring 3 safer if fleet is small
    if (state.round === 1 && t.ring === 3) score += 6;
    if (t.ring === 1 && fleetPower >= 2) score += 8;
    if (state.round <= 2 && ownedCount <= 3) score += 14;
    else if (state.round <= 4 && ownedCount <= 5) score += 8;
    if (isEndgame) score -= 18;
    if (player.faction.id === 'descendants_of_draco') score += 8;
    if (player.faction.id === 'planta') score += 6;

    const action: GameAction = {
      type: 'START_EXPLORE',
      playerId: player.id,
      fromCoord: t.from,
      targetCoord: t.target,
      ...(isSecondActivation ? { isSecondActivation: true } : {}),
    };
    if (score > bestScore && validateAction(state, action).valid) {
      bestScore = score;
      bestTarget = t;
    }
  }

  if (!bestTarget) return null;
  return {
    action: {
      type: 'START_EXPLORE',
      playerId: player.id,
      fromCoord: bestTarget.from,
      targetCoord: bestTarget.target,
      ...(isSecondActivation ? { isSecondActivation: true } : {}),
    },
    score: bestScore,
  };
}

function getNeighborMaxEnemyShield(state: GameState, player: PlayerState): number {
  let maxShield = 0;
  for (const p of state.players) {
    if (p.id === player.id || p.isEliminated) continue;
    for (const st of ['cruiser', 'dreadnought', 'interceptor', 'starbase'] as ShipType[]) {
      const bp = p.blueprints[st];
      if (!bp) continue;
      const stats = calculateBlueprintStats(bp, state.expansions);
      if (stats.shieldBonus > maxShield) maxShield = stats.shieldBonus;
    }
  }
  return maxShield;
}

function scoreTechStrategicValue(
  state: GameState,
  player: PlayerState,
  tech: Technology,
  advCounts: { money: number; science: number; material: number; any: number },
  maxEnemyShield: number,
  simulatedCounts: { military: number; grid: number; nano: number },
  simResearchedIds: Set<string>
): { score: number; targetTrack: 'military' | 'grid' | 'nano' } {
  const isEndgame = state.round >= state.maxRounds - 1;
  const isRoundFinal = state.round === state.maxRounds;
  const isSingleLine = isSingleTechLineFaction(player.faction.id);

  const track: 'military' | 'grid' | 'nano' =
    tech.category === 'military' || tech.category === 'grid' || tech.category === 'nano'
      ? tech.category
      : simulatedCounts.military <= simulatedCounts.grid && simulatedCounts.military <= simulatedCounts.nano
      ? 'military'
      : simulatedCounts.grid <= simulatedCounts.nano
      ? 'grid'
      : 'nano';

  const trackCount = isSingleLine
    ? simResearchedIds.size
    : simulatedCounts[track];
  const cost = calculateTechCost(tech, trackCount, track, player.faction.id);

  let base = 24;
  switch (tech.id) {
    case 'quantum_grid':
      base = (isRoundFinal ? 20 : isEndgame ? 34 : 74) + (player.influenceTrack.totalDiscs <= 12 && !isRoundFinal ? 24 : 0);
      break;
    case 'advanced_labs':
      base = (isEndgame ? 20 : 42) + advCounts.science * 22 + advCounts.any * 12;
      break;
    case 'advanced_mining':
      base =
        (isEndgame ? 22 : 44) +
        advCounts.material * 22 +
        advCounts.any * 12 +
        (player.faction.id === 'mechanema' && !isEndgame ? 14 : 0);
      break;
    case 'advanced_economy':
      base =
        (isEndgame ? 24 : 44) +
        advCounts.money * 24 +
        advCounts.any * 12 +
        (player.faction.id === 'orion_hegemony' && getIncomeForTrack(player.population.money.cubesOnBoard) <= 4 ? 22 : 0);
      break;
    case 'metasynthesis':
      base = (isEndgame ? 26 : 56) + (advCounts.money + advCounts.science + advCounts.material + advCounts.any) * 14;
      break;
    case 'plasma_cannon':
      base = simResearchedIds.has('antimatter_cannon') ? 32 : 64;
      break;
    case 'positron_computer':
      base = 56 + maxEnemyShield * 12;
      break;
    case 'gluon_computer':
      base = 60 + maxEnemyShield * 14;
      break;
    case 'improved_hull':
      base = 56;
      break;
    case 'sentient_hull':
      base = 58 + maxEnemyShield * 6;
      break;
    case 'antimatter_cannon':
      base = (simResearchedIds.has('fusion_source') || simResearchedIds.has('tachyon_source') || simResearchedIds.has('zero_point_source') ? 66 : 44);
      break;
    case 'plasma_missile':
      base = 58;
      break;
    case 'flux_missile':
      base = 52;
      break;
    case 'soliton_cannon':
      base = 60;
      break;
    case 'rift_cannon':
      base = 46;
      break;
    case 'fusion_source':
      base = 50;
      break;
    case 'tachyon_source':
      base = 54;
      break;
    case 'zero_point_source':
      base = 58;
      break;
    case 'fusion_drive':
      base = 48;
      break;
    case 'tachyon_drive':
    case 'transition_drive':
      base = 50;
      break;
    case 'gauss_shield':
      base = 42;
      break;
    case 'phase_shield':
    case 'absorption_shield':
      base = 52;
      break;
    case 'conifold_field':
      base = 56;
      break;
    case 'starbase':
      base = state.round >= 3 && state.round <= 7 ? 48 : 34;
      break;
    case 'orbital':
      base = isEndgame ? 18 : 42;
      break;
    case 'monolith': {
      const ownedSecs = state.sectors.filter((s) => s.discOwner === player.id);
      const hasSafeMonoSite = ownedSecs.some(
        (s) =>
          !s.structures?.monolith &&
          !s.hasMonolith &&
          !s.ships.some((sh) => sh.ownerId !== player.id) &&
          !assessSectorMonolithSafety(state, player, s).isExposed
      );
      const ownWarships = state.sectors.reduce(
        (sum, s) =>
          sum +
          s.ships.filter((sh) => sh.ownerId === player.id && sh.type !== 'starbase' && sh.type !== 'orbital').length,
        0
      );
      base =
        player.faction.id === 'mega_war_inc'
          ? -100
          : state.round <= 4
          ? 22
          : hasSafeMonoSite && (isEndgame || (player.resources.materials >= (player.faction.id === 'mechanema' ? 5 : 7) && state.round >= 5 && ownWarships >= 2))
          ? 62 + (player.faction.id === 'mechanema' ? 10 : 0)
          : 24;
      break;
    }
    case 'advanced_robotics':
      base = (isRoundFinal ? 16 : isEndgame ? 30 : 54) + (player.influenceTrack.totalDiscs <= 12 && !isRoundFinal ? 22 : 0);
      break;
    case 'nanorobots':
      base = isEndgame ? 20 : 48;
      break;
    case 'artifact_key': {
      const ownedArts = state.sectors.filter((s) => s.discOwner === player.id && s.hasArtifact).length;
      base = isRoundFinal ? 18 : 28 + ownedArts * 15;
      break;
    }
    case 'wormhole_generator':
      base = 46;
      break;
    case 'improved_logistics':
      base = isEndgame ? 54 : 44;
      break;
    case 'antimatter_splitter':
      base = simResearchedIds.has('antimatter_cannon') ? 62 : 24;
      break;
    case 'ancient_labs':
      base = isEndgame ? 28 : 48;
      break;
    default:
      base = 28 + (tech.victoryPoints || 0) * (isEndgame ? 16 : 6);
  }

  const curVP = getTechTrackVPForPlayer(track, trackCount, player.faction.id);
  const nextVP = getTechTrackVPForPlayer(track, trackCount + 1, player.faction.id);
  const vpGain = Math.max(0, nextVP - curVP) + (tech.victoryPoints || 0);
  const vpWeight = isEndgame ? 22 : state.round >= 5 ? 12 : 6;

  // Affordability and efficiency score
  const costPenalty = cost * 1.45;
  const maxReachableScore = base + vpGain * vpWeight - costPenalty;
  return { score: maxReachableScore, targetTrack: track };
}

function findBestNormalResearchAction(state: GameState, player: PlayerState): ScoredAction | null {
  if (!canAffordExtraDisc(player, 1, 0, true, undefined, state)) return null;
  const maxRes = getMaxResearchActivations(player);
  const researchedSet = new Set(player.techTrack.researched.map((t) => t.id));
  const advCounts = getOwnedUncolonizedAdvancedCounts(state, player);
  const maxEnemyShield = getNeighborMaxEnemyShield(state, player);

  const uniqueSupply = new Map<string, Technology>();
  for (const t of state.techSupply) {
    if (!researchedSet.has(t.id) && !uniqueSupply.has(t.id)) {
      if (player.faction.id === 'mega_war_inc' && t.id === 'monolith') continue;
      uniqueSupply.set(t.id, t);
    }
  }

  const counts = {
    military: player.techTrack.militaryCount,
    grid: player.techTrack.gridCount,
    nano: player.techTrack.nanoCount,
  };

  const candidates: { tech: Technology; track: 'military' | 'grid' | 'nano'; cost: number; score: number }[] = [];
  for (const tech of uniqueSupply.values()) {
    const { score, targetTrack } = scoreTechStrategicValue(
      state,
      player,
      tech,
      advCounts,
      maxEnemyShield,
      counts,
      researchedSet
    );
    const trackCount = isSingleTechLineFaction(player.faction.id) ? researchedSet.size : counts[targetTrack];
    if (!isSingleTechLineFaction(player.faction.id) && trackCount >= getTechTrackMaxSlots(targetTrack, player.faction.id)) {
      continue;
    }
    if (isSingleTechLineFaction(player.faction.id) && researchedSet.size >= getTotalTechSlotsMax(player.faction.id)) {
      continue;
    }
    const cost = calculateTechCost(tech, trackCount, targetTrack, player.faction.id);
    if (cost <= player.resources.science && canAffordExtraDisc(player, 1, 0, true, { science: cost }, state)) {
      candidates.push({ tech, track: targetTrack, cost, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length === 0) return null;

  // Single best research
  const top1 = candidates[0]!;
  let bestAction: GameAction = {
    type: 'RESEARCH',
    playerId: player.id,
    researches: [{ techId: top1.tech.id, targetTrack: top1.track }],
    techId: top1.tech.id,
    targetTrack: top1.track,
  };
  let bestScore = top1.score;

  // Check multi-research (e.g. Hydran Progress / Legion of Midas)
  if (maxRes >= 2 && candidates.length >= 2) {
    for (let i = 0; i < Math.min(4, candidates.length); i++) {
      const first = candidates[i]!;
      const remSci = player.resources.science - first.cost;
      if (remSci <= 0) continue;
      const nextCounts = { ...counts, [first.track]: counts[first.track] + 1 };
      const nextSet = new Set(researchedSet);
      nextSet.add(first.tech.id);

      for (const tech2 of uniqueSupply.values()) {
        if (tech2.id === first.tech.id) continue;
        const { score: s2, targetTrack: tr2 } = scoreTechStrategicValue(
          state,
          player,
          tech2,
          advCounts,
          maxEnemyShield,
          nextCounts,
          nextSet
        );
        const c2Count = isSingleTechLineFaction(player.faction.id) ? nextSet.size : nextCounts[tr2];
        const cost2 = calculateTechCost(tech2, c2Count, tr2, player.faction.id);
        if (cost2 <= remSci && canAffordExtraDisc(player, 1, 0, true, { science: first.cost + cost2 }, state)) {
          const comboScore = first.score + s2 * 0.85 + 8;
          if (comboScore > bestScore) {
            const comboAction: GameAction = {
              type: 'RESEARCH',
              playerId: player.id,
              researches: [
                { techId: first.tech.id, targetTrack: first.track },
                { techId: tech2.id, targetTrack: tr2 },
              ],
            };
            if (validateAction(state, comboAction).valid) {
              bestAction = comboAction;
              bestScore = comboScore;
            }
          }
        }
      }
    }
  }

  return validateAction(state, bestAction).valid ? { action: bestAction, score: bestScore } : null;
}

function getRepresentativeThreatSide(state: GameState, player: PlayerState): SimulatorSideConfig {
  // Prioritize strongest nearby enemy player ship or Guardian/GCDS on map
  let bestThreat: { side: SimulatorSideConfig; priority: number } | null = null;
  const mySectors = getOwnedSectors(state, player.id);

  for (const sec of state.sectors) {
    if (sec.hasGCDS) {
      return createDefaultSimulatorSide('gcds', {
        isNpc: true,
        npcVariant: state.neutralShipBlueprints?.gcds || 'default',
        shipCounts: { gcds: 1 },
      });
    }
    for (const p of state.players) {
      if (p.id === player.id || p.isEliminated) continue;
      const pShips = sec.ships.filter((s) => s.ownerId === p.id && s.type !== 'orbital');
      if (pShips.length === 0) continue;
      const counts: Record<string, number> = {};
      for (const sh of pShips) counts[sh.type] = (counts[sh.type] || 0) + 1;
      const minDist = mySectors.length > 0
        ? Math.min(...mySectors.map((ms) => getHexDistance(ms.coord, sec.coord)))
        : 4;
      const power = pShips.length * 10 - minDist * 3;
      if (!bestThreat || power > bestThreat.priority) {
        bestThreat = {
          side: {
            factionId: p.faction.id,
            name: p.name,
            isNpc: false,
            shipCounts: counts,
            blueprints: p.blueprints,
            hasAntimatterSplitter: hasResearch(p, 'antimatter_splitter'),
          },
          priority: power,
        };
      }
    }
  }

  if (bestThreat) return bestThreat.side;

  const hasGuardians = state.sectors.some((s) => s.ships.some((sh) => sh.ownerId === 'guardian'));
  if (hasGuardians && state.round >= 3) {
    return createDefaultSimulatorSide('guardian', {
      isNpc: true,
      npcVariant: state.neutralShipBlueprints?.guardian || 'default',
      shipCounts: { guardian: 1 },
    });
  }

  return createDefaultSimulatorSide('ancient', {
    isNpc: true,
    npcVariant: state.neutralShipBlueprints?.ancient || 'default',
    shipCounts: { ancient: state.round >= 3 ? 2 : 1 },
  });
}

function findBestNormalUpgradeAction(state: GameState, player: PlayerState): ScoredAction | null {
  if (!canAffordExtraDisc(player, 1, 0, true, undefined, state)) return null;
  const maxUpgrades = getMaxUpgradeActivations(player);
  if (maxUpgrades <= 0) return null;

  const unlockedIds = getUnlockedPartIds(player);
  const nonBasicUnlocked = unlockedIds.filter((id) => !(BASIC_PART_IDS as readonly string[]).includes(id));
  const hasMuonAvailable = Boolean(player.unlockedAncientParts?.includes('muon_source'));

  // Count deployed ships per class
  const shipCounts = new Map<ShipType, number>();
  for (const sec of state.sectors) {
    for (const s of sec.ships) {
      if (s.ownerId === player.id) {
        shipCounts.set(s.type as ShipType, (shipCounts.get(s.type as ShipType) || 0) + 1);
      }
    }
  }

  const threatSide = getRepresentativeThreatSide(state, player);
  const threatShield = Object.entries(threatSide.shipCounts || {}).reduce((maxS, [st, cnt]) => {
    if (!cnt) return maxS;
    const bp = threatSide.blueprints?.[st];
    if (!bp) return maxS;
    return Math.max(maxS, calculateBlueprintStats(bp, state.expansions).shieldBonus);
  }, 0);

  const shipClasses: ShipType[] = ['cruiser', 'dreadnought', 'interceptor', 'starbase'];
  interface UpgradeCandidate {
    upgrades: { shipType: ShipType; slotIndex: number; partId: string | null; isExternal?: boolean }[];
    primaryShipType: ShipType;
    nextBlueprints: Record<string, ShipBlueprint>;
    staticScore: number;
  }

  const rawCandidates: UpgradeCandidate[] = [];
  const candidatePartIds = unlockedIds.filter((id) => {
    const part = SHIP_PARTS[id];
    if (!part) return false;
    if (part.id === 'nuclear_source' || part.id === 'nuclear_drive' || part.id === 'electron_computer' || part.id === 'ion_cannon') {
      // Useful mainly if replacing/rebalancing nuclear power or cheap basic weapon
      return nonBasicUnlocked.length > 0;
    }
    return true;
  });

  // Sort parts to prioritize strong combat/source parts first for combinatorial search
  const prioritizedParts = [...candidatePartIds].sort((a, b) => {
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
  });

  const bestPartsSubset = prioritizedParts.slice(0, 12);

  for (const st of shipClasses) {
    const bp = player.blueprints[st];
    if (!bp) continue;
    if (st === 'starbase' && !hasResearch(player, 'starbase')) continue;
    if (st === 'dreadnought' && player.faction.id === 'rho_indi_syndicate') continue;
    if (st === 'cruiser' && player.faction.id === 'children_of_light') continue;
    const deployed = shipCounts.get(st) || 0;
    if (deployed === 0 && st === 'starbase') continue;

    const baseStats = calculateBlueprintStats(bp, state.expansions);
    const baseEval = evaluateBlueprintCombatHeuristic(bp, baseStats, st, threatShield);
    const fleetMult = 1 + Math.min(3, deployed) + (st === 'cruiser' && player.resources.materials >= 5 ? 0.5 : 0);

    // 1. Check external Muon Source
    if (hasMuonAvailable && !bp.externalParts?.some((p) => p.id === 'muon_source')) {
      const testBp: ShipBlueprint = {
        ...bp,
        slots: [...bp.slots],
        externalParts: [...(bp.externalParts || []), SHIP_PARTS.muon_source!],
      };
      if (isShipBlueprintValid(testBp, state.expansions)) {
        const up = { shipType: st, slotIndex: -1, partId: 'muon_source', isExternal: true };
        const nextBps = { ...player.blueprints, [st]: testBp };
        rawCandidates.push({
          upgrades: [up],
          primaryShipType: st,
          nextBlueprints: nextBps,
          staticScore: (14 + (st === 'cruiser' ? 6 : 3)) * fleetMult,
        });

        // Also test pairing Muon Source + top weapon/computer in 1 Upgrade action if maxUpgrades >= 2
        if (maxUpgrades >= 2) {
          for (let sIdx = 0; sIdx < testBp.maxSlots; sIdx++) {
            if (testBp.slots[sIdx]?.id === 'shift_port') continue;
            for (const pId of bestPartsSubset.slice(0, 5)) {
              if (pId === 'muon_source' || testBp.slots[sIdx]?.id === pId) continue;
              const part = SHIP_PARTS[pId]!;
              const pairBp: ShipBlueprint = { ...testBp, slots: [...testBp.slots] };
              pairBp.slots[sIdx] = part;
              const pStats = calculateBlueprintStats(pairBp, state.expansions);
              if (!pStats.isValid) continue;
              if (st !== 'starbase' && pStats.totalDriveSpeed <= 0 && !bp.noDrives) continue;
              const delta = evaluateBlueprintCombatHeuristic(pairBp, pStats, st, threatShield) - baseEval;
              if (delta > 6) {
                rawCandidates.push({
                  upgrades: [up, { shipType: st, slotIndex: sIdx, partId: pId }],
                  primaryShipType: st,
                  nextBlueprints: { ...player.blueprints, [st]: pairBp },
                  staticScore: delta * fleetMult + 14,
                });
              }
            }
          }
        }
      }
    }

    // 2. Single-slot upgrades on this ship class
    const validSingles: { slotIndex: number; partId: string; bp: ShipBlueprint; delta: number }[] = [];
    for (let sIdx = 0; sIdx < bp.maxSlots; sIdx++) {
      if (bp.slots[sIdx]?.id === 'shift_port') continue;
      for (const pId of bestPartsSubset) {
        if (pId === 'muon_source' || bp.slots[sIdx]?.id === pId) continue;
        const part = SHIP_PARTS[pId]!;
        // Skip downgrading drive if it removes all speed unless another drive exists
        const testBp: ShipBlueprint = { ...bp, slots: [...bp.slots] };
        testBp.slots[sIdx] = part;
        const tStats = calculateBlueprintStats(testBp, state.expansions);
        if (st !== 'starbase' && !bp.noDrives && tStats.totalDriveSpeed <= 0) continue;

        const delta = evaluateBlueprintCombatHeuristic(testBp, tStats, st, threatShield) - baseEval;
        if (tStats.isValid && delta > 3) {
          rawCandidates.push({
            upgrades: [{ shipType: st, slotIndex: sIdx, partId: pId }],
            primaryShipType: st,
            nextBlueprints: { ...player.blueprints, [st]: testBp },
            staticScore: delta * fleetMult,
          });
        }
        // Keep promising (even temporarily power-short) changes for pair completion (e.g. fusion_source + plasma_cannon)
        if (delta > 2 || part.powerProduced >= 6) {
          validSingles.push({ slotIndex: sIdx, partId: pId, bp: testBp, delta });
        }
      }
    }

    // 3. Pair & Triple upgrades on same ship class (unless The Horde Battle Focus restriction applies)
    if (maxUpgrades >= 2 && player.faction.id !== 'the_horde') {
      validSingles.sort((a, b) => b.delta - a.delta);
      const topFirstSteps = validSingles.slice(0, 7);
      const validPairs: Array<{
        step1: { slotIndex: number; partId: string };
        step2: { slotIndex: number; partId: string };
        bp: ShipBlueprint;
        delta: number;
      }> = [];
      for (const step1 of topFirstSteps) {
        for (let s2 = 0; s2 < bp.maxSlots; s2++) {
          if (s2 === step1.slotIndex || bp.slots[s2]?.id === 'shift_port') continue;
          for (const p2Id of bestPartsSubset.slice(0, 7)) {
            if (p2Id === 'muon_source' || step1.bp.slots[s2]?.id === p2Id) continue;
            const pairBp: ShipBlueprint = { ...step1.bp, slots: [...step1.bp.slots] };
            pairBp.slots[s2] = SHIP_PARTS[p2Id]!;
            const pStats = calculateBlueprintStats(pairBp, state.expansions);
            const delta = evaluateBlueprintCombatHeuristic(pairBp, pStats, st, threatShield) - baseEval;
            if (pStats.isValid && (st === 'starbase' || Boolean(bp.noDrives) || pStats.totalDriveSpeed > 0)) {
              if (delta > 8) {
                rawCandidates.push({
                  upgrades: [
                    { shipType: st, slotIndex: step1.slotIndex, partId: step1.partId },
                    { shipType: st, slotIndex: s2, partId: p2Id },
                  ],
                  primaryShipType: st,
                  nextBlueprints: { ...player.blueprints, [st]: pairBp },
                  staticScore: delta * fleetMult + 6,
                });
                validPairs.push({
                  step1: { slotIndex: step1.slotIndex, partId: step1.partId },
                  step2: { slotIndex: s2, partId: p2Id },
                  bp: pairBp,
                  delta,
                });
              } else if (maxUpgrades >= 3 && (delta > 4 || SHIP_PARTS[p2Id]!.powerProduced >= 6)) {
                validPairs.push({
                  step1: { slotIndex: step1.slotIndex, partId: step1.partId },
                  step2: { slotIndex: s2, partId: p2Id },
                  bp: pairBp,
                  delta,
                });
              }
            } else if (maxUpgrades >= 3 && (SHIP_PARTS[p2Id]!.powerProduced >= 6 || delta > 4)) {
              validPairs.push({
                step1: { slotIndex: step1.slotIndex, partId: step1.partId },
                step2: { slotIndex: s2, partId: p2Id },
                bp: pairBp,
                delta,
              });
            }
          }
        }
      }

      if (maxUpgrades >= 3 && validPairs.length > 0) {
        validPairs.sort((a, b) => b.delta - a.delta);
        for (const pair of validPairs.slice(0, 4)) {
          for (let s3 = 0; s3 < bp.maxSlots; s3++) {
            if (s3 === pair.step1.slotIndex || s3 === pair.step2.slotIndex || bp.slots[s3]?.id === 'shift_port') continue;
            for (const p3Id of bestPartsSubset.slice(0, 6)) {
              if (p3Id === 'muon_source' || pair.bp.slots[s3]?.id === p3Id) continue;
              const tripleBp: ShipBlueprint = { ...pair.bp, slots: [...pair.bp.slots] };
              tripleBp.slots[s3] = SHIP_PARTS[p3Id]!;
              const tStats = calculateBlueprintStats(tripleBp, state.expansions);
              if (!tStats.isValid) continue;
              if (st !== 'starbase' && !bp.noDrives && tStats.totalDriveSpeed <= 0) continue;
              const delta = evaluateBlueprintCombatHeuristic(tripleBp, tStats, st, threatShield) - baseEval;
              if (delta > 12) {
                rawCandidates.push({
                  upgrades: [
                    { shipType: st, slotIndex: pair.step1.slotIndex, partId: pair.step1.partId },
                    { shipType: st, slotIndex: pair.step2.slotIndex, partId: pair.step2.partId },
                    { shipType: st, slotIndex: s3, partId: p3Id },
                  ],
                  primaryShipType: st,
                  nextBlueprints: { ...player.blueprints, [st]: tripleBp },
                  staticScore: delta * fleetMult + 12,
                });
              }
            }
          }
        }
      }
    }
  }

  // Also test cross-class pairs (and 3-slot pairs+single for Mechanema Upgrade 3)
  if (maxUpgrades >= 2) {
    const bestByClass = new Map<ShipType, UpgradeCandidate>();
    const bestPairByClass = new Map<ShipType, UpgradeCandidate>();
    for (const c of rawCandidates) {
      const existing = bestByClass.get(c.primaryShipType);
      if (c.upgrades.length === 1 && (!existing || c.staticScore > existing.staticScore)) {
        bestByClass.set(c.primaryShipType, c);
      }
      const existingPair = bestPairByClass.get(c.primaryShipType);
      if (c.upgrades.length === 2 && (!existingPair || c.staticScore > existingPair.staticScore)) {
        bestPairByClass.set(c.primaryShipType, c);
      }
    }
    const singleClasses = Array.from(bestByClass.values()).sort((a, b) => b.staticScore - a.staticScore);
    if (singleClasses.length >= 2) {
      const c1 = singleClasses[0]!;
      const c2 = singleClasses[1]!;
      rawCandidates.push({
        upgrades: [...c1.upgrades, ...c2.upgrades],
        primaryShipType: c1.primaryShipType,
        nextBlueprints: {
          ...player.blueprints,
          [c1.primaryShipType]: c1.nextBlueprints[c1.primaryShipType]!,
          [c2.primaryShipType]: c2.nextBlueprints[c2.primaryShipType]!,
        },
        staticScore: c1.staticScore + c2.staticScore * 0.75 + 4,
      });
    }
    if (maxUpgrades >= 3) {
      for (const pairCand of bestPairByClass.values()) {
        const extraSingle = singleClasses.find((sc) => sc.primaryShipType !== pairCand.primaryShipType);
        if (extraSingle) {
          rawCandidates.push({
            upgrades: [...pairCand.upgrades, ...extraSingle.upgrades],
            primaryShipType: pairCand.primaryShipType,
            nextBlueprints: {
              ...player.blueprints,
              [pairCand.primaryShipType]: pairCand.nextBlueprints[pairCand.primaryShipType]!,
              [extraSingle.primaryShipType]: extraSingle.nextBlueprints[extraSingle.primaryShipType]!,
            },
            staticScore: pairCand.staticScore + extraSingle.staticScore * 0.7 + 6,
          });
        }
      }
    }
  }

  if (rawCandidates.length === 0) return null;
  rawCandidates.sort((a, b) => b.staticScore - a.staticScore);

  // Deduplicate & take top 5 valid actions, evaluate with fast Monte Carlo Combat Sim
  const seenKeys = new Set<string>();
  const topCandidates: { cand: UpgradeCandidate; action: GameAction }[] = [];
  for (const cand of rawCandidates) {
    const key = cand.upgrades.map((u) => `${u.shipType}:${u.slotIndex}:${u.partId}`).join('|');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const act: GameAction = {
      type: 'UPGRADE',
      playerId: player.id,
      upgrades: cand.upgrades,
    };
    if (validateAction(state, act).valid) {
      topCandidates.push({ cand, action: act });
      if (topCandidates.length >= 4) break;
    }
  }

  if (topCandidates.length === 0) return null;

  // Baseline sim using current fleet (or sample 2 ships of primary class)
  const testCounts: Record<string, number> = {};
  for (const [st, cnt] of shipCounts.entries()) {
    if (st !== 'orbital' && cnt > 0) testCounts[st] = cnt;
  }
  if (Object.keys(testCounts).length === 0) {
    testCounts[topCandidates[0]!.cand.primaryShipType] = 2;
  }

  const baseSim = runCombatSimulation(
    {
      factionId: player.faction.id,
      name: player.name,
      isNpc: false,
      shipCounts: testCounts,
      blueprints: player.blueprints,
      hasAntimatterSplitter: hasResearch(player, 'antimatter_splitter'),
    },
    [threatSide],
    24,
    { allowIllegalBlueprints: false, activeExpansions: state.expansions }
  );

  // Count how many new non-basic combat parts we haven't mounted anywhere yet
  const mountedPartIds = new Set<string>();
  for (const bp of Object.values(player.blueprints)) {
    bp.slots.forEach((s) => s && mountedPartIds.add(s.id));
    bp.externalParts?.forEach((s) => mountedPartIds.add(s.id));
  }
  const unmountedCombatCount = nonBasicUnlocked.filter((id) => {
    if (mountedPartIds.has(id)) return false;
    const cat = SHIP_PARTS[id]?.category;
    return cat === 'cannon' || cat === 'missile' || cat === 'computer' || cat === 'shield' || cat === 'hull' || id === 'muon_source';
  }).length;

  let bestResult: ScoredAction | null = null;
  for (const { cand, action } of topCandidates) {
    const upSim = runCombatSimulation(
      {
        factionId: player.faction.id,
        name: player.name,
        isNpc: false,
        shipCounts: testCounts,
        blueprints: cand.nextBlueprints,
        hasAntimatterSplitter: hasResearch(player, 'antimatter_splitter'),
      },
      [threatSide],
      24,
      { allowIllegalBlueprints: false, activeExpansions: state.expansions }
    );

    const winRateGain = Math.max(-0.2, (upSim.attackerWinRate - baseSim.attackerWinRate) / 100);
    // Count how many previously-unmounted parts this upgrade installs
    const installsUnmounted = cand.upgrades.filter((u) => u.partId && !mountedPartIds.has(u.partId) && !(BASIC_PART_IDS as readonly string[]).includes(u.partId)).length;
    const isEndgamePenalty = state.round === state.maxRounds ? -16 : state.round === state.maxRounds - 1 ? -6 : 0;
    const factionReadyBoost =
      (player.faction.id === 'eridani_empire' || player.faction.id === 'mechanema') &&
      state.round <= 2 &&
      installsUnmounted >= 1
        ? 14
        : 0;
    const readinessBonus =
      (unmountedCombatCount >= 2 && installsUnmounted >= 1 ? 22 : installsUnmounted >= 1 ? 10 : 0) +
      (hasMuonAvailable && cand.upgrades.some((u) => u.partId === 'muon_source') ? 10 : 0) +
      factionReadyBoost;

    const score = 34 + cand.staticScore * 0.45 + winRateGain * 65 + readinessBonus + isEndgamePenalty;
    if (!bestResult || score > bestResult.score) {
      bestResult = { action, score };
    }
  }

  return bestResult;
}

function findNearestThreatDist(state: GameState, player: PlayerState, sec: SectorTile): number {
  let minDist = 99;
  for (const other of state.sectors) {
    const hasEnemy =
      other.hasGCDS ||
      (other.ancientsCount || 0) > 0 ||
      other.ships.some((sh) => sh.ownerId !== player.id && sh.ownerId !== 'ancient');
    if (hasEnemy) {
      const d = getHexDistance(sec.coord, other.coord);
      if (d < minDist) minDist = d;
    }
  }
  return minDist;
}

function findBestNormalBuildAction(state: GameState, player: PlayerState): ScoredAction | null {
  if (!canAffordExtraDisc(player, 1, 0, true, undefined, state)) return null;
  const maxBuilds = getMaxBuildActivations(player);
  const owned = getOwnedSectors(state, player.id);
  if (owned.length === 0) return null;

  const isEndgame = state.round >= state.maxRounds - 1;
  const isRoundFinal = state.round === state.maxRounds;
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const remainingSupply = getRemainingShipSupply(state.sectors, player.id, player.faction.id);
  const summary = calculatePlayerRoundSummary(player);
  const standing = assessStandingStance(state, player);

  // Score controlled sectors for frontline ship spawning vs safe rear Monolith placement
  const sectorsWithThreat = owned.map((sec) => {
    const dist = findNearestThreatDist(state, player, sec);
    const hasEnemyAdjacent = state.sectors.some(
      (o) =>
        o.id !== sec.id &&
        areSectorsConnected(sec, o, playerHasWormholeGenerator(player), state.warpedUniverse?.conduits) &&
        o.ships.some((sh) => sh.ownerId !== player.id && sh.ownerId !== 'ancient')
    );
    const ownShipsHere = sec.ships.filter((s) => s.ownerId === player.id).length;
    const isHome = sec.id === `home_sector_${player.id}`;
    const monoSafety = assessSectorMonolithSafety(state, player, sec);
    return { sec, dist, hasEnemyAdjacent, ownShipsHere, isHome, monoSafety };
  });

  const ownWarships = state.sectors.reduce(
    (sum, s) =>
      sum + s.ships.filter((sh) => sh.ownerId === player.id && sh.type !== 'starbase' && sh.type !== 'orbital').length,
    0
  );
  const exposedMonoSecs = sectorsWithThreat
    .filter(({ sec, monoSafety }) => (sec.structures?.monolith || sec.hasMonolith) && monoSafety.isExposed)
    .sort((a, b) => b.sec.victoryPoints - a.sec.victoryPoints);

  // Sort for ship placement (frontline connected sectors close to enemies/Ancients/GCDS first)
  const frontlineSectors = [...sectorsWithThreat]
    .filter(({ sec }) => !sec.ships.some((s) => s.ownerId !== player.id && (!peacefulAncients || s.ownerId !== 'ancient')) || true)
    .sort((a, b) => {
      // Slightly prefer defending threatened high-VP owned sectors, otherwise closest frontline to target
      const prioA = (a.hasEnemyAdjacent && a.ownShipsHere < 2 ? -2 : 0) + a.dist - a.sec.victoryPoints * 0.15;
      const prioB = (b.hasEnemyAdjacent && b.ownShipsHere < 2 ? -2 : 0) + b.dist - b.sec.victoryPoints * 0.15;
      return prioA - prioB;
    });

  // Evaluate ship efficiency per material
  const mobileClasses: ShipType[] = ['dreadnought', 'cruiser', 'interceptor'];
  const shipValues = mobileClasses
    .filter((st) => {
      if (!player.blueprints[st]) return false;
      if (st === 'cruiser' && player.faction.id === 'children_of_light') return false;
      if (st === 'dreadnought' && player.faction.id === 'rho_indi_syndicate') return false;
      return (remainingSupply[st] || 0) > 0;
    })
    .map((st) => {
      const bp = player.blueprints[st]!;
      const cost = getBaseBuildItemCost(player, st);
      const stats = calculateBlueprintStats(bp, state.expansions);
      const combatVal = evaluateBlueprintCombatHeuristic(bp, stats, st);
      return {
        st,
        cost,
        efficiency: combatVal / Math.max(1, cost),
        combatVal,
      };
    })
    .sort((a, b) => {
      // Mid/late prefer heavier ships (cruiser/dreadnought) when affordable to win tight fights within ship caps
      if (state.round >= 3 && Math.abs(b.combatVal - a.combatVal) > 6) {
        return b.combatVal - a.combatVal;
      }
      return b.efficiency - a.efficiency;
    });

  const items: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith' }[] = [];
  let remMat = player.resources.materials;
  const queuedCounts: Record<string, number> = { interceptor: 0, cruiser: 0, dreadnought: 0, starbase: 0 };
  const queuedMonoliths = new Set<string>();
  const queuedOrbitals = new Set<string>();
  let totalScore = 0;

  for (let slot = 0; slot < maxBuilds; slot++) {
    let bestPick: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith'; cost: number; val: number } | null = null;

    // 1. Monolith (+3 VP!) — only on defensible non-exposed sectors
    if (hasResearch(player, 'monolith') && player.faction.id !== 'mega_war_inc') {
      const mCost = getBaseBuildItemCost(player, 'monolith');
      if (remMat >= mCost) {
        const safeSec = [...sectorsWithThreat]
          .filter(
            ({ sec, monoSafety }) =>
              !sec.structures?.monolith &&
              !sec.hasMonolith &&
              !queuedMonoliths.has(sec.id) &&
              !sec.ships.some((s) => s.ownerId !== player.id) &&
              !monoSafety.isExposed &&
              (state.round > 5 || (monoSafety.isSafe && ownWarships >= 2))
          )
          .sort(
            (a, b) =>
              (a.monoSafety.directThreat === 0 && a.monoSafety.nearThreat === 0 ? 0 : 1) -
                (b.monoSafety.directThreat === 0 && b.monoSafety.nearThreat === 0 ? 0 : 1) ||
              b.monoSafety.localDefensePower - b.monoSafety.directThreat - (a.monoSafety.localDefensePower - a.monoSafety.directThreat) ||
              (a.isHome ? 0 : 1) - (b.isHome ? 0 : 1) ||
              b.monoSafety.nearestEnemyDist - a.monoSafety.nearestEnemyDist
          )[0];
        if (safeSec) {
          const val =
            (isRoundFinal ? 86 : isEndgame ? 74 : state.round >= 5 ? 56 : 36) +
            (standing.stance === 'ahead' ? 10 : 0);
          if (!bestPick || val > bestPick.val) {
            bestPick = { sectorId: safeSec.sec.id, itemType: 'monolith', cost: mCost, val };
          }
        }
      }
    }

    // 2. Orbital (economy boost Rounds 1-5)
    if (hasResearch(player, 'orbital') && state.round <= 5) {
      const oCost = getBaseBuildItemCost(player, 'orbital');
      if (remMat >= oCost && (player.population.money.cubesOnBoard > 2 || player.population.science.cubesOnBoard > 2)) {
        const orbSec = [...sectorsWithThreat].find(
          ({ sec }) =>
            !sec.structures?.orbital &&
            !sec.hasOrbital &&
            !queuedOrbitals.has(sec.id) &&
            !sec.ships.some((s) => s.ownerId !== player.id)
        );
        if (orbSec) {
          const val = summary.projectedMoney < 3 ? 44 : 32;
          if (!bestPick || val > bestPick.val) {
            bestPick = { sectorId: orbSec.sec.id, itemType: 'orbital', cost: oCost, val };
          }
        }
      }
    }

    // 3. Starbase on threatened Monolith or exposed frontline high-VP sector
    if (
      hasResearch(player, 'starbase') &&
      player.faction.id !== 'the_exiles' &&
      (remainingSupply.starbase || 0) - queuedCounts.starbase > 0
    ) {
      const sbCost = getBaseBuildItemCost(player, 'starbase');
      if (remMat >= sbCost) {
        const exposedMono = exposedMonoSecs[0];
        const exposed =
          exposedMono ||
          [...sectorsWithThreat]
            .filter(({ sec, hasEnemyAdjacent }) => (hasEnemyAdjacent || sec.sectorNumber === 1) && sec.victoryPoints >= 2)
            .sort((a, b) => b.sec.victoryPoints - a.sec.victoryPoints)[0];
        if (exposed) {
          const val =
            38 +
            exposed.sec.victoryPoints * 4 +
            (exposedMono ? 35 : 0) +
            (player.faction.id === 'planta' ? 8 : 0) +
            (standing.stance === 'ahead' ? 14 : 0) -
            (isRoundFinal && !exposedMono ? 4 : 0);
          if (!bestPick || val > bestPick.val) {
            bestPick = { sectorId: exposed.sec.id, itemType: 'starbase', cost: sbCost, val };
          }
        }
      }
    }

    // 4. Mobile Warships (Dreadnought > Cruiser > Interceptor)
    const defendMonoSec = exposedMonoSecs[0]?.sec;
    const shipTargetSec = defendMonoSec || frontlineSectors[0]?.sec;
    if (shipTargetSec) {
      for (const sv of shipValues) {
        if (remMat < sv.cost) continue;
        if ((remainingSupply[sv.st] || 0) - queuedCounts[sv.st] <= 0) continue;
        // Prefer heavy warships unless funds only buy interceptor or early rush
        const weightBonus = sv.st === 'dreadnought' ? 46 : sv.st === 'cruiser' ? 40 : state.round <= 2 ? 28 : 20;
        const behindOffensiveBonus =
          standing.stance === 'behind' && (sv.st === 'dreadnought' || sv.st === 'cruiser') ? 12 : 0;
        const val =
          weightBonus +
          Math.min(20, sv.combatVal * 0.25) +
          behindOffensiveBonus +
          (defendMonoSec ? 26 : 0) -
          (isRoundFinal && !defendMonoSec ? 12 : 0);
        if (!bestPick || val > bestPick.val) {
          bestPick = { sectorId: shipTargetSec.id, itemType: sv.st, cost: sv.cost, val };
        }
      }
    }

    if (!bestPick) break;
    items.push({ sectorId: bestPick.sectorId, itemType: bestPick.itemType });
    remMat -= bestPick.cost;
    if (bestPick.itemType === 'monolith') queuedMonoliths.add(bestPick.sectorId);
    else if (bestPick.itemType === 'orbital') queuedOrbitals.add(bestPick.sectorId);
    else queuedCounts[bestPick.itemType] = (queuedCounts[bestPick.itemType] || 0) + 1;
    totalScore += slot === 0 ? bestPick.val : bestPick.val * 0.55;
  }

  if (items.length === 0) return null;
  const totalMatSpent = player.resources.materials - remMat;
  if (!canAffordExtraDisc(player, 1, 0, true, { materials: totalMatSpent }, state)) return null;
  if (!validateBuildItems(state, player, items).valid) return null;

  const action: GameAction = {
    type: 'BUILD',
    playerId: player.id,
    items,
  };
  return validateAction(state, action).valid ? { action, score: totalScore } : null;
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
      if (opt.sectorId === toSectorId && !opt.subsector) {
        return [
          ...cur.path,
          {
            shipId,
            fromSectorId: cur.secId,
            toSectorId: opt.sectorId,
            activationIndex,
            targetSubsector: opt.subsector,
          },
        ];
      }
      if (!visited.has(opt.sectorId) && !opt.subsector && cur.path.length < 3) {
        visited.add(opt.sectorId);
        queue.push({
          secId: opt.sectorId,
          path: [
            ...cur.path,
            {
              shipId,
              fromSectorId: cur.secId,
              toSectorId: opt.sectorId,
              activationIndex,
              targetSubsector: opt.subsector,
            },
          ],
        });
      }
    }
  }

  return null;
}

function buildEnemySidesForSectorSim(
  state: GameState,
  sector: SectorTile,
  playerId: string,
  excludeAncients = false
): { defenders: SimulatorSideConfig[]; enemyValue: number; isNeutralOnly: boolean } {
  const defenders: SimulatorSideConfig[] = [];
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
    enemyValue += neutralAncients * 8;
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
    enemyValue += guardians * 14;
  }

  if (sector.hasGCDS || (sector.ships || []).some((s) => s.ownerId === 'gcds' || s.type === 'gcds')) {
    defenders.push(
      createDefaultSimulatorSide('gcds', {
        isNpc: true,
        npcVariant: state.neutralShipBlueprints?.gcds || 'default',
        shipCounts: { gcds: 1 },
      })
    );
    enemyValue += 28;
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

  return { defenders, enemyValue, isNeutralOnly: !hasPlayerEnemy };
}

function findBestNormalMoveAction(state: GameState, player: PlayerState): ScoredAction | null {
  const moveCap = getNormalTradeReserveCap(player, state, true);
  if (!canAffordExtraDisc(player, 1, 0, true, undefined, state, moveCap)) return null;
  const maxMoveActs = getEffectiveMoveActivationLimit(player);
  if (maxMoveActs <= 0) return null;

  const isEndgame = state.round >= state.maxRounds - 1;
  const isRoundFinal = state.round === state.maxRounds;
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const hasWormholeGen = playerHasWormholeGenerator(player);
  const standing = assessStandingStance(state, player);

  // Collect mobile candidate ships from safest / least-needed sectors first
  interface MobileUnit {
    shipId: string;
    shipType: ShipType;
    sector: SectorTile;
    power: number;
    leaveCost: number;
  }

  const mobileUnits: MobileUnit[] = [];
  for (const sec of state.sectors) {
    const myShipsHere = sec.ships.filter(
      (s) => s.ownerId === player.id && s.type !== 'starbase' && s.type !== 'orbital'
    );
    if (myShipsHere.length === 0) continue;

    // Leave at least 1 ship behind if an enemy player is adjacent to a high-VP owned sector
    const adjacentThreat = state.sectors.some(
      (o) =>
        o.id !== sec.id &&
        areSectorsConnected(sec, o, hasWormholeGen, state.warpedUniverse?.conduits) &&
        o.ships.some((sh) => sh.ownerId !== player.id && sh.ownerId !== 'ancient')
    );

    myShipsHere.forEach((s, idx) => {
      const st = s.type as ShipType;
      const bp = player.blueprints[st];
      const stats = bp ? calculateBlueprintStats(bp, state.expansions) : null;
      const power = bp && stats ? evaluateBlueprintCombatHeuristic(bp, stats, st) : 12;
      const baseGuard = 20 + sec.victoryPoints * 5 + (sec.structures?.monolith || sec.hasMonolith ? 35 : 0);
      const keepGuardPenalty =
        sec.discOwner === player.id && adjacentThreat && idx === 0
          ? baseGuard * (standing.stance === 'ahead' ? 1.35 : 1.0)
          : 0;
      mobileUnits.push({ shipId: s.id, shipType: st, sector: sec, power, leaveCost: keepGuardPenalty });
    });
  }

  if (mobileUnits.length === 0) return null;

  // Determine reachable non-nebula target sectors for each unit (capped fast check)
  const reachMap = new Map<string, Map<string, MoveStep[]>>();
  for (const unit of mobileUnits) {
    const quickReach = computeReachableMoveDestinations(state, player.id, unit.shipId, [], 0);
    if (quickReach.length === 0) continue;
    const shipTargets = new Map<string, MoveStep[]>();
    for (const opt of quickReach) {
      if (opt.subsector) continue;
      shipTargets.set(opt.sectorId, [
        { shipId: unit.shipId, fromSectorId: unit.sector.id, toSectorId: opt.sectorId, activationIndex: 0 },
      ]);
    }
    // Check 2-hop paths if driveSpeed >= 2
    const bp = player.blueprints[unit.shipType];
    const maxSpeed = bp ? calculateBlueprintStats(bp, state.expansions).totalDriveSpeed : 1;
    if (maxSpeed >= 2) {
      for (const sec of state.sectors) {
        if (sec.id === unit.sector.id || shipTargets.has(sec.id)) continue;
        if (getHexDistance(unit.sector.coord, sec.coord) > maxSpeed + (hasWormholeGen ? 1 : 0)) continue;
        const path = findShortestReachableMovePath(state, player.id, unit.shipId, unit.sector.id, sec.id, [], 0);
        if (path) shipTargets.set(sec.id, path);
      }
    }
    if (shipTargets.size > 0) {
      reachMap.set(unit.shipId, shipTargets);
    }
  }

  // Build candidate target sectors: assaults, free captures, defenses, staging
  const targetCandidates: { sector: SectorTile; preScore: number; kind: 'assault' | 'capture' | 'defend' | 'stage' }[] = [];

  for (const sec of state.sectors) {
    const attackers = mobileUnits.filter((u) => reachMap.get(u.shipId)?.has(sec.id));
    if (attackers.length === 0) continue;

    const { defenders, enemyValue, isNeutralOnly } = buildEnemySidesForSectorSim(state, sec, player.id, peacefulAncients);
    const hasEnemyPlayer =
      (sec.discOwner && sec.discOwner !== player.id && !(player.ambassadorTiles || []).includes(sec.discOwner)) ||
      sec.ships.some((s) => s.ownerId !== player.id && s.ownerId !== 'ancient');
    const isAlly = Boolean(sec.discOwner && (player.ambassadorTiles || []).includes(sec.discOwner));
    const hasUnclaimedBlackHoleDisc = Boolean(sec.isBlackHole && sec.discoveryTile && !sec.discoveryClaimed && defenders.length === 0);

    if (defenders.length > 0 && !(isNeutralOnly && peacefulAncients && !hasEnemyPlayer)) {
      const sectorReward = scoreNormalSectorValue(state, player, sec);
      const repBonus = hasEnemyPlayer ? 12 : sec.hasGCDS ? 16 : defenders.some((d) => d.factionId === 'guardian') ? 10 : 7;
      const gcdsBonus = sec.hasGCDS ? 24 : 0;
      const allyPenalty = isAlly && !isRoundFinal ? -40 : isAlly ? -10 : 0;
      const catchUpTargetBonus =
        standing.aggressionFactor > 0 && (sec.hasGCDS || (standing.leaderId && sec.discOwner === standing.leaderId))
          ? 18 * standing.aggressionFactor
          : 0;
      const preScore = sectorReward + repBonus + gcdsBonus + allyPenalty + catchUpTargetBonus - enemyValue * 0.25;
      targetCandidates.push({ sector: sec, preScore, kind: 'assault' });
    } else if ((sec.discOwner && sec.discOwner !== player.id && !isAlly) || hasUnclaimedBlackHoleDisc) {
      // Unopposed capture of enemy controlled sector or black hole discovery!
      const sectorReward = scoreNormalSectorValue(state, player, sec);
      const catchUpCaptureBonus =
        standing.aggressionFactor > 0 && standing.leaderId && sec.discOwner === standing.leaderId
          ? 18 * standing.aggressionFactor
          : 0;
      const preScore = sectorReward + (isEndgame ? 28 : 16) + (hasUnclaimedBlackHoleDisc ? 14 : 0) + catchUpCaptureBonus;
      targetCandidates.push({ sector: sec, preScore, kind: 'capture' });
    } else if (sec.discOwner === player.id) {
      // Check defense or 1-turn staging!
      const connectedNeighbors = state.sectors.filter(
        (o) => o.id !== sec.id && areSectorsConnected(sec, o, hasWormholeGen, state.warpedUniverse?.conduits)
      );
      const adjacentHostileFleet = connectedNeighbors.find((o) =>
        o.ships.some((sh) => sh.ownerId !== player.id && sh.ownerId !== 'ancient')
      );
      const adjacentWorthwhileAssault = connectedNeighbors.find(
        (o) =>
          o.hasGCDS ||
          (!peacefulAncients && getNetNeutralAncients(o) > 0 && o.victoryPoints >= 2) ||
          (o.discOwner && o.discOwner !== player.id && !(player.ambassadorTiles || []).includes(o.discOwner))
      );

      if (adjacentHostileFleet) {
        const myDefHere = sec.ships.filter((s) => s.ownerId === player.id).length;
        const hasMono = Boolean(sec.structures?.monolith || sec.hasMonolith);
        if ((myDefHere < 2 && sec.victoryPoints >= 2) || (hasMono && assessSectorMonolithSafety(state, player, sec).isExposed)) {
          targetCandidates.push({
            sector: sec,
            preScore:
              (hasMono ? 42 : 30) +
              sec.victoryPoints * 5 +
              (hasMono ? 35 : 0) +
              (standing.stance === 'ahead' ? 16 : 0),
            kind: 'defend',
          });
        }
      } else if (adjacentWorthwhileAssault && !isRoundFinal) {
        const adjReward = scoreNormalSectorValue(state, player, adjacentWorthwhileAssault);
        targetCandidates.push({ sector: sec, preScore: 18 + adjReward * 0.45, kind: 'stage' });
      }
    }
  }

  targetCandidates.sort((a, b) => b.preScore - a.preScore);

  let bestMoveResult: ScoredAction | null = null;
  let simCount = 0;

  for (const cand of targetCandidates.slice(0, 7)) {
    const eligibleShips = mobileUnits
      .filter((u) => reachMap.get(u.shipId)?.has(cand.sector.id))
      .sort((a, b) => (b.power - b.leaveCost * 1.2) - (a.power - a.leaveCost * 1.2));

    if (eligibleShips.length === 0) continue;

    // For capture / defend / stage, 1 or 2 ships is enough
    if (cand.kind === 'capture' || cand.kind === 'defend' || cand.kind === 'stage') {
      const unitsToMove = cand.kind === 'capture' ? eligibleShips.slice(0, 1) : eligibleShips.slice(0, Math.min(2, maxMoveActs));
      if (unitsToMove[0]!.leaveCost > 20 && cand.kind === 'stage') continue;

      const moves: MoveStep[] = [];
      for (let i = 0; i < unitsToMove.length; i++) {
        const u = unitsToMove[i]!;
        const path = findShortestReachableMovePath(state, player.id, u.shipId, u.sector.id, cand.sector.id, moves, i);
        if (path) moves.push(...path);
      }
      if (moves.length === 0) continue;

      const action: GameAction = { type: 'MOVE', playerId: player.id, moves };
      if (!validateAction(state, action).valid) continue;

      const leavePenalty = unitsToMove.reduce((s, u) => s + u.leaveCost * 0.6, 0);
      const score = cand.preScore - leavePenalty;
      if (!bestMoveResult || score > bestMoveResult.score) {
        bestMoveResult = { action, score };
      }
      continue;
    }

    // Assault target: pack up to maxMoveActs strongest eligible ships & verify with Combat Simulator
    if (simCount >= 6) continue;
    const chosenUnits = eligibleShips.slice(0, maxMoveActs);
    const { defenders, isNeutralOnly } = buildEnemySidesForSectorSim(state, cand.sector, player.id, peacefulAncients);
    if (defenders.length === 0) continue;

    const moves: MoveStep[] = [];
    const movedUnits: MobileUnit[] = [];
    for (let i = 0; i < chosenUnits.length; i++) {
      const u = chosenUnits[i]!;
      const path = findShortestReachableMovePath(state, player.id, u.shipId, u.sector.id, cand.sector.id, moves, i);
      if (path) {
        moves.push(...path);
        movedUnits.push(u);
      }
    }
    if (moves.length === 0) continue;

    const action: GameAction = { type: 'MOVE', playerId: player.id, moves };
    if (!validateAction(state, action).valid) continue;

    const shipCounts: Record<string, number> = {};
    for (const u of movedUnits) shipCounts[u.shipType] = (shipCounts[u.shipType] || 0) + 1;
    // Also count any own ships already stationed in target sector
    for (const s of cand.sector.ships) {
      if (s.ownerId === player.id) shipCounts[s.type] = (shipCounts[s.type] || 0) + 1;
    }

    simCount += 1;
    const sim = runCombatSimulation(
      {
        factionId: player.faction.id,
        name: player.name,
        isNpc: false,
        shipCounts,
        blueprints: player.blueprints,
        hasAntimatterSplitter: hasResearch(player, 'antimatter_splitter'),
      },
      defenders,
      36,
      { allowIllegalBlueprints: false, activeExpansions: state.expansions }
    );

    const winProb = sim.attackerWinRate / 100;
    const rawMinWin = isNeutralOnly
      ? isEndgame || cand.sector.hasGCDS
        ? 0.58
        : 0.68
      : isEndgame
      ? 0.55
      : 0.65;
    const stanceDelta = -standing.aggressionFactor * 0.09;
    const minWinRate = Math.max(0.48, Math.min(0.82, rawMinWin + stanceDelta));

    if (winProb < minWinRate) {
      // Wait for staging instead of throwing fleet away!
      continue;
    }

    const leavePenalty = movedUnits.reduce((s, u) => s + u.leaveCost * (standing.stance === 'ahead' ? 0.85 : 0.5), 0);
    const score = (cand.preScore + 34) * winProb + (isEndgame ? 20 : 10) + standing.aggressionFactor * 14 - leavePenalty;

    if (!bestMoveResult || score > bestMoveResult.score) {
      bestMoveResult = { action, score };
    }
  }

  return bestMoveResult;
}

function findBestNormalInfluenceAction(state: GameState, player: PlayerState): ScoredAction | null {
  const maxInf = getMaxInfluenceActivations(player);
  if (maxInf <= 0) return null;

  const summary = calculatePlayerRoundSummary(player);
  const owned = getOwnedSectors(state, player.id);
  const hasWormholeGen = playerHasWormholeGenerator(player);
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const isEndgame = state.round >= state.maxRounds - 1;

  // 1. Identify reclaimable low-value owned sectors (to recycle discs or prevent negative upkeep!)
  const discardCandidates = owned
    .filter((sec) => {
      if (sec.structures?.monolith || sec.hasMonolith) return false;
      if (sec.sectorNumber === 1 || sec.victoryPoints >= 2 || sec.isPulsar) return false;
      if (sec.ships.some((s) => s.ownerId === player.id)) return false;
      // Don't abandon homeworld unless literally nothing else exists and upkeep is critically negative
      if (sec.id === `home_sector_${player.id}`) return false;
      return true;
    })
    .map((sec) => {
      let moneyCubes = 0;
      let otherCubes = 0;
      const retTrack: 'money' | 'science' | 'material' = 'money';
      let chosenTrack: 'money' | 'science' | 'material' = 'money';
      for (const p of sec.planets) {
        if (p.colonizedBy === player.id && p.colonizedResource) {
          if (p.colonizedResource === 'money') moneyCubes += 1;
          else otherCubes += 1;
          chosenTrack = p.colonizedResource;
        }
      }
      const value = sec.victoryPoints * 11 + moneyCubes * 12 + otherCubes * 5 + (sec.hasArtifact && player.hasArtifactCodex ? 10 : 0);
      return { sec, value, returnTrack: chosenTrack || retTrack };
    })
    .sort((a, b) => a.value - b.value);

  // 2. Identify uncontested claimable targets
  const claimableTargets = state.sectors
    .filter((sec) => {
      if (sec.discOwner) return false;
      if (sec.isNebula || sec.isBlackHole || sec.isSupernovaExploded) return false;
      if (sec.hasGCDS) return false;
      const neutralAncients = getNetNeutralAncients(sec);
      if (neutralAncients > 0 && !peacefulAncients) return false;
      if (sec.ships.some((s) => s.ownerId !== player.id && (!peacefulAncients || s.ownerId !== 'ancient'))) return false;
      return true;
    })
    .map((sec) => ({ sec, val: scoreNormalSectorValue(state, player, sec) }))
    .sort((a, b) => b.val - a.val);

  let bestResult: ScoredAction | null = null;

  // Strategy A: Pure claim up to maxInf rich targets (if discs & money permit: 1 action disc + 1 disc per claim)
  if (player.influenceTrack.discsOnTrack >= 2 || (isEndgame && player.influenceTrack.discsOnTrack >= 1)) {
    const chosenClaimIds: string[] = [];
    for (const c of claimableTargets) {
      if (chosenClaimIds.length >= maxInf) break;
      if (c.val < (isEndgame ? 10 : 12)) continue;
      if (!canAffordExtraDisc(player, 2 + chosenClaimIds.length, isEndgame ? -1 : 0, true, undefined, state)) break;

      const testSeq = findValidClaimSequence(
        [...chosenClaimIds, c.sec.id],
        state.sectors,
        player.id,
        [],
        hasWormholeGen,
        state.warpedUniverse?.conduits,
        player.faction.id === 'descendants_of_draco',
        player
      );
      if (testSeq) chosenClaimIds.push(c.sec.id);
    }

    if (chosenClaimIds.length > 0) {
      const canUseRefresh =
        getInfluenceColonyShipRefreshes(player) > 0 &&
        player.colonyShips.ready < player.colonyShips.total;
      const claimAct: GameAction = {
        type: 'INFLUENCE',
        playerId: player.id,
        claimSectors: chosenClaimIds,
        refreshColonyShips: canUseRefresh ? true : undefined,
      };
      if (validateAction(state, claimAct).valid) {
        const sumVal = chosenClaimIds.reduce(
          (acc, id) => acc + (claimableTargets.find((t) => t.sec.id === id)?.val || 10),
          0
        );
        const score = 20 + sumVal * 1.15 + (canUseRefresh ? 10 : 0);
        bestResult = { action: claimAct, score };
      }
    }
  }

  // Strategy B: Abandon weak empty sectors to fix negative upkeep OR recycle into a much richer claim!
  if (discardCandidates.length > 0) {
    const topAbandon = discardCandidates[0]!;
    const abandonReturnTracks: Record<string, 'money' | 'science' | 'material'> = {
      [topAbandon.sec.id]: topAbandon.returnTrack,
    };

    // Case B1: Swap weak empty hex -> strong empty hex (1 abandon + 1 claim if maxInf >= 2)
    if (maxInf >= 2 && claimableTargets.length > 0 && claimableTargets[0]!.val >= topAbandon.value + 12) {
      const topClaim = claimableTargets[0]!;
      const swapSeq = findValidClaimSequence(
        [topClaim.sec.id],
        state.sectors,
        player.id,
        [topAbandon.sec.id],
        hasWormholeGen,
        state.warpedUniverse?.conduits,
        player.faction.id === 'descendants_of_draco',
        player
      );
      if (swapSeq) {
        const swapAct: GameAction = {
          type: 'INFLUENCE',
          playerId: player.id,
          abandonSectors: [topAbandon.sec.id],
          abandonReturnTrack: abandonReturnTracks,
          claimSectors: swapSeq,
          refreshColonyShips: player.colonyShips.ready < player.colonyShips.total ? true : undefined,
        };
        if (validateAction(state, swapAct).valid) {
          const swapScore = 24 + (topClaim.val - topAbandon.value) * 1.4;
          if (!bestResult || swapScore > bestResult.score) {
            bestResult = { action: swapAct, score: swapScore };
          }
        }
      }
    }

    // Case B2: Relief from severe negative upkeep / bankruptcy
    if (summary.projectedMoney < -2 && state.round < state.maxRounds) {
      const reliefIds = discardCandidates.slice(0, Math.min(2, maxInf)).map((d) => d.sec.id);
      const reliefTracks: Record<string, 'money' | 'science' | 'material'> = {};
      discardCandidates.slice(0, Math.min(2, maxInf)).forEach((d) => {
        reliefTracks[d.sec.id] = d.returnTrack;
      });
      const reliefAct: GameAction = {
        type: 'INFLUENCE',
        playerId: player.id,
        abandonSectors: reliefIds,
        abandonReturnTrack: reliefTracks,
      };
      if (validateAction(state, reliefAct).valid) {
        const reliefScore = 54 + Math.abs(summary.projectedMoney) * 3;
        if (!bestResult || reliefScore > bestResult.score) {
          bestResult = { action: reliefAct, score: reliefScore };
        }
      }
    }
  }

  return bestResult;
}

// ---------------------------------------------------------------------------
// Proactive Anti-Loop Trade
// ---------------------------------------------------------------------------

function findProactiveTradeAction(
  state: GameState,
  player: PlayerState,
  bestDirectScore: number
): GameAction | null {
  const isEndgame = state.round >= state.maxRounds - 1;
  const minAbsoluteTarget = isEndgame ? 62 : 68;
  const requiredMinScore = Math.max(bestDirectScore + 10, minAbsoluteTarget);
  const summary = calculatePlayerRoundSummary(player);
  const upkeepAfter1Disc = getUpkeepForDiscs(Math.max(0, player.influenceTrack.discsOnTrack - 1));
  const minMoneyAfterTrade = Math.max(0, upkeepAfter1Disc - summary.income.money);

  type ResourceKey = 'money' | 'science' | 'materials';
  const sources: ResourceKey[] = ['money', 'science', 'materials'];
  const toTradeKey = (r: ResourceKey): 'money' | 'science' | 'material' => (r === 'materials' ? 'material' : r);

  // Check if trading unlocks a high-EV RESEARCH or BUILD action
  const targetGoals: ('science' | 'materials' | 'money')[] = ['science', 'materials'];
  if (summary.projectedMoney < 0) targetGoals.unshift('money');

  let bestTrade: { action: GameAction; targetScore: number } | null = null;

  for (const toRes of targetGoals) {
    // 1. Emergency money solvency trade (when projected money < 0)
    if (toRes === 'money') {
      const deficit = -summary.projectedMoney;
      for (const fromRes of ['materials', 'science'] as ResourceKey[]) {
        const rate = getTradeRateForResource(player, toTradeKey(fromRes));
        const batches = Math.ceil(deficit / rate.receive);
        const spendAmt = batches * rate.spend;
        if (spendAmt <= 0 || player.resources[fromRes] < spendAmt) continue;
        // Don't strip essential science if research is imminent unless bankrupt otherwise
        if (player.resources[fromRes] - spendAmt < 0) continue;

        const tradeAct: GameAction = {
          type: 'TRADE',
          playerId: player.id,
          fromResource: fromRes,
          toResource: 'money',
          amount: spendAmt,
        };
        if (validateAction(state, tradeAct).valid) {
          return tradeAct;
        }
      }
      continue;
    }

    // Determine exact max affordable amount of `toRes` from excess reserves
    let maxPossibleGain = 0;
    const viableSources: { fromRes: ResourceKey; spend: number; receive: number; maxBatches: number }[] = [];
    for (const fromRes of sources) {
      if (fromRes === toRes) continue;
      const rate = getTradeRateForResource(player, toTradeKey(fromRes));
      const reserveKeep = fromRes === 'money' ? minMoneyAfterTrade : fromRes === 'science' ? 2 : 2;
      const surplus = Math.max(0, player.resources[fromRes] - reserveKeep);
      const maxBatches = Math.floor(surplus / rate.spend);
      if (maxBatches > 0) {
        maxPossibleGain += maxBatches * rate.receive;
        viableSources.push({ fromRes, spend: rate.spend, receive: rate.receive, maxBatches });
      }
    }
    if (maxPossibleGain <= 0) continue;

    // Evaluate what the best target action with boosted `toRes` is
    const boostedPlayer = clonePlayer(player);
    boostedPlayer.resources[toRes] += maxPossibleGain;

    let candidateTarget: ScoredAction | null = null;
    if (toRes === 'science') {
      const boostedState = {
        ...state,
        players: state.players.map((p) => (p.id === player.id ? boostedPlayer : p)),
      };
      candidateTarget = findBestNormalResearchAction(boostedState, boostedPlayer);
    } else if (toRes === 'materials') {
      const boostedState = {
        ...state,
        players: state.players.map((p) => (p.id === player.id ? boostedPlayer : p)),
      };
      candidateTarget = findBestNormalBuildAction(boostedState, boostedPlayer);
    }

    if (!candidateTarget || candidateTarget.score < requiredMinScore) continue;

    // Compute exact minimum deficit needed by that specific target action
    let exactCost = 0;
    if (candidateTarget.action.type === 'RESEARCH') {
      const techId = candidateTarget.action.researches?.[0]?.techId || candidateTarget.action.techId;
      const tech = state.techSupply.find((t) => t.id === techId);
      if (!tech) continue;
      const track = (candidateTarget.action.researches?.[0]?.targetTrack ||
        candidateTarget.action.targetTrack ||
        (tech.category === 'military' || tech.category === 'grid' || tech.category === 'nano' ? tech.category : 'nano')) as
        | 'military'
        | 'grid'
        | 'nano';
      const trackCount = isSingleTechLineFaction(player.faction.id)
        ? player.techTrack.researched.length
        : player.techTrack[`${track}Count`];
      exactCost = calculateTechCost(tech, trackCount, track, player.faction.id);
    } else if (candidateTarget.action.type === 'BUILD') {
      for (const it of candidateTarget.action.items) {
        exactCost += getBaseBuildItemCost(player, it.itemType, Boolean(it.upgradeFromShipId));
      }
    }

    const deficit = exactCost - player.resources[toRes];
    if (deficit <= 0) {
      // Already directly affordable without trading -> never trade!
      continue;
    }

    // Pick single source that can satisfy the exact deficit cleanly with best rate
    viableSources.sort((a, b) => a.spend / a.receive - b.spend / b.receive);
    for (const src of viableSources) {
      const batchesNeeded = Math.ceil(deficit / src.receive);
      if (batchesNeeded > src.maxBatches) continue;
      if (src.spend >= 4 && !isEndgame && candidateTarget.score < Math.max(bestDirectScore + 14, 78)) {
        continue;
      }
      const spendAmt = batchesNeeded * src.spend;
      const gained = batchesNeeded * src.receive;

      const simPostPlayer = clonePlayer(player);
      simPostPlayer.resources[src.fromRes] -= spendAmt;
      simPostPlayer.resources[toRes] += gained;

      const simPostState: GameState = {
        ...state,
        players: state.players.map((p) => (p.id === player.id ? simPostPlayer : p)),
      };

      // Verify post-trade money solvency after 1 action disc AND verify targetAction validates!
      const postMoney = getProjectedMoneyAfterDiscs(simPostPlayer, 1).projectedMoney;
      if (postMoney < 0) continue;
      if (!validateAction(simPostState, candidateTarget.action).valid) continue;

      const tradeAction: GameAction = {
        type: 'TRADE',
        playerId: player.id,
        fromResource: src.fromRes,
        toResource: toRes,
        amount: spendAmt,
      };
      if (validateAction(state, tradeAction).valid) {
        if (!bestTrade || candidateTarget.score > bestTrade.targetScore) {
          bestTrade = { action: tradeAction, targetScore: candidateTarget.score };
        }
      }
    }
  }

  return bestTrade ? bestTrade.action : null;
}

// ---------------------------------------------------------------------------
// Main Upkeep & Action Phase Dispatchers
// ---------------------------------------------------------------------------

function handleNormalUpkeepPhase(state: GameState, player: PlayerState): GameAction {
  const summary = calculatePlayerRoundSummary(player);
  const col = findBestNormalColonizeAction(state, player);
  if (col) {
    // Always prioritize money planets during upkeep if negative or midgame; still safe if solvent
    if (summary.projectedMoney < 0 || col.type === 'COLONIZE') {
      return col;
    }
  }
  return { type: 'READY_FOR_UPKEEP', playerId: player.id };
}

function handleNormalActionPhase(state: GameState, player: PlayerState): GameAction {
  const isPassed = player.hasPassed || state.passedPlayerIds.includes(player.id);

  if (state.pendingExploreActivations && state.pendingExploreActivations > 0) {
    const nextExplore = findBestNormalExploreAction(state, player, true);
    if (nextExplore && nextExplore.score > 20) return nextExplore.action;
    const finishAct: GameAction = { type: 'FINISH_EXPLORE', playerId: player.id };
    if (validateAction(state, finishAct).valid) return finishAct;
  }

  // Passed player reactions (Move / Build / Upgrade or Pass)
  if (isPassed) {
    if (player.influenceTrack.discsOnTrack <= 1 || !canAffordExtraDisc(player, 1, 2, false, undefined, state)) {
      return { type: 'PASS', playerId: player.id };
    }
    const reactMove = findBestNormalMoveAction(state, player);
    if (reactMove && reactMove.score >= 76) return reactMove.action;
    const reactBuild = findBestNormalBuildAction(state, player);
    if (reactBuild && reactBuild.score >= 74) return reactBuild.action;
    return { type: 'PASS', playerId: player.id };
  }

  // 1. Free colonization moves never spend discs -> always check first
  const colonize = findBestNormalColonizeAction(state, player);
  if (colonize) return colonize;

  // Must save enough upkeep or pass
  if (player.influenceTrack.discsOnTrack <= 0) {
    return { type: 'PASS', playerId: player.id };
  }

  const candidates: ScoredAction[] = [];
  const explore = findBestNormalExploreAction(state, player);
  if (explore) candidates.push(explore);

  const research = findBestNormalResearchAction(state, player);
  if (research) candidates.push(research);

  const upgrade = findBestNormalUpgradeAction(state, player);
  if (upgrade) candidates.push(upgrade);

  const build = findBestNormalBuildAction(state, player);
  if (build) candidates.push(build);

  const move = findBestNormalMoveAction(state, player);
  if (move) candidates.push(move);

  const influence = findBestNormalInfluenceAction(state, player);
  if (influence) candidates.push(influence);

  candidates.sort((a, b) => b.score - a.score);
  const bestDirect = candidates[0] || null;
  const bestDirectScore = bestDirect ? bestDirect.score : -Infinity;

  // Dynamic Pass threshold
  const summary = calculatePlayerRoundSummary(player);
  const firstPasserBonus = state.passedPlayerIds.length === 0 ? 5 : 0;
  const lowDiscPenalty = player.influenceTrack.discsOnTrack <= 1 ? 18 : player.influenceTrack.discsOnTrack === 2 ? 6 : 0;
  const deficitPenalty = summary.projectedMoney < -2 ? 12 : 0;
  const roundAdjust = state.round === state.maxRounds ? -10 : state.round === 1 ? -4 : 0;
  const passThreshold = 34 + firstPasserBonus + lowDiscPenalty + deficitPenalty + roundAdjust;

  // Proactive Trade to unlock transformative Research / Build / Upkeep save
  const trade = findProactiveTradeAction(state, player, Math.max(0, bestDirectScore));
  if (trade) {
    return trade;
  }

  if (bestDirect && bestDirect.score >= passThreshold) {
    return bestDirect.action;
  }

  return { type: 'PASS', playerId: player.id };
}

function pickNormalCandidateAction(state: GameState, player: PlayerState): GameAction | null {
  const shared = pickSharedBlockingAction(state, player);
  if (shared) return shared;

  if (state.pendingExplore?.playerId === player.id) {
    return handleNormalPendingExplore(state, player);
  }
  if (state.pendingCombatConquest?.winnerPlayerId === player.id) {
    return handleNormalPendingCombatConquest(state, player);
  }
  if (state.pendingDiscovery?.playerId === player.id) {
    return handleNormalPendingDiscovery(state, player);
  }
  if (state.pendingExploreControl?.playerId === player.id) {
    return handleNormalPendingExploreControl(state, player);
  }
  if (state.pendingArtifactReward?.playerId === player.id) {
    return handleNormalPendingArtifactReward(state, player, state.pendingArtifactReward.totalResources);
  }
  if (state.pendingBankruptcy?.playerId === player.id) {
    return handleNormalPendingBankruptcy(state, player);
  }
  if (state.phase === 'COMBAT_PHASE' && state.activeCombat) {
    return handleNormalActiveCombat(state, player);
  }
  if (state.phase === 'UPKEEP_PHASE') {
    return handleNormalUpkeepPhase(state, player);
  }
  if (state.phase === 'ACTION_PHASE' && state.players[state.activePlayerIndex]?.id === player.id) {
    return handleNormalActionPhase(state, player);
  }

  return null;
}

/**
 * Computes the next legal `GameAction` for a Normal-level bot.
 */
export function computeNormalBotAction(state: GameState, targetPlayerId?: string): GameAction | null {
  const actorId = targetPlayerId || getPriorityActorId(state);
  if (!actorId) return null;

  const player = state.players.find((p) => p.id === actorId);
  if (!player || !player.isBot || player.isEliminated) return null;

  const candidate = pickNormalCandidateAction(state, player);
  if (candidate && validateAction(state, candidate).valid) {
    return candidate;
  }

  return buildSafeFallbackAction(state, player);
}
