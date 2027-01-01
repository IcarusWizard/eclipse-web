/**
 * Game State Reducer and Action Validation Engine for Eclipse: Second Dawn
 */

import { GameState, GamePhase, GameLogEntry, CombatState, ChatMessage, PendingDiscovery } from '../types/state';
import {
  GameAction,
  BuildAction,
  UpgradeAction,
  MoveAction,
  ResearchAction,
  ExploreAction,
  ConvertColonyShipAction,
  PlaceShrineAction,
  RerollCombatDieAction,
  ActivatePulsarAction,
  ReturnBlackHoleShipAction,
  DraftFactionAction,
  PassAction,
  ResignAction,
  SetAutoPassAction,
  SetPassInAdvanceAction,
  SetCombatAutoResolveAction,
  SetCombatAutoAssignAction,
  SetCombatPlanAction,
  SendChatAction,
} from '../types/actions';
import {
  rollYellowDie,
  evaluateSupernovaStability,
  evaluateBlackHoleEntry,
  getLegalBlackHoleReturnSectors,
  getNebulaSubsectorForOuterEdge,
  createGalacticEventsState,
  BlackHoleDelayedShip,
} from './galacticEvents';
import { areCoordsEqual, areCoordsAdjacent, areSectorsConnected, getEdgeBetween, getRingFromCoord, hasWormholeOnEdge, isLegallyConnectedToPlayerSectors, getExplorableHexes } from './hexMath';
import { mergeChatMessages } from './persistence';
import {
  calculateTechCost,
  drawTechTilesForRound,
  getTechTrackMaxSlots,
  getTechTrackVPForPlayer,
  getEligibleSpiralStartingTechs,
  getTotalTechSlotsMax,
  isSingleTechLineFaction,
} from './techData';
import {
  calculateBlueprintStats,
  SHIP_LIMITS,
  countPlayerShips,
  getBaseBuildItemCost,
  getPlayerDiscoveryShipPartsCount,
  applyModularSlotChange,
  applyModularExternalChange,
  getDefaultModularGroupForShip,
  inferModularExternalGroup,
  MEGA_WAR_EXTERNAL_GROUPS,
  canBlueprintPowerShiftMode,
  getShiftPortSlotIndex,
  STANDARD_SHIP_PART_IDS,
  getEligibleTechnoMagicParts,
  resolveUpgradeSlotChange,
} from './shipValidation';
import { SHIP_PARTS, ANCIENT_PART_IDS, ALL_ANCIENT_PART_IDS, isSpiralPhase2, getShiftPortResolvedPart } from './partData';
import { applyUpkeepPhase, abandonSectorForUpkeep, getIncomeForTrack, getUpkeepForDiscs, UPKEEP_TABLE, resolveCubeReturnTrack, getAllowedReturnTracksForPlanet, syncRemnantsOfRaArtifactWildSlots, getTradeRateForResource } from './economyEngine';
import { buildCombatUnitsForSector, executeCombatStep, getSectorDefenderOwnerId, rollD6, rollPurpleDie, applyRiftSelfDamage, sortUnitsByInitiative, getCombatShipTypeGroups, getActiveCombatGroup, getPendingSpiralShiftPlayerId, getPendingTechnoMagicPlayerId, getPendingDivineInspirationPlayerId, resolveBlueprintWithShiftPort, getDefaultShiftPortMode } from './combatEngine';
import { SectorTile, ShipType, PlanetSlot, SectorShip, DiscoveryTile, HexEdge } from '../types/galaxy';
import { PlayerState, PlayerScoreBreakdown } from '../types/player';
import {
  getMaxReputationTilesForPlayer,
  getPlayerReputationVP,
  getReputationTileEffectiveVP,
  buildPlayerAndHomeSector,
  getWarpedUniverseStartingCoords,
  STARTING_COORDS_BY_COUNT,
  ALL_FACTIONS,
  areFactionsConflictingColor,
  drawDiscoveryTileForPlayer,
  buildPendingDiscoveryForPlayer,
  triggerPendingAtlantiansStartingLabsDiscovery,
  assignUnusedTerranHomeworldForMegaWar,
  formatReputationDrawLog,
} from './setup';
import { DISCOVERY_TILES } from './sectorData';
import {
  ALL_MINOR_SPECIES_TILES,
  getAvailableAmbassadorSlotsCount,
  getMinorSpeciesBuildDiscount,
  getMinorSpeciesTechDiscount,
  calculateMinorSpeciesScores,
  MinorSpeciesId,
} from './minorSpecies';
import type { WarpConduit } from './warpedUniverse';
import { commitReplayStep, createCleanSnapshot, isReplayAvailable, resolveStepState } from './replay';
export { commitReplayStep, createCleanSnapshot, isReplayAvailable };

export function getFactionShortName(factionOrName?: { name: string } | string | null): string {
  if (!factionOrName) return '';
  const name = typeof factionOrName === 'string' ? factionOrName : factionOrName.name;
  if (!name) return '';
  if (name === 'Children of Light') return 'Children';
  if (name.includes(' of ')) {
    return name.split(' of ').pop() || name;
  }
  if (name.startsWith('The ')) {
    return name.replace(/^The\s+/, '');
  }
  if (name === 'Rho Indi Syndicate') {
    return 'Rho Indi';
  }
  if (name === 'Terran Federation' || name.startsWith('Terran ')) {
    return name.split(' ')[0] || name;
  }
  if (name === 'Eridani Empire') return 'Eridani';
  if (name === 'Hydran Progress') return 'Hydran';
  if (name === 'Orion Hegemony') return 'Orion';
  return name.split(' ')[0] || name;
}

/**
 * Vorlons (Tech Masters): Returns the unreducible extra Science surcharge when placing a
 * non-Rare technology onto a non-matching Tech Track (2 first time, +1 each subsequent time).
 */
export function getVorlonTechTrackSwitchCost(
  player: Pick<PlayerState, 'faction' | 'vorlonTechTrackSwitchCount'>,
  tech: { category: string },
  targetTrack: 'military' | 'grid' | 'nano',
  switchOffset: number = 0
): number {
  if (player.faction.id !== 'vorlons') return 0;
  if (tech.category !== 'military' && tech.category !== 'grid' && tech.category !== 'nano') {
    return 0;
  }
  if (targetTrack === tech.category) return 0;
  return 2 + (player.vorlonTechTrackSwitchCount || 0) + switchOffset;
}

function validateResearchBonusUpgrade(
  player: PlayerState,
  expansions: string[] | undefined,
  researches: { techId: string; targetTrack?: 'military' | 'grid' | 'nano' }[],
  techSupply: import('../types/tech').Technology[],
  up: { shipType: string; slotIndex: number; partId: string },
  featureName: string
): { valid: boolean; error?: string } {
  const researchedTechObjs = researches
    .map((item) => techSupply.find((t) => t.id === item.techId))
    .filter((t): t is NonNullable<typeof t> => Boolean(t));
  const unlocksPart = researchedTechObjs.some(
    (t) => t.unlocksPartId === up.partId || t.id === up.partId
  );
  if (!unlocksPart || !SHIP_PARTS[up.partId]) {
    return {
      valid: false,
      error: `${featureName} upgrade must install a ship part unlocked by a technology researched in this action.`,
    };
  }
  const bp = player.blueprints[up.shipType];
  if (!bp) {
    return { valid: false, error: `Unknown ship type ${up.shipType}.` };
  }
  if (up.slotIndex < 0 || up.slotIndex >= bp.maxSlots) {
    return { valid: false, error: `Invalid slot index ${up.slotIndex} for ${up.shipType}.` };
  }
  const simBp: ShipBlueprint = {
    ...bp,
    slots: [...bp.slots],
    externalParts: bp.externalParts ? [...bp.externalParts] : undefined,
  };
  simBp.slots[up.slotIndex] = SHIP_PARTS[up.partId]!;
  const stats = calculateBlueprintStats(simBp, expansions);
  if (!stats.isValid) {
    return {
      valid: false,
      error: `Invalid ${featureName} upgrade for ${up.shipType.toUpperCase()}: ${stats.errors.join(' ')}`,
    };
  }
  return { valid: true };
}

function applyResearchBonusUpgrade(
  player: PlayerState,
  up: { shipType: string; slotIndex: number; partId: string },
  featureLabel: string,
  addLog: (msg: string, type?: GameLogEntry['type']) => void
): void {
  const bp = player.blueprints[up.shipType];
  const part = SHIP_PARTS[up.partId];
  if (bp && part && up.slotIndex >= 0 && up.slotIndex < bp.maxSlots) {
    const oldPart = bp.slots[up.slotIndex];
    bp.slots[up.slotIndex] = part;
    addLog(
      `🛠️ ${featureLabel}: ${player.name} performed a free Upgrade 1 on ${up.shipType.toUpperCase()} (Slot ${up.slotIndex + 1}: installed ${part.name}${oldPart ? `, replacing ${oldPart.name}` : ''}).`,
      'action'
    );
  }
}

/**
 * Formats a player's display identity as either "Faction Name" or "Faction Name (Player Name)"
 * (or short version like "Faction (Player Name)") so players can clearly identify opposing factions.
 */
export function getPlayerDisplayName(
  playerOrName?: { name: string; faction?: { id: string; name: string } } | string | null,
  options?: { short?: boolean }
): string {
  if (!playerOrName) return '';
  if (typeof playerOrName === 'string') {
    return options?.short ? getFactionShortName(playerOrName) : playerOrName;
  }
  const factionName = playerOrName.faction?.name?.trim();
  const playerName = playerOrName.name?.trim();

  if (!factionName) {
    return playerName || '';
  }

  const shortFaction = getFactionShortName(factionName);
  const factionToUse = options?.short ? shortFaction : factionName;

  if (
    !playerName ||
    playerName.toLowerCase() === factionName.toLowerCase() ||
    playerName.toLowerCase() === shortFaction.toLowerCase()
  ) {
    return factionToUse;
  }

  return `${factionToUse} (${playerName})`;
}

export function getPlayerShortName(playerOrName?: { name: string; faction?: { id: string; name: string } } | string | null): string {
  if (!playerOrName) return '';
  const name = typeof playerOrName === 'string' ? playerOrName : playerOrName.name;
  if (!name) return '';
  if (/^Player \d+$/i.test(name)) return name;
  if (name.includes(' of ')) {
    return name.split(' of ').pop() || name;
  }
  if (name.startsWith('The ')) {
    return name.replace(/^The\s+/, '');
  }
  if (name === 'Rho Indi Syndicate') {
    return 'Rho Indi';
  }
  if (name === 'Terran Federation' || name.startsWith('Terran ')) {
    return name.split(' ')[0] || name;
  }
  if (name === 'Eridani Empire') return 'Eridani';
  if (name === 'Hydran Progress') return 'Hydran';
  if (name === 'Orion Hegemony') return 'Orion';
  return name.split(' ')[0] || name;
}

/**
 * Detects whether a faction or color corresponds to the black color group
 * (such as Orion Hegemony or Terran Alliance, or raw hex #18181b / #000000).
 */
export function isBlackFaction(factionName?: string | null, color?: string | null): boolean {
  if (color) {
    const c = color.toLowerCase().trim();
    if (c === '#18181b' || c === '#000000' || c === 'black' || c === '#111827' || c === '#0f172a' || c === '#27272a') {
      return true;
    }
  }
  if (factionName) {
    const f = factionName.toLowerCase().trim();
    if (
      f === 'orion hegemony' ||
      f === 'orion' ||
      f === 'terran alliance' ||
      f.includes('orion') ||
      f === 'alliance'
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns a high-contrast, visible text/accent color for dark backgrounds.
 * Maps dark/black factions (Orion Hegemony / #18181b) to a crisp slate/silver (#cbd5e1),
 * while preserving standard vibrant faction colors.
 */
export function getFactionDisplayColor(color?: string | null, factionName?: string | null): string {
  if (isBlackFaction(factionName, color)) {
    return '#cbd5e1'; // Crisp silver/slate-300 with high contrast against dark backgrounds
  }
  return color || '#38bdf8';
}

/**
 * Determines whether a viewed player's secret Reputation Tiles must be masked for the current viewer.
 * Spectators must never bypass hidden reputation privacy by switching between player views.
 */
export function shouldHideReputationTiles(
  currentSeat: number | 'all' | 'spectator',
  viewedPlayerId: string,
  players: Pick<PlayerState, 'id' | 'isEliminated'>[],
  phase: string
): boolean {
  if (phase === 'GAME_OVER') return false;
  const viewedPlayer = players.find((p) => p.id === viewedPlayerId);
  if (viewedPlayer?.isEliminated) return false;
  if (currentSeat === 'spectator') return true;
  if (typeof currentSeat === 'number') {
    return viewedPlayerId !== players[currentSeat]?.id;
  }
  return false;
}

export interface SecretReputationScoreSummary {
  knownTotalVP: number;
  knownDiscoveriesVP: number;
  repTileCount: number;
  minRepVP: number;
  maxRepVP: number;
  minTotalVP: number;
  maxTotalVP: number;
}

/**
 * Computes known VP and zero-leakage min/max possible VP ranges for a player with secret
 * reputation tiles. Uses only the public 33-tile reputation bag distribution minus the
 * viewer's own drawn tiles (never inspecting `state.reputationBag` or other opponents' tiles).
 */
export function computeSecretReputationScoreSummary(
  targetPlayer: Pick<
    PlayerState,
    'id' | 'reputationTiles' | 'reputationBattleOutcomes' | 'hasAncientMight' | 'faction'
  >,
  breakdown?: { total?: number; reputation?: number; discoveries?: number } | null,
  viewerPlayer?: Pick<PlayerState, 'id' | 'reputationTiles'> | null,
  revealedPlayers?: Pick<PlayerState, 'id' | 'reputationTiles' | 'isEliminated'>[]
): SecretReputationScoreSummary {
  const repTileCount = targetPlayer.reputationTiles?.length || 0;
  const hiddenAncientMight = targetPlayer.hasAncientMight
    ? Math.floor((breakdown?.reputation ?? 0) / 3)
    : 0;
  const knownTotalVP = (breakdown?.total ?? 0) - (breakdown?.reputation ?? 0) - hiddenAncientMight;
  const knownDiscoveriesVP = (breakdown?.discoveries ?? 0) - hiddenAncientMight;

  if (repTileCount === 0) {
    return {
      knownTotalVP,
      knownDiscoveriesVP,
      repTileCount: 0,
      minRepVP: 0,
      maxRepVP: 0,
      minTotalVP: knownTotalVP,
      maxTotalVP: knownTotalVP,
    };
  }

  // Official Eclipse: Second Dawn 33-tile bag (16x1, 9x2, 5x3, 3x4)
  const counts: Record<number, number> = { 1: 16, 2: 9, 3: 5, 4: 3 };
  const accountedPlayerIds = new Set<string>();
  if (viewerPlayer && viewerPlayer.id !== targetPlayer.id && Array.isArray(viewerPlayer.reputationTiles)) {
    accountedPlayerIds.add(viewerPlayer.id);
    for (const v of viewerPlayer.reputationTiles) {
      if (counts[v] && counts[v] > 0) {
        counts[v] -= 1;
      }
    }
  }
  if (Array.isArray(revealedPlayers)) {
    for (const rp of revealedPlayers) {
      if (!rp.isEliminated || rp.id === targetPlayer.id || accountedPlayerIds.has(rp.id)) continue;
      accountedPlayerIds.add(rp.id);
      for (const v of rp.reputationTiles || []) {
        if (counts[v] && counts[v] > 0) {
          counts[v] -= 1;
        }
      }
    }
  }

  const availableAsc: number[] = [];
  for (const val of [1, 2, 3, 4]) {
    for (let i = 0; i < (counts[val] || 0); i++) {
      availableAsc.push(val);
    }
  }
  const availableDesc = [...availableAsc].reverse();

  let minBase = 0;
  let maxBase = 0;
  for (let i = 0; i < repTileCount; i++) {
    minBase += availableAsc[i] ?? 1;
    maxBase += availableDesc[i] ?? 4;
  }

  let outcomeDelta = 0;
  if (targetPlayer.faction?.id === 'kurita_prefecture' && Array.isArray(targetPlayer.reputationBattleOutcomes)) {
    for (let i = 0; i < repTileCount; i++) {
      const outcome = targetPlayer.reputationBattleOutcomes[i];
      if (outcome === 'win') outcomeDelta += 1;
      else if (outcome === 'loss') outcomeDelta -= 1;
    }
  }

  const minRepVP = minBase + outcomeDelta;
  const maxRepVP = maxBase + outcomeDelta;
  const minAncientMight = targetPlayer.hasAncientMight ? Math.floor(minRepVP / 3) : 0;
  const maxAncientMight = targetPlayer.hasAncientMight ? Math.floor(maxRepVP / 3) : 0;

  return {
    knownTotalVP,
    knownDiscoveriesVP,
    repTileCount,
    minRepVP,
    maxRepVP,
    minTotalVP: knownTotalVP + minRepVP + minAncientMight,
    maxTotalVP: knownTotalVP + maxRepVP + maxAncientMight,
  };
}

/**
 * Resolves the actual human/player name (e.g. "Alice", "Bob", "Player 1")
 * instead of duplicating the faction's name (which would result in "Faction (Faction)").
 */
export function getPlayerHumanName(
  player?: { name?: string; faction?: { id?: string; name?: string } } | null,
  seatIndex?: number,
  members?: Array<{ userId?: string; username?: string; name?: string; seat?: number | string }> | null,
  currentUser?: { username?: string; name?: string } | null
): string {
  // 1. Check if there is a seated member in members list matching this seat
  if (typeof seatIndex === 'number' && members && members.length > 0) {
    const member = members.find((m) => m && m.seat === seatIndex);
    const mName = member?.username?.trim() || member?.name?.trim();
    if (mName) return mName;
  }

  const currentUserName = currentUser?.username?.trim() || currentUser?.name?.trim();

  // 2. Check if player has an explicit human name that is NOT their faction name
  const rawPlayerName = player?.name?.trim();
  const factionName = player?.faction?.name?.trim();
  const shortFaction = factionName ? getFactionShortName(factionName).trim() : '';

  const isRawNameFaction = Boolean(
    rawPlayerName &&
    ((factionName && rawPlayerName.toLowerCase() === factionName.toLowerCase()) ||
     (shortFaction && rawPlayerName.toLowerCase() === shortFaction.toLowerCase()) ||
     rawPlayerName.toLowerCase() === 'commander')
  );

  if (rawPlayerName && !isRawNameFaction) {
    return rawPlayerName;
  }

  // 3. If current user is logged in
  if (currentUserName && currentUserName !== 'guest' && !currentUserName.startsWith('Guest-')) {
    return currentUserName;
  }

  // 4. If we have a seat index, default to "Player X"
  if (typeof seatIndex === 'number' && seatIndex >= 0) {
    return `Player ${seatIndex + 1}`;
  }

  // 5. Final fallback
  return currentUserName || 'Player';
}

/**
 * Resolves the seated user's display name (username / member name) if a member occupies
 * the seat, falling back to `player.name` (e.g. "Player 1" or faction name) when unseated.
 */
export function getSeatedPlayerName(
  player?: { id?: string; name?: string } | null,
  seatIndex?: number,
  members?: Array<{ username?: string; name?: string; seat?: number | string }> | null
): string {
  if (typeof seatIndex === 'number' && members && members.length > 0) {
    const member = members.find((m) => m && m.seat === seatIndex);
    const mName = member?.username?.trim() || member?.name?.trim();
    if (mName) return mName;
  }
  const pName = player?.name?.trim();
  if (pName) return pName;
  if (typeof seatIndex === 'number' && seatIndex >= 0) {
    return `Player ${seatIndex + 1}`;
  }
  return player?.id || 'Player';
}

export function playerHasWormholeGenerator(player: PlayerState): boolean {
  return (
    player.techTrack.researched.some((t) => t.id === 'wormhole_generator') ||
    Boolean(player.hasWormholeGeneratorAbility)
  );
}

export interface ActionResult {
  success: boolean;
  newState: GameState;
  error?: string;
}

export function playerHasAdvancedPlanetTech(
  player: PlayerState,
  planet: PlanetSlot,
  chosenResource?: 'money' | 'science' | 'material'
): boolean {
  if (!planet.isAdvanced) return true;
  const hasMeta = player.techTrack.researched.some((t) => t.id === 'metasynthesis');
  const hasAdvEco = hasMeta || player.techTrack.researched.some((t) => t.id === 'advanced_economy');
  const hasAdvSci = hasMeta || player.techTrack.researched.some((t) => t.id === 'advanced_labs');
  const hasAdvMat = hasMeta || player.techTrack.researched.some((t) => t.id === 'advanced_mining');
  if (planet.resource === 'money') return hasAdvEco;
  if (planet.resource === 'science') return hasAdvSci;
  if (planet.resource === 'material') return hasAdvMat;
  if (planet.resource === 'any') {
    if (chosenResource === 'money') return hasAdvEco;
    if (chosenResource === 'science') return hasAdvSci;
    if (chosenResource === 'material') return hasAdvMat;
    return hasAdvEco || hasAdvSci || hasAdvMat;
  }
  return true;
}

/**
 * Colony ships required to populate a habitat slot.
 * Techno-Mages ("Technology finds a Way") may spend 2 Colony Ships to colonize an Advanced planet
 * they could not normally populate without the matching Advanced technology.
 */
export function getColonizeColonyShipCost(
  player: PlayerState,
  planet: PlanetSlot,
  chosenResource?: 'money' | 'science' | 'material'
): number {
  if (!planet.isAdvanced || planet.isOrbital) return 1;
  if (playerHasAdvancedPlanetTech(player, planet, chosenResource)) return 1;
  return player.faction.id === 'techno_mages' ? 2 : 1;
}

export function canColonizePlanetSlot(
  player: PlayerState,
  planet: PlanetSlot,
  chosenResource?: 'money' | 'science' | 'material'
): { canColonize: boolean; reason?: string } {
  if (planet.colonizedBy) {
    return { canColonize: false, reason: 'Planet is already colonized.' };
  }
  const hasMeta = player.techTrack.researched.some((t) => t.id === 'metasynthesis');
  const hasAdvEco = hasMeta || player.techTrack.researched.some((t) => t.id === 'advanced_economy');
  const hasAdvSci = hasMeta || player.techTrack.researched.some((t) => t.id === 'advanced_labs');
  const hasAdvMat = hasMeta || player.techTrack.researched.some((t) => t.id === 'advanced_mining');
  const isTechnoMages = player.faction.id === 'techno_mages';

  if (planet.isOrbital) {
    const canMoney = player.population.money.cubesOnBoard > 0;
    const canSci = player.population.science.cubesOnBoard > 0;
    if (!canMoney && !canSci) {
      return { canColonize: false, reason: 'No Money or Science cubes left on player board.' };
    }
    return { canColonize: true };
  }

  if (planet.resource === 'any') {
    if (planet.isAdvanced) {
      if (chosenResource) {
        if (player.population[chosenResource].cubesOnBoard <= 0) {
          return { canColonize: false, reason: `No ${chosenResource} cubes left on player board.` };
        }
        const hasResTech = playerHasAdvancedPlanetTech(player, planet, chosenResource);
        if (!hasResTech && !isTechnoMages) {
          return {
            canColonize: false,
            reason: 'Requires Advanced tech (Economy, Labs, or Mining) or Metasynthesis.',
          };
        }
        return { canColonize: true };
      }
      const canMoney = (hasAdvEco || isTechnoMages) && player.population.money.cubesOnBoard > 0;
      const canSci = (hasAdvSci || isTechnoMages) && player.population.science.cubesOnBoard > 0;
      const canMat = (hasAdvMat || isTechnoMages) && player.population.material.cubesOnBoard > 0;
      if (!canMoney && !canSci && !canMat) {
        return {
          canColonize: false,
          reason: 'Requires Advanced tech (Economy, Labs, or Mining) or Metasynthesis and available cubes.',
        };
      }
      return { canColonize: true };
    } else {
      const canMoney = player.population.money.cubesOnBoard > 0;
      const canSci = player.population.science.cubesOnBoard > 0;
      const canMat = player.population.material.cubesOnBoard > 0;
      if (!canMoney && !canSci && !canMat) {
        return { canColonize: false, reason: 'No population cubes remaining on player board.' };
      }
      return { canColonize: true };
    }
  }

  if (planet.isAdvanced && !isTechnoMages) {
    if (planet.resource === 'money' && !hasAdvEco) {
      return { canColonize: false, reason: 'Requires Advanced Economy or Metasynthesis' };
    }
    if (planet.resource === 'material' && !hasAdvMat) {
      return { canColonize: false, reason: 'Requires Advanced Mining or Metasynthesis' };
    }
    if (planet.resource === 'science' && !hasAdvSci) {
      return { canColonize: false, reason: 'Requires Advanced Labs or Metasynthesis' };
    }
  }

  const resType = planet.resource as 'money' | 'science' | 'material';
  if (player.population[resType].cubesOnBoard <= 0) {
    return { canColonize: false, reason: `No ${resType} cubes left on player board.` };
  }

  return { canColonize: true };
}

/**
 * Removes temporary Techno-Magic parts installed on ship blueprints once combat
 * (including any planetary bombardment) concludes for `sectorId` (or all cleanups if omitted),
 * restoring whatever part (or empty slot) was originally in each upgraded slot.
 */
export function cleanupTechnoMagicUpgrades(state: GameState, sectorId?: string): void {
  const cleanups = state.activeTechnoMagicCleanups;
  if (!cleanups || cleanups.length === 0) return;
  const remaining: typeof cleanups = [];
  for (const rec of cleanups) {
    if (sectorId && rec.sectorId !== sectorId) {
      remaining.push(rec);
      continue;
    }
    const player = state.players.find((p) => p.id === rec.playerId);
    if (player && player.blueprints) {
      const removedLabels: string[] = [];
      for (const item of rec.entries) {
        const bp = player.blueprints[item.shipType];
        if (bp && bp.slots[item.slotIndex]?.id === item.partId) {
          const prevPart = item.previousPartId ? SHIP_PARTS[item.previousPartId] || null : null;
          removedLabels.push(
            `${item.shipType.toUpperCase()}: ${bp.slots[item.slotIndex]!.name} -> ${prevPart ? prevPart.name : 'Empty'}`
          );
          bp.slots[item.slotIndex] = prevPart;
        }
      }
      if (removedLabels.length > 0) {
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          playerId: player.id,
          message: `🪄 Techno-Magic faded: restored ${player.name}'s blueprints (${removedLabels.join(', ')}).`,
          type: 'combat',
        });
      }
    }
  }
  state.activeTechnoMagicCleanups = remaining;
}

/**
 * Selects sensible non-Ancient unlocked temporary upgrades for Techno-Mages bots/auto-resolve,
 * scoped strictly to ship classes participating in the combat.
 */
export function buildDefaultTechnoMagicUpgrades(
  player: PlayerState,
  activeExpansions?: string[],
  combatShips?: { ownerId: string; type: string }[]
): { shipType: ShipType; slotIndex: number; partId: string }[] {
  const eligible = getEligibleTechnoMagicParts(player, activeExpansions);
  const priorityOrder = [
    'positron_computer',
    'gluon_computer',
    'plasma_cannon',
    'antimatter_cannon',
    'gauss_shield',
    'phase_shield',
    'improved_hull',
    'electron_computer',
    'ion_cannon',
    'hull',
  ];
  const ranked = [...eligible].sort((a, b) => {
    const ia = priorityOrder.indexOf(a.id);
    const ib = priorityOrder.indexOf(b.id);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });

  const upgrades: { shipType: ShipType; slotIndex: number; partId: string }[] = [];
  for (const st of ['interceptor', 'cruiser', 'dreadnought', 'starbase'] as ShipType[]) {
    if (combatShips && !combatShips.some((sh) => sh.ownerId === player.id && sh.type === st)) {
      continue;
    }
    const bp = player.blueprints?.[st];
    if (!bp) continue;
    const emptyIdx = bp.slots.findIndex((sl) => sl === null);
    const candidateIndices =
      emptyIdx !== -1
        ? [emptyIdx]
        : bp.slots.map((_, idx) => idx);
    let chosen: { shipType: ShipType; slotIndex: number; partId: string } | null = null;
    for (const part of ranked) {
      for (const sIdx of candidateIndices) {
        if (bp.slots[sIdx]?.id === part.id) continue;
        const candidateBp = {
          ...bp,
          slots: bp.slots.map((sl, idx) => (idx === sIdx ? part : sl)),
        };
        if (calculateBlueprintStats(candidateBp, activeExpansions).isValid) {
          chosen = { shipType: st, slotIndex: sIdx, partId: part.id };
          break;
        }
      }
      if (chosen) break;
    }
    if (chosen) upgrades.push(chosen);
  }
  return upgrades;
}

export function getTraitorTilePenalty(player?: Pick<PlayerState, 'faction'> | null): number {
  if (!player) return -2;
  if (player.faction.id === 'rho_indi_syndicate') return 0;
  if (player.faction.id === 'kurita_prefecture') return -4;
  return -2;
}

export function canExchangeAmbassadors(
  state: { phase?: string; traitorPlayerId?: string | null; players: PlayerState[]; sectors: SectorTile[]; warpedUniverse?: { conduits: any } },
  p1Id: string,
  p2Id: string
): { canExchange: boolean; reason?: string } {
  if (state.phase && state.phase !== 'ACTION_PHASE') {
    return { canExchange: false, reason: 'Diplomacy is only available in Action Phase.' };
  }
  if (state.players.length < 4) {
    return { canExchange: false, reason: 'Diplomacy is only allowed in games with 4 or more players.' };
  }
  const p1 = state.players.find((p) => p.id === p1Id);
  const p2 = state.players.find((p) => p.id === p2Id);
  if (!p1 || !p2) {
    return { canExchange: false, reason: 'Player not found.' };
  }
  if (p1.id === p2.id) {
    return { canExchange: false, reason: 'Cannot exchange ambassadors with yourself.' };
  }
  if (p1.isEliminated) {
    return { canExchange: false, reason: `${p1.name} has been eliminated from the galaxy.` };
  }
  if (p2.isEliminated) {
    return { canExchange: false, reason: `${p2.name} has been eliminated from the galaxy.` };
  }
  if (p1.ambassadorTiles?.includes(p2.id)) {
    return { canExchange: false, reason: 'Already allied (+1 VP).' };
  }
  if (state.traitorPlayerId === p1.id) {
    const pen = getTraitorTilePenalty(p1);
    return { canExchange: false, reason: `${p1.name} holds the Traitor Tile (${pen} VP).` };
  }
  if (state.traitorPlayerId === p2.id) {
    return { canExchange: false, reason: `${p2.name} holds the Traitor Tile.` };
  }

  const p1PlayerAmbCount = (p1.ambassadorTiles || []).filter((id) => !id.startsWith('minor_species_')).length;
  const p1AmbSlots = p1.faction.ambassadorSlots ?? 3;
  const p1RepSlots = p1.faction.reputationSlots ?? 5;
  if (p1AmbSlots <= 0) {
    return { canExchange: false, reason: `${p1.name} cannot exchange ambassadors (${p1.faction.name} has 0 ambassador slots).` };
  }
  if (getAvailableAmbassadorSlotsCount(p1) <= 0) {
    return { canExchange: false, reason: `${p1.name} has no available ambassador slots.` };
  }
  if (p1PlayerAmbCount >= 3) {
    return { canExchange: false, reason: `${p1.name} has already exchanged all 3 ambassador tiles.` };
  }
  if ((p1.ambassadorTiles?.length || 0) + p1.reputationTiles.length >= p1RepSlots) {
    return { canExchange: false, reason: `${p1.name}'s reputation track is full.` };
  }

  const p2PlayerAmbCount = (p2.ambassadorTiles || []).filter((id) => !id.startsWith('minor_species_')).length;
  const p2AmbSlots = p2.faction.ambassadorSlots ?? 3;
  const p2RepSlots = p2.faction.reputationSlots ?? 5;
  if (p2AmbSlots <= 0) {
    return { canExchange: false, reason: `${p2.name} cannot exchange ambassadors (${p2.faction.name} has 0 ambassador slots).` };
  }
  if (getAvailableAmbassadorSlotsCount(p2) <= 0) {
    return { canExchange: false, reason: `${p2.name} has no available ambassador slots.` };
  }
  if (p2PlayerAmbCount >= 3) {
    return { canExchange: false, reason: `${p2.name} has already exchanged all 3 ambassador tiles.` };
  }
  if ((p2.ambassadorTiles?.length || 0) + p2.reputationTiles.length >= p2RepSlots) {
    return { canExchange: false, reason: `${p2.name}'s reputation track is full.` };
  }

  const p1HasCube =
    p1.population.money.cubesOnBoard > 0 ||
    p1.population.science.cubesOnBoard > 0 ||
    p1.population.material.cubesOnBoard > 0;
  if (!p1HasCube) {
    return { canExchange: false, reason: `${p1.name} has no population cubes available on their tracks.` };
  }

  const p2HasCube =
    p2.population.money.cubesOnBoard > 0 ||
    p2.population.science.cubesOnBoard > 0 ||
    p2.population.material.cubesOnBoard > 0;
  if (!p2HasCube) {
    return { canExchange: false, reason: `${p2.name} has no population cubes available on their tracks.` };
  }

  // Rulebook p. 15 (Diplomatic Relations):
  // Neither player may have any Ships in a Sector where the other player has Ships, Control (Influence Disc), or Population Cubes.
  const hasSharedSectorConflict = state.sectors.some((s) => {
    const p1HasShips = s.ships.some((sh) => sh.ownerId === p1.id);
    const p2HasShips = s.ships.some((sh) => sh.ownerId === p2.id);
    const p1Present = s.discOwner === p1.id || p1HasShips || s.planets.some((p) => p.colonizedBy === p1.id);
    const p2Present = s.discOwner === p2.id || p2HasShips || s.planets.some((p) => p.colonizedBy === p2.id);

    return (p1HasShips && p2Present) || (p2HasShips && p1Present);
  });
  if (hasSharedSectorConflict) {
    return {
      canExchange: false,
      reason: 'Cannot establish diplomatic relations while ships are present in the same sector as the other player.',
    };
  }

  // Official Eclipse Rulebook p. 15: Both players must control connected Sectors (via Influence Discs, not merely ships).
  const p1Sectors = state.sectors.filter((s) => s.discOwner === p1.id);
  const p2Sectors = state.sectors.filter((s) => s.discOwner === p2.id);
  const hasWormholeGen =
    playerHasWormholeGenerator(p1) ||
    playerHasWormholeGenerator(p2);

  const areConnected = p1Sectors.some((s1) =>
    p2Sectors.some((s2) => s1.id !== s2.id && areSectorsConnected(s1, s2, hasWormholeGen, state.warpedUniverse?.conduits))
  );
  if (!areConnected) {
    return { canExchange: false, reason: 'Players must control adjacent or connected sectors via wormholes/warp portals to establish diplomacy.' };
  }

  return { canExchange: true };
}

/**
 * Returns IDs of allied players whose ship or Influence Disc (control) shares a sector
 * with `player`'s ships at the end of movement (Act of Aggression, Rulebook p. 15).
 */
export function getMoveAggressionAllyIds(sectors: SectorTile[], player: PlayerState): string[] {
  const playerSectorsWithShips = sectors.filter((s) => s.ships.some((sh) => sh.ownerId === player.id));
  const currentAllies = [...(player.ambassadorTiles || [])].filter(
    (id) => !id.startsWith('minor_species_') && id !== player.id
  );
  const broken: string[] = [];

  for (const allyId of currentAllies) {
    const endedInAllySpace = playerSectorsWithShips.some((s) => {
      const allyControls = s.discOwner === allyId;
      const allyHasShips = s.isNebula
        ? s.ships.some(
            (mySh) =>
              mySh.ownerId === player.id &&
              s.ships.some(
                (allySh) => allySh.ownerId === allyId && (allySh.subsector ?? 1) === (mySh.subsector ?? 1)
              )
          )
        : s.ships.some((sh) => sh.ownerId === allyId);
      return allyControls || allyHasShips;
    });
    if (endedInAllySpace) {
      broken.push(allyId);
    }
  }
  return broken;
}

function findOpenPopulationTrack(
  player: PlayerState,
  preferred?: 'money' | 'science' | 'material'
): 'money' | 'science' | 'material' | null {
  const order: Array<'money' | 'science' | 'material'> = preferred
    ? [preferred, 'money', 'science', 'material']
    : ['money', 'science', 'material'];
  for (const track of order) {
    if (player.population[track].cubesOnBoard < 11) {
      return track;
    }
  }
  return null;
}

function resolveAlliancesBreak(
  state: GameState,
  aggressor: PlayerState,
  allyIds: string[],
  addLog: (message: string, type?: GameLogEntry['type']) => void,
  deferCubeSelection: boolean
): void {
  const pendingAggressorReturns: PendingAmbassadorCubeReturn[] = [];
  const pendingAllyReturns: PendingAmbassadorCubeReturn[] = [];

  for (const allyId of allyIds) {
    if (!aggressor.ambassadorTiles?.includes(allyId)) continue;
    const allyPlayer = state.players.find((p) => p.id === allyId);

    aggressor.ambassadorTiles = (aggressor.ambassadorTiles || []).filter((id) => id !== allyId);
    const aggPreferred = aggressor.ambassadorCubes?.[allyId];
    if (aggressor.ambassadorCubes?.[allyId]) {
      delete aggressor.ambassadorCubes[allyId];
    }

    let allyPreferred: 'money' | 'science' | 'material' | undefined;
    if (allyPlayer) {
      allyPlayer.ambassadorTiles = (allyPlayer.ambassadorTiles || []).filter((id) => id !== aggressor.id);
      allyPreferred = allyPlayer.ambassadorCubes?.[aggressor.id];
      if (allyPlayer.ambassadorCubes?.[aggressor.id]) {
        delete allyPlayer.ambassadorCubes[aggressor.id];
      }
    }

    state.traitorPlayerId = aggressor.id;
    const traitorPenalty = getTraitorTilePenalty(aggressor);
    addLog(
      `⚔️ ${aggressor.name} ended movement in allied space of ${allyPlayer?.name || allyId}, breaking the alliance and claiming the Traitor Tile (${traitorPenalty} VP)!`,
      'combat'
    );

    if (deferCubeSelection) {
      if (findOpenPopulationTrack(aggressor, aggPreferred) !== null) {
        pendingAggressorReturns.push({
          playerId: aggressor.id,
          formerAllyId: allyId,
          formerAllyName: allyPlayer?.name || allyId,
          preferredTrack: aggPreferred,
        });
      }
      if (allyPlayer && findOpenPopulationTrack(allyPlayer, allyPreferred) !== null) {
        pendingAllyReturns.push({
          playerId: allyPlayer.id,
          formerAllyId: aggressor.id,
          formerAllyName: aggressor.name,
          preferredTrack: allyPreferred,
        });
      }
    } else {
      const aggTrack = findOpenPopulationTrack(aggressor, aggPreferred);
      if (aggTrack) {
        aggressor.population[aggTrack].cubesOnBoard = Math.min(11, aggressor.population[aggTrack].cubesOnBoard + 1);
      }
      if (allyPlayer) {
        const allyTrack = findOpenPopulationTrack(allyPlayer, allyPreferred);
        if (allyTrack) {
          allyPlayer.population[allyTrack].cubesOnBoard = Math.min(11, allyPlayer.population[allyTrack].cubesOnBoard + 1);
        }
      }
    }
  }

  if (deferCubeSelection && (pendingAggressorReturns.length > 0 || pendingAllyReturns.length > 0)) {
    state.pendingAmbassadorCubeReturns = [
      ...(state.pendingAmbassadorCubeReturns || []),
      ...pendingAggressorReturns,
      ...pendingAllyReturns,
    ];
  }
}

function flushPendingAmbassadorCubeReturns(state: GameState): void {
  if (!state.pendingAmbassadorCubeReturns || state.pendingAmbassadorCubeReturns.length === 0) {
    return;
  }
  for (const entry of state.pendingAmbassadorCubeReturns) {
    const p = state.players.find((pl) => pl.id === entry.playerId);
    if (!p) continue;
    const openTrack = findOpenPopulationTrack(p, entry.preferredTrack);
    if (openTrack) {
      p.population[openTrack].cubesOnBoard = Math.min(11, p.population[openTrack].cubesOnBoard + 1);
    }
  }
  state.pendingAmbassadorCubeReturns = null;
}

/**
 * Computes the geometric clockwise player seating ring around (0, 0) from homeworld sector coordinates
 * when Warped Universe is active without the 'turn_order' expansion.
 * Returns null if 'turn_order' is enabled or if homeworld coordinates are unavailable.
 */
function getClockwiseWarpedPlayerRing(state: GameState): string[] | null {
  if (!state.warpedUniverse?.active || state.expansions?.includes('turn_order')) {
    return null;
  }
  if (!state.sectors || state.players.length < 2) return null;

  const angles: Array<{ id: string; angle: number }> = [];
  for (const player of state.players) {
    const homeSector =
      state.sectors.find((s) => s.id === `home_sector_${player.id}`) ??
      state.sectors.find((s) => s.discOwner === player.id);
    if (!homeSector || (homeSector.coord.q === 0 && homeSector.coord.r === 0)) {
      return null;
    }
    const x = Math.sqrt(3) * (homeSector.coord.q + homeSector.coord.r / 2);
    const y = 1.5 * homeSector.coord.r;
    const angle = ((Math.atan2(x, -y) * 180) / Math.PI + 360) % 360;
    angles.push({ id: player.id, angle });
  }

  angles.sort((a, b) => a.angle - b.angle);
  return angles.map((entry) => entry.id);
}

function buildRingTurnOrder(state: GameState, ringIds: string[], startPlayerId?: string): string[] {
  const ringStartIdx = startPlayerId ? Math.max(0, ringIds.indexOf(startPlayerId)) : 0;
  const order: string[] = [];
  for (let i = 0; i < ringIds.length; i++) {
    const pId = ringIds[(ringStartIdx + i) % ringIds.length];
    const player = state.players.find((p) => p.id === pId);
    if (player && !player.isEliminated) {
      order.push(pId);
    }
  }
  return order;
}

/**
 * Computes the index in state.players of the next active player during ACTION_PHASE.
 * If the 'turn_order' expansion is enabled, turn progression strictly follows state.turnOrder
 * (which represents the physical Turn Order Track).
 * For Warped Universe without 'turn_order', follows geometric clockwise homeworld seating so
 * even tables created before coordinate reordering rotate clockwise.
 */
export function getNextActivePlayerIndex(state: GameState): number {
  const effectiveOrder = getClockwiseWarpedPlayerRing(state) ?? state.turnOrder;
  if (effectiveOrder && effectiveOrder.length > 0) {
    const currentActivePlayer = state.players[state.activePlayerIndex];
    const currentIdxInTurnOrder = currentActivePlayer ? effectiveOrder.indexOf(currentActivePlayer.id) : -1;
    const startIndex = currentIdxInTurnOrder !== -1 ? currentIdxInTurnOrder : 0;

    for (let step = 1; step <= effectiveOrder.length; step++) {
      const nextOrderIdx = (startIndex + step) % effectiveOrder.length;
      const nextPlayerId = effectiveOrder[nextOrderIdx];
      const playerIdx = state.players.findIndex((p) => p.id === nextPlayerId);
      if (playerIdx !== -1 && !state.players[playerIdx].isEliminated) {
        return playerIdx;
      }
    }
  }

  // Base game fallback: clockwise rotation along state.players
  let nextIdx = (state.activePlayerIndex + 1) % state.players.length;
  let loops = 0;
  while (state.players[nextIdx]!.isEliminated && loops < state.players.length) {
    nextIdx = (nextIdx + 1) % state.players.length;
    loops++;
  }
  return nextIdx;
}

/**
 * Checks if another player has invaded territory or units controlled/occupied by the given player.
 * A player is considered invaded if any sector contains opponent player ships AND:
 * 1. The player has an influence disc in the sector (sector.discOwner === playerId), OR
 * 2. The player has colonized population cubes in the sector, OR
 * 3. The player has ships/structures in the sector.
 */
export function isPlayerInvaded(state: GameState, playerId: string): boolean {
  if (!state || !state.sectors || !playerId) return false;
  for (const sector of state.sectors) {
    const hasOpponentShip = sector.ships.some(
      (s) => s.ownerId.startsWith('player_') && s.ownerId !== playerId
    );
    if (!hasOpponentShip) continue;

    // 1. Sector controlled by player with influence disc
    if (sector.discOwner === playerId) {
      return true;
    }

    // 2. Sector with player's colonized population cubes
    if (sector.planets.some((p) => p.colonizedBy === playerId)) {
      return true;
    }

    // 3. Sector with player's ships in neutral/unowned space (not in opponent's controlled territory)
    const isOpponentTerritory = Boolean(
      sector.discOwner && sector.discOwner.startsWith('player_') && sector.discOwner !== playerId
    );
    if (!isOpponentTerritory && sector.ships.some((s) => s.ownerId === playerId)) {
      return true;
    }
  }
  return false;
}

/**
 * Shared neutral-Ancient peaceful coexistence check (Descendants of Draco & Children of Light).
 */
export function coexistsPeacefullyWithNeutralAncients(player?: PlayerState | null): boolean {
  return player?.faction.id === 'descendants_of_draco' || player?.faction.id === 'children_of_light';
}

/**
 * Returns true if the sector contains any opponent ships that block pre-upkeep colonization.
 * Neutral Ancients do not block factions that coexist peacefully with them (Descendants of Draco & Children of Light).
 * Note: Applies only during UPKEEP_PHASE; Action Phase colonization is unaffected.
 */
export function hasOpponentShipsForUpkeepColonize(
  sector: SectorTile,
  player?: PlayerState | null
): boolean {
  if (!player) return false;
  const ignoreNeutralAncients = coexistsPeacefullyWithNeutralAncients(player);
  const hasBlockingShip = (sector.ships || []).some((s) => {
    if (s.ownerId === player.id) return false;
    if (s.ownerId === 'ancient' && ignoreNeutralAncients) return false;
    return true;
  });
  if (hasBlockingShip) return true;
  if (!ignoreNeutralAncients && !sector.isNebula && (sector.ancientsCount || 0) > 0) return true;
  return false;
}

function getNeutralAncientCountInSector(sec: SectorTile): number {
  if (sec.isNebula) {
    return sec.ships.filter((s) => s.ownerId === 'ancient').length;
  }
  return Math.max(sec.ancientsCount || 0, sec.ships.filter((s) => s.ownerId === 'ancient').length);
}

/**
 * Returns true if a player is permitted to place an Influence Disc onto an uncontrolled sector containing neutral Ancients.
 * Draco may always do so; Children of Light require Prayer tokens >= 2x neutral Ancients in that sector.
 */
export function canPlayerClaimAncientSectorWithInfluence(sec: SectorTile, player?: PlayerState | null): boolean {
  if (!player) return false;
  if (player.faction.id === 'descendants_of_draco') return true;
  if (player.faction.id === 'children_of_light') {
    const ancientCount = getNeutralAncientCountInSector(sec);
    if (ancientCount <= 0) return false;
    const prayerCount = sec.prayerTokensByPlayer?.[player.id] || 0;
    return prayerCount >= ancientCount * 2;
  }
  return false;
}

/**
 * Converts neutral Ancient ships in a sector to Children of Light control and triggers any unclaimed Discovery Tile.
 */
function convertSectorAncientsOnInfluence(
  state: GameState,
  player: PlayerState,
  sector: SectorTile,
  addLog: (msg: string, type?: GameLogEntry['type']) => void
): void {
  if (player.faction.id !== 'children_of_light') return;
  const neutralShipCount = sector.ships.filter((s) => s.ownerId === 'ancient').length;
  const totalAncients = Math.max(sector.ancientsCount || 0, neutralShipCount);
  if (totalAncients <= 0) return;

  // Ensure all neutral Ancient ships present in ancientsCount exist in sector.ships before converting
  for (let i = neutralShipCount; i < totalAncients; i++) {
    sector.ships.push({
      id: `ship_ancient_${sector.id}_${Date.now()}_${i}`,
      ownerId: 'ancient',
      type: 'ancient',
      damage: 0,
    });
  }
  let converted = 0;
  sector.ships = sector.ships.map((sh) => {
    if (sh.ownerId === 'ancient') {
      converted++;
      return {
        ...sh,
        ownerId: player.id,
        type: 'ancient',
      };
    }
    return sh;
  });
  sector.ancientsCount = 0;
  if (sector.prayerTokensByPlayer) {
    delete sector.prayerTokensByPlayer[player.id];
    if (Object.keys(sector.prayerTokensByPlayer).length === 0) {
      sector.prayerTokensByPlayer = undefined;
    }
  }
  addLog(
    `✨ Holy Crusade: ${converted} Ancient ship(s) in Sector ${sector.sectorNumber} converted to ${player.name}'s command!`,
    'action'
  );

  if (!sector.discoveryClaimed && (sector.discoveryTile || sector.hasDiscovery)) {
    let tile = sector.discoveryTile;
    if (!tile && state.discoveryBag && state.discoveryBag.length > 0) {
      tile = state.discoveryBag.pop();
      sector.discoveryTile = tile;
    }
    if (tile && !state.pendingDiscovery) {
      state.pendingDiscovery = buildPendingDiscoveryForPlayer(
        state.discoveryBag,
        player,
        sector.id,
        tile,
        false
      );
      addLog(
        `${player.name} discovered Ancient artifact "${state.pendingDiscovery.discovery.name}" in Sector ${sector.sectorNumber}! Awaiting commander's decision...`
      );
    }
  }
}

/**
 * Holy Communion (Children of Light): at the end of each Children turn in Action Phase,
 * place 1 Prayer token in each uncontrolled Ancient sector per non-Ancient Children ship present.
 * Once Prayer tokens >= 2x Ancients, queue an immediate settlement prompt.
 */
function applyHolyCommunionEndOfTurn(
  state: GameState,
  player: PlayerState | undefined,
  addLog: (msg: string, type?: GameLogEntry['type']) => void
): boolean {
  if (!player || player.faction.id !== 'children_of_light' || state.phase !== 'ACTION_PHASE') {
    return false;
  }
  const newlyQualified: import('../types/state').PendingHolyCommunion[] = [];
  for (const sec of state.sectors) {
    if (sec.isNebula || sec.isBlackHole || sec.isSupernovaExploded) continue;
    if (sec.discOwner) continue;
    const neutralAncients = getNeutralAncientCountInSector(sec);
    if (neutralAncients <= 0) continue;
    const nonAncientChildrenShips = sec.ships.filter(
      (sh) => sh.ownerId === player.id && sh.type !== 'ancient'
    ).length;
    if (nonAncientChildrenShips <= 0) continue;

    sec.prayerTokensByPlayer = { ...(sec.prayerTokensByPlayer || {}) };
    const nextTokens = (sec.prayerTokensByPlayer[player.id] || 0) + nonAncientChildrenShips;
    sec.prayerTokensByPlayer[player.id] = nextTokens;
    addLog(
      `🙏 Holy Communion: ${player.name} placed ${nonAncientChildrenShips} Prayer token(s) in Sector ${sec.sectorNumber} (${nextTokens}/${neutralAncients * 2}).`,
      'action'
    );

    const hasBlockingHostiles = Boolean(
      sec.hasGCDS || sec.ships.some((sh) => sh.ownerId !== player.id && sh.ownerId !== 'ancient')
    );
    if (
      !hasBlockingHostiles &&
      player.influenceTrack.discsOnTrack > 0 &&
      nextTokens >= neutralAncients * 2
    ) {
      newlyQualified.push({
        sectorId: sec.id,
        playerId: player.id,
        ancientCount: neutralAncients,
        prayerCount: nextTokens,
      });
    }
  }

  if (newlyQualified.length > 0) {
    const queue = [...(state.pendingHolyCommunionQueue || []), ...newlyQualified];
    if (!state.pendingHolyCommunion) {
      state.pendingHolyCommunion = queue.shift() || null;
    }
    state.pendingHolyCommunionQueue = queue.length > 0 ? queue : undefined;
    return true;
  }
  return false;
}

/**
 * Returns true once every non-eliminated player has passed for the current round.
 * Official Eclipse: Second Dawn rule (p. 14): the Action Phase ends immediately once all
 * players have passed — no further Reactions may be taken.
 */
function haveAllActivePlayersPassed(state: GameState, activePlayers: PlayerState[]): boolean {
  return (
    activePlayers.length > 0 &&
    activePlayers.every((p) => p.hasPassed || state.passedPlayerIds.includes(p.id))
  );
}

function transitionActionPhaseToCombat(state: GameState): void {
  state.log.unshift({
    id: `log_${Date.now()}_combat_all_passed`,
    timestamp: Date.now(),
    round: state.round,
    phase: state.phase,
    message: `All commanders have passed! Proceeding to Combat Phase.`,
    type: 'system',
  });
  state.phase = 'COMBAT_PHASE';
  state.resolvedCombatSectorIds = [];
  checkAndTriggerCombat(state);
}

/**
 * Returns true if the player controls at least one non-exploded Pulsar sector
 * that has not yet been activated this round (valid only on normal non-passed turns).
 */
export function hasAvailablePulsarForPlayer(state: GameState, playerId: string): boolean {
  return state.sectors.some(
    (sec) =>
      Boolean(sec.isPulsar) &&
      !sec.isSupernovaExploded &&
      sec.discOwner === playerId &&
      !state.galacticEvents?.pulsars?.[sec.id]?.activatedThisRound
  );
}

function clearEliminatedTurnState(state: GameState, player: PlayerState): void {
  player.isEliminated = true;
  player.hasPassed = true;
  player.autoPassReactions = false;
  player.forceAutoPassReactions = false;
  player.passInAdvance = false;
  player.isFirstPasser = false;
  if (player.influenceTrack) {
    player.influenceTrack.discsOnTrack = 0;
  }
  if (player.colonyShips) {
    player.colonyShips.ready = 0;
  }
  player.actionsTakenThisRound = 0;
  player.graveyardCubes = { money: 0, science: 0, material: 0 };

  if (Array.isArray(state.passedPlayerIds)) {
    state.passedPlayerIds = state.passedPlayerIds.filter((id) => id !== player.id);
  }
  if (Array.isArray(state.turnOrder)) {
    state.turnOrder = state.turnOrder.filter((id) => id !== player.id);
  }
  if (state.firstPlayerPassedThisRound === player.id) {
    const livingFirstPasser = state.players.find((p) => !p.isEliminated && p.isFirstPasser);
    state.firstPlayerPassedThisRound = livingFirstPasser?.id;
  }
}

function recordPlayerPassInActionPhase(
  state: GameState,
  player: PlayerState,
  reason: 'manual' | 'pass_in_advance' | 'no_resources'
): void {
  if (player.isEliminated) {
    clearEliminatedTurnState(state, player);
    return;
  }
  state.pendingExploreActivations = 0;
  state.consecutivePasses = (state.consecutivePasses || 0) + 1;

  if (!state.passedPlayerIds.includes(player.id)) {
    state.passedPlayerIds.push(player.id);
    player.hasPassed = true;

    const tileNum = state.passedPlayerIds.length;
    const alreadyHasFirstPasser =
      tileNum > 1 ||
      Boolean(state.firstPlayerPassedThisRound) ||
      state.players.some((p) => p.isFirstPasser);
    const firstPassBonus = player.faction.id === 'legion_of_midas' ? 1 : 2;
    const reasonSuffix =
      reason === 'pass_in_advance'
        ? ' via Pass in Advance'
        : reason === 'no_resources'
          ? ' automatically (no influence discs or usable Pulsar left)'
          : '';

    if (!alreadyHasFirstPasser) {
      state.firstPlayerPassedThisRound = player.id;
      player.isFirstPasser = true;
      player.resources.money += firstPassBonus;
      const msg = state.expansions?.includes('turn_order')
        ? `${player.name} was FIRST to PASS${reasonSuffix}, took Next Turn Order Tile #1 (Start Player next round), and received ${firstPassBonus} Credit${firstPassBonus === 1 ? '' : 's'} bonus${player.faction.id === 'legion_of_midas' ? ' (All That Glitters)' : ''}!`
        : `${player.name} was FIRST to PASS${reasonSuffix} and received ${firstPassBonus} Credit${firstPassBonus === 1 ? '' : 's'} bonus${player.faction.id === 'legion_of_midas' ? ' (All That Glitters)' : ''}!`;
      state.log.unshift({
        id: `log_${Date.now()}_first_pass_${player.id}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        playerId: player.id,
        message: reason === 'manual' ? msg : `🏳️ ${msg}`,
        type: reason === 'manual' ? 'system' : 'action',
      });
    } else {
      const msg = state.expansions?.includes('turn_order')
        ? `${player.name} passed${reasonSuffix} and took Next Turn Order Tile #${tileNum}.`
        : `${player.name} passed for the round${reasonSuffix}.`;
      state.log.unshift({
        id: `log_${Date.now()}_pass_${player.id}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        playerId: player.id,
        message: reason === 'manual' ? msg : `🏳️ ${msg}`,
        type: reason === 'manual' && state.expansions?.includes('turn_order') ? 'system' : 'action',
      });
    }
  } else {
    state.log.unshift({
      id: `log_${Date.now()}_pass_${player.id}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      round: state.round,
      phase: state.phase,
      playerId: player.id,
      message: `${player.name} passed.`,
      type: 'action',
    });
  }
}

/**
 * Advances the active player index, automatically executing passes when a player has no discs
 * (and no usable Pulsar for normal actions), has Pass in Advance enabled, or has Auto-Pass Reactions enabled.
 */
export function advanceTurnOrAutoPass(state: GameState, checkCurrentPlayerFirst: boolean = false): void {
  const activePlayers = state.players.filter((p) => !p.isEliminated);
  if (haveAllActivePlayersPassed(state, activePlayers)) {
    transitionActionPhaseToCombat(state);
    return;
  }

  // Self-heal stale turnOrder on older Warped Universe saves so HUD and turn rotation agree
  const warpedRing = getClockwiseWarpedPlayerRing(state);
  if (warpedRing) {
    const anchorId =
      (state.firstPlayerIndex >= 0 ? state.players[state.firstPlayerIndex]?.id : undefined) ??
      state.turnOrder?.[0] ??
      warpedRing[0];
    const syncedOrder = buildRingTurnOrder(state, warpedRing, anchorId);
    if (syncedOrder.length > 0) {
      state.turnOrder = syncedOrder;
    }
  }

  if (!checkCurrentPlayerFirst) {
    state.activePlayerIndex = getNextActivePlayerIndex(state);
  }

  let loopCount = 0;
  while (loopCount < state.players.length) {
    const activeP = state.players[state.activePlayerIndex];
    if (!activeP) break;
    if (activeP.isEliminated) {
      clearEliminatedTurnState(state, activeP);
      if (haveAllActivePlayersPassed(state, activePlayers)) {
        transitionActionPhaseToCombat(state);
        return;
      }
      state.activePlayerIndex = getNextActivePlayerIndex(state);
      loopCount++;
      continue;
    }

    const hasPassed = activeP.hasPassed || state.passedPlayerIds.includes(activeP.id);
    const hasDiscsLeft = (activeP.influenceTrack?.discsOnTrack ?? 0) > 0;
    // Pulsars can only be activated before passing (never as a reactive action)
    const canUsePulsar = !hasPassed && hasAvailablePulsarForPlayer(state, activeP.id);
    const mustAutoPassNoResources = !hasDiscsLeft && !canUsePulsar;

    // Normal turn with 0 discs left and no usable Pulsar: player must pass automatically
    if (!hasPassed && mustAutoPassNoResources) {
      activeP.passInAdvance = false;
      recordPlayerPassInActionPhase(state, activeP, 'no_resources');
      if (haveAllActivePlayersPassed(state, activePlayers) || (state.consecutivePasses || 0) >= activePlayers.length) {
        transitionActionPhaseToCombat(state);
        return;
      }

      state.activePlayerIndex = getNextActivePlayerIndex(state);
      loopCount++;
      continue;
    }

    // Pass in Advance: automatically execute pass when active player's turn arrives
    if (!hasPassed && activeP.passInAdvance) {
      if (isPlayerInvaded(state, activeP.id)) {
        activeP.passInAdvance = false;
        state.log.unshift({
          id: `log_${Date.now()}_invaded_adv_${activeP.id}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          playerId: activeP.id,
          message: `⚠️ Pass in Advance cancelled for ${activeP.name}: enemy fleet invasion detected!`,
          type: 'system',
        });
        break;
      }

      activeP.passInAdvance = false;
      recordPlayerPassInActionPhase(state, activeP, 'pass_in_advance');
      if (haveAllActivePlayersPassed(state, activePlayers) || (state.consecutivePasses || 0) >= activePlayers.length) {
        transitionActionPhaseToCombat(state);
        return;
      }

      state.activePlayerIndex = getNextActivePlayerIndex(state);
      loopCount++;
      continue;
    }

    // Reactive turn with 0 discs left: Pulsars cannot be used in reactions, so reaction must auto-pass
    if (hasPassed && !hasDiscsLeft) {
      state.consecutivePasses = (state.consecutivePasses || 0) + 1;
      state.log.unshift({
        id: `log_${Date.now()}_autopass_nodiscs_${activeP.id}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        playerId: activeP.id,
        message: `⚡ ${activeP.name} automatically passed reaction turn (no influence discs left).`,
        type: 'system',
      });

      if (haveAllActivePlayersPassed(state, activePlayers) || (state.consecutivePasses || 0) >= activePlayers.length) {
        transitionActionPhaseToCombat(state);
        return;
      }

      state.activePlayerIndex = getNextActivePlayerIndex(state);
      loopCount++;
      continue;
    }

    const hasForceAutoPass = Boolean(activeP.forceAutoPassReactions);
    if (!hasPassed || (!activeP.autoPassReactions && !hasForceAutoPass)) {
      break;
    }

    if (!hasForceAutoPass && isPlayerInvaded(state, activeP.id)) {
      activeP.autoPassReactions = false;
      state.log.unshift({
        id: `log_${Date.now()}_invaded_${activeP.id}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        playerId: activeP.id,
        message: `⚠️ Auto-pass paused for ${activeP.name}: enemy fleet invasion detected!`,
        type: 'system',
      });
      break;
    }

    // Auto-pass reaction turn (unconditional Force Auto-Pass, or Safe/Reactive Auto-Pass with no invasion)
    state.consecutivePasses = (state.consecutivePasses || 0) + 1;
    state.log.unshift({
      id: `log_${Date.now()}_autopass_${activeP.id}`,
      timestamp: Date.now(),
      round: state.round,
      phase: state.phase,
      playerId: activeP.id,
      message: hasForceAutoPass
        ? `⚡ ${activeP.name} unconditionally auto-passed reaction turn (Force Auto-Pass).`
        : `⚡ ${activeP.name} auto-passed reaction turn (no invasion detected).`,
      type: 'system',
    });

    if (haveAllActivePlayersPassed(state, activePlayers) || (state.consecutivePasses || 0) >= activePlayers.length) {
      transitionActionPhaseToCombat(state);
      return;
    }

    state.activePlayerIndex = getNextActivePlayerIndex(state);
    loopCount++;
  }
}

/**
 * Returns true while any faction still needs to complete pre-game starting placement/selection
 * (The Exiles home Orbital, Remnants of Ra home Artifact [A] slot, The Spiral Cheapest Tech,
 * or Legion of Midas Gray/Wild starting cube).
 */
export function hasPendingPreGameCubeSetup(
  state: Pick<
    GameState,
    'pendingExilesOrbitalSetup' | 'pendingRaArtifactSetup' | 'pendingSpiralTechSetup' | 'pendingMidasStartingCubeSetup' | 'pendingTechnoMagesTechSetup'
  >
): boolean {
  return Boolean(
    state.pendingExilesOrbitalSetup ||
      state.pendingRaArtifactSetup ||
      state.pendingSpiralTechSetup ||
      state.pendingMidasStartingCubeSetup ||
      state.pendingTechnoMagesTechSetup
  );
}

export function validateBuildItems(
  state: GameState,
  player: PlayerState,
  items: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith'; upgradeFromShipId?: string; createdShipId?: string }[]
): { valid: boolean; error?: string } {
  const currentShips = countPlayerShips(state.sectors, player.id);
  const queuedShips: Record<ShipType, number> = {
    interceptor: 0,
    cruiser: 0,
    dreadnought: 0,
    starbase: 0,
    orbital: 0,
    ancient: 0,
  };
  const queuedMonolithSectors = new Set<string>();
  const queuedOrbitalSectors = new Set<string>();
  const virtualUpgradeShipTypes = new Map<string, ShipType>();

  let totalMaterialsCost = 0;
  for (const item of items) {
    if (item.itemType === 'ancient') {
      return { valid: false, error: 'Ancient ships cannot be constructed via Build.' };
    }
    if (item.itemType === 'cruiser' && player.faction.id === 'children_of_light') {
      return { valid: false, error: 'Children of Light cannot construct Cruisers.' };
    }
    if (item.itemType === 'starbase') {
      if (player.faction.id === 'the_exiles') {
        return { valid: false, error: 'The Exiles cannot construct Starbases.' };
      }
      if (!player.techTrack.researched.some((t) => t.id === 'starbase')) {
        return { valid: false, error: 'Must research Starbase tech before building Starbases.' };
      }
    }
    if (player.faction.id === 'rho_indi_syndicate' && item.itemType === 'dreadnought') {
      return { valid: false, error: 'Rho Indi Syndicate cannot construct Dreadnoughts.' };
    }
    if (player.faction.id === 'mega_war_inc' && item.itemType === 'monolith') {
      return { valid: false, error: 'Mega War Inc. cannot construct Monoliths.' };
    }

    const sector = state.sectors.find((s) => s.id === item.sectorId);
    if (!sector) {
      return { valid: false, error: `Sector ${item.sectorId} not found.` };
    }

    const isUpgradeBuild = Boolean(item.upgradeFromShipId);
    if (isUpgradeBuild) {
      if (player.faction.id !== 'mega_war_inc') {
        return { valid: false, error: 'Only Mega War Inc. may upgrade ships into higher hull classes during Build.' };
      }
      if (item.itemType !== 'cruiser' && item.itemType !== 'dreadnought') {
        return { valid: false, error: 'Mega War Inc. can only field-upgrade Interceptors to Cruisers or Cruisers to Dreadnoughts (no downgrades).' };
      }
      const targetShip = sector.ships.find(
        (s) => s.id === item.upgradeFromShipId && s.ownerId === player.id
      );
      if (!targetShip) {
        return { valid: false, error: `Ship ${item.upgradeFromShipId} not found in Sector ${sector.sectorNumber}.` };
      }
      const currentVirtualType = virtualUpgradeShipTypes.get(item.upgradeFromShipId!) ?? (targetShip.type as ShipType);
      const expectedFromType: ShipType = item.itemType === 'cruiser' ? 'interceptor' : 'cruiser';
      if (currentVirtualType !== expectedFromType) {
        return {
          valid: false,
          error: `Cannot field-upgrade ${currentVirtualType.toUpperCase()} to ${item.itemType.toUpperCase()} (only Interceptor→Cruiser or Cruiser→Dreadnought allowed).`,
        };
      }
      virtualUpgradeShipTypes.set(item.upgradeFromShipId!, item.itemType as ShipType);
      queuedShips[expectedFromType]--;
      queuedShips[item.itemType]++;
    } else {
      if (sector.discOwner !== player.id) {
        return { valid: false, error: `Must control sector ${item.sectorId} with an influence disc to build here.` };
      }
      const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
      const hasEnemies = sector.ships.some(
        (s) => s.ownerId !== player.id && (!peacefulAncients || s.ownerId !== 'ancient')
      );
      const isStructure = item.itemType === 'orbital' || item.itemType === 'monolith';
      if (hasEnemies && isStructure) {
        return { valid: false, error: `Cannot build structures (${item.itemType}) in sector ${item.sectorId} while enemy ships are present.` };
      }

      if (item.itemType in queuedShips) {
        const st = item.itemType as ShipType;
        queuedShips[st]++;
      }
    }

    if (item.itemType === 'orbital') {
      if (!player.techTrack.researched.some((t) => t.id === 'orbital')) {
        return { valid: false, error: 'Must research Orbital tech before building Orbitals.' };
      }
      if (sector.structures?.orbital || sector.hasOrbital || sector.planets.some((p) => p.isOrbital)) {
        return {
          valid: false,
          error: `Sector ${sector.sectorNumber} already contains an Orbital structure (maximum 1 per sector).`,
        };
      }
      if (queuedOrbitalSectors.has(sector.id)) {
        return {
          valid: false,
          error: `Cannot construct multiple Orbitals in Sector ${sector.sectorNumber} in the same action.`,
        };
      }
      queuedOrbitalSectors.add(sector.id);
    }

    if (item.itemType === 'monolith') {
      if (!player.techTrack.researched.some((t) => t.id === 'monolith')) {
        return { valid: false, error: 'Must research Monolith tech before building Monoliths.' };
      }
      if (sector.structures?.monolith || sector.hasMonolith) {
        return {
          valid: false,
          error: `Sector ${sector.sectorNumber} already contains a Monolith (maximum 1 per sector).`,
        };
      }
      if (queuedMonolithSectors.has(sector.id)) {
        return {
          valid: false,
          error: `Cannot construct multiple Monoliths in Sector ${sector.sectorNumber} in the same action.`,
        };
      }
      queuedMonolithSectors.add(sector.id);
    }

    const baseBuildCost = getBaseBuildItemCost(player, item.itemType, isUpgradeBuild);
    const msBuildDiscount = getMinorSpeciesBuildDiscount(player, item.itemType);
    const cost = Math.max(0, baseBuildCost - msBuildDiscount);
    totalMaterialsCost += cost;
  }

  for (const st of Object.keys(queuedShips) as ShipType[]) {
    if (queuedShips[st] > 0 && currentShips[st] + queuedShips[st] > SHIP_LIMITS[st]) {
      return {
        valid: false,
        error: `Cannot build ${st}: reached maximum limit of ${SHIP_LIMITS[st]} (${currentShips[st]} currently in service).`,
      };
    }
  }

  if (player.resources.materials < totalMaterialsCost) {
    return {
      valid: false,
      error: `Insufficient materials. Required: ${totalMaterialsCost}, Available: ${player.resources.materials}.`,
    };
  }
  return { valid: true };
}

function applyBuildItems(
  newState: GameState,
  player: PlayerState,
  items: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith'; upgradeFromShipId?: string; createdShipId?: string }[],
  addLog: (msg: string, type?: GameLogEntry['type']) => void,
  logPrefix: string = ''
): void {
  const isExiles = player.faction.id === 'the_exiles';
  for (const item of items) {
    const sector = newState.sectors.find((s) => s.id === item.sectorId)!;
    const isUpgradeBuild = Boolean(item.upgradeFromShipId);
    const baseBuildCost = getBaseBuildItemCost(player, item.itemType, isUpgradeBuild);
    const msBuildDiscount = getMinorSpeciesBuildDiscount(player, item.itemType);
    const cost = Math.max(0, baseBuildCost - msBuildDiscount);

    player.resources.materials -= cost;

    if (isUpgradeBuild && item.upgradeFromShipId) {
      const targetShipIdx = sector.ships.findIndex(
        (s) => s.id === item.upgradeFromShipId && s.ownerId === player.id
      );
      if (targetShipIdx !== -1) {
        const targetShip = sector.ships[targetShipIdx]!;
        const oldType = targetShip.type;
        sector.ships[targetShipIdx] = {
          ...targetShip,
          type: item.itemType as ShipType,
        };
        addLog(
          `🔧 ${logPrefix}${player.name} field-upgraded ${oldType.toUpperCase()} in Sector ${sector.sectorNumber} to ${item.itemType.toUpperCase()} for ${cost} Materials.`,
          'action'
        );
      }
    } else if (item.itemType === 'monolith') {
      sector.structures = sector.structures || {};
      sector.structures.monolith = true;
      sector.hasMonolith = true;
      addLog(`🏗️ ${logPrefix}${player.name} built a Monolith in Sector ${sector.sectorNumber} for ${cost} Materials.`, 'action');
    } else if (item.itemType === 'orbital') {
      sector.structures = sector.structures || {};
      sector.structures.orbital = true;
      sector.hasOrbital = true;
      sector.planets.push({
        id: `orbital_${sector.id}_${Date.now()}`,
        resource: 'science',
        isAdvanced: false,
        isOrbital: true,
      });
      if (isExiles) {
        sector.ships.push({
          id: item.createdShipId || `ship_${player.id}_orbital_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
          ownerId: player.id,
          type: 'orbital',
          damage: 0,
        });
      }
      addLog(`🛰️ ${logPrefix}${player.name} built an Orbital in Sector ${sector.sectorNumber} for ${cost} Materials.`, 'action');
    } else {
      sector.ships.push({
        id: item.createdShipId || `ship_${player.id}_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        ownerId: player.id,
        type: item.itemType as ShipType,
        damage: 0,
      });
      addLog(`🚀 ${logPrefix}${player.name} constructed a ${item.itemType.toUpperCase()} in Sector ${sector.sectorNumber} for ${cost} Materials.`, 'action');
    }
  }
}

export function isRaidFaction(factionId?: string): boolean {
  return factionId === 'the_horde' || factionId === 'heralds_of_ragnarok';
}

export function isRegroupFaction(factionId?: string): boolean {
  return factionId === 'heralds_of_ragnarok';
}

export function isDreadNoughtFaction(factionId?: string): boolean {
  return factionId === 'jotunn';
}

function hasJotunnCrossBonus(bonus?: UpgradeAction['dreadnoughtBonus']): boolean {
  return Boolean(bonus && (bonus.build || bonus.upgrade || (bonus.move && bonus.move.length > 0)));
}

function applyBlueprintSlotToBlueprint(
  bp: ShipBlueprint,
  up: { slotIndex: number; partId: string | null; isExternal?: boolean }
): ShipBlueprint {
  const simBp: ShipBlueprint = {
    ...bp,
    slots: [...bp.slots],
    externalParts: bp.externalParts ? [...bp.externalParts] : undefined,
  };
  const part = up.partId ? SHIP_PARTS[up.partId] || null : null;
  if (up.isExternal || up.slotIndex === -1) {
    simBp.externalParts = part ? [part] : [];
  } else {
    simBp.slots[up.slotIndex] = part;
  }
  return simBp;
}

function validateDreadnoughtBonusUpgrade(
  player: PlayerState,
  up: NonNullable<NonNullable<UpgradeAction['dreadnoughtBonus']>['upgrade']>,
  expansions: string[]
): { valid: boolean; error?: string; simulatedPlayer?: PlayerState } {
  if (up.shipType !== 'dreadnought') {
    return { valid: false, error: 'Dread Nought special upgrade may only target your Dreadnought blueprint.' };
  }
  const bp = player.blueprints.dreadnought;
  if (!bp) {
    return { valid: false, error: 'Dreadnought blueprint not found.' };
  }
  if (up.partId !== null && !SHIP_PARTS[up.partId]) {
    return { valid: false, error: `Unknown ship part ${up.partId}.` };
  }
  if (!up.isExternal && up.slotIndex !== -1 && (up.slotIndex < 0 || up.slotIndex >= bp.maxSlots)) {
    return { valid: false, error: `Invalid slot index ${up.slotIndex} for Dreadnought.` };
  }
  const part = up.partId ? SHIP_PARTS[up.partId]! : null;
  let resolvedPart = part;
  if (up.isExternal || up.slotIndex === -1) {
    if (part && part.id !== 'muon_source') {
      return { valid: false, error: `${part.name} cannot be placed outside the blueprint grid.` };
    }
    const currentPartId = bp.externalParts && bp.externalParts.length > 0 ? bp.externalParts[0].id : null;
    if (currentPartId === up.partId) {
      return { valid: false, error: 'Dread Nought upgrade must modify a Dreadnought blueprint slot.' };
    }
  } else {
    const outcome = resolveUpgradeSlotChange(
      player.faction.id,
      'dreadnought',
      up.slotIndex,
      bp.slots[up.slotIndex] || null,
      up.partId,
      expansions
    );
    if (!outcome.valid) {
      return { valid: false, error: outcome.error };
    }
    if (!outcome.isModified) {
      return { valid: false, error: 'Dread Nought upgrade must modify a Dreadnought blueprint slot.' };
    }
    resolvedPart = outcome.resolvedPart;
  }
  const simBp = applyBlueprintSlotToBlueprint(bp, { ...up, partId: resolvedPart?.id || null });
  const stats = calculateBlueprintStats(simBp, expansions);
  if (!stats.isValid) {
    return { valid: false, error: `Illegal DREADNOUGHT blueprint: ${stats.errors.join(' ')}` };
  }
  return {
    valid: true,
    simulatedPlayer: {
      ...player,
      blueprints: {
        ...player.blueprints,
        dreadnought: simBp,
      },
    },
  };
}

function applyDreadnoughtBonusUpgrade(
  player: PlayerState,
  up: NonNullable<NonNullable<UpgradeAction['dreadnoughtBonus']>['upgrade']>,
  addLog: (msg: string, type?: GameLogEntry['type']) => void
): void {
  const bp = player.blueprints.dreadnought!;
  const part = up.partId ? SHIP_PARTS[up.partId] || null : null;
  if (up.isExternal || up.slotIndex === -1) {
    const oldPart = bp.externalParts && bp.externalParts.length > 0 ? bp.externalParts[0] : null;
    bp.externalParts = part ? [part] : [];
    if (part && oldPart) {
      addLog(`🛠️ Dread Nought (+1 UPG): ${player.name} installed ${part.name} on DREADNOUGHT (replaced ${oldPart.name}).`, 'action');
    } else if (part) {
      addLog(`🛠️ Dread Nought (+1 UPG): ${player.name} installed ${part.name} on DREADNOUGHT (external).`, 'action');
    } else if (oldPart) {
      addLog(`🛠️ Dread Nought (+1 UPG): ${player.name} removed ${oldPart.name} from DREADNOUGHT (external).`, 'action');
    }
  } else {
    const oldPart = bp.slots[up.slotIndex] || null;
    const outcome = resolveUpgradeSlotChange(
      player.faction.id,
      'dreadnought',
      up.slotIndex,
      oldPart,
      up.partId
    );
    const resolvedPart = outcome.resolvedPart;
    bp.slots[up.slotIndex] = resolvedPart;
    if (outcome.isFreeRemoval) {
      if (resolvedPart && oldPart) {
        addLog(`🛠️ Dread Nought (+1 UPG): ${player.name} removed ${oldPart.name} from DREADNOUGHT (restored ${resolvedPart.name}).`, 'action');
      } else if (oldPart) {
        addLog(`🛠️ Dread Nought (+1 UPG): ${player.name} removed ${oldPart.name} from DREADNOUGHT.`, 'action');
      }
    } else if (resolvedPart && oldPart) {
      addLog(`🛠️ Dread Nought (+1 UPG): ${player.name} installed ${resolvedPart.name} on DREADNOUGHT (replaced ${oldPart.name}).`, 'action');
    } else if (resolvedPart) {
      addLog(`🛠️ Dread Nought (+1 UPG): ${player.name} installed ${resolvedPart.name} on DREADNOUGHT (Slot ${up.slotIndex + 1}).`, 'action');
    } else if (oldPart) {
      addLog(`🛠️ Dread Nought (+1 UPG): ${player.name} removed ${oldPart.name} from DREADNOUGHT.`, 'action');
    }
  }
  if (up.partId && player.unlockedAncientParts && player.unlockedAncientParts.includes(up.partId)) {
    player.unlockedAncientParts = player.unlockedAncientParts.filter((pid) => pid !== up.partId);
  }
}

function validateDreadnoughtOnlyMoves(
  effectiveState: GameState,
  playerId: string,
  moves: MoveStep[]
): { valid: boolean; error?: string } {
  const shipTypeMap = new Map<string, ShipType>();
  for (const s of effectiveState.sectors) {
    for (const sh of s.ships) {
      if (sh.ownerId === playerId) {
        shipTypeMap.set(sh.id, sh.type);
      }
    }
  }
  for (const m of moves) {
    const st = shipTypeMap.get(m.shipId);
    if (!st) {
      return { valid: false, error: `Ship ${m.shipId} not found for Dread Nought Move.` };
    }
    if (st !== 'dreadnought') {
      return { valid: false, error: 'Dread Nought special Move activation may only move Dreadnought ships.' };
    }
  }
  return { valid: true };
}

function validateJotunnDreadnoughtBonusCommon(
  player: PlayerState,
  bonus: NonNullable<UpgradeAction['dreadnoughtBonus']>,
  primaryType: 'UPGRADE' | 'BUILD' | 'MOVE',
  isPassed: boolean,
  pulsarSectorId?: string
): { valid: boolean; error?: string } {
  if (!isDreadNoughtFaction(player.faction.id)) {
    return { valid: false, error: 'Only Jotunn may use the Dread Nought special activation.' };
  }
  if (isPassed || pulsarSectorId) {
    return { valid: false, error: 'Dread Nought special activation is only available on a full action (not Reaction or Pulsar).' };
  }
  const count =
    (bonus.build ? 1 : 0) +
    (bonus.upgrade ? 1 : 0) +
    (bonus.move && bonus.move.length > 0 ? 1 : 0);
  if (count > 1) {
    return { valid: false, error: 'Dread Nought grants only 1 special activation per action.' };
  }
  if (primaryType === 'BUILD' && bonus.build) {
    return { valid: false, error: 'To build a 2nd item, include it directly in BUILD items rather than dreadnoughtBonus.build.' };
  }
  if (primaryType === 'UPGRADE' && bonus.upgrade) {
    return { valid: false, error: 'To upgrade a 2nd slot, include it directly in UPGRADE upgrades rather than dreadnoughtBonus.upgrade.' };
  }
  if (primaryType === 'MOVE' && bonus.move && bonus.move.length > 0) {
    return { valid: false, error: 'To move a 2nd ship, include it directly in MOVE moves rather than dreadnoughtBonus.move.' };
  }
  return { valid: true };
}

/**
 * Returns a non-mutating preview GameState with staged Build items applied
 * so Move planning, UI pinning checks, and validation reflect newly constructed ships.
 */
export function applyBuildItemsToPreviewState(
  state: GameState,
  playerId: string,
  items: { sectorId: string; itemType: ShipType | 'orbital' | 'monolith'; upgradeFromShipId?: string; createdShipId?: string }[]
): GameState {
  if (!items || items.length === 0) return state;
  const affectedSectorIds = new Set(items.map((it) => it.sectorId));
  const previewState: GameState = {
    ...state,
    players: state.players.map((p) =>
      p.id === playerId
        ? {
            ...p,
            resources: { ...p.resources },
          }
        : p
    ),
    sectors: state.sectors.map((s) =>
      affectedSectorIds.has(s.id)
        ? {
            ...s,
            ships: s.ships.map((sh) => ({ ...sh })),
            planets: s.planets.map((pl) => ({ ...pl })),
            structures: s.structures ? { ...s.structures } : undefined,
          }
        : s
    ),
  };
  const previewPlayer = previewState.players.find((p) => p.id === playerId);
  if (!previewPlayer || !validateBuildItems(previewState, previewPlayer, items).valid) {
    return state;
  }
  applyBuildItems(previewState, previewPlayer, items, () => {});
  return previewState;
}

/**
 * Convenience wrapper for a single staged Raid Build item preview.
 */
export function applyRaidBuildToPreviewState(
  state: GameState,
  playerId: string,
  raidBuild: NonNullable<MoveAction['raidBuild']>
): GameState {
  return applyBuildItemsToPreviewState(state, playerId, [raidBuild]);
}

function validateMovePlan(
  state: GameState,
  effectiveMoveState: GameState,
  player: PlayerState,
  moves: MoveStep[],
  maxMoveActivations: number,
  limitExceededMessage?: string
): { valid: boolean; error?: string } {
  if (!moves || moves.length === 0) {
    return { valid: false, error: 'Must specify at least one ship movement.' };
  }
  const hasWormholeGen = playerHasWormholeGenerator(player);

  // 1. Build a map of all ships currently in sectors with their blueprint driveSpeed and Jump Drive
  const shipMap = new Map<
    string,
    { ship: SectorShip; currentSectorId: string; driveSpeed: number; hasJumpDrive: boolean }
  >();
  for (const s of effectiveMoveState.sectors) {
    for (const ship of s.ships) {
      if (ship.ownerId === player.id) {
        const bp = player.blueprints[ship.type];
        const stats = bp ? calculateBlueprintStats(bp) : null;
        const driveSpeed = stats ? stats.totalDriveSpeed : 1;
        const hasJumpDrive = Boolean(stats?.hasJumpDrive || bp?.slots.some((sl) => sl?.id === 'jump_drive' || sl?.isJumpDrive));
        shipMap.set(ship.id, { ship: { ...ship }, currentSectorId: s.id, driveSpeed, hasJumpDrive });
      }
    }
  }

  // 2. Group steps into activations
  interface MoveActivationGroup {
    activationIndex: number;
    shipId: string;
    steps: MoveStep[];
  }
  const activations: MoveActivationGroup[] = [];

  const hasExplicitIndices = moves.every((m) => m.activationIndex !== undefined);
  if (hasExplicitIndices) {
    const grouped = new Map<number, MoveStep[]>();
    for (const m of moves) {
      const list = grouped.get(m.activationIndex!) || [];
      list.push(m);
      grouped.set(m.activationIndex!, list);
    }
    const sortedEntries = Array.from(grouped.entries()).sort(([a], [b]) => a - b);
    for (const [idx, steps] of sortedEntries) {
      const firstShip = steps[0]!.shipId;
      if (steps.some((s) => s.shipId !== firstShip)) {
        return { valid: false, error: 'A single move activation can only move one ship.' };
      }
      activations.push({ activationIndex: idx, shipId: firstShip, steps });
    }
  } else {
    // Automatic grouping for consecutive steps of the same ship up to driveSpeed + jump
    let currentAct: MoveActivationGroup | null = null;
    for (const m of moves) {
      const shipInfo = shipMap.get(m.shipId);
      const maxSpeed = shipInfo ? shipInfo.driveSpeed + (shipInfo.hasJumpDrive ? 1 : 0) : 1;
      if (currentAct && currentAct.shipId === m.shipId && currentAct.steps.length < maxSpeed) {
        currentAct.steps.push(m);
      } else {
        currentAct = {
          activationIndex: activations.length,
          shipId: m.shipId,
          steps: [m],
        };
        activations.push(currentAct);
      }
    }
  }

  if (activations.length > maxMoveActivations) {
    return {
      valid: false,
      error:
        limitExceededMessage ||
        `Cannot make more than ${maxMoveActivations} ship movements (move activations) in a single Move action (attempted ${activations.length}).`,
    };
  }
  if (
    maxMoveActivations === 2 &&
    player.faction.id === 'the_sentinels' &&
    (player.hasPassed || state.passedPlayerIds.includes(player.id))
  ) {
    const nonStarbaseActCount = activations.filter(
      (a) => shipMap.get(a.shipId)?.ship.type !== 'starbase'
    ).length;
    const reactCheck = validateReactWithStarbaseBonus('Move', activations.length, nonStarbaseActCount);
    if (!reactCheck.valid) return reactCheck;
  }

  // 3. Validate paths, drive speed limits, and pinning
  const pinnedShips = new Set<string>();
  const peacefulWithAncients = coexistsPeacefullyWithNeutralAncients(player);

  const simSectorShips = new Map<string, { id: string; ownerId: string; type: string; subsector?: 1 | 2 | 3 }[]>();
  for (const s of effectiveMoveState.sectors) {
    simSectorShips.set(s.id, s.ships.map((sh) => ({ id: sh.id, ownerId: sh.ownerId, type: sh.type, subsector: sh.subsector })));
  }

  const getHostilesInSec = (
    sec: SectorTile,
    shipsList: { id: string; ownerId: string; type: string; subsector?: 1 | 2 | 3 }[],
    subsector?: 1 | 2 | 3
  ) => {
    const targetSub = subsector ?? 1;
    const filteredList = sec.isNebula ? shipsList.filter((s) => (s.subsector ?? 1) === targetSub) : shipsList;
    let ancients = sec.isNebula
      ? filteredList.filter((s) => s.ownerId === 'ancient').length
      : Math.max(
          sec.ancientsCount || 0,
          filteredList.filter((s) => s.ownerId === 'ancient').length
        );
    if (peacefulWithAncients) ancients = 0;
    const gcdsShips = filteredList.filter((s) => s.ownerId === 'gcds' || s.type === 'gcds').length;
    const gcdsCount = sec.hasGCDS && !sec.isNebula && gcdsShips === 0 ? 1 : gcdsShips;
    const guardianShips = filteredList.filter((s) => s.ownerId === 'guardian' || s.type === 'guardian').length;
    const otherPlayerShips = filteredList.filter(
      (s) => s.ownerId !== player.id && s.ownerId !== 'ancient' && s.ownerId !== 'gcds' && s.ownerId !== 'guardian'
    ).length;
    return ancients + gcdsCount + guardianShips + otherPlayerShips;
  };

  for (const act of activations) {
    const shipInfo = shipMap.get(act.shipId);
    if (!shipInfo) {
      return { valid: false, error: `Ship ${act.shipId} not found or not owned by player.` };
    }
    const maxMoves = shipInfo.driveSpeed + (shipInfo.hasJumpDrive ? 1 : 0);
    if (maxMoves <= 0) {
      return { valid: false, error: `${shipInfo.ship.type} has Drive Speed 0 and cannot move.` };
    }
    if (act.steps.length > maxMoves) {
      return {
        valid: false,
        error: `Ship ${shipInfo.ship.type} attempted to move ${act.steps.length} hexes in one activation, but its engine only has Drive Speed ${shipInfo.driveSpeed}.`,
      };
    }
    if (pinnedShips.has(act.shipId)) {
      return { valid: false, error: `Ship ${shipInfo.ship.type} is pinned by hostile forces and cannot move further.` };
    }

    const originSecId = shipInfo.currentSectorId;
    const originSec = effectiveMoveState.sectors.find((s) => s.id === originSecId);
    if (originSec) {
      const shipsInOrigin = simSectorShips.get(originSecId) || [];
      const hasLiveGcds = !originSec.isNebula && (originSec.hasGCDS || shipsInOrigin.some((s) => s.ownerId === 'gcds' || s.type === 'gcds'));
      if (hasLiveGcds) {
        return {
          valid: false,
          error: `Ship ${shipInfo.ship.type} is pinned in Sector ${originSec.sectorNumber} by the Galactic Center Defense System (GCDS) and cannot move.`,
        };
      }
      const shipSub = shipInfo.ship.subsector ?? 1;
      const friendlyCount = originSec.isNebula
        ? shipsInOrigin.filter((s) => s.ownerId === player.id && (s.subsector ?? 1) === shipSub).length
        : shipsInOrigin.filter((s) => s.ownerId === player.id).length;
      const hostiles = getHostilesInSec(originSec, shipsInOrigin, shipSub);
      const hasCloaking = player.techTrack.researched.some((t) => t.id === 'cloaking_device');
      const pinningThreshold = hasCloaking ? friendlyCount * 2 : friendlyCount;
      if (hostiles > 0 && hostiles >= pinningThreshold) {
        return {
          valid: false,
          error: originSec.isNebula
            ? `Ship ${shipInfo.ship.type} is pinned in Subsector ${shipSub} of Nebula Sector ${originSec.sectorNumber} (friendly ships: ${friendlyCount}, hostile ships: ${hostiles}) and cannot move.`
            : `Ship ${shipInfo.ship.type} is pinned in Sector ${originSec.sectorNumber} (friendly ships: ${friendlyCount}, hostile ships: ${hostiles}) and cannot move.`,
        };
      }
    }

    let usedJumpInAct = false;
    for (let sIdx = 0; sIdx < act.steps.length; sIdx++) {
      const step = act.steps[sIdx]!;
      if (pinnedShips.has(act.shipId)) {
        return { valid: false, error: `Ship ${shipInfo.ship.type} was pinned by hostile forces upon entering and cannot take further movement steps.` };
      }
      if (shipInfo.currentSectorId !== step.fromSectorId) {
        return {
          valid: false,
          error: `Ship is currently in Sector ${shipInfo.currentSectorId}, cannot move from ${step.fromSectorId}.`,
        };
      }

      const fromSec = effectiveMoveState.sectors.find((s) => s.id === step.fromSectorId);
      const toSec = effectiveMoveState.sectors.find((s) => s.id === step.toSectorId);
      if (!fromSec || !toSec) {
        return { valid: false, error: 'Sector not found for movement.' };
      }
      if (shipInfo.ship.type === 'starbase') {
        if (player.faction.id !== 'the_sentinels') {
          return { valid: false, error: 'Starbases are immobile and cannot move.' };
        }
        if (fromSec.discOwner !== player.id || toSec.discOwner !== player.id) {
          return {
            valid: false,
            error: `Mobile Monasteries (The Sentinels): Starbases may only move between sectors you control (Sector ${fromSec.sectorNumber} → Sector ${toSec.sectorNumber}).`,
          };
        }
      }
      const isInternalNebulaMove = fromSec.id === toSec.id && fromSec.isNebula;
      const isConnected = isInternalNebulaMove || areSectorsConnected(fromSec, toSec, hasWormholeGen, state.warpedUniverse?.conduits);
      if (!isConnected) {
        const areAdjacent = getEdgeBetween(fromSec.coord, toSec.coord) !== null;
        if (shipInfo.hasJumpDrive && !usedJumpInAct && areAdjacent) {
          usedJumpInAct = true;
        } else if (shipInfo.hasJumpDrive && usedJumpInAct && areAdjacent) {
          return {
            valid: false,
            error: `Ship ${shipInfo.ship.type} already used its 1 Jump Drive move in this activation. Further movement requires connected wormholes.`,
          };
        } else if (!areAdjacent) {
          return {
            valid: false,
            error: `Sector ${fromSec.sectorNumber} and Sector ${toSec.sectorNumber} are not adjacent.`,
          };
        } else {
          return {
            valid: false,
            error: `Wormhole does not connect Sector ${fromSec.sectorNumber} and Sector ${toSec.sectorNumber}.`,
          };
        }
      }

      if (fromSec.isNebula && fromSec.id !== toSec.id) {
        const exitEdge = getEdgeBetween(fromSec.coord, toSec.coord);
        if (exitEdge !== null) {
          const allowedSub = getNebulaSubsectorForOuterEdge(exitEdge as HexEdge, fromSec.rotation || 0);
          const shipSub = shipInfo.ship.subsector ?? 1;
          if (allowedSub !== shipSub) {
            return {
              valid: false,
              error: `Ship is located in Subsector ${shipSub} of Nebula, but exit edge connects from Subsector ${allowedSub}. Must move between subsectors first.`,
            };
          }
        }
      }

      if (toSec.isBlackHole && sIdx < act.steps.length - 1) {
        return {
          valid: false,
          error: `Ship movement immediately terminates upon entering Black Hole Sector ${toSec.sectorNumber}.`,
        };
      }

      let targetSub = step.targetSubsector;
      if (toSec.isNebula && fromSec.id !== toSec.id) {
        const edgeFromTo = getEdgeBetween(fromSec.coord, toSec.coord);
        const entryEdge = edgeFromTo !== null ? ((edgeFromTo + 3) % 6) : 0;
        targetSub = getNebulaSubsectorForOuterEdge(entryEdge as HexEdge, toSec.rotation || 0);
      }

      const fromList = simSectorShips.get(fromSec.id) || [];
      const shipInFromIdx = fromList.findIndex((s) => s.id === act.shipId);
      if (shipInFromIdx >= 0) {
        const [moved] = fromList.splice(shipInFromIdx, 1);
        if (toSec.isNebula) {
          moved!.subsector = targetSub ?? (moved!.subsector || 1);
        } else {
          moved!.subsector = undefined;
        }
        const toList = simSectorShips.get(toSec.id) || [];
        toList.push(moved!);
        simSectorShips.set(toSec.id, toList);
      }
      shipInfo.currentSectorId = step.toSectorId;
      if (toSec.isNebula && targetSub) {
        shipInfo.ship.subsector = targetSub;
      }

      const shipsInTo = simSectorShips.get(toSec.id) || [];
      const finalTargetSub = toSec.isNebula ? (targetSub ?? shipInfo.ship.subsector ?? 1) : undefined;
      const hasLiveGcdsInTo = !toSec.isNebula && (toSec.hasGCDS || shipsInTo.some((s) => s.ownerId === 'gcds' || s.type === 'gcds'));
      const friendlyInTo = toSec.isNebula && finalTargetSub
        ? shipsInTo.filter((s) => s.ownerId === player.id && (s.subsector ?? 1) === finalTargetSub).length
        : shipsInTo.filter((s) => s.ownerId === player.id).length;
      const hostilesInTo = getHostilesInSec(toSec, shipsInTo, finalTargetSub);
      const hasCloakingInTo = player.techTrack.researched.some((t) => t.id === 'cloaking_device');
      const pinningThresholdInTo = hasCloakingInTo ? friendlyInTo * 2 : friendlyInTo;
      if (hasLiveGcdsInTo || (hostilesInTo > 0 && hostilesInTo >= pinningThresholdInTo)) {
        pinnedShips.add(act.shipId);
        if (sIdx < act.steps.length - 1) {
          return {
            valid: false,
            error: hasLiveGcdsInTo
              ? `Ship ${shipInfo.ship.type} was pinned by the Galactic Center Defense System (GCDS) upon entering Sector ${toSec.sectorNumber} and cannot take further movement steps.`
              : toSec.isNebula
              ? `Ship ${shipInfo.ship.type} was pinned by hostile forces upon entering Subsector ${finalTargetSub} of Nebula Sector ${toSec.sectorNumber} and cannot take further movement steps.`
              : `Ship ${shipInfo.ship.type} was pinned by hostile forces upon entering Sector ${toSec.sectorNumber} and cannot take further movement steps.`,
          };
        }
      }
    }
  }

  return { valid: true };
}

function executeMoveSteps(
  newState: GameState,
  player: PlayerState,
  moves: MoveStep[],
  addLog: (msg: string, type?: GameLogEntry['type']) => void,
  requireConfirmation?: boolean,
  logPrefix: string = ''
): void {
  const stepsByActivation: Record<number, MoveStep[]> = {};
  for (const step of moves) {
    const actIdx = step.activationIndex ?? 0;
    if (!stepsByActivation[actIdx]) {
      stepsByActivation[actIdx] = [];
    }
    stepsByActivation[actIdx]!.push(step);
  }

  const sortedActKeys = Object.keys(stepsByActivation)
    .map(Number)
    .sort((a, b) => a - b);
  for (const actIdx of sortedActKeys) {
    const actSteps = stepsByActivation[actIdx]!;
    for (const step of actSteps) {
      const fromSector = newState.sectors.find((s) => s.id === step.fromSectorId)!;
      const toSector = newState.sectors.find((s) => s.id === step.toSectorId)!;

      const shipIdx = fromSector.ships.findIndex((s) => s.id === step.shipId);
      if (shipIdx >= 0) {
        const [movedShip] = fromSector.ships.splice(shipIdx, 1);
        if (movedShip) {
          if (toSector.isBlackHole) {
            if (toSector.hasDiscovery && toSector.discoveryTile && !toSector.discoveryClaimed) {
              toSector.discoveryClaimed = true;
              enqueuePendingDiscovery(
                newState,
                buildPendingDiscoveryForPlayer(
                  newState.discoveryBag,
                  player,
                  toSector.id,
                  toSector.discoveryTile,
                  false
                )
              );
              addLog(`${logPrefix}${player.name}'s ${movedShip.type.toUpperCase()} entered Black Hole Sector ${toSector.sectorNumber} (${toSector.name}) and claimed the Discovery Tile!`);
            }

            const bhOutcome = evaluateBlackHoleEntry(newState.round);
            if (bhOutcome.immediate) {
              const legalReturnSectors = getLegalBlackHoleReturnSectors(toSector.sectorNumber, newState.sectors);
              const returnSecId = step.blackHoleReturnSectorId && legalReturnSectors.some((s) => s.id === step.blackHoleReturnSectorId)
                ? step.blackHoleReturnSectorId
                : (legalReturnSectors[0]?.id || fromSector.id);
              const returnSec = newState.sectors.find((s) => s.id === returnSecId) || fromSector;

              const bp = player.blueprints[movedShip.type as ShipType];
              const maxHull = bp ? calculateBlueprintStats(bp).totalHull : (movedShip.type === 'interceptor' ? 1 : 2);
              const totalDamage = (movedShip.damage || 0) + bhOutcome.damage;

              if (totalDamage >= maxHull) {
                player.graveyardShips = player.graveyardShips || [];
                player.graveyardShips.push({
                  ...movedShip,
                  damage: totalDamage,
                });
                addLog(
                  `💥 ${logPrefix}Black Hole anomaly: ${player.name}'s ${movedShip.type.toUpperCase()} rolled ${bhOutcome.face} (Star/Blank) and sustained ${bhOutcome.damage} damage! Hull breached (${totalDamage}/${maxHull} HP) - destroyed by gravitational shear before returning to board! (Bug 147)`,
                  'combat'
                );
              } else {
                returnSec.ships.push({
                  ...movedShip,
                  damage: totalDamage,
                });
                addLog(`🌀 ${logPrefix}Black Hole anomaly: ${player.name}'s ${movedShip.type.toUpperCase()} rolled ${bhOutcome.face} (Star/Blank)! Returned immediately to Sector ${returnSec.sectorNumber} with 1 damage!`);
              }
            } else {
              if (!newState.galacticEvents) {
                newState.galacticEvents = createGalacticEventsState(toSector.sectorNumber);
              }
              newState.galacticEvents.blackHoleDelayedShips.push({
                shipId: movedShip.id,
                ownerId: player.id,
                shipType: movedShip.type as ShipType,
                damage: 0,
                returnRound: bhOutcome.returnRound,
                blackHoleSectorNumber: toSector.sectorNumber,
                blackHoleSectorId: toSector.id,
              });
              addLog(`🌀 ${logPrefix}Black Hole anomaly: ${player.name}'s ${movedShip.type.toUpperCase()} rolled ${bhOutcome.face}! Trapped in spacetime; will emerge in Round ${bhOutcome.returnRound}.`);
            }
          } else if (toSector.isNebula) {
            if (fromSector.id === toSector.id) {
              const currentSub = movedShip.subsector || 1;
              const newSub = step.targetSubsector || (currentSub === 1 ? 2 : (currentSub === 2 ? 3 : 1));
              movedShip.subsector = newSub;
              toSector.ships.push(movedShip);
              addLog(`${logPrefix}${player.name} moved a ${movedShip.type.toUpperCase()} from Sector ${fromSector.sectorNumber} Sub ${currentSub} to Sector ${toSector.sectorNumber} Sub ${newSub}.`);
            } else {
              const edgeFromTo = getEdgeBetween(fromSector.coord, toSector.coord);
              const entryEdge = edgeFromTo !== null ? ((edgeFromTo + 3) % 6) : 0;
              const targetSub = getNebulaSubsectorForOuterEdge(entryEdge as HexEdge, toSector.rotation || 0);
              const fromSectorSub = fromSector.isNebula ? (movedShip.subsector || 1) : undefined;
              movedShip.subsector = targetSub;
              toSector.ships.push(movedShip);
              toSector.playerEntryOrder = toSector.playerEntryOrder || [];
              if (!toSector.playerEntryOrder.includes(player.id)) {
                toSector.playerEntryOrder.push(player.id);
              }
              addLog(`${logPrefix}${player.name} navigated a ${movedShip.type.toUpperCase()} from Sector ${fromSector.sectorNumber}${fromSectorSub ? ` Sub ${fromSectorSub}` : ''} to Sector ${toSector.sectorNumber} Sub ${targetSub}.`);
            }
          } else {
            const fromSub = fromSector.isNebula ? (movedShip.subsector || 1) : undefined;
            if (fromSector.isNebula) {
              movedShip.subsector = undefined;
            }
            toSector.ships.push(movedShip);
            toSector.playerEntryOrder = toSector.playerEntryOrder || [];
            if (!toSector.playerEntryOrder.includes(player.id)) {
              toSector.playerEntryOrder.push(player.id);
            }
            addLog(`${logPrefix}${player.name} navigated a ${movedShip.type.toUpperCase()} from Sector ${fromSector.sectorNumber}${fromSub ? ` Sub ${fromSub}` : ''} to Sector ${toSector.sectorNumber}.`);
          }
        }
      }
    }
  }

  const aggressionAllyIds = getMoveAggressionAllyIds(newState.sectors, player);
  if (!requireConfirmation && aggressionAllyIds.length > 0) {
    resolveAlliancesBreak(newState, player, aggressionAllyIds, addLog, false);
  }
}

/**
 * Call to Arms (The Horde): Gains 1/2/3 Materials when an Interceptor/Cruiser/Dreadnought
 * is destroyed in a sector not controlled by The Horde.
 */
export function applyHordeCallToArmsSalvage(
  state: GameState,
  sector: SectorTile,
  casualties: { type: string; ownerId: string }[],
  addLog?: (msg: string, type?: GameLogEntry['type']) => void
): void {
  for (const des of casualties) {
    const victimOwner = state.players.find((p) => p.id === des.ownerId);
    if (!victimOwner || victimOwner.faction.id !== 'the_horde') continue;
    if (sector.discOwner === victimOwner.id) continue;
    const bonus =
      des.type === 'interceptor'
        ? 1
        : des.type === 'cruiser'
        ? 2
        : des.type === 'dreadnought'
        ? 3
        : 0;
    if (bonus <= 0) continue;
    victimOwner.resources.materials += bonus;
    const msg = `🪨 Call to Arms: ${victimOwner.name} gained +${bonus} Material(s) after losing a ${des.type.toUpperCase()} in uncontrolled Sector ${sector.sectorNumber}.`;
    if (addLog) {
      addLog(msg, 'combat');
    } else {
      state.log.unshift({
        id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        playerId: victimOwner.id,
        message: msg,
        type: 'combat',
      });
    }
  }
}

/**
 * Selects the optimal Reputation Tile action when Auto Reputation Selection is enabled:
 * picks the highest VP drawn tile, keeps it if an empty slot exists, otherwise replaces
 * the lowest-value Reputation Tile on track only if the new tile has strictly higher VP.
 */
export function selectAutoReputationDecision(
  player: Pick<PlayerState, 'faction' | 'reputationTiles' | 'reputationBattleOutcomes' | 'ambassadorTiles'>,
  drawnTiles: number[],
  isBattleWin?: boolean
): { selectedTileIndex?: number; replaceTrackIndex?: number } {
  if (!drawnTiles || drawnTiles.length === 0) return {};

  let bestIdx = 0;
  for (let i = 1; i < drawnTiles.length; i++) {
    if (drawnTiles[i]! > drawnTiles[bestIdx]!) {
      bestIdx = i;
    }
  }

  const bestTileVp = drawnTiles[bestIdx]!;
  const maxRepTiles = getMaxReputationTilesForPlayer(player as PlayerState);
  const currentRepTiles = player.reputationTiles || [];

  if (currentRepTiles.length < maxRepTiles) {
    return { selectedTileIndex: bestIdx };
  }

  if (currentRepTiles.length === 0) {
    return {};
  }

  let minTrackIdx = 0;
  let minExistingVp = getReputationTileEffectiveVP(player, currentRepTiles[0]!, 0);
  for (let i = 1; i < currentRepTiles.length; i++) {
    const val = getReputationTileEffectiveVP(player, currentRepTiles[i]!, i);
    if (val < minExistingVp) {
      minExistingVp = val;
      minTrackIdx = i;
    }
  }

  const isKurita = player.faction.id === 'kurita_prefecture';
  const newEffectiveVp = isKurita
    ? bestTileVp + (isBattleWin ? 1 : -1)
    : bestTileVp;

  if (newEffectiveVp > minExistingVp) {
    return { selectedTileIndex: bestIdx, replaceTrackIndex: minTrackIdx };
  }

  return {};
}

function applyClaimReputationTileChoice(
  newState: GameState,
  player: PlayerState,
  selectedTileIndex: number | undefined,
  replaceTrackIndex: number | undefined,
  addLog: (message: string, type?: GameLogEntry['type'], playerIdOverride?: string) => void
): void {
  const pending = newState.pendingReputationDraw;
  if (!pending) return;
  const drawnTiles = [...pending.drawnTiles];

  if (
    selectedTileIndex !== undefined &&
    selectedTileIndex >= 0 &&
    selectedTileIndex < drawnTiles.length
  ) {
    const keptTile = drawnTiles.splice(selectedTileIndex, 1)[0]!;
    const maxRepTiles = getMaxReputationTilesForPlayer(player);

    // Honour the Victorious (+1/-1 VP per battle win/loss) is exclusive to Kurita Prefecture
    const isKurita = player.faction.id === 'kurita_prefecture';
    const battleOutcome: 'win' | 'loss' | undefined = isKurita
      ? pending.isBattleWin
        ? 'win'
        : 'loss'
      : undefined;
    if (isKurita) {
      player.reputationBattleOutcomes = player.reputationBattleOutcomes || [];
      while (player.reputationBattleOutcomes.length < player.reputationTiles.length) {
        player.reputationBattleOutcomes.push('loss');
      }
    }
    const honourTag = isKurita
      ? battleOutcome === 'win'
        ? ` (+1 Honour Win Dmg Cube = ${keptTile + 1} VP)`
        : ` (-1 Honour Loss = ${keptTile - 1} VP)`
      : '';

    if (
      player.reputationTiles.length >= maxRepTiles &&
      replaceTrackIndex !== undefined &&
      replaceTrackIndex >= 0 &&
      replaceTrackIndex < player.reputationTiles.length
    ) {
      const [oldTile] = player.reputationTiles.splice(replaceTrackIndex, 1);
      if (isKurita && player.reputationBattleOutcomes) {
        player.reputationBattleOutcomes.splice(replaceTrackIndex, 1);
      }
      if (oldTile !== undefined) {
        newState.reputationBag.push(oldTile);
      }
      player.reputationTiles.push(keptTile);
      if (isKurita && battleOutcome && player.reputationBattleOutcomes) {
        player.reputationBattleOutcomes.push(battleOutcome);
      }
      addLog(
        `${player.name} placed a ${keptTile} VP Reputation Tile on their track${honourTag} (replaced ${oldTile} VP).`,
        'combat',
        player.id
      );
    } else if (player.reputationTiles.length < maxRepTiles) {
      player.reputationTiles.push(keptTile);
      if (isKurita && battleOutcome && player.reputationBattleOutcomes) {
        player.reputationBattleOutcomes.push(battleOutcome);
      }
      addLog(`${player.name} placed a ${keptTile} VP Reputation Tile on their track${honourTag}.`, 'combat', player.id);
    } else {
      newState.reputationBag.push(keptTile);
      addLog(
        `${player.name} returned the drawn ${keptTile} VP Reputation Tile to the bag (track is full).`,
        'combat',
        player.id
      );
    }
  } else {
    addLog(`${player.name} declined to keep a Reputation Tile.`, 'combat', player.id);
  }

  for (const t of drawnTiles) {
    newState.reputationBag.push(t);
  }
  newState.reputationBag.sort(() => Math.random() - 0.5);

  if (newState.pendingReputationDrawQueue && newState.pendingReputationDrawQueue.length > 0) {
    newState.pendingReputationDraw = newState.pendingReputationDrawQueue.shift()!;
  } else {
    newState.pendingReputationDraw = null;
    newState.pendingReputationDrawQueue = [];
  }
}

/**
 * Resolves the Combat Planner toggles for a player in a given sector
 * (uses the sector's snapshotted plan if materialized, otherwise falls back to defaults).
 */
export function getEffectiveCombatPlan(
  state: Pick<GameState, 'combatPlans' | 'combatPlanDefaults'>,
  playerId: string,
  sectorId: string
): { autoResolve: boolean; autoReputation: boolean } {
  const baseSectorId = sectorId.replace(/_sub_[123]$/, '');
  const sec = state.combatPlans?.[playerId]?.[baseSectorId];
  if (sec) {
    return {
      autoResolve: Boolean(sec.autoResolve),
      autoReputation: Boolean(sec.autoReputation),
    };
  }
  const def = state.combatPlanDefaults?.[playerId];
  return {
    autoResolve: Boolean(def?.autoResolve),
    autoReputation: Boolean(def?.autoReputation),
  };
}

/**
 * Copies a player's current `combatPlanDefaults` into `combatPlans[playerId][sectorId]`
 * once when a new combat first appears, and prunes stale plans whose combat & reputation finished.
 * Existing sector plans remain completely independent of any later default changes.
 */
export function syncNewCombatPlansFromDefaults(state: GameState): void {
  const queue = getUpcomingCombatQueue(state);
  const queueParticipantsBySector = new Map<string, Set<string>>();
  for (const item of queue) {
    queueParticipantsBySector.set(item.sectorId, new Set(item.participantPlayerIds));
  }

  const pendingRepSectorsByPlayer = new Map<string, Set<string>>();
  const repDraws = [
    ...(state.pendingReputationDraw ? [state.pendingReputationDraw] : []),
    ...(state.pendingReputationDrawQueue || []),
  ];
  for (const r of repDraws) {
    const baseSecId = r.sectorId.replace(/_sub_[123]$/, '');
    if (!pendingRepSectorsByPlayer.has(r.playerId)) {
      pendingRepSectorsByPlayer.set(r.playerId, new Set());
    }
    pendingRepSectorsByPlayer.get(r.playerId)!.add(baseSecId);
  }

  const activeCombatSecId = state.activeCombat?.sectorId;
  const conquestSecId = state.pendingCombatConquest?.sectorId;

  if (state.combatPlans) {
    for (const pId of Object.keys(state.combatPlans)) {
      const pMap = state.combatPlans[pId];
      if (!pMap) continue;
      for (const secId of Object.keys(pMap)) {
        const stillInQueue = Boolean(queueParticipantsBySector.get(secId)?.has(pId));
        const stillHasRep = Boolean(pendingRepSectorsByPlayer.get(pId)?.has(secId));
        const stillOngoing = secId === activeCombatSecId || secId === conquestSecId;
        if (!stillInQueue && !stillHasRep && !stillOngoing) {
          delete pMap[secId];
        }
      }
      if (Object.keys(pMap).length === 0) {
        delete state.combatPlans[pId];
      }
    }
    if (Object.keys(state.combatPlans).length === 0) {
      state.combatPlans = undefined;
    }
  }

  for (const item of queue) {
    for (const pId of item.participantPlayerIds) {
      if (!state.combatPlans) state.combatPlans = {};
      if (!state.combatPlans[pId]) state.combatPlans[pId] = {};
      if (!state.combatPlans[pId]![item.sectorId]) {
        const def = state.combatPlanDefaults?.[pId];
        state.combatPlans[pId]![item.sectorId] = {
          autoResolve: Boolean(def?.autoResolve),
          autoReputation: Boolean(def?.autoReputation),
          updatedAt: Date.now(),
        };
      }
    }
  }
}

function processAutoReputationDraws(
  newState: GameState,
  addLog: (message: string, type?: GameLogEntry['type'], playerIdOverride?: string) => void
): void {
  while (newState.pendingReputationDraw) {
    const pending = newState.pendingReputationDraw;
    if (!getEffectiveCombatPlan(newState, pending.playerId, pending.sectorId).autoReputation) {
      break;
    }
    const repPlayer = newState.players.find((p) => p.id === pending.playerId);
    if (!repPlayer) break;

    const decision = selectAutoReputationDecision(repPlayer, pending.drawnTiles, pending.isBattleWin);
    applyClaimReputationTileChoice(
      newState,
      repPlayer,
      decision.selectedTileIndex,
      decision.replaceTrackIndex,
      addLog
    );
  }
}

export function validateAction(state: GameState, action: GameAction): { valid: boolean; error?: string } {
  if (action.type === 'SEND_CHAT') {
    const chatAct = action as SendChatAction;
    if (!chatAct.message || !chatAct.message.trim()) {
      return { valid: false, error: 'Cannot send an empty chat message.' };
    }
    return { valid: true };
  }

  if (state.phase === 'GAME_OVER') {
    return { valid: false, error: 'The game has ended.' };
  }

  const player = state.players.find((p) => p.id === action.playerId);
  if (!player) {
    return { valid: false, error: 'Player not found.' };
  }
  if (player.isEliminated) {
    return { valid: false, error: 'Eliminated players cannot take actions.' };
  }

  if (action.type === 'SET_COMBAT_PLAN') {
    if (state.isLocalGame) {
      return { valid: false, error: 'Combat Planner is disabled in Hotseat mode.' };
    }
    const planAct = action as SetCombatPlanAction;
    if (!planAct.isDefault && (!planAct.sectorId || !state.sectors.some((s) => s.id === planAct.sectorId))) {
      return { valid: false, error: 'Target sector not found for combat plan.' };
    }
    return { valid: true };
  }

  if (action.type === 'SET_COMBAT_AUTO_ASSIGN') {
    return { valid: true };
  }

  // Pending pre-game starting setup choices must complete before taking normal actions
  const isPreGameSetupAction =
    action.type === 'CHOOSE_EXILES_ORBITAL_CUBE' ||
    action.type === 'CHOOSE_RA_ARTIFACT_CUBE' ||
    action.type === 'CHOOSE_SPIRAL_STARTING_TECH' ||
    action.type === 'CHOOSE_MIDAS_STARTING_CUBE' ||
    action.type === 'CHOOSE_TECHNOMAGES_STARTING_TECH';
  if (state.pendingExilesOrbitalSetup && !isPreGameSetupAction) {
    return {
      valid: false,
      error: 'The Exiles commander must select their starting Orbital population cube before taking actions.',
    };
  }
  if (state.pendingRaArtifactSetup && !isPreGameSetupAction) {
    return {
      valid: false,
      error: 'Remnants of Ra commander must select their starting Artifact [A] population cube before taking actions.',
    };
  }
  if (state.pendingSpiralTechSetup && !isPreGameSetupAction) {
    return {
      valid: false,
      error: 'The Spiral commander must select their starting cheapest technology before taking actions.',
    };
  }
  if (state.pendingMidasStartingCubeSetup && !isPreGameSetupAction) {
    return {
      valid: false,
      error: 'Legion of Midas commander must choose their starting Gray population cube before taking actions.',
    };
  }
  if (state.pendingTechnoMagesTechSetup && !isPreGameSetupAction) {
    return {
      valid: false,
      error: 'Techno-Mages commander must decide whether to purchase a starting technology before taking actions.',
    };
  }
  if (
    state.pendingHolyCommunion &&
    action.type !== 'RESOLVE_HOLY_COMMUNION' &&
    action.type !== 'SET_AUTO_PASS' &&
    action.type !== 'SET_PASS_IN_ADVANCE' &&
    action.type !== 'SET_COMBAT_AUTO_RESOLVE'
  ) {
    return {
      valid: false,
      error: 'Resolve the pending Holy Communion settlement decision before taking another action.',
    };
  }

  // Pending diplomacy proposal: initiator/other actions must wait until the target commander accepts or declines
  if (
    state.pendingDiplomacyProposal &&
    action.type !== 'RESPOND_DIPLOMACY' &&
    action.type !== 'SET_AUTO_PASS' &&
    action.type !== 'SET_PASS_IN_ADVANCE' &&
    action.type !== 'SET_COMBAT_AUTO_RESOLVE'
  ) {
    const targetName =
      state.players.find((p) => p.id === state.pendingDiplomacyProposal!.targetId)?.name || 'the invited commander';
    return {
      valid: false,
      error: `Waiting for ${targetName} to respond to the Diplomatic Proposal before taking another action.`,
    };
  }

  // Block colonization while any player is resolving bankruptcy (colony ships only refresh once at Cleanup after bankruptcy clears)
  if (state.pendingBankruptcy && action.type === 'COLONIZE') {
    const bankruptName =
      state.players.find((p) => p.id === state.pendingBankruptcy!.playerId)?.name || 'Bankrupt player';
    return {
      valid: false,
      error: `Cannot colonize planets while ${bankruptName} is resolving bankruptcy.`,
    };
  }

  // If an action is pending confirmation, only CONFIRM_TURN_ACTION, REVERT_TURN_ACTION, or intermediate choices (like COLONIZE) are permitted
  if (state.pendingActionConfirmation) {
    if (
      action.type !== 'CONFIRM_TURN_ACTION' &&
      action.type !== 'REVERT_TURN_ACTION' &&
      action.type !== 'DISCOVERY_CHOICE' &&
      action.type !== 'COMBAT_CONQUEST' &&
      action.type !== 'RESOLVE_COMBAT_STEP' &&
      action.type !== 'CONFIGURE_SPIRAL_SHIFT_PORT' &&
      action.type !== 'SET_TECHNO_MAGIC_UPGRADES' &&
      action.type !== 'SET_DIVINE_INSPIRATION' &&
      action.type !== 'RESOLVE_HOLY_COMMUNION' &&
      action.type !== 'CLAIM_REPUTATION_TILE' &&
      action.type !== 'ALLOCATE_ARTIFACT_REWARD' &&
      action.type !== 'COLONIZE' &&
      action.type !== 'PROPOSE_DIPLOMACY' &&
      action.type !== 'RESPOND_DIPLOMACY' &&
      action.type !== 'CONVERT_COLONY_SHIP' &&
      action.type !== 'REROLL_COMBAT_DIE' &&
      action.type !== 'REROLL_BOMBARDMENT_DIE' &&
      action.type !== 'CONFIRM_BOMBARDMENT' &&
      action.type !== 'SELECT_BOMBARDMENT_TARGETS' &&
      action.type !== 'CHOOSE_POPULATION_RETURN_TRACK' &&
      action.type !== 'CHOOSE_EXILES_ORBITAL_CUBE' &&
      action.type !== 'CHOOSE_RA_ARTIFACT_CUBE' &&
      action.type !== 'CHOOSE_SPIRAL_STARTING_TECH' &&
      action.type !== 'CHOOSE_MIDAS_STARTING_CUBE' &&
      action.type !== 'CHOOSE_TECHNOMAGES_STARTING_TECH' &&
      action.type !== 'CLAIM_MINOR_SPECIES' &&
      action.type !== 'BETRAY_ALLIANCE' &&
      action.type !== 'RETURN_AMBASSADOR_CUBE' &&
      action.type !== 'READY_FOR_UPKEEP' &&
      action.type !== 'SET_AUTO_PASS' &&
      action.type !== 'SET_PASS_IN_ADVANCE' &&
      action.type !== 'SET_COMBAT_AUTO_RESOLVE'
    ) {
      return {
        valid: false,
        error: 'Please confirm or revert the pending action before taking another action.',
      };
    }
  }

  // Active player check (except combat, colonization, trade, conquest, discovery choices, confirm/revert, diplomacy, colony ship convert)
  if (state.phase === 'ACTION_PHASE') {
    const activePlayer = state.players[state.activePlayerIndex];
    if (
      activePlayer?.id !== action.playerId &&
      action.type !== 'COLONIZE' &&
      action.type !== 'TRADE' &&
      action.type !== 'DISCOVERY_CHOICE' &&
      action.type !== 'COMBAT_CONQUEST' &&
      action.type !== 'RESOLVE_COMBAT_STEP' &&
      action.type !== 'CONFIGURE_SPIRAL_SHIFT_PORT' &&
      action.type !== 'SET_TECHNO_MAGIC_UPGRADES' &&
      action.type !== 'SET_DIVINE_INSPIRATION' &&
      action.type !== 'RESOLVE_HOLY_COMMUNION' &&
      action.type !== 'CLAIM_REPUTATION_TILE' &&
      action.type !== 'ALLOCATE_ARTIFACT_REWARD' &&
      action.type !== 'ABANDON_SECTOR_BANKRUPTCY' &&
      action.type !== 'CONFIRM_TURN_ACTION' &&
      action.type !== 'REVERT_TURN_ACTION' &&
      action.type !== 'DIPLOMACY_EXCHANGE' &&
      action.type !== 'PROPOSE_DIPLOMACY' &&
      action.type !== 'RESPOND_DIPLOMACY' &&
      action.type !== 'CONVERT_COLONY_SHIP' &&
      action.type !== 'REROLL_COMBAT_DIE' &&
      action.type !== 'REROLL_BOMBARDMENT_DIE' &&
      action.type !== 'CONFIRM_BOMBARDMENT' &&
      action.type !== 'SELECT_BOMBARDMENT_TARGETS' &&
      action.type !== 'CHOOSE_POPULATION_RETURN_TRACK' &&
      action.type !== 'CHOOSE_EXILES_ORBITAL_CUBE' &&
      action.type !== 'CHOOSE_RA_ARTIFACT_CUBE' &&
      action.type !== 'CHOOSE_SPIRAL_STARTING_TECH' &&
      action.type !== 'CHOOSE_MIDAS_STARTING_CUBE' &&
      action.type !== 'CHOOSE_TECHNOMAGES_STARTING_TECH' &&
      action.type !== 'CLAIM_MINOR_SPECIES' &&
      action.type !== 'BETRAY_ALLIANCE' &&
      action.type !== 'RETURN_AMBASSADOR_CUBE' &&
      action.type !== 'READY_FOR_UPKEEP' &&
      action.type !== 'SET_AUTO_PASS' &&
      action.type !== 'SET_PASS_IN_ADVANCE' &&
      action.type !== 'SET_COMBAT_AUTO_RESOLVE'
    ) {
      return { valid: false, error: `It is not player ${action.playerId}'s turn.` };
    }
  }

  // Pending drawn sector tile choice (Keep/Discard): player must resolve it before taking any other action or exploring elsewhere
  if (state.pendingExplore && state.phase === 'ACTION_PHASE') {
    if (
      action.type !== 'EXPLORE' &&
      action.type !== 'SET_AUTO_PASS' &&
      action.type !== 'SET_PASS_IN_ADVANCE' &&
      action.type !== 'SET_COMBAT_AUTO_RESOLVE'
    ) {
      return {
        valid: false,
        error: 'Must keep or discard the currently revealed explore tile before taking another action.',
      };
    }
    if (action.type === 'EXPLORE' && action.playerId !== state.pendingExplore.playerId) {
      return { valid: false, error: 'Only the exploring player can resolve this revealed sector.' };
    }
  }

  // Pending explore activations (e.g. Planta multi-explore): must finish or cancel explore before taking another action or passing (Bug 114)
  if (state.pendingExploreActivations && state.pendingExploreActivations > 0) {
    if (
      action.type !== 'START_EXPLORE' &&
      action.type !== 'EXPLORE' &&
      action.type !== 'FINISH_EXPLORE' &&
      action.type !== 'COLONIZE' &&
      action.type !== 'TRADE' &&
      action.type !== 'DISCOVERY_CHOICE' &&
      action.type !== 'EXPLORE_CONTROL' &&
      action.type !== 'ALLOCATE_ARTIFACT_REWARD' &&
      action.type !== 'CONFIRM_TURN_ACTION' &&
      action.type !== 'REVERT_TURN_ACTION' &&
      action.type !== 'DIPLOMACY_EXCHANGE' &&
      action.type !== 'PROPOSE_DIPLOMACY' &&
      action.type !== 'RESPOND_DIPLOMACY' &&
      action.type !== 'SET_AUTO_PASS' &&
      action.type !== 'SET_PASS_IN_ADVANCE' &&
      action.type !== 'SET_COMBAT_AUTO_RESOLVE'
    ) {
      return {
        valid: false,
        error: 'Must finish or cancel pending explore activations before taking another action or passing.',
      };
    }
  }

  // Pending discovery or explore sector control: must resolve exploration before taking another action, passing, or proposing diplomacy
  if ((state.pendingDiscovery || state.pendingExploreControl) && state.phase === 'ACTION_PHASE') {
    if (
      action.type === 'START_EXPLORE' ||
      action.type === 'EXPLORE' ||
      action.type === 'BUILD' ||
      action.type === 'UPGRADE' ||
      action.type === 'MOVE' ||
      action.type === 'RESEARCH' ||
      action.type === 'INFLUENCE' ||
      action.type === 'PASS' ||
      action.type === 'PROPOSE_DIPLOMACY' ||
      action.type === 'DIPLOMACY_EXCHANGE'
    ) {
      return {
        valid: false,
        error: 'Must resolve current exploration (discovery tile & sector control) before taking another action.',
      };
    }
  }

  // Pending Ambassador cube return choice: that player must pick which track receives their cube before taking other actions
  if (
    state.pendingAmbassadorCubeReturns?.some((r) => r.playerId === action.playerId) &&
    action.type !== 'RETURN_AMBASSADOR_CUBE' &&
    action.type !== 'RESPOND_DIPLOMACY' &&
    action.type !== 'SET_AUTO_PASS' &&
    action.type !== 'SET_PASS_IN_ADVANCE' &&
    action.type !== 'SET_COMBAT_AUTO_RESOLVE'
  ) {
    return {
      valid: false,
      error: 'Please choose which Population Track to return your Ambassador cube to before taking another action.',
    };
  }

  // Reaction constraints for passed players: can only take Reaction actions (Build 1, Move 1, Upgrade 1) or Pass
  const isPassedPlayer = player.hasPassed || state.passedPlayerIds.includes(player.id);
  if (isPassedPlayer) {
    if (
      action.type === 'START_EXPLORE' ||
      action.type === 'EXPLORE' ||
      action.type === 'RESEARCH' ||
      action.type === 'INFLUENCE'
    ) {
      return {
        valid: false,
        error: 'Passed players can only take Reaction actions (Build 1, Move 1, or Upgrade 1) or Pass.',
      };
    }
  }

  const validateExplorePlacement = (
    fromCoord: { q: number; r: number } | undefined,
    targetCoord: { q: number; r: number },
    isSecondOpt?: boolean,
    checkDeckNonEmpty: boolean = true
  ): { valid: boolean; error?: string } => {
    const sourceSector = fromCoord ? state.sectors.find((s) => areCoordsEqual(s.coord, fromCoord)) : null;
    const hasPresenceInSource = Boolean(
      sourceSector && (
        sourceSector.discOwner === action.playerId ||
        sourceSector.ships.some((ship) => ship.ownerId === action.playerId)
      )
    );

    const hasAnyAdjacentPresence = state.sectors.some((s) => {
      const isAdj = areCoordsAdjacent(s.coord, targetCoord) ||
        Boolean(state.warpedUniverse?.conduits?.some(
          (c) =>
            (areCoordsEqual(s.coord, c.coordA) && areCoordsEqual(targetCoord, c.coordB)) ||
            (areCoordsEqual(s.coord, c.coordB) && areCoordsEqual(targetCoord, c.coordA))
        ));
      if (!isAdj) return false;
      return s.discOwner === action.playerId || s.ships.some((ship) => ship.ownerId === action.playerId);
    });

    if (!hasPresenceInSource && !hasAnyAdjacentPresence) {
      return { valid: false, error: 'Must have a ship or influence disc in an adjacent sector to explore.' };
    }

    const targetExists = state.sectors.some((s) => areCoordsEqual(s.coord, targetCoord));
    if (targetExists) {
      return { valid: false, error: 'Target coordinate already contains an explored sector.' };
    }

    const isSecondActivation = Boolean(isSecondOpt || (state.pendingExploreActivations && state.pendingExploreActivations > 0));
    if (!isSecondActivation && player.influenceTrack.discsOnTrack <= 0) {
      return { valid: false, error: 'No influence discs remaining on track to activate Explore.' };
    }

    if (checkDeckNonEmpty) {
      const ring = getRingFromCoord(targetCoord);
      const deck =
        ring === 1
          ? state.sectorDecks?.ring1
          : ring === 2
          ? state.sectorDecks?.ring2
          : state.sectorDecks?.ring3;
      if (!deck || deck.length === 0) {
        return { valid: false, error: `No Ring ${ring} sector tiles remaining in the stack.` };
      }
    }

    return { valid: true };
  };

  switch (action.type) {
    case 'START_EXPLORE': {
      const isSecondActivation = Boolean(action.isSecondActivation || (state.pendingExploreActivations && state.pendingExploreActivations > 0));
      if (action.useMidasTouch) {
        const midasCheck = validateMidasTouchUsage(player, 'EXPLORE', { isPassed: isPassedPlayer, isSecondActivation });
        if (!midasCheck.valid) return midasCheck;
      }
      return validateExplorePlacement(action.fromCoord, action.targetCoord, action.isSecondActivation, true);
    }

    case 'EXPLORE': {
      const isSecondActivation = Boolean(
        action.isSecondActivation ||
        state.pendingExplore?.isSecondActivation ||
        (state.pendingExploreActivations && state.pendingExploreActivations > 0)
      );
      if (action.useMidasTouch) {
        const midasCheck = validateMidasTouchUsage(player, 'EXPLORE', { isPassed: isPassedPlayer, isSecondActivation });
        if (!midasCheck.valid) return midasCheck;
      }
      if (state.pendingExplore) {
        if (!areCoordsEqual(state.pendingExplore.targetCoord, action.targetCoord)) {
          return { valid: false, error: 'Must resolve the currently revealed sector coordinate first.' };
        }
        return validateExplorePlacement(action.fromCoord, action.targetCoord, action.isSecondActivation, false);
      }
      return validateExplorePlacement(action.fromCoord, action.targetCoord, action.isSecondActivation, true);
    }

    case 'FINISH_EXPLORE': {
      if (!state.pendingExploreActivations || state.pendingExploreActivations <= 0) {
        return { valid: false, error: 'No pending explore activations to finish.' };
      }
      return { valid: true };
    }

    case 'RESEARCH': {
      const researches = action.researches ?? (action.techId ? [{ techId: action.techId, targetTrack: action.targetTrack }] : []);
      if (researches.length === 0) {
        return { valid: false, error: 'Must specify at least one technology to research.' };
      }

      if (action.useMidasTouch) {
        const midasCheck = validateMidasTouchUsage(player, 'RESEARCH', { isPassed: isPassedPlayer });
        if (!midasCheck.valid) return midasCheck;
      }

      const maxResearch = getMaxResearchActivations(player, action.useMidasTouch);
      if (researches.length > maxResearch) {
        return { valid: false, error: `Cannot research more than ${maxResearch} technologies in a single Research action.` };
      }

      if (player.influenceTrack.discsOnTrack <= 0) {
        return { valid: false, error: 'No influence discs remaining on track to activate Research.' };
      }

      // Clone researched list & track counts to accurately compute progressive discounts
      const simResearched = new Set(player.techTrack.researched.map((t) => t.id));
      const isSingleLine = isSingleTechLineFaction(player.faction.id);
      const isVorlons = player.faction.id === 'vorlons';
      const maxTotalTechs = getTotalTechSlotsMax(player.faction.id);
      let simTotalSingle = player.techTrack.researched.length;
      let simMilitary = player.techTrack.militaryCount;
      let simGrid = player.techTrack.gridCount;
      let simNano = player.techTrack.nanoCount;
      let simVorlonSwitches = 0;
      let totalScienceCost = 0;

      // Track remaining supply count to prevent researching more copies than available
      const supplyCopyCount = new Map<string, number>();
      for (const t of state.techSupply) {
        supplyCopyCount.set(t.id, (supplyCopyCount.get(t.id) || 0) + 1);
      }

      for (const item of researches) {
        const availableCount = supplyCopyCount.get(item.techId) || 0;
        if (availableCount <= 0) {
          return { valid: false, error: `Technology ${item.techId} is not available in the tech supply.` };
        }
        supplyCopyCount.set(item.techId, availableCount - 1);

        if (simResearched.has(item.techId)) {
          return { valid: false, error: `Player has already researched ${item.techId}.` };
        }
        simResearched.add(item.techId);

        const tech = state.techSupply.find((t) => t.id === item.techId)!;
        if (player.faction.id === 'mega_war_inc' && tech.id === 'monolith') {
          return { valid: false, error: 'Mega War Inc. may not research Monoliths.' };
        }
        if (isSingleLine && simTotalSingle >= maxTotalTechs) {
          return { valid: false, error: `Single tech line is full (maximum ${maxTotalTechs} technologies).` };
        }
        const maxMil = getTechTrackMaxSlots('military', player.faction.id);
        const maxGrid = getTechTrackMaxSlots('grid', player.faction.id);
        const maxNano = getTechTrackMaxSlots('nano', player.faction.id);
        let count = 0;
        let resolvedTrack: 'military' | 'grid' | 'nano' = 'nano';
        if (isSingleLine) {
          resolvedTrack =
            tech.category === 'military' || tech.category === 'grid' || tech.category === 'nano'
              ? tech.category
              : (item.targetTrack || 'military');
          count = simTotalSingle++;
          if (resolvedTrack === 'military') simMilitary++;
          else if (resolvedTrack === 'grid') simGrid++;
          else simNano++;
        } else if (tech.category === 'military' || tech.category === 'grid' || tech.category === 'nano') {
          if (item.targetTrack && item.targetTrack !== tech.category && !isVorlons) {
            return {
              valid: false,
              error: `Only Vorlons (Tech Masters) or The Spiral may place a ${tech.category} technology on the ${item.targetTrack} track.`,
            };
          }
          const desiredTrack = isVorlons && item.targetTrack ? item.targetTrack : tech.category;
          const maxForTrack = desiredTrack === 'military' ? maxMil : desiredTrack === 'grid' ? maxGrid : maxNano;
          const simForTrack = desiredTrack === 'military' ? simMilitary : desiredTrack === 'grid' ? simGrid : simNano;
          if (simForTrack >= maxForTrack) {
            const label = desiredTrack === 'military' ? 'Military' : desiredTrack === 'grid' ? 'Grid' : 'Nano';
            return { valid: false, error: `${label} tech track is full (maximum ${maxForTrack} technologies).` };
          }
          resolvedTrack = desiredTrack;
          if (resolvedTrack === 'military') count = simMilitary++;
          else if (resolvedTrack === 'grid') count = simGrid++;
          else count = simNano++;
        } else {
          let targetTrack = item.targetTrack;
          if (targetTrack) {
            if (targetTrack === 'military' && simMilitary >= maxMil) {
              return { valid: false, error: `Military tech track is full (maximum ${maxMil} technologies).` };
            }
            if (targetTrack === 'grid' && simGrid >= maxGrid) {
              return { valid: false, error: `Grid tech track is full (maximum ${maxGrid} technologies).` };
            }
            if (targetTrack === 'nano' && simNano >= maxNano) {
              return { valid: false, error: `Nano tech track is full (maximum ${maxNano} technologies).` };
            }
          } else {
            const availTracks: ('military' | 'grid' | 'nano')[] = [];
            if (simMilitary < maxMil) availTracks.push('military');
            if (simGrid < maxGrid) availTracks.push('grid');
            if (simNano < maxNano) availTracks.push('nano');
            if (availTracks.length === 0) {
              return { valid: false, error: 'All technology tracks are full.' };
            }
            const getCnt = (tr: 'military' | 'grid' | 'nano') => (tr === 'military' ? simMilitary : tr === 'grid' ? simGrid : simNano);
            availTracks.sort((a, b) => getCnt(b) - getCnt(a));
            targetTrack = availTracks[0]!;
          }
          resolvedTrack = targetTrack;
          if (targetTrack === 'military') count = simMilitary++;
          else if (targetTrack === 'grid') count = simGrid++;
          else count = simNano++;
        }

        if (tech.id === 'warp_portal') {
          const controlledSectors = state.sectors.filter((s) => s.discOwner === player.id);
          if (controlledSectors.length === 0) {
            return { valid: false, error: 'Cannot research Warp Portal: you must control at least one sector to place the portal.' };
          }
          const portalSectorId = item.warpPortalSectorId || (action as any).warpPortalSectorId;
          if (!portalSectorId) {
            return { valid: false, error: 'Warp Portal placement requires selecting a controlled sector.' };
          }
          const sec = state.sectors.find((s) => s.id === portalSectorId && s.discOwner === player.id);
          if (!sec) {
            return { valid: false, error: 'Invalid sector for Warp Portal: must be a controlled sector.' };
          }
        }

        const baseCost = calculateTechCost(tech, count, resolvedTrack, player.faction.id);
        const msTechDiscount = getMinorSpeciesTechDiscount(player);
        const switchCost = getVorlonTechTrackSwitchCost(player, tech, resolvedTrack, simVorlonSwitches);
        if (switchCost > 0) simVorlonSwitches += 1;
        const actualCost = Math.max(tech.minCost, baseCost - msTechDiscount) + switchCost;
        totalScienceCost += actualCost;
      }

      if (player.resources.science < totalScienceCost) {
        return {
          valid: false,
          error: `Insufficient science. Total cost is ${totalScienceCost}, but player has ${player.resources.science}.`,
        };
      }

      if (action.shrinePlacement) {
        if (player.faction.id !== 'enlightened_of_lyra') {
          return { valid: false, error: 'Only Enlightened of Lyra can place a Shrine during Research.' };
        }
        const shrineValidation = validateShrinePlacementRequest(
          state,
          player,
          action.shrinePlacement,
          totalScienceCost
        );
        if (!shrineValidation.valid) {
          return shrineValidation;
        }
      }

      if (action.ancientInstinctUpgrade) {
        if (player.faction.id !== 'atlantians') {
          return { valid: false, error: 'Only Atlantians can perform an Ancient Instinct Upgrade 1 during Research.' };
        }
        const check = validateResearchBonusUpgrade(
          player,
          state.expansions,
          researches,
          state.techSupply,
          action.ancientInstinctUpgrade,
          'Ancient Instinct'
        );
        if (!check.valid) return check;
      }

      if (action.organicTechUpgrade) {
        if (player.faction.id !== 'vorlons') {
          return { valid: false, error: 'Only Vorlons can perform an Organic Tech Upgrade 1 during Research.' };
        }
        const check = validateResearchBonusUpgrade(
          player,
          state.expansions,
          researches,
          state.techSupply,
          action.organicTechUpgrade,
          'Organic Tech'
        );
        if (!check.valid) return check;
      }

      return { valid: true };
    }

    case 'UPGRADE': {
      if (action.pulsarSectorId) {
        if (isPassedPlayer) {
          return { valid: false, error: 'You are not allowed to activate a Pulsar sector after you have passed.' };
        }
        const pulsarSec = state.sectors.find((s) => s.id === action.pulsarSectorId);
        if (!pulsarSec || !pulsarSec.isPulsar) {
          return { valid: false, error: 'Target sector is not a Pulsar sector.' };
        }
        if (pulsarSec.discOwner !== action.playerId) {
          return { valid: false, error: 'You do not control this Pulsar sector.' };
        }
        const pulsarState = state.galacticEvents?.pulsars[pulsarSec.id];
        if (pulsarState?.activatedThisRound) {
          return { valid: false, error: 'This Pulsar sector has already been activated this round.' };
        }
        const currentSlot = pulsarState?.currentSlot || pulsarSec.pulsarSlot || 'move';
        if (currentSlot === 'upgrade') {
          return { valid: false, error: 'Must move the Pulsar Influence Disc to a different action space.' };
        }
      } else {
        if (player.influenceTrack.discsOnTrack <= 0) {
          return { valid: false, error: 'No influence discs remaining on track to activate Upgrade.' };
        }
      }
      if (!action.upgrades || action.upgrades.length === 0) {
        return { valid: false, error: 'Must specify at least one blueprint component upgrade.' };
      }
      for (const up of action.upgrades) {
        const bp = player.blueprints[up.shipType];
        if (!bp) return { valid: false, error: `Unknown ship type ${up.shipType}.` };
        if (up.isExternal || up.slotIndex === -1) {
          // Valid external slot
        } else if (up.slotIndex < 0 || up.slotIndex >= bp.maxSlots) {
          return { valid: false, error: `Invalid slot index ${up.slotIndex} for ${up.shipType}.` };
        }
      }

      // Count actual modified slots compared to current blueprint state.
      // Removals of non-initial parts restore the initial blueprint slot for 0 Upgrade activations.
      const isModularFaction = player.faction.id === 'mega_war_inc';
      const isBattleFocusFaction = player.faction.id === 'the_horde';
      const currentExternalGroup = isModularFaction ? inferModularExternalGroup(player.blueprints, 'muon_source') : null;
      const modifiedClasses = new Set<string>();
      let totalChangedCount = 0;
      let modifiedCount = 0;
      let nonStarbaseModifiedCount = 0;
      let ancientModifiedCount = 0;
      const resolvedGridParts = new Map<number, ShipPart | null>();
      for (let upIdx = 0; upIdx < action.upgrades.length; upIdx++) {
        const up = action.upgrades[upIdx]!;
        const bp = player.blueprints[up.shipType]!;
        let didCountAsActivation = false;
        if (up.isExternal || up.slotIndex === -1) {
          if (up.partId !== null && !SHIP_PARTS[up.partId]) {
            return { valid: false, error: `Unknown ship part ${up.partId}.` };
          }
          if (isModularFaction) {
            const targetGroup = up.partId ? (up.modularGroupId || getDefaultModularGroupForShip(up.shipType)) : null;
            if (currentExternalGroup !== targetGroup) {
              totalChangedCount += 1;
              if (up.partId !== null) {
                modifiedCount += 1;
                didCountAsActivation = true;
              }
            }
          } else {
            const currentPartId = bp.externalParts && bp.externalParts.length > 0 ? bp.externalParts[0].id : null;
            if (currentPartId !== up.partId) {
              totalChangedCount += 1;
              if (up.partId !== null) {
                modifiedCount += 1;
                didCountAsActivation = true;
              }
            }
          }
        } else {
          const outcome = resolveUpgradeSlotChange(
            player.faction.id,
            up.shipType,
            up.slotIndex,
            bp.slots[up.slotIndex] || null,
            up.partId,
            state.expansions,
            state.neutralShipBlueprints
          );
          if (!outcome.valid) {
            return { valid: false, error: outcome.error };
          }
          resolvedGridParts.set(upIdx, outcome.resolvedPart);
          if (outcome.isModified) {
            totalChangedCount += 1;
            if (!outcome.isFreeRemoval) {
              modifiedCount += 1;
              didCountAsActivation = true;
            }
          }
        }
        if (didCountAsActivation && up.shipType !== 'starbase') {
          nonStarbaseModifiedCount += 1;
        }
        if (didCountAsActivation && up.shipType === 'ancient') {
          ancientModifiedCount += 1;
        }
        if (didCountAsActivation && isBattleFocusFaction) {
          if (modifiedClasses.has(up.shipType)) {
            return {
              valid: false,
              error: `Battle Focus (The Horde): Upgrade activations must be spent on different ship classes (multiple changes attempted on ${up.shipType.toUpperCase()}).`,
            };
          }
          modifiedClasses.add(up.shipType);
        }
      }

      if (totalChangedCount === 0) {
        return { valid: false, error: 'No component modifications were made to blueprints.' };
      }

      const isPassed = player.hasPassed || state.passedPlayerIds.includes(player.id);
      if (action.useMidasTouch) {
        const midasCheck = validateMidasTouchUsage(player, 'UPGRADE', { isPassed, pulsarSectorId: action.pulsarSectorId });
        if (!midasCheck.valid) return midasCheck;
      }
      const hasDnCrossBonus = hasJotunnCrossBonus(action.dreadnoughtBonus);
      if (action.dreadnoughtBonus && hasDnCrossBonus) {
        const commonCheck = validateJotunnDreadnoughtBonusCommon(
          player,
          action.dreadnoughtBonus,
          'UPGRADE',
          isPassed,
          action.pulsarSectorId
        );
        if (!commonCheck.valid) return commonCheck;
      }
      const sentinelReactUpgrade = hasSentinelReactStarbaseBonus(player, isPassed, action.pulsarSectorId);
      if (sentinelReactUpgrade) {
        const reactCheck = validateReactWithStarbaseBonus('Upgrade', modifiedCount, nonStarbaseModifiedCount);
        if (!reactCheck.valid) return reactCheck;
      } else {
        const maxUpgrade = action.pulsarSectorId
          ? 1
          : isPassed
          ? 1
          : getMaxUpgradeActivations(player, action.useMidasTouch, hasDnCrossBonus);
        const freeAncientBonus =
          player.faction.id === 'children_of_light' && !action.pulsarSectorId && !isPassed
            ? Math.min(1, ancientModifiedCount)
            : 0;
        const effectiveModifiedCount = modifiedCount - freeAncientBonus;
        if (effectiveModifiedCount > maxUpgrade) {
          return {
            valid: false,
            error: action.pulsarSectorId
              ? 'Pulsar Upgrade allows at most 1 component upgrade.'
              : isPassed
              ? 'Reaction Upgrade allows at most 1 component upgrade.'
              : `Cannot make more than ${maxUpgrade} component upgrades in a single Upgrade action${player.faction.id === 'children_of_light' ? ' (+1 free Ancient upgrade)' : ''}. (Attempted ${modifiedCount})`,
          };
        }
      }

      // Simulate applying all modifications per touched ship type (or all linked modular blueprints for Mega War Inc.)
      const simulatedBps: Record<string, ShipBlueprint> = {};
      if (isModularFaction) {
        for (const [k, origBp] of Object.entries(player.blueprints)) {
          if (origBp) {
            simulatedBps[k] = {
              ...origBp,
              slots: [...origBp.slots],
              externalParts: origBp.externalParts ? [...origBp.externalParts] : undefined,
            };
          }
        }
      }
      for (let upIdx = 0; upIdx < action.upgrades.length; upIdx++) {
        const up = action.upgrades[upIdx]!;
        if (up.partId !== null && !SHIP_PARTS[up.partId]) {
          return { valid: false, error: `Unknown ship part ${up.partId}.` };
        }
        const baseBp = simulatedBps[up.shipType] || player.blueprints[up.shipType]!;
        const simBp: ShipBlueprint = {
          ...baseBp,
          slots: [...baseBp.slots],
          externalParts: baseBp.externalParts ? [...baseBp.externalParts] : undefined,
        };
        const part =
          up.isExternal || up.slotIndex === -1
            ? up.partId
              ? SHIP_PARTS[up.partId]!
              : null
            : resolvedGridParts.has(upIdx)
            ? resolvedGridParts.get(upIdx)!
            : up.partId
            ? SHIP_PARTS[up.partId]!
            : null;
        if (up.isExternal || up.slotIndex === -1) {
          if (part && part.id !== 'muon_source') {
            return { valid: false, error: `${part.name} cannot be placed outside the blueprint grid.` };
          }
          if (isModularFaction) {
            applyModularExternalChange(simulatedBps, up.shipType, part, up.modularGroupId);
          } else {
            simBp.externalParts = part ? [part] : [];
            simulatedBps[up.shipType] = simBp;
          }
        } else if (isModularFaction) {
          simulatedBps[up.shipType] = simBp;
          applyModularSlotChange(simulatedBps, up.shipType, up.slotIndex, part);
        } else {
          simBp.slots[up.slotIndex] = part;
          simulatedBps[up.shipType] = simBp;
        }
      }

      for (const [shipType, simBp] of Object.entries(simulatedBps)) {
        const stats = calculateBlueprintStats(simBp, state.expansions);
        if (!stats.isValid) {
          return {
            valid: false,
            error: `Illegal ${shipType.toUpperCase()} blueprint: ${stats.errors.join(' ')}`,
          };
        }
      }

      if (action.dreadnoughtBonus?.build) {
        if (action.dreadnoughtBonus.build.itemType !== 'dreadnought') {
          return { valid: false, error: 'Dread Nought special build may only construct a Dreadnought.' };
        }
        const buildCheck = validateBuildItems(state, player, [action.dreadnoughtBonus.build]);
        if (!buildCheck.valid) return buildCheck;
      }
      if (action.dreadnoughtBonus?.move && action.dreadnoughtBonus.move.length > 0) {
        const typeCheck = validateDreadnoughtOnlyMoves(state, player.id, action.dreadnoughtBonus.move);
        if (!typeCheck.valid) return typeCheck;
        const simPlayerForMove: PlayerState = {
          ...player,
          blueprints: {
            ...player.blueprints,
            ...simulatedBps,
          },
        };
        return validateMovePlan(
          state,
          state,
          simPlayerForMove,
          action.dreadnoughtBonus.move,
          1,
          'Dread Nought (+1 MOV on Dreadnought) allows moving at most 1 Dreadnought.'
        );
      }

      return { valid: true };
    }

    case 'BUILD': {
      if (action.pulsarSectorId) {
        if (isPassedPlayer) {
          return { valid: false, error: 'You are not allowed to activate a Pulsar sector after you have passed.' };
        }
        const pulsarSec = state.sectors.find((s) => s.id === action.pulsarSectorId);
        if (!pulsarSec || !pulsarSec.isPulsar) {
          return { valid: false, error: 'Target sector is not a Pulsar sector.' };
        }
        if (pulsarSec.discOwner !== action.playerId) {
          return { valid: false, error: 'You do not control this Pulsar sector.' };
        }
        const pulsarState = state.galacticEvents?.pulsars[pulsarSec.id];
        if (pulsarState?.activatedThisRound) {
          return { valid: false, error: 'This Pulsar sector has already been activated this round.' };
        }
        const currentSlot = pulsarState?.currentSlot || pulsarSec.pulsarSlot || 'move';
        if (currentSlot === 'build') {
          return { valid: false, error: 'Must move the Pulsar Influence Disc to a different action space.' };
        }
      } else {
        if (player.influenceTrack.discsOnTrack <= 0) {
          return { valid: false, error: 'No influence discs remaining on track to activate Build.' };
        }
      }
      if (!action.items || action.items.length === 0) {
        return { valid: false, error: 'Must specify at least one item to build.' };
      }

      const isPassed = player.hasPassed || state.passedPlayerIds.includes(player.id);
      if (action.useMidasTouch) {
        const midasCheck = validateMidasTouchUsage(player, 'BUILD', { isPassed, pulsarSectorId: action.pulsarSectorId });
        if (!midasCheck.valid) return midasCheck;
      }
      const hasDnCrossBonus = hasJotunnCrossBonus(action.dreadnoughtBonus);
      if (action.dreadnoughtBonus && hasDnCrossBonus) {
        const commonCheck = validateJotunnDreadnoughtBonusCommon(
          player,
          action.dreadnoughtBonus,
          'BUILD',
          isPassed,
          action.pulsarSectorId
        );
        if (!commonCheck.valid) return commonCheck;
      }
      const sentinelReactBuild = hasSentinelReactStarbaseBonus(player, isPassed, action.pulsarSectorId);
      if (sentinelReactBuild) {
        const nonStarbaseBuildCount = action.items.filter((it) => it.itemType !== 'starbase').length;
        const reactCheck = validateReactWithStarbaseBonus('Build', action.items.length, nonStarbaseBuildCount);
        if (!reactCheck.valid) return reactCheck;
      } else {
        const maxBuild = action.pulsarSectorId
          ? 1
          : isPassed
          ? 1
          : getMaxBuildActivations(player, action.useMidasTouch, hasDnCrossBonus);
        if (action.items.length > maxBuild) {
          return {
            valid: false,
            error: action.pulsarSectorId
              ? 'Pulsar Build allows building at most 1 item.'
              : isPassed
              ? 'Reaction Build allows building at most 1 item.'
              : `Cannot build more than ${maxBuild} items in a single Build action.`,
          };
        }
      }

      const buildValidation = validateBuildItems(state, player, action.items);
      if (!buildValidation.valid) {
        return buildValidation;
      }

      if (action.regroupMoves && action.regroupMoves.length > 0) {
        if (!isRegroupFaction(player.faction.id)) {
          return { valid: false, error: 'Only Heralds of Ragnarök may attach a Regroup Move activation to a Build action.' };
        }
        if (isPassed || action.pulsarSectorId) {
          return { valid: false, error: 'Regroup Move is only included with a full Build action (not Reaction or Pulsar build).' };
        }
        const effectiveRegroupState = applyBuildItemsToPreviewState(state, action.playerId, action.items);
        return validateMovePlan(
          state,
          effectiveRegroupState,
          player,
          action.regroupMoves,
          1,
          'Regroup (+1 MOV) allows moving at most 1 ship.'
        );
      }

      if (action.dreadnoughtBonus?.upgrade) {
        const upgCheck = validateDreadnoughtBonusUpgrade(player, action.dreadnoughtBonus.upgrade, state.expansions);
        if (!upgCheck.valid) return upgCheck;
      }
      if (action.dreadnoughtBonus?.move && action.dreadnoughtBonus.move.length > 0) {
        const effectiveMoveState = applyBuildItemsToPreviewState(state, action.playerId, action.items);
        const typeCheck = validateDreadnoughtOnlyMoves(effectiveMoveState, player.id, action.dreadnoughtBonus.move);
        if (!typeCheck.valid) return typeCheck;
        return validateMovePlan(
          state,
          effectiveMoveState,
          player,
          action.dreadnoughtBonus.move,
          1,
          'Dread Nought (+1 MOV on Dreadnought) allows moving at most 1 Dreadnought.'
        );
      }

      return { valid: true };
    }

    case 'MOVE': {
      if (action.pulsarSectorId) {
        if (isPassedPlayer) {
          return { valid: false, error: 'You are not allowed to activate a Pulsar sector after you have passed.' };
        }
        const pulsarSec = state.sectors.find((s) => s.id === action.pulsarSectorId);
        if (!pulsarSec || !pulsarSec.isPulsar) {
          return { valid: false, error: 'Target sector is not a Pulsar sector.' };
        }
        if (pulsarSec.discOwner !== action.playerId) {
          return { valid: false, error: 'You do not control this Pulsar sector.' };
        }
        const pulsarState = state.galacticEvents?.pulsars[pulsarSec.id];
        if (pulsarState?.activatedThisRound) {
          return { valid: false, error: 'This Pulsar sector has already been activated this round.' };
        }
        const currentSlot = pulsarState?.currentSlot || pulsarSec.pulsarSlot || 'move';
        if (currentSlot === 'move') {
          return { valid: false, error: 'Must move the Pulsar Influence Disc to a different action space.' };
        }
      } else {
        if (player.influenceTrack.discsOnTrack <= 0) {
          return { valid: false, error: 'No influence discs remaining on track to activate Move.' };
        }
      }
      if (!action.moves || action.moves.length === 0) {
        return { valid: false, error: 'Must specify at least one ship movement.' };
      }

      const isPassed = player.hasPassed || state.passedPlayerIds.includes(player.id);
      if (action.useMidasTouch) {
        const midasCheck = validateMidasTouchUsage(player, 'MOVE', { isPassed, pulsarSectorId: action.pulsarSectorId });
        if (!midasCheck.valid) return midasCheck;
      }
      const hasDnCrossBonus = hasJotunnCrossBonus(action.dreadnoughtBonus);
      if (action.dreadnoughtBonus && hasDnCrossBonus) {
        const commonCheck = validateJotunnDreadnoughtBonusCommon(
          player,
          action.dreadnoughtBonus,
          'MOVE',
          isPassed,
          action.pulsarSectorId
        );
        if (!commonCheck.valid) return commonCheck;
      }
      const maxMoveActivations = getEffectiveMoveActivationLimit(
        player,
        action.pulsarSectorId,
        isPassed,
        action.useMidasTouch,
        hasDnCrossBonus
      );

      if (action.raidBuild) {
        if (!isRaidFaction(player.faction.id)) {
          return { valid: false, error: 'Only Raid factions (The Horde / Heralds of Ragnarök) may attach a Raid Build activation to a Move action.' };
        }
        if (isPassed || action.pulsarSectorId) {
          return { valid: false, error: 'Raid Build is only included with a full Move action (not Reaction or Pulsar move).' };
        }
        const raidCheck = validateBuildItems(state, player, [action.raidBuild]);
        if (!raidCheck.valid) {
          return raidCheck;
        }
      }

      if (action.dreadnoughtBonus?.build) {
        if (action.dreadnoughtBonus.build.itemType !== 'dreadnought') {
          return { valid: false, error: 'Dread Nought special build may only construct a Dreadnought.' };
        }
        const buildCheck = validateBuildItems(state, player, [action.dreadnoughtBonus.build]);
        if (!buildCheck.valid) return buildCheck;
      }

      let simPlayerForMove = player;
      if (action.dreadnoughtBonus?.upgrade) {
        const upgCheck = validateDreadnoughtBonusUpgrade(player, action.dreadnoughtBonus.upgrade, state.expansions);
        if (!upgCheck.valid) return upgCheck;
        simPlayerForMove = upgCheck.simulatedPlayer || player;
      }

      const previewBuilds = [
        ...(action.raidBuild ? [action.raidBuild] : []),
        ...(action.dreadnoughtBonus?.build ? [action.dreadnoughtBonus.build] : []),
      ];
      const effectiveMoveState = previewBuilds.length > 0
        ? applyBuildItemsToPreviewState(state, action.playerId, previewBuilds)
        : state;

      return validateMovePlan(
        state,
        effectiveMoveState,
        simPlayerForMove,
        action.moves,
        maxMoveActivations,
        isPassed
          ? hasSentinelReactStarbaseBonus(player, isPassed, action.pulsarSectorId)
            ? 'Reaction Move (Mobile Monasteries) allows at most 2 activations (1 regular + 1 Starbase-only, or 2 Starbase-only).'
            : 'Reaction Move allows moving at most 1 ship.'
          : undefined
      );
    }

    case 'INFLUENCE': {
      if (action.useMidasTouch) {
        const midasCheck = validateMidasTouchUsage(player, 'INFLUENCE', { isPassed: isPassedPlayer });
        if (!midasCheck.valid) return midasCheck;
      }
      const claimed = action.claimSectors ?? ((action as any).sectorId ? [(action as any).sectorId] : []);
      const abandoned = action.abandonSectors ?? [];
      const totalActivations = claimed.length + abandoned.length;
      const maxActivations = getMaxInfluenceActivations(player, action.useMidasTouch);

      if (totalActivations > maxActivations) {
        return { valid: false, error: `Maximum ${maxActivations} influence activations allowed per action.` };
      }

      // Cannot target the same sector more than once in an Influence action
      const allSectorIds = [...claimed, ...abandoned];
      if (new Set(allSectorIds).size !== allSectorIds.length) {
        return { valid: false, error: 'Cannot target the same sector more than once in an Influence action.' };
      }

      // Net discs needed = 1 (action disc) + claimed.length - abandoned.length
      if (player.influenceTrack.discsOnTrack < 1) {
        return { valid: false, error: 'No influence discs remaining on track.' };
      }
      if (player.influenceTrack.discsOnTrack < 1 + claimed.length - abandoned.length) {
        return { valid: false, error: 'Not enough influence discs on track for the requested claims.' };
      }

      for (const secId of abandoned) {
        const sec = state.sectors.find((s) => s.id === secId);
        if (!sec) return { valid: false, error: `Sector ${secId} not found.` };
        if (sec.discOwner !== player.id) {
          return { valid: false, error: `You do not control Sector ${sec.sectorNumber}.` };
        }
      }

      const hasWormholeGen = playerHasWormholeGenerator(player);
      const isDraco = player.faction.id === 'descendants_of_draco';

      for (const secId of claimed) {
        const sec = state.sectors.find((s) => s.id === secId);
        if (!sec) return { valid: false, error: `Sector ${secId} not found.` };
        if (sec.isNebula || sec.isBlackHole) {
          return { valid: false, error: `${sec.isNebula ? 'Nebula' : 'Black Hole'} sectors do not have an Influence Space and cannot be claimed.` };
        }
        if (sec.isSupernovaExploded) {
          return { valid: false, error: 'Exploded Supernova sectors have no Influence Space and cannot be claimed.' };
        }
        if (sec.discOwner) {
          return { valid: false, error: `Sector ${sec.sectorNumber} is already controlled by another player.` };
        }
        const allowsNeutralAncientsHere = canPlayerClaimAncientSectorWithInfluence(sec, player);
        const neutralAncientCount = getNeutralAncientCountInSector(sec);
        const hasHostiles =
          (!allowsNeutralAncientsHere && neutralAncientCount > 0) ||
          sec.hasGCDS ||
          sec.ships.some(
            (s) => s.ownerId !== player.id && (!allowsNeutralAncientsHere || s.ownerId !== 'ancient')
          );
        if (hasHostiles) {
          return { valid: false, error: `Cannot claim Sector ${sec.sectorNumber} while hostile forces are present.` };
        }
      }

      if (claimed.length > 0) {
        const validSequence = findValidClaimSequence(
          claimed,
          state.sectors,
          player.id,
          abandoned,
          hasWormholeGen,
          state.warpedUniverse?.conduits,
          isDraco,
          player
        );
        if (!validSequence) {
          if (claimed.length === 1) {
            const failedSec = state.sectors.find((s) => s.id === claimed[0]);
            return {
              valid: false,
              error: `Sector ${failedSec?.sectorNumber || claimed[0]} must have a friendly ship or a wormhole connection to a friendly-controlled sector.`,
            };
          }
          return {
            valid: false,
            error: 'Claimed sectors must have a friendly ship or a wormhole connection to a friendly-controlled sector in sequence.',
          };
        }
        action.claimSectors = validSequence;
      }

      return { valid: true };
    }

    case 'COLONIZE': {
      const effectiveReady =
        player.colonyShips.ready +
        (state.pendingActionConfirmation?.actionType === 'INFLUENCE' &&
        state.pendingActionConfirmation.playerId === player.id
          ? state.pendingActionConfirmation.influenceRefreshesRemaining || 0
          : 0);
      const sector = state.sectors.find((s) => s.id === action.sectorId);
      if (!sector) return { valid: false, error: 'Sector not found.' };
      if (sector.discOwner !== action.playerId) {
        return { valid: false, error: 'Can only colonize planets in sectors controlled by your influence disc.' };
      }
      if (state.phase === 'UPKEEP_PHASE' && hasOpponentShipsForUpkeepColonize(sector, player)) {
        return {
          valid: false,
          error: 'Cannot colonize a sector containing opponent ships during the Upkeep Phase.',
        };
      }
      const planet = sector.planets[action.planetIndex];
      if (!planet) return { valid: false, error: 'Planet not found.' };
      if (planet.colonizedBy) return { valid: false, error: 'Planet slot is already colonized.' };

      const isTechnoMages = player.faction.id === 'techno_mages';

      // Orbitals accept only Money or Science
      if (planet.isOrbital) {
        if (effectiveReady <= 0) {
          return { valid: false, error: 'No ready colony ships available.' };
        }
        const chosen = action.chosenResource || 'science';
        if (chosen !== 'money' && chosen !== 'science') {
          return { valid: false, error: 'Orbitals can only produce Money or Science.' };
        }
        if (player.population[chosen].cubesOnBoard <= 0) {
          return { valid: false, error: `No ${chosen} population cubes left on player board.` };
        }
        return { valid: true };
      }

      // Wild planet slot ('any')
      if (planet.resource === 'any') {
        const chosen = action.chosenResource;
        if (!chosen || !['money', 'science', 'material'].includes(chosen)) {
          return { valid: false, error: 'Must specify chosen resource (money, science, or material) for wild planet slot.' };
        }
        if (player.population[chosen].cubesOnBoard <= 0) {
          return { valid: false, error: `No ${chosen} population cubes left on player board.` };
        }
        if (planet.isAdvanced && !isTechnoMages) {
          const hasMeta = player.techTrack.researched.some((t) => t.id === 'metasynthesis');
          if (chosen === 'money' && !hasMeta && !player.techTrack.researched.some((t) => t.id === 'advanced_economy')) {
            return { valid: false, error: 'Requires Advanced Economy or Metasynthesis to place Money cube on this gray advanced slot.' };
          }
          if (chosen === 'science' && !hasMeta && !player.techTrack.researched.some((t) => t.id === 'advanced_labs')) {
            return { valid: false, error: 'Requires Advanced Labs or Metasynthesis to place Science cube on this gray advanced slot.' };
          }
          if (chosen === 'material' && !hasMeta && !player.techTrack.researched.some((t) => t.id === 'advanced_mining')) {
            return { valid: false, error: 'Requires Advanced Mining or Metasynthesis to place Material cube on this gray advanced slot.' };
          }
        }
        const shipCost = getColonizeColonyShipCost(player, planet, chosen);
        if (effectiveReady < shipCost) {
          return { valid: false, error: shipCost > 1 ? `Requires ${shipCost} ready colony ships to colonize this Advanced planet without the matching tech.` : 'No ready colony ships available.' };
        }
        return { valid: true };
      }

      // Standard single-resource slot
      const resType = planet.resource as 'money' | 'science' | 'material';
      if (planet.isAdvanced && !isTechnoMages) {
        const hasMeta = player.techTrack.researched.some((t) => t.id === 'metasynthesis');
        if (resType === 'money' && !hasMeta && !player.techTrack.researched.some((t) => t.id === 'advanced_economy')) {
          return { valid: false, error: 'Requires Advanced Economy tech to colonize this gray slot.' };
        }
        if (resType === 'material' && !hasMeta && !player.techTrack.researched.some((t) => t.id === 'advanced_mining')) {
          return { valid: false, error: 'Requires Advanced Mining tech to colonize this gray slot.' };
        }
        if (resType === 'science' && !hasMeta && !player.techTrack.researched.some((t) => t.id === 'advanced_labs')) {
          return { valid: false, error: 'Requires Advanced Labs tech to colonize this gray slot.' };
        }
      }
      if (player.population[resType].cubesOnBoard <= 0) {
        return { valid: false, error: `No ${resType} cubes left on player board.` };
      }
      const shipCost = getColonizeColonyShipCost(player, planet, resType);
      if (effectiveReady < shipCost) {
        return {
          valid: false,
          error: shipCost > 1
            ? `Requires ${shipCost} ready colony ships to colonize this Advanced planet without the matching tech.`
            : 'No ready colony ships available.',
        };
      }
      return { valid: true };
    }

    case 'PASS':
      return { valid: true };

    case 'RESIGN': {
      const check = canPlayerResign(state, action.playerId);
      if (!check.allowed) {
        return { valid: false, error: check.reason || 'Cannot resign right now.' };
      }
      return { valid: true };
    }

    case 'TRADE': {
      const { spend: ratio } = getTradeRateForResource(player, action.fromResource);
      const toRes = action.toResource || 'money';
      if (action.fromResource === toRes) {
        return { valid: false, error: 'Cannot trade a resource for itself.' };
      }
      if (action.amount <= 0 || action.amount % ratio !== 0) {
        return { valid: false, error: `Trade amount must be a positive multiple of ${ratio}.` };
      }
      const available =
        action.fromResource === 'money'
          ? player.resources.money
          : action.fromResource === 'science'
          ? player.resources.science
          : player.resources.materials;
      if (available < action.amount) {
        return { valid: false, error: `Not enough ${action.fromResource} to trade.` };
      }
      return { valid: true };
    }

    case 'DIPLOMACY_EXCHANGE': {
      const check = canExchangeAmbassadors(state, action.playerId, action.targetPlayerId);
      if (!check.canExchange) {
        return { valid: false, error: check.reason || 'Cannot exchange ambassadors.' };
      }
      if (action.initiatorCube && player.population[action.initiatorCube].cubesOnBoard <= 0) {
        return { valid: false, error: `${player.name} has no available population cubes on the ${action.initiatorCube} track.` };
      }
      const targetPlayer = state.players.find((p) => p.id === action.targetPlayerId)!;
      if (action.targetCube && targetPlayer.population[action.targetCube].cubesOnBoard <= 0) {
        return { valid: false, error: `${targetPlayer.name} has no available population cubes on the ${action.targetCube} track.` };
      }

      return { valid: true };
    }

    case 'PROPOSE_DIPLOMACY': {
      const check = canExchangeAmbassadors(state, action.playerId, action.targetPlayerId);
      if (!check.canExchange) {
        return { valid: false, error: check.reason || 'Cannot exchange ambassadors.' };
      }
      if (!action.initiatorCube || player.population[action.initiatorCube].cubesOnBoard <= 0) {
        return { valid: false, error: `${player.name} has no available population cubes on the ${action.initiatorCube} track.` };
      }
      return { valid: true };
    }

    case 'RESPOND_DIPLOMACY': {
      if (!state.pendingDiplomacyProposal) {
        return { valid: false, error: 'No diplomacy proposal pending.' };
      }
      if (state.pendingDiplomacyProposal.targetId !== action.playerId) {
        return { valid: false, error: 'Only the invited player can respond to this proposal.' };
      }
      if (action.accept) {
        const initiator = state.players.find((p) => p.id === state.pendingDiplomacyProposal!.initiatorId);
        if (initiator) {
          const check = canExchangeAmbassadors(state, initiator.id, player.id);
          if (!check.canExchange) {
            return { valid: false, error: check.reason || 'Cannot exchange ambassadors.' };
          }
        }
        if (!action.targetCube || player.population[action.targetCube].cubesOnBoard <= 0) {
          return { valid: false, error: `${player.name} has no available population cubes on the ${action.targetCube} track.` };
        }
      }
      return { valid: true };
    }

    case 'BETRAY_ALLIANCE': {
      return {
        valid: false,
        error:
          'Diplomatic relations cannot be broken manually with a button. Under official rules, you only break an alliance by ending a Move action with your ship(s) in a sector containing that ally\'s ship or Influence Disc (control).',
      };
    }

    case 'RETURN_AMBASSADOR_CUBE': {
      const pending = state.pendingAmbassadorCubeReturns?.find(
        (r) => r.playerId === action.playerId && r.formerAllyId === action.formerAllyId
      );
      if (!pending) {
        return { valid: false, error: 'No pending Ambassador cube return found for this player.' };
      }
      if (action.resource !== 'money' && action.resource !== 'science' && action.resource !== 'material') {
        return { valid: false, error: 'Invalid population track resource.' };
      }
      if (player.population[action.resource].cubesOnBoard >= 11) {
        return {
          valid: false,
          error: `Your ${action.resource.toUpperCase()} population track is already full (11 cubes). Please pick another track.`,
        };
      }
      return { valid: true };
    }

    case 'DISCOVERY_CHOICE': {
      if (!state.pendingDiscovery) {
        return { valid: false, error: 'No pending discovery tile to claim.' };
      }
      if (state.pendingDiscovery.playerId !== action.playerId) {
        return { valid: false, error: 'Only the discovering player can make this choice.' };
      }
      const pd = state.pendingDiscovery;
      const disc =
        (action.chosenDiscoveryId && pd.discoveryOptions?.find((d) => d.id === action.chosenDiscoveryId)) ||
        pd.discovery;
      const grantShip = disc.immediateReward?.grantShipType || (disc.id === 'disc_ancient_cruiser' ? 'cruiser' : undefined);
      if (!action.keepForVictoryPoints && grantShip) {
        if (!player.blueprints[grantShip]) {
          return {
            valid: false,
            error: `Your faction cannot deploy ${grantShip.toUpperCase()} ships. You must keep the tile for 2 VP instead.`,
          };
        }
        const currentShips = countPlayerShips(state.sectors, player.id);
        if (currentShips[grantShip] >= SHIP_LIMITS[grantShip]) {
          return {
            valid: false,
            error: `Cannot take free ${grantShip.toUpperCase()}: all ${SHIP_LIMITS[grantShip]} are already deployed. You must keep the tile for 2 VP instead.`,
          };
        }
      }
      if (action.equipShipType) {
        if (player.faction.id === 'mega_war_inc') {
          return {
            valid: false,
            error: 'Mega War Inc. cannot install Ancient Ship Parts directly upon discovery; store them for a future Upgrade action or keep for 2 VP.',
          };
        }
        const bp = player.blueprints[action.equipShipType];
        if (!bp) return { valid: false, error: `Invalid ship type ${action.equipShipType}.` };
        const isMuonSource = disc.shipPartId === 'muon_source';
        if (!isMuonSource) {
          if (action.equipSlotIndex === undefined || action.equipSlotIndex < 0 || action.equipSlotIndex >= bp.maxSlots) {
            return { valid: false, error: `Invalid slot index for ${action.equipShipType}.` };
          }
          if (bp.slots[action.equipSlotIndex]?.id === 'shift_port') {
            return {
              valid: false,
              error: `Cannot install an Ancient Ship Part over ${action.equipShipType.toUpperCase()}'s innate Shift Port slot.`,
            };
          }
        }
        if (disc.shipPartId) {
          const part = SHIP_PARTS[disc.shipPartId];
          if (part) {
            let testBp: ShipBlueprint;
            if (isMuonSource) {
              testBp = {
                ...bp,
                slots: [...bp.slots],
                externalParts: [...(bp.externalParts || []), part],
              };
            } else {
              testBp = { ...bp, slots: [...bp.slots] };
              testBp.slots[action.equipSlotIndex!] = part;
            }
            const stats = calculateBlueprintStats(testBp, state.expansions);
            if (!stats.isValid) {
              return {
                valid: false,
                error: `Cannot install ${part.name}: ${stats.errors[0] || 'resulting blueprint is invalid.'}`,
              };
            }
          }
        }
      }
      return { valid: true };
    }

    case 'EXPLORE_CONTROL': {
      if (!state.pendingExploreControl) {
        return { valid: false, error: 'No explore sector control decision pending.' };
      }
      if (state.pendingExploreControl.playerId !== action.playerId) {
        return { valid: false, error: 'Only the exploring player can make this choice.' };
      }
      const sector = state.sectors.find((s) => s.id === action.sectorId);
      if (!sector) return { valid: false, error: 'Sector not found.' };
      if (action.claimInfluence && sector.discOwner !== action.playerId) {
        if (player.influenceTrack.discsOnTrack <= 0) {
          return { valid: false, error: 'No influence discs available on track to control this sector.' };
        }
      }
      return { valid: true };
    }

    case 'COMBAT_CONQUEST': {
      if (!state.pendingCombatConquest) {
        return { valid: false, error: 'No combat conquest decision pending.' };
      }
      if (state.pendingCombatConquest.winnerPlayerId !== action.playerId) {
        return { valid: false, error: 'Only the battle victor can make this conquest decision.' };
      }
      const sector = state.sectors.find((s) => s.id === action.sectorId);
      if (!sector) return { valid: false, error: 'Sector not found.' };

      if (action.claimInfluence && sector.discOwner !== action.playerId) {
        if (player.influenceTrack.discsOnTrack <= 0) {
          return { valid: false, error: 'No influence discs available on track to control this sector.' };
        }
      }

      if (action.colonizePlanetIndices && action.colonizePlanetIndices.length > 0) {
        const willControl = action.claimInfluence || sector.discOwner === action.playerId;
        if (!willControl) {
          return { valid: false, error: 'Must control sector with an Influence Disc to colonize planets.' };
        }
        const hasRaPreviewWild =
          player.faction.id === 'remnants_of_ra' &&
          Boolean(sector.hasArtifact) &&
          willControl &&
          !sector.planets.some((p) => p.isRaArtifactSlot);
        let totalShipCost = 0;
        for (const pIdx of action.colonizePlanetIndices) {
          const planet =
            sector.planets[pIdx] ||
            (hasRaPreviewWild && pIdx === sector.planets.length
              ? {
                  id: `${sector.id}_ra_artifact_wild`,
                  resource: 'any' as const,
                  isAdvanced: false,
                  isRaArtifactSlot: true,
                }
              : undefined);
          if (!planet) return { valid: false, error: `Invalid planet index ${pIdx}.` };
          const chosenRes = action.planetResourceChoices?.[pIdx];
          const check = canColonizePlanetSlot(player, planet, chosenRes);
          if (!check.canColonize) {
            return { valid: false, error: check.reason || 'Cannot colonize planet slot.' };
          }
          totalShipCost += getColonizeColonyShipCost(player, planet, chosenRes);
        }
        if (totalShipCost > player.colonyShips.ready) {
          return {
            valid: false,
            error: `Cannot colonize selected planets: requires ${totalShipCost} colony ships, only ${player.colonyShips.ready} ready.`,
          };
        }
      }
      return { valid: true };
    }

    case 'CLAIM_REPUTATION_TILE': {
      if (!state.pendingReputationDraw) {
        return { valid: false, error: 'No reputation tile draw pending.' };
      }
      if (state.pendingReputationDraw.playerId !== action.playerId) {
        return { valid: false, error: 'Only the active drawing player can claim a reputation tile.' };
      }
      return { valid: true };
    }

    case 'ALLOCATE_ARTIFACT_REWARD': {
      if (!state.pendingArtifactReward || state.pendingArtifactReward.playerId !== action.playerId) {
        return { valid: false, error: 'No pending Artifact Key reward for this player.' };
      }
      const totalReward = state.pendingArtifactReward.totalResources;
      const m = Math.max(0, action.resources?.money || 0);
      const sc = Math.max(0, action.resources?.science || 0);
      const mat = Math.max(0, action.resources?.materials || 0);
      if (m + sc + mat !== totalReward) {
        return {
          valid: false,
          error: `Total allocated resources (${m + sc + mat}) must equal exactly ${totalReward}.`,
        };
      }
      if (m % 5 !== 0 || sc % 5 !== 0 || mat % 5 !== 0) {
        return {
          valid: false,
          error: `Each artifact yields 5 resources of one type. Allocations must be multiples of 5 (e.g. money: ${m}, science: ${sc}, materials: ${mat}).`,
        };
      }
      return { valid: true };
    }

    case 'ABANDON_SECTOR_BANKRUPTCY': {
      if (!state.pendingBankruptcy || state.pendingBankruptcy.playerId !== action.playerId) {
        return { valid: false, error: 'No pending bankruptcy for this player.' };
      }
      const rawSectorIds = action.sectorIds || (action.sectorId ? [action.sectorId] : []);
      const sectorIds = [...new Set(rawSectorIds)];
      if (sectorIds.length === 0) {
        return { valid: false, error: 'No sectors specified to abandon.' };
      }
      for (const secId of sectorIds) {
        const sector = state.sectors.find((s) => s.id === secId);
        if (!sector || sector.discOwner !== action.playerId) {
          return { valid: false, error: `Cannot abandon sector ${secId} not controlled by this player.` };
        }
      }
      return { valid: true };
    }

    case 'RESOLVE_COMBAT_STEP': {
      if (!state.activeCombat) {
        return { valid: false, error: 'No active combat in progress.' };
      }
      const sector = state.sectors.find((s) => s.id === state.activeCombat!.sectorId);
      if (!sector) {
        return { valid: false, error: 'Combat sector not found.' };
      }
      if (action.rerollRollIndex !== undefined) {
        const isLyra = player.faction.id === 'enlightened_of_lyra';
        const isSentinels = player.faction.id === 'the_sentinels';
        if (!isLyra && !isSentinels) {
          return { valid: false, error: 'Only Enlightened of Lyra or The Sentinels can reroll combat dice.' };
        }
        if (isSentinels && !canSentinelRerollCombatDie(player, state.activeCombat)) {
          const roundKey = getSentinelRerollRoundKey(player.id, state.activeCombat);
          return {
            valid: false,
            error: roundKey
              ? 'Favour of the Fates already used its 1 free reroll in this round.'
              : 'Favour of the Fates only applies during Missile and Engagement rounds.',
          };
        }
        if (!state.activeCombat.pendingDamageAssignment) {
          return {
            valid: false,
            error: 'Turn off Auto-assign before firing to reroll combat dice before damage is resolved.',
          };
        }
      }
      if (state.activeCombat.stage === 'resolved' || (action as any).concludeCombat) {
        return { valid: true };
      }
      const pendingSpiralShiftId = getPendingSpiralShiftPlayerId(state.players, sector, state.activeCombat);
      if (pendingSpiralShiftId) {
        return {
          valid: false,
          error: 'The Spiral must configure Shift Port modes for its ships before combat begins in this sector.',
        };
      }
      const pendingTechnoMagicId = getPendingTechnoMagicPlayerId(state.players, sector, state.activeCombat);
      if (pendingTechnoMagicId) {
        return {
          valid: false,
          error: 'Techno-Mages must resolve Techno-Magic temporary combat upgrades before combat begins in this sector.',
        };
      }
      const pendingDivineInspirationId = getPendingDivineInspirationPlayerId(state.players, sector, state.activeCombat);
      if (pendingDivineInspirationId) {
        return {
          valid: false,
          error: 'Children of Light must choose Divine Inspiration (+1 to Hit or -1 Shield) before combat begins in this sector.',
        };
      }
      if (state.activeCombat.pendingDamageAssignment) {
        if (action.playerId && action.playerId !== state.activeCombat.pendingDamageAssignment.attackerOwnerId && !(action as any).autoAssign) {
          return {
            valid: false,
            error: `Only player ${state.activeCombat.pendingDamageAssignment.attackerOwnerId} can assign damage for their ${state.activeCombat.pendingDamageAssignment.attackerShipType}.`,
          };
        }
        return { valid: true };
      }

      const units = buildCombatUnitsForSector(
        sector,
        state.players,
        undefined,
        state.neutralShipBlueprints,
        state.expansions,
        state.activeCombat.spiralShiftModes,
        state.activeCombat.divineInspirationChoice
      );
      const defenderId = state.activeCombat.defenderOwnerId || getSectorDefenderOwnerId(sector, state.players);
      const aliveUnits = sortUnitsByInitiative(
        units.filter((u) => u.currentDamage < u.maxHull),
        defenderId
      );
      if (aliveUnits.length > 0) {
        const groups = getCombatShipTypeGroups(aliveUnits, defenderId);
        if (groups.length > 0) {
          const activeGroup = getActiveCombatGroup(state.activeCombat, groups);

          if (activeGroup) {
            const isPlayerShip = state.players.some((p) => p.id === activeGroup.ownerId);
            if (isPlayerShip && action.playerId && action.playerId !== activeGroup.ownerId && !(action as any).autoAssign && !(action as any).concludeCombat) {
              return {
                valid: false,
                error: `Only player ${activeGroup.ownerId} can command their ${activeGroup.type}.`,
              };
            }
          }
        }
      }
      if (action.retreatShipIds && action.playerId) {
        const otherShip = sector.ships.find(
          (s) => action.retreatShipIds!.includes(s.id) && s.ownerId !== action.playerId
        );
        if (otherShip) {
          return { valid: false, error: 'Cannot retreat ships belonging to another player.' };
        }
        if (action.retreatDestinationSectorId) {
          const eligibleDests = getEligibleRetreatSectors(state, sector, action.playerId);
          if (!eligibleDests.some((s) => s.id === action.retreatDestinationSectorId)) {
            return {
              valid: false,
              error: 'Selected retreat destination is not a valid controlled sector without opponent ships.',
            };
          }
        }
      }
      return { valid: true };
    }

    case 'SET_COMBAT_AUTO_RESOLVE': {
      if (!state.activeCombat) {
        return { valid: false, error: 'No active combat in progress.' };
      }
      const sector = state.sectors.find((s) => s.id === state.activeCombat!.sectorId);
      const isParticipant =
        state.activeCombat.participatingPlayerIds?.includes(player.id) ||
        Boolean(sector?.ships.some((s) => s.ownerId === player.id));
      if (!isParticipant) {
        return { valid: false, error: 'Only combatants in this battle can toggle Auto-Resolve.' };
      }
      return { valid: true };
    }

    case 'READY_FOR_UPKEEP': {
      if (state.phase !== 'UPKEEP_PHASE') {
        return { valid: false, error: 'Cannot ready for upkeep outside of the Upkeep Phase.' };
      }
      return { valid: true };
    }

    case 'CONFIRM_TURN_ACTION': {
      if (!state.pendingActionConfirmation) {
        return { valid: false, error: 'No action pending confirmation.' };
      }
      if (action.playerId !== state.pendingActionConfirmation.playerId) {
        return { valid: false, error: 'Only the acting player can confirm their action.' };
      }
      return { valid: true };
    }

    case 'REVERT_TURN_ACTION': {
      if (!state.pendingActionConfirmation) {
        return { valid: false, error: 'No action pending confirmation.' };
      }
      if (action.playerId !== state.pendingActionConfirmation.playerId) {
        return { valid: false, error: 'Only the acting player can revert their action.' };
      }
      if (!state.pendingActionConfirmation.canRevert) {
        return {
          valid: false,
          error: 'This action cannot be reverted because it revealed hidden information or committed a Diplomatic Proposal.',
        };
      }
      if (!state.pendingActionConfirmation.snapshot) {
        return { valid: false, error: 'No state snapshot available to revert.' };
      }
      return { valid: true };
    }

    case 'CONVERT_COLONY_SHIP': {
      if (player.faction.id !== 'wardens_of_magellan') {
        return { valid: false, error: 'Only Wardens of Magellan can convert Colony Ships to resources.' };
      }
      const count = action.count ?? 1;
      if (count < 1) {
        return { valid: false, error: 'Must convert at least 1 Colony Ship.' };
      }
      if (player.colonyShips.ready < count) {
        return { valid: false, error: 'Not enough ready Colony Ships to convert.' };
      }
      if (action.resource !== 'money' && action.resource !== 'science' && action.resource !== 'materials') {
        return { valid: false, error: 'Invalid resource type for conversion.' };
      }
      return { valid: true };
    }

    case 'PLACE_SHRINE': {
      if (player.faction.id !== 'enlightened_of_lyra') {
        return { valid: false, error: 'Only Enlightened of Lyra can place Shrines.' };
      }
      return validateShrinePlacementRequest(state, player, action, 0);
    }

    case 'REROLL_COMBAT_DIE': {
      const isLyra = player.faction.id === 'enlightened_of_lyra';
      const isSentinels = player.faction.id === 'the_sentinels';
      if (!isLyra && !isSentinels) {
        return { valid: false, error: 'Only Enlightened of Lyra or The Sentinels can reroll combat dice.' };
      }
      if (!state.activeCombat || state.phase !== 'COMBAT_PHASE') {
        return { valid: false, error: 'No active combat to reroll dice in.' };
      }
      if (!state.activeCombat.pendingDamageAssignment) {
        return {
          valid: false,
          error: 'Turn off Auto-assign before firing to reroll combat dice before damage is resolved.',
        };
      }
      if (isLyra && player.colonyShips.ready < 1) {
        return { valid: false, error: 'No ready Colony Ships available to flip for reroll.' };
      }
      if (isSentinels) {
        const roundKey = getSentinelRerollRoundKey(player.id, state.activeCombat);
        if (!roundKey) {
          return { valid: false, error: 'Favour of the Fates only applies during Missile and Engagement rounds (not Bombardment).' };
        }
        if ((state.activeCombat.sentinelRerollUsedKeys || []).includes(roundKey)) {
          return { valid: false, error: 'Favour of the Fates already used its 1 free reroll in this round.' };
        }
      }
      const pendingRolls = state.activeCombat.pendingDamageAssignment.rolls;
      if (!pendingRolls || action.rollIndex < 0 || action.rollIndex >= pendingRolls.length) {
        return { valid: false, error: 'Invalid combat roll index to reroll.' };
      }
      const targetRoll = pendingRolls[action.rollIndex]!;
      if (targetRoll.shipOwner !== player.id) {
        return { valid: false, error: 'You can only reroll your own dice.' };
      }
      return { valid: true };
    }

    case 'REROLL_BOMBARDMENT_DIE': {
      if (player.faction.id !== 'enlightened_of_lyra') {
        return { valid: false, error: 'Only Enlightened of Lyra can reroll bombardment dice using Colony Ships.' };
      }
      if (!state.pendingCombatConquest || state.pendingCombatConquest.winnerPlayerId !== action.playerId) {
        return { valid: false, error: 'No pending bombardment for this player.' };
      }
      if (state.pendingCombatConquest.sectorId !== action.sectorId) {
        return { valid: false, error: 'Sector mismatch for bombardment reroll.' };
      }
      const summary = state.pendingCombatConquest.bombardmentSummary;
      if (!summary?.isPendingConfirm) {
        return { valid: false, error: 'Bombardment has already been resolved.' };
      }
      if (player.colonyShips.ready < 1) {
        return { valid: false, error: 'No ready Colony Ships available to flip for reroll.' };
      }
      if (action.rollIndex < 0 || action.rollIndex >= summary.rolls.length) {
        return { valid: false, error: 'Invalid bombardment roll index to reroll.' };
      }
      return { valid: true };
    }

    case 'CONFIRM_BOMBARDMENT': {
      if (!state.pendingCombatConquest || state.pendingCombatConquest.winnerPlayerId !== action.playerId) {
        return { valid: false, error: 'No pending bombardment for this player.' };
      }
      if (state.pendingCombatConquest.sectorId !== action.sectorId) {
        return { valid: false, error: 'Sector mismatch for confirming bombardment.' };
      }
      if (!state.pendingCombatConquest.bombardmentSummary?.isPendingConfirm) {
        return { valid: false, error: 'No unconfirmed bombardment rolls pending.' };
      }
      return { valid: true };
    }

    case 'SELECT_BOMBARDMENT_TARGETS': {
      if (!state.pendingCombatConquest || state.pendingCombatConquest.winnerPlayerId !== action.playerId) {
        return { valid: false, error: 'Only the attacker can select bombardment targets.' };
      }
      if (state.pendingCombatConquest.sectorId !== action.sectorId) {
        return { valid: false, error: 'Sector mismatch for bombardment target selection.' };
      }
      const summary = state.pendingCombatConquest.bombardmentSummary;
      if (!summary?.isPendingTargetSelection) {
        return { valid: false, error: 'Bombardment target selection is not pending.' };
      }
      const sector = state.sectors.find((s) => s.id === action.sectorId);
      if (!sector) return { valid: false, error: 'Sector not found.' };

      const nonPlantaIndices = sector.planets
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => {
          if (!p.colonizedBy || p.colonizedBy === action.playerId) return false;
          const owner = state.players.find((pl) => pl.id === p.colonizedBy);
          return owner?.faction.id !== 'planta';
        })
        .map(({ idx }) => idx);
      const requiredCount = Math.min(summary.totalDamage, nonPlantaIndices.length);
      const uniqueTargets = Array.from(new Set(action.targetPlanetIndices || []));
      if (uniqueTargets.length !== (action.targetPlanetIndices || []).length) {
        return { valid: false, error: 'Duplicate planet targets cannot be selected.' };
      }
      if (uniqueTargets.length !== requiredCount) {
        return {
          valid: false,
          error: `Must select exactly ${requiredCount} population cube(s) to destroy.`,
        };
      }
      if (!uniqueTargets.every((idx) => nonPlantaIndices.includes(idx))) {
        return { valid: false, error: 'One or more selected planets do not hold eligible opponent population.' };
      }
      return { valid: true };
    }

    case 'CHOOSE_POPULATION_RETURN_TRACK': {
      const pending = state.pendingPopulationReturnChoices?.find(
        (c) =>
          c.playerId === action.playerId &&
          c.sectorId === action.sectorId &&
          c.planetIndex === action.planetIndex
      );
      if (!pending) {
        return { valid: false, error: 'No pending destroyed population track choice for this player.' };
      }
      if (!pending.allowedTracks.includes(action.resource)) {
        return {
          valid: false,
          error: `${pending.isOrbital ? 'Orbital' : 'Wild'} population cube cannot return to the ${action.resource} track.`,
        };
      }
      const { selectableTracks } = getAllowedReturnTracksForPlanet(player, pending.allowedTracks);
      if (!selectableTracks.includes(action.resource)) {
        return {
          valid: false,
          error: `Your ${action.resource.toUpperCase()} track is already full (11 cubes). Choose another eligible track.`,
        };
      }
      return { valid: true };
    }

    case 'CHOOSE_EXILES_ORBITAL_CUBE': {
      if (!state.pendingExilesOrbitalSetup) {
        return { valid: false, error: 'No pending Exiles orbital setup.' };
      }
      if (state.pendingExilesOrbitalSetup.playerId !== action.playerId) {
        return { valid: false, error: 'Only The Exiles commander can make this choice.' };
      }
      if (action.resource !== 'money' && action.resource !== 'science') {
        return { valid: false, error: 'Must choose either money or science cube.' };
      }
      return { valid: true };
    }

    case 'CHOOSE_RA_ARTIFACT_CUBE': {
      if (!state.pendingRaArtifactSetup) {
        return { valid: false, error: 'No pending Remnants of Ra Artifact setup.' };
      }
      if (state.pendingRaArtifactSetup.playerId !== action.playerId) {
        return { valid: false, error: 'Only the Remnants of Ra commander can make this choice.' };
      }
      if (action.resource !== 'money' && action.resource !== 'science' && action.resource !== 'material') {
        return { valid: false, error: 'Must choose a money, science, or material population cube.' };
      }
      if (player.population[action.resource].cubesOnBoard <= 0) {
        return { valid: false, error: `No ${action.resource} population cubes remaining on track.` };
      }
      return { valid: true };
    }

    case 'CHOOSE_SPIRAL_STARTING_TECH': {
      if (!state.pendingSpiralTechSetup) {
        return { valid: false, error: 'No pending The Spiral starting tech setup.' };
      }
      if (state.pendingSpiralTechSetup.playerId !== action.playerId) {
        return { valid: false, error: 'Only The Spiral commander can select the starting tech tile.' };
      }
      const eligible = getEligibleSpiralStartingTechs(state.techSupply);
      if (!eligible.some((t) => t.id === action.techId)) {
        return {
          valid: false,
          error: 'Selected technology must be available and tied for lowest printed cost in the Tech Tray.',
        };
      }
      return { valid: true };
    }

    case 'CHOOSE_MIDAS_STARTING_CUBE': {
      if (!state.pendingMidasStartingCubeSetup) {
        return { valid: false, error: 'No pending Legion of Midas starting cube setup.' };
      }
      if (state.pendingMidasStartingCubeSetup.playerId !== action.playerId) {
        return { valid: false, error: 'Only the Legion of Midas commander can make this choice.' };
      }
      if (action.resource !== 'money' && action.resource !== 'science' && action.resource !== 'material') {
        return { valid: false, error: 'Must choose a money, science, or material population cube.' };
      }
      if (player.population[action.resource].cubesOnBoard <= 0) {
        return { valid: false, error: `No ${action.resource} population cubes remaining on track.` };
      }
      return { valid: true };
    }

    case 'CONFIGURE_SPIRAL_SHIFT_PORT': {
      if (state.phase !== 'COMBAT_PHASE' || !state.activeCombat) {
        return { valid: false, error: 'No active combat in progress for Shift Port configuration.' };
      }
      if (state.activeCombat.sectorId !== action.sectorId) {
        return { valid: false, error: 'Shift Port configuration sector does not match active combat sector.' };
      }
      if (player.faction.id !== 'the_spiral') {
        return { valid: false, error: 'Only The Spiral possesses Shift Ports.' };
      }
      const isParticipant = state.activeCombat.participatingPlayerIds?.includes(player.id);
      if (!isParticipant) {
        return { valid: false, error: 'You are not a participant in this sector engagement.' };
      }
      const sector = state.sectors.find((s) => s.id === action.sectorId);
      if (sector) {
        const expectedSpiralId = getPendingSpiralShiftPlayerId(state.players, sector, state.activeCombat);
        if (expectedSpiralId && expectedSpiralId !== player.id) {
          return {
            valid: false,
            error: 'Waiting for earlier attacker pre-combat configuration before Shift Port selection.',
          };
        }
        if (!expectedSpiralId && getPendingTechnoMagicPlayerId(state.players, sector, state.activeCombat)) {
          return {
            valid: false,
            error: 'Defender chooses last: attacker must finish Techno-Magic before defender Shift Port configuration.',
          };
        }
      }
      const phase2 = isSpiralPhase2(player.techTrack.researched);
      for (const [shipType, mode] of Object.entries(action.choices || {})) {
        if (mode !== 'cannon' && mode !== 'computer' && mode !== 'hull') {
          return { valid: false, error: `Invalid Shift Port mode: ${mode}.` };
        }
        const bp = player.blueprints[shipType as ShipType];
        if (!bp || getShiftPortSlotIndex(bp) === -1) {
          return { valid: false, error: `${shipType.toUpperCase()} does not have a Shift Port.` };
        }
        const check = canBlueprintPowerShiftMode(bp, mode, phase2, state.expansions);
        if (!check.allowed) {
          return {
            valid: false,
            error: `${shipType.toUpperCase()} cannot power ${check.part.name} (requires ${check.requiredPower}⚡, only ${check.sparePower}⚡ spare power available).`,
          };
        }
      }
      return { valid: true };
    }

    case 'CHOOSE_TECHNOMAGES_STARTING_TECH': {
      if (!state.pendingTechnoMagesTechSetup) {
        return { valid: false, error: 'No pending Techno-Mages starting tech decision.' };
      }
      if (state.pendingTechnoMagesTechSetup.playerId !== action.playerId) {
        return { valid: false, error: 'Only the Techno-Mages commander can make this starting tech decision.' };
      }
      if (action.techId === null) {
        return { valid: true };
      }
      const tech = state.techSupply.find((t) => t.id === action.techId);
      if (!tech) {
        return { valid: false, error: 'Selected technology is not available in the Tech Tray.' };
      }
      const targetTrack: 'military' | 'grid' | 'nano' =
        tech.category === 'military' || tech.category === 'grid' || tech.category === 'nano'
          ? tech.category
          : action.targetTrack || 'nano';
      const cost = Math.max(
        tech.minCost,
        calculateTechCost(tech, 0, targetTrack, player.faction.id) - getMinorSpeciesTechDiscount(player)
      );
      if (player.resources.science < cost) {
        return {
          valid: false,
          error: `Insufficient starting Science (${player.resources.science}) to purchase ${tech.name} (costs ${cost} Science).`,
        };
      }
      return { valid: true };
    }

    case 'SET_TECHNO_MAGIC_UPGRADES': {
      if (state.phase !== 'COMBAT_PHASE' || !state.activeCombat) {
        return { valid: false, error: 'No active combat in progress for Techno-Magic.' };
      }
      if (state.activeCombat.sectorId !== action.sectorId) {
        return { valid: false, error: 'Techno-Magic sector does not match active combat sector.' };
      }
      if (player.faction.id !== 'techno_mages') {
        return { valid: false, error: 'Only Techno-Mages possess Techno-Magic.' };
      }
      if (!state.activeCombat.participatingPlayerIds?.includes(player.id)) {
        return { valid: false, error: 'You are not a participant in this sector engagement.' };
      }
      const sector = state.sectors.find((s) => s.id === action.sectorId);
      if (sector) {
        const expectedTmId = getPendingTechnoMagicPlayerId(state.players, sector, state.activeCombat);
        if (expectedTmId !== action.playerId) {
          return {
            valid: false,
            error: 'Defender chooses last: waiting for attacker pre-combat configuration first.',
          };
        }
      }
      const activeSub = sector?.isNebula ? state.activeCombat.subsector : undefined;
      const scopedCombatShips = sector
        ? activeSub
          ? sector.ships.filter((sh) => (sh.subsector ?? 1) === activeSub)
          : sector.ships
        : [];
      const eligibleIds = new Set(getEligibleTechnoMagicParts(player, state.expansions).map((p) => p.id));
      const seenTypes = new Set<ShipType>();
      for (const upg of action.upgrades || []) {
        if (seenTypes.has(upg.shipType)) {
          return { valid: false, error: `Can only temporarily upgrade 1 slot per ship blueprint (${upg.shipType}).` };
        }
        seenTypes.add(upg.shipType);
        if (sector && !scopedCombatShips.some((sh) => sh.ownerId === player.id && sh.type === upg.shipType)) {
          return {
            valid: false,
            error: `Techno-Magic only applies to ship classes participating in this combat (${upg.shipType} has no ships in battle).`,
          };
        }
        const bp = player.blueprints[upg.shipType];
        if (!bp) {
          return { valid: false, error: `Blueprint ${upg.shipType} not found.` };
        }
        if (upg.slotIndex < 0 || upg.slotIndex >= bp.slots.length) {
          return { valid: false, error: `Invalid slot index ${upg.slotIndex} on ${upg.shipType}.` };
        }
        if (!upg.partId) {
          return { valid: false, error: 'Techno-Magic cannot remove ship parts; select a part to install.' };
        }
        if (ALL_ANCIENT_PART_IDS.has(upg.partId)) {
          return { valid: false, error: 'Techno-Magic cannot place Ancient ship parts.' };
        }
        if (!eligibleIds.has(upg.partId)) {
          return { valid: false, error: `Part ${upg.partId} is not unlocked for Techno-Magic.` };
        }
        const rawPart = SHIP_PARTS[upg.partId];
        if (!rawPart) {
          return { valid: false, error: `Part ${upg.partId} does not exist.` };
        }
        const candidateBp = {
          ...bp,
          slots: bp.slots.map((sl, i) => (i === upg.slotIndex ? rawPart : sl)),
        };
        const stats = calculateBlueprintStats(candidateBp, state.expansions);
        if (!stats.isValid) {
          return {
            valid: false,
            error: `Invalid temporary upgrade on ${upg.shipType.toUpperCase()}: ${stats.errors.join(' ')}`,
          };
        }
      }
      return { valid: true };
    }

    case 'SET_DIVINE_INSPIRATION': {
      if (state.phase !== 'COMBAT_PHASE' || !state.activeCombat) {
        return { valid: false, error: 'No active combat in progress for Divine Inspiration.' };
      }
      if (state.activeCombat.sectorId !== action.sectorId) {
        return { valid: false, error: 'Divine Inspiration sector does not match active combat sector.' };
      }
      if (player.faction.id !== 'children_of_light') {
        return { valid: false, error: 'Only Children of Light possess Divine Inspiration.' };
      }
      if (!state.activeCombat.participatingPlayerIds?.includes(player.id)) {
        return { valid: false, error: 'You are not a participant in this sector engagement.' };
      }
      if (action.choice !== 'hit' && action.choice !== 'shield') {
        return { valid: false, error: 'Invalid Divine Inspiration choice (must be hit or shield).' };
      }
      return { valid: true };
    }

    case 'RESOLVE_HOLY_COMMUNION': {
      if (!state.pendingHolyCommunion || state.pendingHolyCommunion.playerId !== player.id) {
        return { valid: false, error: 'No pending Holy Communion settlement prompt for this player.' };
      }
      if (state.pendingHolyCommunion.sectorId !== action.sectorId) {
        return { valid: false, error: 'Holy Communion sector mismatch.' };
      }
      const sec = state.sectors.find((s) => s.id === action.sectorId);
      if (!sec) return { valid: false, error: 'Target sector not found.' };
      if (action.claim) {
        if (sec.discOwner) {
          return { valid: false, error: `Sector ${sec.sectorNumber} is already controlled.` };
        }
        if (player.influenceTrack.discsOnTrack <= 0) {
          return { valid: false, error: 'No influence discs remaining on track to settle this sector.' };
        }
        const ancientCount = getNeutralAncientCountInSector(sec);
        const tokens = sec.prayerTokensByPlayer?.[player.id] || 0;
        if (ancientCount <= 0 || tokens < ancientCount * 2) {
          return { valid: false, error: 'Insufficient Prayer tokens to settle this Ancient sector.' };
        }
      }
      return { valid: true };
    }

    case 'CLAIM_MINOR_SPECIES': {
      if (!state.minorSpeciesSupply || state.minorSpeciesSupply.length === 0) {
        return { valid: false, error: 'Minor Species expansion is not active or no species available in supply.' };
      }
      const tile = state.minorSpeciesSupply.find((t) => t.id === action.speciesId);
      if (!tile) {
        return { valid: false, error: 'Minor Species Ambassador Tile not available in the supply.' };
      }
      if (player.resources.money < tile.cost) {
        return {
          valid: false,
          error: `Insufficient money to ally with ${tile.name}. Cost: ${tile.cost} Money, Available: ${player.resources.money}.`,
        };
      }
      const availableAmbSlots = getAvailableAmbassadorSlotsCount(player);
      if (availableAmbSlots <= 0) {
        return { valid: false, error: 'No empty Ambassador Tile spaces available on your Reputation Track.' };
      }
      if (action.speciesId === 'minor_species_population_cube') {
        if (!action.populationTrack) {
          return { valid: false, error: 'Must select a Population Track (Money, Science, or Material) for the population cube.' };
        }
        const track = player.population[action.populationTrack];
        if (!track || track.cubesOnBoard <= 0) {
          return { valid: false, error: `No population cubes remaining on the ${action.populationTrack} track.` };
        }
      }
      return { valid: true };
    }

    case 'ACTIVATE_PULSAR': {
      if (isPassedPlayer) {
        return { valid: false, error: 'You are not allowed to activate a Pulsar sector after you have passed.' };
      }
      const sector = state.sectors.find((s) => s.id === action.sectorId);
      if (!sector || !sector.isPulsar) {
        return { valid: false, error: 'Target sector is not a Pulsar sector.' };
      }
      if (sector.discOwner !== action.playerId) {
        return { valid: false, error: 'You do not control this Pulsar sector.' };
      }
      const pulsarState = state.galacticEvents?.pulsars[sector.id];
      if (pulsarState?.activatedThisRound) {
        return { valid: false, error: 'This Pulsar sector has already been activated this round.' };
      }
      const currentSlot = pulsarState?.currentSlot || sector.pulsarSlot || 'move';
      if (action.targetSlot === currentSlot) {
        return { valid: false, error: 'Must move the Pulsar Influence Disc to a different action space.' };
      }

      // Validate single activation
      if (action.targetSlot === 'move') {
        if (!action.move) {
          return { valid: false, error: 'Must provide move parameters for Pulsar Move activation.' };
        }
        const fromSec = state.sectors.find((s) => s.id === action.move!.fromSectorId);
        const toSec = state.sectors.find((s) => s.id === action.move!.toSectorId);
        if (!fromSec || !toSec) return { valid: false, error: 'Sector not found for Pulsar move.' };
        const ship = fromSec.ships.find((s) => s.id === action.move!.shipId && s.ownerId === action.playerId);
        if (!ship) return { valid: false, error: 'Ship not found in origin sector.' };
        const hasWormholeGen = playerHasWormholeGenerator(player);
        const isInternalNebula = fromSec.id === toSec.id && fromSec.isNebula;
        const isConnected = isInternalNebula || areSectorsConnected(fromSec, toSec, hasWormholeGen, state.warpedUniverse?.conduits);
        if (!isConnected) return { valid: false, error: 'Wormhole does not connect sectors for Pulsar move.' };
      } else if (action.targetSlot === 'build') {
        if (!action.build) {
          return { valid: false, error: 'Must provide build parameters for Pulsar Build activation.' };
        }
        const bSec = state.sectors.find((s) => s.id === action.build!.sectorId);
        if (!bSec || bSec.discOwner !== action.playerId) {
          return { valid: false, error: 'Must control target sector to build with Pulsar.' };
        }
        if (action.build.itemType === 'monolith' && player.faction.id === 'mega_war_inc') {
          return { valid: false, error: 'Mega War Inc. cannot construct Monoliths.' };
        }
        if (action.build.itemType === 'ancient') {
          return { valid: false, error: 'Ancient ships cannot be constructed.' };
        }
        if (action.build.itemType === 'cruiser' && player.faction.id === 'children_of_light') {
          return { valid: false, error: 'Children of Light cannot construct Cruisers.' };
        }
        if (action.build.itemType === 'dreadnought' && player.faction.id === 'rho_indi_syndicate') {
          return { valid: false, error: 'Rho Indi Syndicate cannot construct Dreadnoughts.' };
        }
        if (action.build.itemType === 'starbase') {
          if (player.faction.id === 'the_exiles') {
            return { valid: false, error: 'The Exiles cannot construct Starbases.' };
          }
          if (!player.techTrack.researched.some((t) => t.id === 'starbase')) {
            return { valid: false, error: 'Must research Starbase tech before building Starbases.' };
          }
        }
        const basePulsarCost = getBaseBuildItemCost(player, action.build.itemType);
        const discount = getMinorSpeciesBuildDiscount(player, action.build.itemType);
        const cost = Math.max(0, basePulsarCost - discount);
        if (player.resources.materials < cost) {
          return { valid: false, error: `Insufficient materials for Pulsar build. Required: ${cost}, Available: ${player.resources.materials}.` };
        }
      } else if (action.targetSlot === 'upgrade') {
        if (!action.upgrade) {
          return { valid: false, error: 'Must provide upgrade parameters for Pulsar Upgrade activation.' };
        }
        const bp = player.blueprints[action.upgrade.shipType];
        if (!bp) return { valid: false, error: 'Blueprint not found for Pulsar upgrade.' };
      }
      return { valid: true };
    }

    case 'RETURN_BLACK_HOLE_SHIP': {
      const delayedShip = state.galacticEvents?.blackHoleDelayedShips.find(
        (s) => s.shipId === action.shipId && s.ownerId === action.playerId
      );
      if (!delayedShip) {
        return { valid: false, error: 'No ship found in Black Hole spacetime anomaly for this player.' };
      }
      if (delayedShip.returnRound > state.round) {
        return { valid: false, error: `Ship cannot return yet; scheduled for Round ${delayedShip.returnRound} (current: ${state.round}).` };
      }
      const targetSec = state.sectors.find((s) => s.id === action.targetSectorId);
      if (!targetSec) {
        return { valid: false, error: 'Target sector not found.' };
      }
      const legalSectors = getLegalBlackHoleReturnSectors(delayedShip.blackHoleSectorNumber, state.sectors);
      if (!legalSectors.some((s) => s.id === targetSec.id)) {
        return {
          valid: false,
          error: delayedShip.blackHoleSectorNumber === 396
            ? 'Cygnus X-1 ships can only return to an Inner (Ring I) sector.'
            : 'V616 Mon ships can only return to a sector with a wormhole facing an empty Zone.',
        };
      }
      return { valid: true };
    }

    case 'DRAFT_FACTION': {
      if (state.phase !== 'DRAFT_PHASE' || !state.factionDraft) {
        return { valid: false, error: 'Not currently in Faction Draft phase.' };
      }
      const draft = state.factionDraft;
      const currentDrafterId = draft.draftOrder[draft.currentDraftIndex];
      if (action.playerId !== currentDrafterId) {
        return { valid: false, error: 'Not your turn to draft a faction.' };
      }
      if (!draft.availableFactionIds.includes(action.factionId)) {
        return { valid: false, error: 'Faction is not available to draft.' };
      }
      const conflictingPlayer = state.players.find(
        (p) =>
          p.faction?.id &&
          p.faction.id !== 'drafting' &&
          areFactionsConflictingColor(p.faction.id, action.factionId)
      );
      if (conflictingPlayer) {
        return {
          valid: false,
          error: `Color conflict with ${conflictingPlayer.name} (${conflictingPlayer.faction.name}).`,
        };
      }
      return { valid: true };
    }

    case 'SET_PASS_IN_ADVANCE': {
      if (player.hasPassed || state.passedPlayerIds.includes(player.id)) {
        return { valid: false, error: 'You have already passed this round.' };
      }
      return { valid: true };
    }

    default:
      return { valid: true };
  }
}

/**
 * Checks whether a planet slot can legally host a Lyra Shrine of the given cost resource.
 * Shrines may be placed on uncolonized or colonized matching-color/gray planets in controlled sectors,
 * provided the slot is a planet (not an Orbital) and does not already have a Shrine.
 */
export function isPlanetEligibleForShrine(
  planet: Pick<SectorTile['planets'][number], 'resource' | 'shrineOwner' | 'isOrbital'>,
  costResource: 'money' | 'science' | 'materials'
): boolean {
  if (planet.shrineOwner || planet.isOrbital) return false;
  const planetRes = planet.resource;
  return (
    planetRes === 'any' ||
    (costResource === 'science' && planetRes === 'science') ||
    (costResource === 'money' && planetRes === 'money') ||
    (costResource === 'materials' && (planetRes === 'materials' || planetRes === 'material'))
  );
}

/**
 * Shared validator for Lyra Shrine placement (both inline with RESEARCH and standalone PLACE_SHRINE).
 */
function validateShrinePlacementRequest(
  state: GameState,
  player: PlayerState,
  placement: { row: number; col: number; sectorId: string; planetId: string },
  reservedScienceCost: number
): { valid: boolean; error?: string } {
  if (!player.shrineBoard) {
    return { valid: false, error: 'Lyra Shrine Board not found.' };
  }
  const { row, col, sectorId, planetId } = placement;
  if (row < 0 || row > 2 || col < 0 || col > 2) {
    return { valid: false, error: 'Invalid Shrine Board slot coordinate.' };
  }
  const slot = player.shrineBoard.slots[row]?.[col];
  if (!slot) {
    return { valid: false, error: 'Shrine slot not found.' };
  }
  if (slot.built) {
    return { valid: false, error: 'This Shrine has already been placed.' };
  }
  const targetSector = state.sectors.find((s) => s.id === sectorId);
  if (!targetSector) {
    return { valid: false, error: 'Target sector not found.' };
  }
  if (targetSector.discOwner !== player.id) {
    return { valid: false, error: 'You must control the sector to place a Shrine.' };
  }
  const planet = targetSector.planets.find((p) => p.id === planetId);
  if (!planet) {
    return { valid: false, error: 'Target planet not found.' };
  }
  if (planet.shrineOwner) {
    return { valid: false, error: 'Each planet may only have one Shrine.' };
  }
  if (planet.isOrbital) {
    return { valid: false, error: 'Shrines must be placed next to a planet, not an Orbital.' };
  }
  const costRes = slot.costResource;
  if (!isPlanetEligibleForShrine(planet, costRes)) {
    return {
      valid: false,
      error: `Shrine costing ${costRes} must be placed next to a matching ${costRes} planet or a gray planet.`,
    };
  }
  const availableResource =
    costRes === 'science' ? player.resources.science - reservedScienceCost : player.resources[costRes];
  if (availableResource < slot.costAmount) {
    return { valid: false, error: `Not enough ${costRes} to place this Shrine (costs ${slot.costAmount}).` };
  }
  return { valid: true };
}

/**
 * Enqueues a discovery decision on state: sets `state.pendingDiscovery` directly
 * when idle, or appends to `state.pendingDiscoveryQueue` when one is already active.
 */
export function enqueuePendingDiscovery(state: GameState, pd: PendingDiscovery): void {
  if (!state.pendingDiscovery) {
    state.pendingDiscovery = pd;
  } else {
    state.pendingDiscoveryQueue = [...(state.pendingDiscoveryQueue || []), pd];
  }
}

function shiftNextPendingDiscovery(state: GameState): void {
  if (state.pendingDiscovery) return;
  if (state.pendingDiscoveryQueue && state.pendingDiscoveryQueue.length > 0) {
    state.pendingDiscovery = state.pendingDiscoveryQueue.shift() || null;
    if (state.pendingDiscoveryQueue.length === 0) {
      state.pendingDiscoveryQueue = undefined;
    }
  }
}

export function applyShrinePlacement(
  state: GameState,
  player: PlayerState,
  placement: { row: number; col: number; sectorId: string; planetId: string }
): void {
  if (!player.shrineBoard) return;
  const { row, col, sectorId, planetId } = placement;
  const slot = player.shrineBoard.slots[row]?.[col];
  if (!slot || slot.built) return;

  const targetSector = state.sectors.find((s) => s.id === sectorId);
  const planet = targetSector?.planets.find((p) => p.id === planetId);
  if (!targetSector || targetSector.discOwner !== player.id || !planet || !isPlanetEligibleForShrine(planet, slot.costResource)) {
    return;
  }

  const costRes = slot.costResource;
  player.resources[costRes] -= slot.costAmount;
  slot.built = true;
  slot.sectorId = sectorId;
  slot.planetId = planetId;
  planet.shrineOwner = player.id;

  state.log.unshift({
    id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
    timestamp: Date.now(),
    round: state.round,
    phase: state.phase,
    playerId: player.id,
    message: `${player.name} placed a Shrine on Sector ${targetSector?.sectorNumber || sectorId} next to ${planet?.resource.toUpperCase()} planet for ${slot.costAmount} ${costRes.toUpperCase()}!`,
    type: 'action',
  });

  // Check row completion bonus
  const rowSlots = player.shrineBoard.slots[row];
  if (rowSlots && rowSlots.every((s) => s.built) && !player.shrineBoard.rowBonusesClaimed[row]) {
    player.shrineBoard.rowBonusesClaimed[row] = true;
    if (row === 0) {
      player.hasWormholeGeneratorAbility = true;
      state.log.unshift({
        id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        playerId: player.id,
        message: `🌟 ${player.name} completed Row 1 of their Shrine Board and unlocked the Wormhole Generator ability!`,
        type: 'tech',
      });
    } else if (row === 1) {
      const disc = drawDiscoveryTileForPlayer(state.discoveryBag, player.faction.id === 'atlantians');
      const startingSector = state.sectors.find((s) => s.sectorNumber === 238 || s.id === `home_sector_${player.id}`);
      const controlsStart = Boolean(startingSector && startingSector.discOwner === player.id);

      const placesInSector = Boolean(
        disc.immediateReward?.grantStructure ||
        disc.immediateReward?.grantShipType ||
        disc.id === 'disc_ancient_cruiser' ||
        disc.immediateReward?.warpPortal
      );

      if (placesInSector && !controlsStart && player.faction.id !== 'atlantians') {
        player.keptDiscoveryTiles = player.keptDiscoveryTiles || [];
        player.keptDiscoveryTiles.push(disc);
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          playerId: player.id,
          message: `🌟 ${player.name} completed Row 2 of their Shrine Board and drew Discovery Tile "${disc.name}". Since they do not control their Starting Sector, it was kept for 2 VP!`,
          type: 'tech',
        });
      } else {
        const pd = buildPendingDiscoveryForPlayer(
          state.discoveryBag,
          player,
          startingSector?.id || state.sectors[0]?.id || 'sec_1',
          disc,
          false
        );
        enqueuePendingDiscovery(state, pd);
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          playerId: player.id,
          message: `🌟 ${player.name} completed Row 2 of their Shrine Board and drew Discovery Tile "${disc.name}"! Must decide whether to claim reward or keep for 2 VP.`,
          type: 'tech',
        });
      }
    } else if (row === 2) {
      player.influenceTrack.totalDiscs += 1;
      player.influenceTrack.discsOnTrack += 1;
      player.lyraExtraDiscClaimed = true;
      state.log.unshift({
        id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        playerId: player.id,
        message: `🌟 ${player.name} completed Row 3 of their Shrine Board and gained +1 bonus Influence Disc!`,
        type: 'action',
      });
    }
  }
}

export function checkMagellanFourthTechDiscovery(state: GameState, player: PlayerState): void {
  if (
    player.faction.id === 'wardens_of_magellan' &&
    !player.magellanDiscoveryResolved &&
    player.magellanDiscoveryTile
  ) {
    const hasFourthTech =
      player.techTrack.militaryCount >= 4 ||
      player.techTrack.gridCount >= 4 ||
      player.techTrack.nanoCount >= 4;

    if (hasFourthTech) {
      player.magellanDiscoveryResolved = true;
      const tile = player.magellanDiscoveryTile;
      player.magellanDiscoveryTile = null;

      const startingSector = state.sectors.find(
        (s) => s.sectorNumber === 233 || s.id === `home_sector_${player.id}`
      );
      const controlsStart = Boolean(startingSector && startingSector.discOwner === player.id);

      const placesInSector = Boolean(
        tile.immediateReward?.grantStructure ||
        tile.immediateReward?.grantShipType ||
        tile.id === 'disc_ancient_cruiser' ||
        tile.immediateReward?.warpPortal
      );

      if (placesInSector && !controlsStart && player.faction.id !== 'atlantians') {
        player.keptDiscoveryTiles = player.keptDiscoveryTiles || [];
        player.keptDiscoveryTiles.push(tile);
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          playerId: player.id,
          message: `✨ ${player.name} placed a 4th tech on a tech track! Revealed facedown Discovery Tile "${tile.name}". Since they do not control their Starting Sector, it was kept for 2 VP!`,
          type: 'tech',
        });
      } else {
        const pd = buildPendingDiscoveryForPlayer(
          state.discoveryBag,
          player,
          startingSector?.id || state.sectors[0]?.id || 'sec_1',
          tile,
          false
        );
        enqueuePendingDiscovery(state, pd);
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          playerId: player.id,
          message: `✨ ${player.name} placed a 4th tech on a tech track! Revealed facedown Discovery Tile "${tile.name}"! Must decide whether to claim reward or keep for 2 VP.`,
          type: 'tech',
        });
      }
    }
  }
}

export function applyCombatDieReroll(state: GameState, player: PlayerState, rollIndex: number): void {
  if (!state.activeCombat?.pendingDamageAssignment) return;
  const sector = state.sectors.find((s) => s.id === state.activeCombat!.sectorId);
  if (!sector) return;

  const pendingSalvo = state.activeCombat.pendingDamageAssignment;
  if (rollIndex < 0 || rollIndex >= pendingSalvo.rolls.length) return;
  const targetRoll = { ...pendingSalvo.rolls[rollIndex]! };
  if (targetRoll.shipOwner !== player.id) return;

  const isSentinels = player.faction.id === 'the_sentinels';
  if (isSentinels) {
    const roundKey = getSentinelRerollRoundKey(player.id, state.activeCombat);
    if (roundKey) {
      state.activeCombat.sentinelRerollUsedKeys = [
        ...(state.activeCombat.sentinelRerollUsedKeys || []),
        roundKey,
      ];
    }
  } else {
    player.colonyShips.ready = Math.max(0, player.colonyShips.ready - 1);
  }

  let newRollVal = 0;
  let newIsHit = false;
  let newDmg = 0;

  if (targetRoll.dieColor === 'purple') {
    const purpleRes = rollPurpleDie();
    newRollVal = purpleRes.rawRoll;
    newIsHit = purpleRes.isHit;
    newDmg = purpleRes.targetDamage;
    targetRoll.roll = purpleRes.rawRoll;
    targetRoll.modifiedRoll = purpleRes.rawRoll;
    targetRoll.isHit = purpleRes.isHit;
    targetRoll.damage = purpleRes.targetDamage;
    targetRoll.selfDamage = purpleRes.selfDamage;
    targetRoll.symbol = purpleRes.symbol;
  } else {
    newRollVal = rollD6();
    const computerBonus = pendingSalvo.computerBonus ?? (targetRoll.modifiedRoll - targetRoll.roll);
    const modified = newRollVal + computerBonus;
    const scopedSector =
      sector.isNebula && state.activeCombat.subsector
        ? { ...sector, ships: sector.ships.filter((s) => (s.subsector ?? 1) === state.activeCombat!.subsector) }
        : sector;
    const enemyTargets = buildCombatUnitsForSector(
      scopedSector,
      state.players,
      state.activeCombat.participatingPlayerIds,
      state.neutralShipBlueprints,
      state.expansions
    ).filter((u) => u.ownerId !== player.id && u.currentDamage < u.maxHull);
    const canHitAny =
      enemyTargets.length === 0 ||
      enemyTargets.some((t) => modified - t.shieldBonus >= 6);
    if (newRollVal === 6) {
      newIsHit = true;
    } else if (newRollVal === 1) {
      newIsHit = false;
    } else {
      newIsHit = canHitAny;
    }
    const singleDieDmg =
      targetRoll.damage > 0
        ? targetRoll.damage
        : targetRoll.dieColor === 'red'
        ? 4
        : targetRoll.dieColor === 'blue'
        ? 3
        : targetRoll.dieColor === 'orange'
        ? 2
        : 1;
    newDmg = newIsHit ? singleDieDmg : 0;
    targetRoll.roll = newRollVal;
    targetRoll.modifiedRoll = modified;
    targetRoll.isHit = newIsHit;
    targetRoll.damage = singleDieDmg;
  }
  delete targetRoll.splitAssignments;

  pendingSalvo.rolls[rollIndex] = targetRoll;
  if (state.activeCombat.lastRolls && state.activeCombat.lastRolls[rollIndex]) {
    state.activeCombat.lastRolls[rollIndex] = { ...targetRoll };
  }

  state.log.unshift({
    id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
    timestamp: Date.now(),
    round: state.round,
    phase: state.phase,
    playerId: player.id,
    message: isSentinels
      ? `🎲 ${player.name} invoked Favour of the Fates to reroll die #${rollIndex + 1}: rolled ${newRollVal} (${newIsHit ? `HIT! [${newDmg} dmg]` : 'MISS'})!`
      : `🎲 ${player.name} flipped 1 Colony Ship to reroll die #${rollIndex + 1}: rolled ${newRollVal} (${newIsHit ? `HIT! [${newDmg} dmg]` : 'MISS'})!`,
    type: 'combat',
  });
}

/**
 * Bug 194: All orbitals controlled by The Exiles count as ships no matter who built them.
 * Ensures that whenever a sector is controlled by The Exiles (discOwner === exilesPlayer.id),
 * all orbitals in the sector have a corresponding orbital ship in sector.ships owned by The Exiles.
 */
export function syncExilesOrbitalShips(state: GameState): void {
  // If active combat is underway in this sector, don't resurrect destroyed ships mid-combat!
  const activeCombatSectorId = state.activeCombat?.sectorId;
  const exilesPlayer = state.players.find((p) => p.faction.id === 'the_exiles');
  if (!exilesPlayer) return;

  for (const sector of state.sectors) {
    if (sector.id === activeCombatSectorId) {
      continue;
    }
    if (sector.discOwner === exilesPlayer.id) {
      const orbitalPlanets = sector.planets.filter((p) => p.isOrbital);
      const totalOrbitals = Math.max(
        sector.structures?.orbital ? 1 : 0,
        orbitalPlanets.length
      );

      // Reassign any orbital ships in this sector to exilesPlayer.id
      for (const ship of sector.ships) {
        if (ship.type === 'orbital' && ship.ownerId !== exilesPlayer.id) {
          ship.ownerId = exilesPlayer.id;
        }
      }

      // Count Exiles orbital ships in sector.ships
      const exilesOrbitalShips = sector.ships.filter(
        (s) => s.ownerId === exilesPlayer.id && s.type === 'orbital'
      );

      if (exilesOrbitalShips.length < totalOrbitals) {
        for (let i = exilesOrbitalShips.length; i < totalOrbitals; i++) {
          sector.ships.push({
            id: `ship_${exilesPlayer.id}_orbital_${sector.id}_${i}_${Date.now()}`,
            ownerId: exilesPlayer.id,
            type: 'orbital',
            damage: 0,
          });
        }
      }
    } else {
      // If Exiles does NOT control the sector, any orbital ships belonging to Exiles are removed
      if (sector.ships.some((s) => s.ownerId === exilesPlayer.id && s.type === 'orbital')) {
        sector.ships = sector.ships.filter(
          (s) => !(s.ownerId === exilesPlayer.id && s.type === 'orbital')
        );
      }
    }
  }
}

function internalExecuteAction(state: GameState, action: GameAction): ActionResult {
  const validation = validateAction(state, action);
  if (!validation.valid) {
    return { success: false, newState: state, error: validation.error };
  }

  // Clone state
  const newState: GameState = JSON.parse(JSON.stringify(state));
  const playerIndex = newState.players.findIndex((p) => p.id === action.playerId);
  const player = newState.players[playerIndex]!;

  // Taking any non-PASS action breaks the consecutive pass streak
  if (
    action.type !== 'PASS' &&
    action.type !== 'CONFIRM_TURN_ACTION' &&
    action.type !== 'REVERT_TURN_ACTION' &&
    action.type !== 'COLONIZE' &&
    action.type !== 'TRADE' &&
    action.type !== 'DISCOVERY_CHOICE' &&
    action.type !== 'CLAIM_REPUTATION_TILE' &&
    action.type !== 'RESOLVE_COMBAT_STEP' &&
    action.type !== 'COMBAT_CONQUEST' &&
    action.type !== 'ALLOCATE_ARTIFACT_REWARD' &&
    action.type !== 'ABANDON_SECTOR_BANKRUPTCY' &&
    action.type !== 'DIPLOMACY_EXCHANGE' &&
    action.type !== 'PROPOSE_DIPLOMACY' &&
    action.type !== 'RESPOND_DIPLOMACY' &&
    action.type !== 'CONVERT_COLONY_SHIP' &&
    action.type !== 'REROLL_COMBAT_DIE' &&
    action.type !== 'REROLL_BOMBARDMENT_DIE' &&
    action.type !== 'CONFIRM_BOMBARDMENT' &&
    action.type !== 'SELECT_BOMBARDMENT_TARGETS' &&
    action.type !== 'CHOOSE_POPULATION_RETURN_TRACK' &&
    action.type !== 'CHOOSE_EXILES_ORBITAL_CUBE' &&
    action.type !== 'CHOOSE_RA_ARTIFACT_CUBE' &&
    action.type !== 'CLAIM_MINOR_SPECIES' &&
    action.type !== 'BETRAY_ALLIANCE' &&
    action.type !== 'RETURN_AMBASSADOR_CUBE' &&
    action.type !== 'SET_COMBAT_PLAN' &&
    action.type !== 'RESIGN'
  ) {
    newState.consecutivePasses = 0;
  }

  const addLog = (message: string, type: GameLogEntry['type'] = 'action', playerIdOverride?: string) => {
    newState.log.unshift({
      id: `log_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
      timestamp: Date.now(),
      round: newState.round,
      phase: newState.phase,
      playerId: playerIdOverride ?? action.playerId,
      message,
      type,
    });
  };

  // Defer auto-finishing extra explore activations while discovery/control/artifact sub-modals are open,
  // since taking control of or receiving a ship in the newly explored sector can unlock new explore targets.
  const autoFinishExploreActivationsIfExhausted = () => {
    if (
      newState.pendingExploreActivations &&
      newState.pendingExploreActivations > 0 &&
      !newState.pendingDiscovery &&
      !newState.pendingExploreControl &&
      !newState.pendingArtifactReward
    ) {
      const hasWormholeGen = playerHasWormholeGenerator(player);
      const explorable = getExplorableHexes(
        newState.sectors,
        player.id,
        hasWormholeGen,
        newState.sectorDecks,
        newState.warpedUniverse?.conduits,
        newState.warpedUniverse?.warpSectors
      );
      if (explorable.length === 0) {
        newState.pendingExploreActivations = 0;
        addLog(`${player.name} has no further valid sectors to explore; exploration finished.`);
      }
    }
  };

  const snapshotJson = action.requireConfirmation
    ? JSON.stringify({ ...state, pendingActionConfirmation: null })
    : undefined;

  let influenceRefreshesRemaining: number | undefined;

  switch (action.type) {
    case 'START_EXPLORE': {
      const ring = getRingFromCoord(action.targetCoord);
      const deck = ring === 1 ? newState.sectorDecks.ring1 : ring === 2 ? newState.sectorDecks.ring2 : newState.sectorDecks.ring3;
      const isDraco = player.faction.id === 'descendants_of_draco';
      const drawnTiles: SectorTile[] = [];
      if (isDraco && deck.length >= 2) {
        drawnTiles.push(deck.pop()!, deck.pop()!);
      } else if (deck.length >= 1) {
        drawnTiles.push(deck.pop()!);
      }
      if (drawnTiles.length === 0) {
        return { success: false, newState: state, error: `No Ring ${ring} sector tiles remaining in the stack.` };
      }
      newState.pendingExplore = {
        tile: drawnTiles[0]!,
        tiles: drawnTiles.length > 1 ? drawnTiles : undefined,
        fromCoord: action.fromCoord,
        targetCoord: action.targetCoord,
        playerId: player.id,
        isSecondActivation: Boolean(action.isSecondActivation || (newState.pendingExploreActivations && newState.pendingExploreActivations > 0)),
        useMidasTouch: Boolean(action.useMidasTouch),
      };
      return { success: true, newState };
    }

    case 'EXPLORE': {
      const isSecondActivation = Boolean(
        action.isSecondActivation ||
        newState.pendingExplore?.isSecondActivation ||
        (newState.pendingExploreActivations && newState.pendingExploreActivations > 0)
      );
      const usingMidasTouch = !isSecondActivation && Boolean(action.useMidasTouch || newState.pendingExplore?.useMidasTouch);
      if (isSecondActivation) {
        newState.pendingExploreActivations = 0;
      } else {
        // Deduct Midas Touch gold BEFORE deducting action disc (<= 7 disc rule checks pre-action discs)
        if (usingMidasTouch) {
          consumeMidasTouchCost(player, 'EXPLORE', addLog);
        }
        // Deduct action disc
        player.influenceTrack.discsOnTrack = Math.max(0, player.influenceTrack.discsOnTrack - 1);
        player.actionsTakenThisRound += 1;
        const maxExplores = getMaxExploreActivations(player, usingMidasTouch);
        if (maxExplores > 1) {
          newState.pendingExploreActivations = maxExplores - 1;
        } else {
          newState.pendingExploreActivations = 0;
        }
      }

      const ring = getRingFromCoord(action.targetCoord);
      const deck = ring === 1 ? newState.sectorDecks.ring1 : ring === 2 ? newState.sectorDecks.ring2 : newState.sectorDecks.ring3;

      let drawnTile: SectorTile | undefined;
      const isDraco = player.faction.id === 'descendants_of_draco';

      let tilePair: SectorTile[] | null = null;
      if (newState.pendingExplore && newState.pendingExplore.playerId === player.id) {
        const revealedTiles = newState.pendingExplore.tiles || [newState.pendingExplore.tile];
        newState.pendingExplore = null;
        if (revealedTiles.length >= 2) {
          tilePair = revealedTiles;
        } else {
          drawnTile = revealedTiles[0];
        }
      } else if (isDraco && deck.length >= 2) {
        tilePair = [deck.pop()!, deck.pop()!];
      } else {
        drawnTile = deck.pop();
      }

      if (tilePair && tilePair.length >= 2) {
        const [tileTop, tileSecond] = tilePair as [SectorTile, SectorTile];
        const pickIndex = action.chosenTileIndex ?? 0;
        if (pickIndex === 1) {
          drawnTile = tileSecond;
          deck.unshift(tileTop);
          addLog(`${player.name} (Draco) drew 2 tiles, chose Sector ${drawnTile.sectorNumber}, and placed Sector ${tileTop.sectorNumber} at bottom of deck.`);
        } else {
          drawnTile = tileTop;
          deck.unshift(tileSecond);
          addLog(`${player.name} (Draco) drew 2 tiles, chose Sector ${drawnTile.sectorNumber}, and placed Sector ${tileSecond.sectorNumber} at bottom of deck.`);
        }
      }

      if (!drawnTile) {
        addLog(`${player.name} tried to explore Ring ${ring}, but the sector deck is exhausted!`, 'system');
        break;
      }

      drawnTile.coord = action.targetCoord;
      drawnTile.rotation = action.rotation;

      // Wormhole connection check (Bug 74: connect to either adjacent player sector)
      const sourceSector = newState.sectors.find((s) => areCoordsEqual(s.coord, action.fromCoord));
      const hasWormholeGen = playerHasWormholeGenerator(player);
      const isConnected = isLegallyConnectedToPlayerSectors(
        newState.sectors,
        action.targetCoord,
        drawnTile,
        player.id,
        hasWormholeGen,
        sourceSector,
        newState.warpedUniverse?.conduits
      );

      if (!action.discard && isConnected) {
        // Place on map (Draco can place influence discs in sectors with Ancients)
        // Bug 204: Defer disc placement if sector has an immediate discovery tile (decide after seeing tile)
        const hasImmediateDiscovery =
          !drawnTile.isNebula &&
          !drawnTile.isBlackHole &&
          drawnTile.hasDiscovery &&
          newState.discoveryBag.length > 0 &&
          drawnTile.ancientsCount === 0;

        const canClaimInfluence =
          !hasImmediateDiscovery &&
          !drawnTile.isNebula &&
          !drawnTile.isBlackHole &&
          (drawnTile.ancientsCount === 0 || isDraco) &&
          action.claimInfluence &&
          player.influenceTrack.discsOnTrack > 0;

        if (canClaimInfluence) {
          drawnTile.discOwner = player.id;
          player.influenceTrack.discsOnTrack -= 1;
          if (drawnTile.isPulsar) {
            drawnTile.pulsarSlot = 'move';
            if (!newState.galacticEvents) newState.galacticEvents = createGalacticEventsState();
            newState.galacticEvents.pulsars[drawnTile.id] = { currentSlot: 'move', activatedThisRound: false };
          }
          addLog(`${player.name} explored Sector ${drawnTile.sectorNumber} at (${action.targetCoord.q}, ${action.targetCoord.r}) and placed an Influence Disc!`);
        } else {
          addLog(`${player.name} explored Sector ${drawnTile.sectorNumber} at (${action.targetCoord.q}, ${action.targetCoord.r}).`);
        }

        if (drawnTile.isSupernova) {
          if (!newState.galacticEvents) newState.galacticEvents = createGalacticEventsState();
          newState.galacticEvents.supernovas[drawnTile.id] = { isExploded: false };
        }

        // Discovery tile handling
        if (drawnTile.isNebula) {
          const drawNebulaDisc = () => {
            const stashed: DiscoveryTile[] = [];
            let d = newState.discoveryBag.pop();
            while (d && (d.immediateReward?.grantStructure === 'orbital' || d.immediateReward?.grantStructure === 'monolith')) {
              stashed.push(d);
              d = newState.discoveryBag.pop();
            }
            for (const s of stashed) newState.discoveryBag.unshift(s);
            return d || null;
          };
          const disc1 = drawNebulaDisc();
          const disc2 = drawNebulaDisc();
          drawnTile.subsectors = [
            { subsectorIndex: 1, discoveryTile: disc1, hasAncient: false, ships: [] },
            { subsectorIndex: 2, discoveryTile: disc2, hasAncient: false, ships: [] },
            { subsectorIndex: 3, discoveryTile: null, hasAncient: true, ships: [{ id: `ancient_${drawnTile.sectorNumber}_sub3`, ownerId: 'ancient', type: 'ancient', damage: 0, subsector: 3 }] },
          ];
          drawnTile.ancientsCount = 1;
          drawnTile.ships = [{ id: `ancient_${drawnTile.sectorNumber}_sub3`, ownerId: 'ancient', type: 'ancient', damage: 0, subsector: 3 }];
          addLog(`${player.name} revealed Nebula Sector ${drawnTile.sectorNumber} (${drawnTile.name})! Contains 3 Subsectors with 2 Discovery Tiles and 1 Ancient ship.`);
        } else if (drawnTile.isBlackHole) {
          if (newState.discoveryBag.length > 0) {
            const disc = newState.discoveryBag.pop();
            if (disc) {
              drawnTile.discoveryTile = disc;
              drawnTile.discoveryClaimed = false;
            }
          }
          addLog(`${player.name} revealed Black Hole Sector ${drawnTile.sectorNumber} (${drawnTile.name})! First ship to enter will claim the Discovery Tile.`);
        } else if (drawnTile.hasDiscovery && newState.discoveryBag.length > 0) {
          const disc = newState.discoveryBag.pop();
          if (disc) {
            drawnTile.discoveryTile = disc;
            drawnTile.discoveryClaimed = false;
            if (drawnTile.ancientsCount === 0) {
              const pd = buildPendingDiscoveryForPlayer(
                newState.discoveryBag,
                player,
                drawnTile.id,
                disc,
                true
              );
              drawnTile.discoveryTile = pd.discovery;
              newState.pendingDiscovery = pd;
              addLog(`${player.name} discovered Ancient artifact "${pd.discovery.name}"${pd.discoveryOptions && pd.discoveryOptions.length > 1 ? ` (+ "${pd.discoveryOptions[1]!.name}" via Ancient Spirit)` : ''} in Sector ${drawnTile.sectorNumber}! Awaiting commander's decision...`);
            } else {
              addLog(`${player.name} revealed Sector ${drawnTile.sectorNumber} containing a Discovery Tile, guarded by ${drawnTile.ancientsCount} Ancient ship(s)!`);
            }
          }
        }

        newState.sectors.push(drawnTile);
      } else {
        deck.unshift(drawnTile);
        addLog(`${player.name} discarded explored sector tile from Ring ${ring} to the bottom of the stack.`);
      }

      // If player has pending explore activations remaining and no discovery/control sub-decision is pending,
      // verify whether any valid target hexes exist on the galaxy (Bug 114).
      autoFinishExploreActivationsIfExhausted();

      break;
    }

    case 'FINISH_EXPLORE': {
      newState.pendingExploreActivations = 0;
      addLog(`${player.name} finished their exploration action.`);
      break;
    }

    case 'RESEARCH': {
      if (action.useMidasTouch) {
        consumeMidasTouchCost(player, 'RESEARCH', addLog);
      }
      player.influenceTrack.discsOnTrack = Math.max(0, player.influenceTrack.discsOnTrack - 1);
      player.actionsTakenThisRound += 1;

      const researches = action.researches ?? (action.techId ? [{ techId: action.techId, targetTrack: action.targetTrack }] : []);

      for (const item of researches) {
        const techIndex = newState.techSupply.findIndex((t) => t.id === item.techId);
        if (techIndex < 0) continue;
        const tech = newState.techSupply.splice(techIndex, 1)[0]!;

        let targetTrack: 'military' | 'grid' | 'nano' = 'nano';
        if (tech.category === 'military' || tech.category === 'grid' || tech.category === 'nano') {
          targetTrack = player.faction.id === 'vorlons' && item.targetTrack ? item.targetTrack : tech.category;
        } else {
          const maxMil = getTechTrackMaxSlots('military', player.faction.id);
          const maxGrid = getTechTrackMaxSlots('grid', player.faction.id);
          const maxNano = getTechTrackMaxSlots('nano', player.faction.id);
          if (
            item.targetTrack &&
            (item.targetTrack === 'military'
              ? player.techTrack.militaryCount < maxMil
              : item.targetTrack === 'grid'
              ? player.techTrack.gridCount < maxGrid
              : player.techTrack.nanoCount < maxNano)
          ) {
            targetTrack = item.targetTrack;
          } else {
            const availTracks: ('military' | 'grid' | 'nano')[] = [];
            if (player.techTrack.militaryCount < maxMil) availTracks.push('military');
            if (player.techTrack.gridCount < maxGrid) availTracks.push('grid');
            if (player.techTrack.nanoCount < maxNano) availTracks.push('nano');
            if (availTracks.length > 0) {
              const getCnt = (tr: 'military' | 'grid' | 'nano') =>
                tr === 'military' ? player.techTrack.militaryCount : tr === 'grid' ? player.techTrack.gridCount : player.techTrack.nanoCount;
              availTracks.sort((a, b) => getCnt(b) - getCnt(a));
              targetTrack = availTracks[0]!;
            } else {
              targetTrack = 'nano';
            }
          }
        }

        const isSingleLine = isSingleTechLineFaction(player.faction.id);
        const count = isSingleLine
          ? player.techTrack.researched.length
          : targetTrack === 'military'
          ? player.techTrack.militaryCount
          : targetTrack === 'grid'
          ? player.techTrack.gridCount
          : player.techTrack.nanoCount;

        const baseCost = calculateTechCost(tech, count, targetTrack, player.faction.id);
        const msTechDiscount = getMinorSpeciesTechDiscount(player);
        const switchCost = getVorlonTechTrackSwitchCost(player, tech, targetTrack);
        if (switchCost > 0) {
          player.vorlonTechTrackSwitchCount = (player.vorlonTechTrackSwitchCount || 0) + 1;
        }
        const cost = Math.max(tech.minCost, baseCost - msTechDiscount) + switchCost;
        player.resources.science -= cost;
        player.techTrack.researched.push({ ...tech, placedTrack: targetTrack });

        if (targetTrack === 'military') player.techTrack.militaryCount += 1;
        else if (targetTrack === 'grid') player.techTrack.gridCount += 1;
        else if (targetTrack === 'nano') player.techTrack.nanoCount += 1;

        if (isSingleLine && player.techTrack.researched.length === 5) {
          addLog(
            `🌀 ${player.name} researched their 5th technology — Shift Ports permanently upgraded to Phase 2 (Plasma Cannon / Positron Computer / Improved Hull)!`,
            'action'
          );
        }

        // Special instantaneous tech abilities
        if (tech.id === 'warp_portal') {
          let targetSec = action.warpPortalSectorId
            ? newState.sectors.find((s) => s.id === action.warpPortalSectorId && s.discOwner === player.id)
            : null;
          if (!targetSec) {
            targetSec = newState.sectors.find((s) => s.discOwner === player.id) || null;
          }
          if (targetSec) {
            targetSec.hasWarpPortal = true;
            targetSec.hasRareWarpPortal = true;
            addLog(`${player.name} placed the Warp Portal Tile on Sector ${targetSec.sectorNumber} (+1 VP to controller at game end)!`);
          }
        } else if (tech.id === 'quantum_grid') {
          player.influenceTrack.totalDiscs += 2;
          player.influenceTrack.discsOnTrack += 2;
          addLog(`${player.name} gained 2 bonus Influence Discs from Quantum Grid.`);
        } else if (tech.id === 'advanced_robotics') {
          player.influenceTrack.totalDiscs += 1;
          player.influenceTrack.discsOnTrack += 1;
          addLog(`${player.name} gained 1 bonus Influence Disc from Advanced Robotics.`);
        } else if (tech.id === 'ancient_labs') {
          const disc = drawDiscoveryTileForPlayer(newState.discoveryBag, player.faction.id === 'atlantians');
          if (disc) {
            const homeSector = newState.sectors.find((s) => s.discOwner === player.id);
            const pd = buildPendingDiscoveryForPlayer(
              newState.discoveryBag,
              player,
              homeSector?.id || newState.sectors[0]?.id || 'sec_1',
              disc,
              false
            );
            enqueuePendingDiscovery(newState, pd);
            addLog(
              `${player.name} researched Ancient Labs and drew Discovery Tile "${pd.discovery.name}"${pd.discoveryOptions && pd.discoveryOptions.length > 1 ? ` & "${pd.discoveryOptions[1]!.name}"` : ''}! Must decide whether to claim reward or keep for 2 VP.`,
              'tech'
            );
          }
        } else if (tech.id === 'artifact_key') {
          const controlledArtifacts = newState.sectors.filter(
            (s) => s.discOwner === player.id && s.hasArtifact
          ).length;
          const totalReward = controlledArtifacts * 5;
          if (totalReward > 0) {
            if (action.artifactRewardResources) {
              const m = Math.max(0, action.artifactRewardResources.money || 0);
              const sc = Math.max(0, action.artifactRewardResources.science || 0);
              const mat = Math.max(0, action.artifactRewardResources.materials || 0);
              if (m + sc + mat === totalReward) {
                player.resources.money += m;
                player.resources.science += sc;
                player.resources.materials += mat;
                addLog(
                  `${player.name} activated Artifact Key across ${controlledArtifacts} controlled Artifact(s) and received ${m} Money, ${sc} Science, ${mat} Materials!`
                );
              } else {
                newState.pendingArtifactReward = {
                  playerId: player.id,
                  totalResources: totalReward,
                  artifactsCount: controlledArtifacts,
                };
              }
            } else {
              newState.pendingArtifactReward = {
                playerId: player.id,
                totalResources: totalReward,
                artifactsCount: controlledArtifacts,
              };
            }
          }
        }

        addLog(
          `${player.name} researched ${tech.name} for ${cost} Science (${targetTrack.toUpperCase()} track${switchCost > 0 ? `, includes +${switchCost} Tech Masters off-track cost` : ''}).`
        );
      }

      if (action.shrinePlacement && player.faction.id === 'enlightened_of_lyra') {
        applyShrinePlacement(newState, player, action.shrinePlacement);
      }
      if (action.ancientInstinctUpgrade && player.faction.id === 'atlantians') {
        applyResearchBonusUpgrade(player, action.ancientInstinctUpgrade, 'Ancient Instinct', addLog);
      }
      if (action.organicTechUpgrade && player.faction.id === 'vorlons') {
        applyResearchBonusUpgrade(player, action.organicTechUpgrade, 'Organic Tech', addLog);
      }
      checkMagellanFourthTechDiscovery(newState, player);
      break;
    }

    case 'UPGRADE': {
      if (action.pulsarSectorId) {
        const pulsarSec = newState.sectors.find((s) => s.id === action.pulsarSectorId)!;
        pulsarSec.pulsarSlot = 'upgrade';
        if (!newState.galacticEvents) {
          newState.galacticEvents = createGalacticEventsState();
        }
        newState.galacticEvents.pulsars[pulsarSec.id] = {
          currentSlot: 'upgrade',
          activatedThisRound: true,
        };
        addLog(`🌟 ${player.name} activated Pulsar in Sector ${pulsarSec.sectorNumber} (shifted disc to UPGRADE)!`, 'action');
      } else {
        if (action.useMidasTouch) {
          consumeMidasTouchCost(player, 'UPGRADE', addLog);
        }
        player.influenceTrack.discsOnTrack = Math.max(0, player.influenceTrack.discsOnTrack - 1);
      }
      player.actionsTakenThisRound += 1;

      const upgradeDetails: string[] = [];
      for (const up of action.upgrades) {
        const bp = player.blueprints[up.shipType]!;
        if (up.isExternal || up.slotIndex === -1) {
          const oldPart = bp.externalParts && bp.externalParts.length > 0 ? bp.externalParts[0] : null;
          const part = up.partId ? SHIP_PARTS[up.partId] || null : null;

          if (player.faction.id === 'mega_war_inc') {
            const targetGroupId = applyModularExternalChange(player.blueprints, up.shipType, part, up.modularGroupId);
            const grpMeta = MEGA_WAR_EXTERNAL_GROUPS.find((g) => g.id === targetGroupId)!;
            if (part) {
              upgradeDetails.push(
                `installed ${part.name} on ${grpMeta.colorName} modular group (${grpMeta.shortLabel})`
              );
            } else {
              upgradeDetails.push(
                `removed external module from ${grpMeta.colorName} modular group (${grpMeta.shortLabel})`
              );
            }
          } else {
            bp.externalParts = part ? [part] : [];
            if (part && oldPart) {
              upgradeDetails.push(`installed ${part.name} on ${up.shipType.toUpperCase()} (outside blueprint grid, replaced ${oldPart.name})`);
            } else if (part) {
              upgradeDetails.push(`installed ${part.name} on ${up.shipType.toUpperCase()} (outside blueprint grid)`);
            } else if (oldPart) {
              upgradeDetails.push(`removed ${oldPart.name} from ${up.shipType.toUpperCase()} (outside blueprint grid)`);
            }
          }

          // When installing an Ancient part from storage, remove it so it cannot be placed again
          if (up.partId && player.unlockedAncientParts && player.unlockedAncientParts.includes(up.partId)) {
            player.unlockedAncientParts = player.unlockedAncientParts.filter((pid) => pid !== up.partId);
            if (player.faction.id === 'wardens_of_magellan') {
              player.discoveryTilesUsedAsShipPartsCount = (player.discoveryTilesUsedAsShipPartsCount || 0) + 1;
            }
          }
          continue;
        }

        const oldPart = bp.slots[up.slotIndex] || null;
        const outcome = resolveUpgradeSlotChange(
          player.faction.id,
          up.shipType,
          up.slotIndex,
          oldPart,
          up.partId,
          newState.expansions,
          newState.neutralShipBlueprints
        );
        const part = outcome.resolvedPart;
        if (player.faction.id === 'mega_war_inc') {
          applyModularSlotChange(player.blueprints, up.shipType, up.slotIndex, part);
        } else {
          bp.slots[up.slotIndex] = part;
        }

        // When installing an Ancient part from storage, remove it so it cannot be placed again
        if (!outcome.isFreeRemoval && up.partId && player.unlockedAncientParts && player.unlockedAncientParts.includes(up.partId)) {
          player.unlockedAncientParts = player.unlockedAncientParts.filter((pid) => pid !== up.partId);
          if (player.faction.id === 'wardens_of_magellan') {
            player.discoveryTilesUsedAsShipPartsCount = (player.discoveryTilesUsedAsShipPartsCount || 0) + 1;
          }
        }

        if (outcome.isFreeRemoval) {
          if (part && oldPart) {
            upgradeDetails.push(`removed ${oldPart.name} from ${up.shipType.toUpperCase()} (restored ${part.name})`);
          } else if (oldPart) {
            upgradeDetails.push(`removed ${oldPart.name} from ${up.shipType.toUpperCase()}`);
          }
        } else if (part && oldPart) {
          upgradeDetails.push(`installed ${part.name} on ${up.shipType.toUpperCase()} (replaced ${oldPart.name})`);
        } else if (part) {
          upgradeDetails.push(`installed ${part.name} on ${up.shipType.toUpperCase()} (Slot ${up.slotIndex + 1})`);
        } else if (oldPart) {
          upgradeDetails.push(`removed ${oldPart.name} from ${up.shipType.toUpperCase()}`);
        }
      }
      const detailsMsg = upgradeDetails.length > 0 ? `: ${upgradeDetails.join(', ')}` : '';
      addLog(`🛠️ ${player.name} upgraded ship blueprints${detailsMsg}.`, 'action');
      if (action.dreadnoughtBonus?.build && isDreadNoughtFaction(player.faction.id)) {
        applyBuildItems(newState, player, [action.dreadnoughtBonus.build], addLog, 'Dread Nought (+1 BUI): ');
      }
      if (action.dreadnoughtBonus?.move && action.dreadnoughtBonus.move.length > 0 && isDreadNoughtFaction(player.faction.id)) {
        executeMoveSteps(newState, player, action.dreadnoughtBonus.move, addLog, action.requireConfirmation, 'Dread Nought (+1 MOV): ');
      }
      break;
    }

    case 'BUILD': {
      if (action.pulsarSectorId) {
        const pulsarSec = newState.sectors.find((s) => s.id === action.pulsarSectorId)!;
        pulsarSec.pulsarSlot = 'build';
        if (!newState.galacticEvents) {
          newState.galacticEvents = createGalacticEventsState();
        }
        newState.galacticEvents.pulsars[pulsarSec.id] = {
          currentSlot: 'build',
          activatedThisRound: true,
        };
        addLog(`🌟 ${player.name} activated Pulsar in Sector ${pulsarSec.sectorNumber} (shifted disc to BUILD)!`, 'action');
      } else {
        if (action.useMidasTouch) {
          consumeMidasTouchCost(player, 'BUILD', addLog);
        }
        player.influenceTrack.discsOnTrack = Math.max(0, player.influenceTrack.discsOnTrack - 1);
      }
      player.actionsTakenThisRound += 1;

      applyBuildItems(newState, player, action.items, addLog);
      if (action.regroupMoves && action.regroupMoves.length > 0 && isRegroupFaction(player.faction.id)) {
        executeMoveSteps(newState, player, action.regroupMoves, addLog, action.requireConfirmation, 'Regroup (+1 MOV): ');
      }
      if (action.dreadnoughtBonus?.upgrade && isDreadNoughtFaction(player.faction.id)) {
        applyDreadnoughtBonusUpgrade(player, action.dreadnoughtBonus.upgrade, addLog);
      }
      if (action.dreadnoughtBonus?.move && action.dreadnoughtBonus.move.length > 0 && isDreadNoughtFaction(player.faction.id)) {
        executeMoveSteps(newState, player, action.dreadnoughtBonus.move, addLog, action.requireConfirmation, 'Dread Nought (+1 MOV): ');
      }
      break;
    }

    case 'MOVE': {
      if (action.pulsarSectorId) {
        const pulsarSec = newState.sectors.find((s) => s.id === action.pulsarSectorId)!;
        pulsarSec.pulsarSlot = 'move';
        if (!newState.galacticEvents) {
          newState.galacticEvents = createGalacticEventsState();
        }
        newState.galacticEvents.pulsars[pulsarSec.id] = {
          currentSlot: 'move',
          activatedThisRound: true,
        };
        addLog(`🌟 ${player.name} activated Pulsar in Sector ${pulsarSec.sectorNumber} (shifted disc to MOVE)!`, 'action');
      } else {
        if (action.useMidasTouch) {
          consumeMidasTouchCost(player, 'MOVE', addLog);
        }
        player.influenceTrack.discsOnTrack = Math.max(0, player.influenceTrack.discsOnTrack - 1);
      }
      player.actionsTakenThisRound += 1;

      if (action.raidBuild && isRaidFaction(player.faction.id)) {
        applyBuildItems(newState, player, [action.raidBuild], addLog, 'Raid (+1 BUI): ');
      }
      if (action.dreadnoughtBonus?.build && isDreadNoughtFaction(player.faction.id)) {
        applyBuildItems(newState, player, [action.dreadnoughtBonus.build], addLog, 'Dread Nought (+1 BUI): ');
      }
      if (action.dreadnoughtBonus?.upgrade && isDreadNoughtFaction(player.faction.id)) {
        applyDreadnoughtBonusUpgrade(player, action.dreadnoughtBonus.upgrade, addLog);
      }

      executeMoveSteps(newState, player, action.moves || [], addLog, action.requireConfirmation);
      break;
    }

    case 'DIPLOMACY_EXCHANGE': {
      const targetPlayer = newState.players.find((p) => p.id === action.targetPlayerId);
      if (targetPlayer) {
        player.ambassadorTiles = player.ambassadorTiles || [];
        targetPlayer.ambassadorTiles = targetPlayer.ambassadorTiles || [];
        player.ambassadorTiles.push(targetPlayer.id);
        targetPlayer.ambassadorTiles.push(player.id);

        player.ambassadorCubes = player.ambassadorCubes || {};
        targetPlayer.ambassadorCubes = targetPlayer.ambassadorCubes || {};

        const initCube =
          action.initiatorCube ||
          (player.population.money.cubesOnBoard > 0
            ? 'money'
            : player.population.science.cubesOnBoard > 0
            ? 'science'
            : 'material');
        const tgtCube =
          action.targetCube ||
          (targetPlayer.population.money.cubesOnBoard > 0
            ? 'money'
            : targetPlayer.population.science.cubesOnBoard > 0
            ? 'science'
            : 'material');

        player.population[initCube].cubesOnBoard = Math.max(0, player.population[initCube].cubesOnBoard - 1);
        targetPlayer.population[tgtCube].cubesOnBoard = Math.max(0, targetPlayer.population[tgtCube].cubesOnBoard - 1);

        player.ambassadorCubes[targetPlayer.id] = initCube;
        targetPlayer.ambassadorCubes[player.id] = tgtCube;

        const cubeLabel = (c: string) => (c === 'money' ? 'Money' : c === 'science' ? 'Science' : 'Material');
        addLog(
          `🤝 ${player.name} (${cubeLabel(initCube)}) and ${targetPlayer.name} (${cubeLabel(tgtCube)}) established Diplomatic Relations and exchanged Ambassadors (+1 VP each)!`,
          'action'
        );
      }
      return { success: true, newState };
    }

    case 'PROPOSE_DIPLOMACY': {
      const targetPlayer = newState.players.find((p) => p.id === action.targetPlayerId);
      // If proposing diplomacy mid-confirmation (e.g. after Explore/Influence revealed a connection),
      // lock the pending action so it persists to the server and can no longer be reverted.
      if (newState.pendingActionConfirmation) {
        newState.pendingActionConfirmation = {
          ...newState.pendingActionConfirmation,
          canRevert: false,
          snapshot: undefined,
        };
      }
      newState.pendingDiplomacyProposal = {
        initiatorId: action.playerId,
        targetId: action.targetPlayerId,
        initiatorCube: action.initiatorCube,
      };
      const cubeLabel = (c: string) => (c === 'money' ? 'Money' : c === 'science' ? 'Science' : 'Material');
      addLog(
        `🤝 ${player.name} proposed an Ambassador Exchange with ${targetPlayer ? targetPlayer.name : 'another empire'} (offering a ${cubeLabel(action.initiatorCube)} cube). Waiting for acceptance.`,
        'action'
      );
      return { success: true, newState };
    }

    case 'RESPOND_DIPLOMACY': {
      const proposal = newState.pendingDiplomacyProposal;
      if (!proposal) {
        return { success: false, newState: state, error: 'No pending diplomacy proposal.' };
      }
      const initiator = newState.players.find((p) => p.id === proposal.initiatorId);
      const responder = player;

      if (action.accept && initiator) {
        const check = canExchangeAmbassadors(newState, initiator.id, responder.id);
        if (!check.canExchange) {
          newState.pendingDiplomacyProposal = null;
          addLog(`🤝 Diplomatic proposal between ${initiator.name} and ${responder.name} cancelled: ${check.reason}`, 'action');
          return { success: false, newState: state, error: check.reason || 'Cannot exchange ambassadors.' };
        }
        const initCube = proposal.initiatorCube;
        const tgtCube = action.targetCube || 'money';

        initiator.ambassadorTiles = initiator.ambassadorTiles || [];
        responder.ambassadorTiles = responder.ambassadorTiles || [];
        initiator.ambassadorTiles.push(responder.id);
        responder.ambassadorTiles.push(initiator.id);

        initiator.ambassadorCubes = initiator.ambassadorCubes || {};
        responder.ambassadorCubes = responder.ambassadorCubes || {};

        initiator.population[initCube].cubesOnBoard = Math.max(0, initiator.population[initCube].cubesOnBoard - 1);
        responder.population[tgtCube].cubesOnBoard = Math.max(0, responder.population[tgtCube].cubesOnBoard - 1);

        initiator.ambassadorCubes[responder.id] = initCube;
        responder.ambassadorCubes[initiator.id] = tgtCube;

        const cubeLabel = (c: string) => (c === 'money' ? 'Money' : c === 'science' ? 'Science' : 'Material');
        addLog(
          `🤝 ${responder.name} ACCEPTED the Diplomatic Proposal from ${initiator.name}! Exchanged ambassadors (${cubeLabel(tgtCube)} / ${cubeLabel(initCube)}) (+1 VP each).`,
          'action'
        );
      } else if (initiator) {
        addLog(
          `🤝 ${responder.name} DECLINED the Diplomatic Proposal from ${initiator.name}.`,
          'action'
        );
      }
      newState.pendingDiplomacyProposal = null;
      return { success: true, newState };
    }

    case 'BETRAY_ALLIANCE': {
      const targetPlayer = newState.players.find((p) => p.id === action.targetPlayerId);
      if (!targetPlayer) {
        return { success: false, newState: state, error: 'Target player not found.' };
      }
      player.ambassadorTiles = (player.ambassadorTiles || []).filter((id) => id !== targetPlayer.id);
      if (player.ambassadorCubes?.[targetPlayer.id]) {
        const pRes = player.ambassadorCubes[targetPlayer.id];
        player.population[pRes].cubesOnBoard = Math.min(11, player.population[pRes].cubesOnBoard + 1);
        delete player.ambassadorCubes[targetPlayer.id];
      }

      targetPlayer.ambassadorTiles = (targetPlayer.ambassadorTiles || []).filter((id) => id !== player.id);
      if (targetPlayer.ambassadorCubes?.[player.id]) {
        const tgtRes = targetPlayer.ambassadorCubes[player.id];
        targetPlayer.population[tgtRes].cubesOnBoard = Math.min(11, targetPlayer.population[tgtRes].cubesOnBoard + 1);
        delete targetPlayer.ambassadorCubes[player.id];
      }

      newState.traitorPlayerId = player.id;
      const traitorPenalty = getTraitorTilePenalty(player);
      addLog(
        `⚔️ ${player.name} betrayed and broke diplomatic relations with ${targetPlayer.name}, claiming the Traitor Tile (${traitorPenalty} VP)!`,
        'combat'
      );
      return { success: true, newState };
    }

    case 'INFLUENCE': {
      if (action.useMidasTouch) {
        consumeMidasTouchCost(player, 'INFLUENCE', addLog);
      }
      player.influenceTrack.discsOnTrack = Math.max(0, player.influenceTrack.discsOnTrack - 1);
      player.actionsTakenThisRound += 1;

      // Flip colony ships face-up (ready): standard 2, Magellan 1
      const refreshMax = getInfluenceColonyShipRefreshes(player);
      const initialReady = player.colonyShips.ready;
      player.colonyShips.ready = Math.min(
        player.colonyShips.total,
        player.colonyShips.ready + refreshMax
      );
      const readiedCount = player.colonyShips.ready - initialReady;
      influenceRefreshesRemaining = Math.max(0, refreshMax - readiedCount);

      // Abandon sectors first (returns influence discs and population cubes)
      if (action.abandonSectors) {
        for (const secId of action.abandonSectors) {
          const sec = newState.sectors.find((s) => s.id === secId);
          if (sec && sec.discOwner === player.id) {
            sec.discOwner = undefined;
            if (sec.isPulsar) {
              sec.pulsarSlot = undefined;
              if (newState.galacticEvents?.pulsars?.[sec.id]) {
                delete newState.galacticEvents.pulsars[sec.id];
              }
            }
            const discsBefore = player.influenceTrack.discsOnTrack;
            player.influenceTrack.discsOnTrack = Math.min(
              player.influenceTrack.totalDiscs,
              player.influenceTrack.discsOnTrack + 1
            );
            // Return any population cubes in this sector to player board (Bug 120)
            for (const p of sec.planets) {
              if (p.colonizedBy === player.id) {
                const preferred = action.abandonReturnTrack?.[p.id];
                const res = resolveCubeReturnTrack(player, p, preferred);
                if (res === 'money' || res === 'science' || res === 'material') {
                  player.population[res].cubesOnBoard = Math.min(
                    11,
                    player.population[res].cubesOnBoard + 1
                  );
                }
                p.colonizedBy = undefined;
                p.colonizedResource = undefined;
              }
            }
            if (player.faction.id === 'the_exiles') {
              sec.ships = sec.ships.filter((s) => !(s.ownerId === player.id && s.type === 'orbital'));
            }
            // If player is resolving bankruptcy, calculate upkeep savings and apply to deficit
            if (newState.pendingBankruptcy && newState.pendingBankruptcy.playerId === player.id) {
              const oldUpkeep = UPKEEP_TABLE[discsBefore] ?? 30;
              const newUpkeep = UPKEEP_TABLE[player.influenceTrack.discsOnTrack] ?? 0;
              const savedUpkeep = Math.max(0, oldUpkeep - newUpkeep);
              player.resources.money += savedUpkeep;
              addLog(`${player.name} abandoned Sector ${sec.sectorNumber} during bankruptcy, saving ${savedUpkeep} upkeep!`, 'economy');
              if (player.resources.money >= 0) {
                addLog(`${player.name} restored budget solvency! Deficit cleared.`, 'economy');
                newState.pendingBankruptcy = null;
                checkNextBankruptcyOrCleanup(newState);
              } else {
                newState.pendingBankruptcy.deficit = Math.abs(player.resources.money);
              }
            } else {
              addLog(`${player.name} removed their Influence Disc and returned population cubes from Sector ${sec.sectorNumber}.`);
            }
          }
        }
      }

      // Claim sectors next (places influence disc from track)
      if (action.claimSectors) {
        const hasWormholeGen = playerHasWormholeGenerator(player);
        const isDraco = player.faction.id === 'descendants_of_draco';
        const seq =
          findValidClaimSequence(
            action.claimSectors,
            newState.sectors,
            player.id,
            [],
            hasWormholeGen,
            newState.warpedUniverse?.conduits,
            isDraco,
            player
          ) || action.claimSectors;

        for (const secId of seq) {
          const sec = newState.sectors.find((s) => s.id === secId);
          if (sec && !sec.discOwner && player.influenceTrack.discsOnTrack > 0) {
            player.influenceTrack.discsOnTrack -= 1;
            sec.discOwner = player.id;
            if (sec.isPulsar) {
              sec.pulsarSlot = 'move';
              if (!newState.galacticEvents) newState.galacticEvents = createGalacticEventsState();
              newState.galacticEvents.pulsars[sec.id] = { currentSlot: 'move', activatedThisRound: false };
            }
            addLog(`${player.name} claimed control of Sector ${sec.sectorNumber} with an Influence Disc!`);
            convertSectorAncientsOnInfluence(newState, player, sec, addLog);
            if (sec.discoveryTile && !sec.discoveryClaimed && (!sec.ancientsCount || sec.ancientsCount === 0) && !newState.pendingDiscovery) {
              newState.pendingDiscovery = buildPendingDiscoveryForPlayer(
                newState.discoveryBag,
                player,
                sec.id,
                sec.discoveryTile,
                false
              );
              addLog(`${player.name} discovered Ancient artifact "${newState.pendingDiscovery.discovery.name}" in Sector ${sec.sectorNumber}! Awaiting commander's decision...`);
            }
          }
        }
      }
      break;
    }

    case 'COLONIZE': {
      const sector = newState.sectors.find((s) => s.id === action.sectorId)!;
      const planet = sector.planets[action.planetIndex]!;
      planet.colonizedBy = player.id;

      let placedRes: 'money' | 'science' | 'material';
      if (planet.isOrbital) {
        placedRes = action.chosenResource === 'money' ? 'money' : 'science';
      } else if (planet.resource === 'any') {
        placedRes = action.chosenResource || 'money';
      } else {
        placedRes = planet.resource as 'money' | 'science' | 'material';
      }

      const shipCost = getColonizeColonyShipCost(player, planet, placedRes);
      player.colonyShips.ready -= shipCost;

      planet.colonizedResource = placedRes;
      player.population[placedRes].cubesOnBoard = Math.max(0, player.population[placedRes].cubesOnBoard - 1);
      addLog(
        shipCost > 1
          ? `🪄 ${player.name} used Technology finds a Way (${shipCost} Colony Ships) to colonize an Advanced ${placedRes.toUpperCase()} slot in Sector ${sector.sectorNumber}.`
          : `${player.name} colonized a ${placedRes.toUpperCase()} slot in Sector ${sector.sectorNumber}.`
      );

      if (planet.isOrbital && player.faction.id === 'the_exiles') {
        const hasOrbitalShip = sector.ships.some((s) => s.ownerId === player.id && s.type === 'orbital');
        if (!hasOrbitalShip) {
          sector.ships.push({
            id: `ship_${player.id}_orbital_${planet.id}`,
            ownerId: player.id,
            type: 'orbital',
            damage: 0,
          });
        }
      }

      // Bug 96: If an Influence action is pending confirmation and has remaining colony ship refreshes,
      // flip the used colony ship(s) back face-up (up to shipCost)
      if (
        newState.pendingActionConfirmation?.actionType === 'INFLUENCE' &&
        newState.pendingActionConfirmation.playerId === player.id &&
        newState.pendingActionConfirmation.influenceRefreshesRemaining &&
        newState.pendingActionConfirmation.influenceRefreshesRemaining > 0
      ) {
        const usedRefreshes = Math.min(shipCost, newState.pendingActionConfirmation.influenceRefreshesRemaining);
        newState.pendingActionConfirmation.influenceRefreshesRemaining -= usedRefreshes;
        player.colonyShips.ready = Math.min(player.colonyShips.total, player.colonyShips.ready + usedRefreshes);
        addLog(
          `${player.name} flipped back ${usedRefreshes} Colony Ship(s) face-up from the Influence action (${newState.pendingActionConfirmation.influenceRefreshesRemaining} refresh(es) remaining).`,
          'action'
        );
      }

      if (newState.phase === 'UPKEEP_PHASE') {
        if (!newState.upkeepReadyPlayers) newState.upkeepReadyPlayers = {};
        if (getColonizablePlanetsForPlayer(newState, action.playerId).length === 0) {
          newState.upkeepReadyPlayers[action.playerId] = true;
          const allReady = newState.players
            .filter((p) => !p.isEliminated)
            .every((p) => newState.upkeepReadyPlayers?.[p.id]);
          if (allReady) {
            executeUpkeepCalculations(newState);
            return { success: true, newState };
          } else {
            // Advance activePlayerIndex to next unready player for turn-taking
            const curIdx = newState.players.findIndex((p) => p.id === action.playerId);
            const numPlayers = newState.players.length;
            for (let step = 1; step <= numPlayers; step++) {
              const nextIdx = (curIdx + step) % numPlayers;
              const nextPlayer = newState.players[nextIdx];
              if (nextPlayer && !nextPlayer.isEliminated && !newState.upkeepReadyPlayers[nextPlayer.id]) {
                newState.activePlayerIndex = nextIdx;
                break;
              }
            }
          }
        } else {
          newState.upkeepReadyPlayers[action.playerId] = false;
        }
      }

      return { success: true, newState }; // Colonize does not pass the turn
    }

    case 'TRADE': {
      const { spend: ratio, receive } = getTradeRateForResource(player, action.fromResource);
      const toRes = action.toResource || 'money';
      const gained = (action.amount / ratio) * receive;

      if (action.fromResource === 'money') {
        player.resources.money -= action.amount;
      } else if (action.fromResource === 'science') {
        player.resources.science -= action.amount;
      } else {
        player.resources.materials -= action.amount;
      }

      if (toRes === 'money') {
        player.resources.money += gained;
      } else if (toRes === 'science') {
        player.resources.science += gained;
      } else {
        player.resources.materials += gained;
      }

      addLog(`${player.name} traded ${action.amount} ${action.fromResource} for ${gained} ${toRes}.`);

      if (newState.pendingBankruptcy && newState.pendingBankruptcy.playerId === player.id) {
        if (player.resources.money >= 0) {
          addLog(`${player.name} restored budget solvency! Deficit cleared.`, 'economy');
          newState.pendingBankruptcy = null;
          checkNextBankruptcyOrCleanup(newState);
        } else {
          newState.pendingBankruptcy.deficit = Math.abs(player.resources.money);
        }
      }

      return { success: true, newState };
    }

    case 'PASS': {
      const passAct = action as PassAction;
      if (passAct.enableAutoPass !== undefined) {
        player.autoPassReactions = passAct.enableAutoPass;
        player.forceAutoPassReactions = passAct.enableAutoPass ? Boolean(passAct.forceAutoPass) : false;
      } else if (passAct.forceAutoPass !== undefined) {
        player.forceAutoPassReactions = passAct.forceAutoPass;
        if (passAct.forceAutoPass) {
          player.autoPassReactions = true;
        }
      }
      recordPlayerPassInActionPhase(newState, player, 'manual');
      break;
    }

    case 'RESIGN': {
      const _resignAct = action as ResignAction;
      const resignCheck = canPlayerResign(newState, _resignAct.playerId);
      if (!resignCheck.allowed) {
        return { success: false, newState: state, error: resignCheck.reason || 'Cannot resign right now.' };
      }
      eliminatePlayerFromGame(
        newState,
        player,
        `🏳️ ${player.name} resigned from the game. All ships, discs, structures, and population cubes were removed and final VP scored immediately.`,
        'economy'
      );
      if (!checkLastSurvivorGameOver(newState)) {
        advanceTurnOrAutoPass(newState, true);
      }
      syncExilesOrbitalShips(newState);
      return { success: true, newState };
    }

    case 'DISCOVERY_CHOICE': {
      if (!newState.pendingDiscovery || newState.pendingDiscovery.playerId !== player.id) {
        return { success: false, newState: state, error: 'No pending discovery choice for this player.' };
      }
      const pd = newState.pendingDiscovery;
      const disc =
        (action.chosenDiscoveryId && pd.discoveryOptions?.find((d) => d.id === action.chosenDiscoveryId)) ||
        pd.discovery;
      const grantShip = disc.immediateReward?.grantShipType || (disc.id === 'disc_ancient_cruiser' ? 'cruiser' : undefined);
      if (!action.keepForVictoryPoints && grantShip) {
        if (!player.blueprints[grantShip]) {
          return {
            success: false,
            newState: state,
            error: `Your faction cannot deploy ${grantShip.toUpperCase()} ships. You must keep the tile for 2 VP instead.`,
          };
        }
        const currentShips = countPlayerShips(newState.sectors, player.id);
        if (currentShips[grantShip] >= SHIP_LIMITS[grantShip]) {
          return {
            success: false,
            newState: state,
            error: `Cannot take free ${grantShip.toUpperCase()}: all ${SHIP_LIMITS[grantShip]} are already deployed. You must keep the tile for 2 VP instead.`,
          };
        }
      }
      const wasFromExplore = Boolean(newState.pendingDiscovery.fromExplore);
      const wasSetupDiscovery = Boolean(newState.pendingDiscovery.isSetupDiscovery);
      const sector = newState.sectors.find((s) => s.id === newState.pendingDiscovery!.sectorId);
      if (sector) {
        sector.discoveryClaimed = true;
        sector.discoveryTile = undefined;
      }

      // Bug 204: Decide whether to control sector after seeing discovery tile during Explore action
      if (typeof action.claimInfluence === 'boolean' && sector) {
        if (action.claimInfluence && !sector.discOwner && player.influenceTrack.discsOnTrack > 0) {
          sector.discOwner = player.id;
          player.influenceTrack.discsOnTrack -= 1;
          if (sector.isPulsar) {
            sector.pulsarSlot = 'move';
            if (!newState.galacticEvents) newState.galacticEvents = createGalacticEventsState();
            newState.galacticEvents.pulsars[sector.id] = { currentSlot: 'move', activatedThisRound: false };
          }
          addLog(`${player.name} placed an Influence Disc on Sector ${sector.sectorNumber} to take control!`);
        } else if (!action.claimInfluence && sector.discOwner === player.id) {
          sector.discOwner = undefined;
          player.influenceTrack.discsOnTrack += 1;
          addLog(`${player.name} chose not to control Sector ${sector.sectorNumber}.`);
        }
      }

      if (action.keepForVictoryPoints) {
        player.keptDiscoveryTiles = player.keptDiscoveryTiles || [];
        player.keptDiscoveryTiles.push(disc);
        addLog(`${player.name} chose to keep Discovery Tile "${disc.name}" for 2 Victory Points!`);
      } else {
        if (disc.immediateReward?.money) player.resources.money += disc.immediateReward.money;
        if (disc.immediateReward?.science) player.resources.science += disc.immediateReward.science;
        if (disc.immediateReward?.materials) player.resources.materials += disc.immediateReward.materials;
        if (disc.immediateReward?.grantStructure === 'orbital' && sector) {
          sector.structures = sector.structures || {};
          sector.structures.orbital = true;
          const choice = action.colonizeOrbitalResource;
          // Bug 205: A player can NEVER place population in a sector they do not control
          const isControlled = sector.discOwner === player.id;
          const canColonize =
            isControlled &&
            choice &&
            player.colonyShips.ready > 0 &&
            (choice === 'money' || choice === 'science') &&
            player.population[choice].cubesOnBoard > 0;

          const orbitalPlanet: PlanetSlot = {
            id: `orbital_${sector.id}_${Date.now()}`,
            resource: choice || 'science',
            isAdvanced: false,
            isOrbital: true,
            colonizedBy: canColonize ? player.id : undefined,
          };
          sector.planets.push(orbitalPlanet);

          // Bug 193: For The Exiles, the orbital from discovery tile must be marked as a ship
          if (player.faction.id === 'the_exiles') {
            sector.ships.push({
              id: `ship_${player.id}_orbital_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
              ownerId: player.id,
              type: 'orbital',
              damage: 0,
            });
          }

          if (canColonize && choice) {
            player.colonyShips.ready -= 1;
            player.population[choice].cubesOnBoard -= 1;
            addLog(
              `${player.name} placed an Ancient Orbital in Sector ${sector.sectorNumber} and colonized it with ${choice.toUpperCase()} using 1 Colony Ship!`
            );
          } else {
            addLog(`${player.name} placed an Ancient Orbital in Sector ${sector.sectorNumber}!`);
          }
        }
        if (disc.immediateReward?.grantStructure === 'monolith' && sector) {
          sector.structures = sector.structures || {};
          sector.structures.monolith = true;
          sector.hasMonolith = true;
          addLog(`${player.name} placed an Ancient Monolith in Sector ${sector.sectorNumber}!`);
        }
        if (disc.immediateReward?.warpPortal && sector) {
          sector.hasWarpPortal = true;
          sector.hasDiscoveryWarpPortal = true;
          addLog(`${player.name} discovered and placed an Ancient Warp Portal in Sector ${sector.sectorNumber}!`);
        }
        if (disc.immediateReward?.artifactCodex) {
          player.hasArtifactCodex = true;
          addLog(`${player.name} activated Artifact Codex: will gain +1 VP for each controlled Artifact at game end!`);
        }
        if (disc.immediateReward?.ancientMight) {
          player.hasAncientMight = true;
          addLog(`${player.name} activated Ancient Might: will gain +1 VP for each 3 VP in Reputation Tile value at game end!`);
        }
        if (disc.immediateReward?.choose3Resource) {
          const res = action.chosenResource || 'money';
          if (res === 'science') {
            player.resources.science += 3;
            addLog(`${player.name} gained +3 Money and +3 Science from Discovery Tile!`);
          } else if (res === 'materials' || res === 'material') {
            player.resources.materials += 3;
            addLog(`${player.name} gained +3 Money and +3 Materials from Discovery Tile!`);
          } else {
            player.resources.money += 3;
            addLog(`${player.name} gained +3 Money and +3 Money (+6 Money total) from Discovery Tile!`);
          }
        }
        if (disc.immediateReward?.ancientTech) {
          const eligibleTechs = newState.techSupply
            .filter(
              (t) =>
                t.category !== 'rare' &&
                !player.techTrack.researched.some((r) => r.id === t.id)
            )
            .sort((a, b) => a.baseCost - b.baseCost);

          if (eligibleTechs.length > 0) {
            const minCost = eligibleTechs[0]!.baseCost;
            const tiedLowest = eligibleTechs.filter((t) => t.baseCost === minCost);
            const chosenTech = (action.chosenTechId && tiedLowest.find((t) => t.id === action.chosenTechId)) || tiedLowest[0]!;
            const techIdx = newState.techSupply.findIndex((t) => t.id === chosenTech.id);
            if (techIdx >= 0) {
              newState.techSupply.splice(techIdx, 1);
            }
            const targetTrack = chosenTech.category as 'military' | 'grid' | 'nano';
            player.techTrack.researched.push({ ...chosenTech, placedTrack: targetTrack });
            if (targetTrack === 'military') player.techTrack.militaryCount += 1;
            else if (targetTrack === 'grid') player.techTrack.gridCount += 1;
            else if (targetTrack === 'nano') player.techTrack.nanoCount += 1;

            if (chosenTech.id === 'quantum_grid') {
              player.influenceTrack.totalDiscs += 2;
              player.influenceTrack.discsOnTrack += 2;
            } else if (chosenTech.id === 'advanced_robotics') {
              player.influenceTrack.totalDiscs += 1;
              player.influenceTrack.discsOnTrack += 1;
            }
            checkMagellanFourthTechDiscovery(newState, player);
            addLog(`${player.name} acquired free Ancient Tech: ${chosenTech.name}!`);
          } else {
            addLog(`${player.name} explored Ancient Tech but no eligible regular tech remained in the supply.`);
          }
        }
        const grantShip = disc.immediateReward?.grantShipType || (disc.id === 'disc_ancient_cruiser' ? 'cruiser' : undefined);
        if (grantShip && sector && player.blueprints[grantShip]) {
          const currentShips = countPlayerShips(newState.sectors, player.id);
          if (currentShips[grantShip] < SHIP_LIMITS[grantShip]) {
            sector.ships.push({
              id: `ship_${player.id}_discovery_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
              ownerId: player.id,
              type: grantShip,
              damage: 0,
            });
            addLog(`${player.name} deployed a free ${grantShip.toUpperCase()} to Sector ${sector.sectorNumber}!`);
          } else {
            addLog(`${player.name} could not deploy free ${grantShip.toUpperCase()}: maximum limit of ${SHIP_LIMITS[grantShip]} already deployed.`);
          }
        }
        if (disc.shipPartId) {
          player.unlockedAncientParts = player.unlockedAncientParts || [];

          if (disc.shipPartId === 'muon_source' && action.equipShipType) {
            const bp = player.blueprints[action.equipShipType];
            const part = SHIP_PARTS.muon_source;
            if (bp && part) {
              bp.externalParts = bp.externalParts || [];
              bp.externalParts.push(part);
              player.unlockedAncientParts = player.unlockedAncientParts.filter((pid) => pid !== 'muon_source');
              if (player.faction.id === 'wardens_of_magellan') {
                player.discoveryTilesUsedAsShipPartsCount = (player.discoveryTilesUsedAsShipPartsCount || 0) + 1;
              }
              addLog(`${player.name} placed Ancient Tech "${part.name}" outside the blueprint grid of their ${action.equipShipType.toUpperCase()} (+2 Power, +1 Initiative)!`);
            }
          } else if (action.equipShipType && action.equipSlotIndex !== undefined) {
            const bp = player.blueprints[action.equipShipType];
            const part = SHIP_PARTS[disc.shipPartId];
            if (bp && part && action.equipSlotIndex >= 0 && action.equipSlotIndex < bp.maxSlots) {
              const testBp = { ...bp, slots: [...bp.slots] };
              testBp.slots[action.equipSlotIndex] = part;
              const testStats = calculateBlueprintStats(testBp, newState.expansions);
              if (!testStats.isValid) {
                return {
                  success: false,
                  newState: state,
                  error: `Cannot install ${part.name}: ${testStats.errors[0] || 'resulting blueprint is invalid.'}`,
                };
              }
              bp.slots[action.equipSlotIndex] = part;
              // Placed immediately when taken: ensure it is NOT stored in player.unlockedAncientParts
              player.unlockedAncientParts = player.unlockedAncientParts.filter((pid) => pid !== disc.shipPartId);
              if (player.faction.id === 'wardens_of_magellan') {
                player.discoveryTilesUsedAsShipPartsCount = (player.discoveryTilesUsedAsShipPartsCount || 0) + 1;
              }
              addLog(`${player.name} equipped Ancient Tech "${part.name}" directly to their ${action.equipShipType.toUpperCase()} blueprint (Slot ${action.equipSlotIndex + 1})!`);
            }
          } else {
            // Stored without immediately placing: add to unlockedAncientParts for future upgrades
            if (!player.unlockedAncientParts.includes(disc.shipPartId)) {
              player.unlockedAncientParts.push(disc.shipPartId);
            }
            addLog(`${player.name} claimed Ancient Tech module "${disc.name}" for future ship upgrades!`);
          }
        }
        addLog(`${player.name} claimed Discovery Reward: ${disc.name} (${disc.description})!`);
      }
      newState.pendingDiscovery = null;

      // Bug: Two-step explore for sectors with discovery tile:
      // Step 1 was Discovery Choice. Step 2 is Sector Control decision.
      if (typeof action.claimInfluence !== 'boolean' && wasFromExplore && sector && !sector.discOwner && (!sector.ancientsCount || sector.ancientsCount === 0 || player.faction.id === 'descendants_of_draco')) {
        if (player.influenceTrack.discsOnTrack > 0) {
          const discoverySnapshot = snapshotJson || JSON.stringify({ ...state, pendingActionConfirmation: null });
          newState.pendingExploreControl = {
            sectorId: sector.id,
            playerId: player.id,
            discoverySnapshot,
          };
          return { success: true, newState };
        } else {
          addLog(`${player.name} has no Influence Discs remaining on track to control Sector ${sector.sectorNumber || sector.id}.`);
        }
      }

      // Surface any queued pending discovery (e.g. Ancient Labs + Lyra Row 2 Shrine, or multiple Black Holes)
      shiftNextPendingDiscovery(newState);

      // If there are other sectors claimed by this player with unclaimed discovery tiles, trigger the next one
      if (!newState.pendingDiscovery) {
        const nextUnclaimedSec = newState.sectors.find(
          (s) => s.discOwner === player.id && s.discoveryTile && !s.discoveryClaimed && (!s.ancientsCount || s.ancientsCount === 0)
        );
        if (nextUnclaimedSec && nextUnclaimedSec.discoveryTile) {
          newState.pendingDiscovery = buildPendingDiscoveryForPlayer(
            newState.discoveryBag,
            player,
            nextUnclaimedSec.id,
            nextUnclaimedSec.discoveryTile,
            false
          );
          addLog(`${player.name} uncovered another Ancient artifact "${newState.pendingDiscovery.discovery.name}" in Sector ${nextUnclaimedSec.sectorNumber}! Awaiting commander's decision...`);
        }
      }
      if (newState.phase === 'COMBAT_PHASE') {
        if (!newState.pendingCombatConquest && !newState.pendingDiscovery && !newState.activeCombat) {
          checkAndTriggerCombat(newState);
        }
        return { success: true, newState };
      }
      if (wasSetupDiscovery) {
        return { success: true, newState };
      }
      if (newState.phase === 'ACTION_PHASE' && !wasFromExplore && !newState.pendingDiscovery && newState.pendingHolyCommunionQueue && newState.pendingHolyCommunionQueue.length > 0) {
        newState.pendingHolyCommunion = newState.pendingHolyCommunionQueue.shift() || null;
        if (newState.pendingHolyCommunionQueue.length === 0) {
          newState.pendingHolyCommunionQueue = undefined;
        }
        return { success: true, newState };
      }
      break;
    }

    case 'EXPLORE_CONTROL': {
      if (!newState.pendingExploreControl || newState.pendingExploreControl.playerId !== player.id) {
        return { success: false, newState: state, error: 'No explore sector control decision pending for this player.' };
      }
      const sector = newState.sectors.find((s) => s.id === action.sectorId);
      if (!sector) {
        return { success: false, newState: state, error: 'Sector not found.' };
      }

      if (action.claimInfluence && !sector.isNebula && !sector.isBlackHole) {
        if (!sector.discOwner && player.influenceTrack.discsOnTrack > 0) {
          player.influenceTrack.discsOnTrack -= 1;
          sector.discOwner = player.id;
          if (sector.isPulsar) {
            sector.pulsarSlot = 'move';
            if (!newState.galacticEvents) newState.galacticEvents = createGalacticEventsState();
            newState.galacticEvents.pulsars[sector.id] = { currentSlot: 'move', activatedThisRound: false };
          }
          addLog(`${player.name} placed an Influence Disc on Sector ${sector.sectorNumber || sector.id} to take control!`);
        }
      } else {
        addLog(`${player.name} chose not to control Sector ${sector.sectorNumber || sector.id}.`);
      }

      const discoverySnapshot = state.pendingExploreControl.discoverySnapshot;
      newState.pendingExploreControl = null;

      shiftNextPendingDiscovery(newState);
      if (newState.pendingDiscovery) {
        return { success: true, newState };
      }

      autoFinishExploreActivationsIfExhausted();
      if (newState.pendingExploreActivations && newState.pendingExploreActivations > 0) {
        return { success: true, newState };
      }

      newState.pendingActionConfirmation = {
        actionType: 'EXPLORE',
        playerId: player.id,
        description: 'Explored sector & resolved discovery',
        canRevert: true,
        snapshot: discoverySnapshot || snapshotJson || JSON.stringify({ ...state, pendingActionConfirmation: null }),
        actionPayload: action,
      };

      return { success: true, newState };
    }

    case 'COMBAT_CONQUEST': {
      if (!newState.pendingCombatConquest || newState.pendingCombatConquest.winnerPlayerId !== player.id) {
        return { success: false, newState: state, error: 'No combat conquest decision pending for this player.' };
      }
      const sector = newState.sectors.find((s) => s.id === action.sectorId);
      if (!sector) {
        return { success: false, newState: state, error: 'Sector not found.' };
      }

      if (newState.pendingCombatConquest.bombardmentSummary?.isPendingConfirm) {
        finalizePendingBombardmentConquest(newState, sector, player);
      }
      if (newState.pendingCombatConquest.bombardmentSummary?.isPendingTargetSelection) {
        applySelectedBombardmentDestruction(
          newState,
          sector,
          player,
          newState.pendingCombatConquest.bombardmentSummary.rolls,
          Boolean(newState.pendingCombatConquest.bombardmentSummary.neutronAbsorberActive),
          undefined,
          Boolean(newState.pendingCombatConquest.bombardmentSummary.attackerFleetWipedOut)
        );
      }
      cleanupTechnoMagicUpgrades(newState, sector.id);

      const conquestInfo = newState.pendingCombatConquest!;
      const canClaim = conquestInfo.canClaimInfluence !== false;

      // 1. Influence Disc placement decision
      if (canClaim && action.claimInfluence && !sector.isNebula && !sector.isBlackHole && !sector.isSupernovaExploded) {
        if (sector.discOwner !== player.id && player.influenceTrack.discsOnTrack > 0) {
          player.influenceTrack.discsOnTrack = Math.max(0, player.influenceTrack.discsOnTrack - 1);
          sector.discOwner = player.id;
          if (sector.isPulsar) {
            sector.pulsarSlot = 'move';
            if (!newState.galacticEvents) newState.galacticEvents = createGalacticEventsState();
            newState.galacticEvents.pulsars[sector.id] = { currentSlot: 'move', activatedThisRound: false };
          }
          addLog(`${player.name} placed an Influence Disc to take control of Sector ${sector.sectorNumber}!`, 'combat');
        }
      } else {
        if (sector.discOwner !== player.id) {
          addLog(`${player.name} chose not to place an Influence Disc in Sector ${sector.sectorNumber}.`, 'combat');
        }
      }

      // Power of the Ancients: ensure newly conquered Artifact sector exposes Ra's Wild slot before Step 2 colonization
      syncRemnantsOfRaArtifactWildSlots([sector], newState.players);

      // 2. Colonization decision (only if player controls the sector)
      if (action.colonizePlanetIndices && action.colonizePlanetIndices.length > 0 && sector.discOwner === player.id) {
        for (const pIdx of action.colonizePlanetIndices) {
          const planet = sector.planets[pIdx];
          if (planet && !planet.colonizedBy) {
            let placedRes: 'money' | 'science' | 'material';
            if (action.planetResourceChoices && action.planetResourceChoices[pIdx]) {
              placedRes = action.planetResourceChoices[pIdx];
            } else if (planet.isOrbital) {
              placedRes = player.population.money.cubesOnBoard > 0 ? 'money' : 'science';
            } else if (planet.resource === 'any') {
              const candidates: Array<'money' | 'science' | 'material'> = ['money', 'science', 'material'];
              const eligibleAdv = planet.isAdvanced
                ? candidates.find(
                    (r) => player.population[r].cubesOnBoard > 0 && playerHasAdvancedPlanetTech(player, planet, r)
                  )
                : undefined;
              placedRes = eligibleAdv || candidates.find((r) => player.population[r].cubesOnBoard > 0) || 'material';
            } else {
              placedRes = planet.resource as 'money' | 'science' | 'material';
            }
            const shipCost = getColonizeColonyShipCost(player, planet, placedRes);
            if (player.colonyShips.ready < shipCost) continue;
            planet.colonizedBy = player.id;
            player.colonyShips.ready = Math.max(0, player.colonyShips.ready - shipCost);
            planet.colonizedResource = placedRes;
            player.population[placedRes].cubesOnBoard = Math.max(0, player.population[placedRes].cubesOnBoard - 1);
            addLog(`${player.name} colonized a ${placedRes.toUpperCase()} habitat in Sector ${sector.sectorNumber} using a Colony Ship!`, 'action');

            if (planet.isOrbital && player.faction.id === 'the_exiles') {
              const hasOrbitalShip = sector.ships.some((s) => s.ownerId === player.id && s.type === 'orbital');
              if (!hasOrbitalShip) {
                sector.ships.push({
                  id: `ship_${player.id}_orbital_${planet.id}`,
                  ownerId: player.id,
                  type: 'orbital',
                  damage: 0,
                });
              }
            }
          }
        }
      }

      // 3. Clear pending conquest
      newState.pendingCombatConquest = null;

      // 4. Reveal guarded discovery tile if present
      if (conquestInfo.discoveryToClaim) {
        newState.pendingDiscovery = buildPendingDiscoveryForPlayer(
          newState.discoveryBag,
          player,
          sector.id,
          conquestInfo.discoveryToClaim,
          false
        );
        addLog(`${player.name} secured Sector ${sector.sectorNumber} and uncovered Ancient Discovery Cache "${newState.pendingDiscovery.discovery.name}"! Awaiting commander's decision...`, 'system');
      } else if (newState.phase === 'COMBAT_PHASE' && !newState.activeCombat) {
        checkAndTriggerCombat(newState);
      } else {
        checkAndApplyPlayerEliminations(newState);
        checkLastSurvivorGameOver(newState);
      }

      return { success: true, newState };
    }

    case 'RESOLVE_COMBAT_STEP': {
      if (newState.activeCombat) {
        const sector = newState.sectors.find((s) => s.id === newState.activeCombat!.sectorId);
        if (sector) {
          const concludeEngagement = (winnerId: string | undefined, currentUnits: ReturnType<typeof buildCombatUnitsForSector>) => {
            // Return population cubes for any destroyed Exiles orbitals
            for (const casualty of (newState.activeCombat?.destroyedShips || [])) {
              if (casualty.type === 'orbital') {
                const victimOwner = newState.players.find((p) => p.id === casualty.ownerId);
                if (victimOwner && victimOwner.faction.id === 'the_exiles') {
                  const orbitalPlanet = sector.planets.find((p) => p.isOrbital && p.colonizedBy === victimOwner.id);
                  if (orbitalPlanet) {
                    const res = resolveCubeReturnTrack(victimOwner, orbitalPlanet);
                    if (!victimOwner.graveyardCubes) {
                      victimOwner.graveyardCubes = { money: 0, science: 0, material: 0 };
                    }
                    victimOwner.graveyardCubes[res] = (victimOwner.graveyardCubes[res] || 0) + 1;
                    orbitalPlanet.colonizedBy = undefined;
                    orbitalPlanet.colonizedResource = undefined;
                  }
                  const oIdx = sector.planets.findIndex((p) => p.isOrbital);
                  if (oIdx >= 0) {
                    sector.planets.splice(oIdx, 1);
                  }
                  if (!sector.planets.some((p) => p.isOrbital)) {
                    if (sector.structures) sector.structures.orbital = false;
                  }
                }
              }
            }

            // Identify duel participants (Bug 57: even if ships destroyed, player participated)
            // Bug 122: The defender must always draw reputation tiles first!
            const rawDuelPlayerIds = (newState.activeCombat?.participatingPlayerIds || Array.from(new Set(currentUnits.map((u) => u.ownerId)))).filter((id) => id.startsWith('player_'));
            const combatDefenderId = newState.activeCombat?.defenderOwnerId || getSectorDefenderOwnerId(sector, newState.players);
            const duelPlayerIds = combatDefenderId && rawDuelPlayerIds.includes(combatDefenderId)
              ? [combatDefenderId, ...rawDuelPlayerIds.filter((id) => id !== combatDefenderId)]
              : rawDuelPlayerIds;

            const activeSub = sector.isNebula ? newState.activeCombat?.subsector : undefined;
            const relevantShips = activeSub ? sector.ships.filter((s) => (s.subsector ?? 1) === activeSub) : sector.ships;

            // Accumulate combat records for this sector/subsector across sequential duels (Bug 170 & Bug 187)
            if (!newState.sectorCombatRecords) {
              newState.sectorCombatRecords = {};
            }
            const scopeKey = sector.isNebula && activeSub ? `${sector.id}_sub_${activeSub}` : sector.id;
            const secRecord = newState.sectorCombatRecords[scopeKey] || {
              participatingPlayerIds: [],
              retreatedPlayerIds: [],
              destroyedShips: [],
            };
            for (const pId of duelPlayerIds) {
              if (!secRecord.participatingPlayerIds.includes(pId)) {
                secRecord.participatingPlayerIds.push(pId);
              }
              const attemptedRetreat = Boolean(
                newState.activeCombat?.retreatAttemptedPlayerIds?.includes(pId) ||
                (newState.activeCombat?.retreatDeclared && Object.keys(newState.activeCombat.retreatDeclared).some((sid) => currentUnits.find((u) => u.id === sid)?.ownerId === pId))
              );
              if (attemptedRetreat && !secRecord.retreatedPlayerIds.includes(pId)) {
                secRecord.retreatedPlayerIds.push(pId);
              }
            }
            if (newState.activeCombat?.destroyedShips) {
              for (const c of newState.activeCombat.destroyedShips) {
                secRecord.destroyedShips.push({
                  type: c.type,
                  killerId: c.killerId || '',
                  ownerId: c.ownerId,
                });
              }
            }
            newState.sectorCombatRecords[scopeKey] = secRecord;

            // Remove eliminated / retreated participants from sector.playerEntryOrder
            if (sector.playerEntryOrder) {
              sector.playerEntryOrder = sector.playerEntryOrder.filter((pId) => {
                return sector.ships.some((s) => s.ownerId === pId);
              });
            }

            // Check if more combats remain in this subsector (or sector if not nebula) (Bug 66 & Bug 187)
            const remainingOwners = Array.from(new Set(relevantShips.map((s) => s.ownerId)));
            const hasMoreCombatsInSector =
              remainingOwners.length > 1 &&
              !(remainingOwners.length === 2 && remainingOwners.includes('ancient') && remainingOwners.some((o) => coexistsPeacefullyWithNeutralAncients(newState.players.find((p) => p.id === o))));

            if (hasMoreCombatsInSector) {
              // Winner continues to fight the next player WITHOUT repairing ship damage!
              // Do not carry over autoResolvePlayerIds to the next duel stage so the surviving commander can re-evaluate (e.g. retreat).
              cleanupTechnoMagicUpgrades(newState, sector.id);
              const victorLabel = getCombatParticipantFactionLabel(winnerId, newState.players, 'Unknown');
              addLog(
                `⚔️ Duel in Sector ${sector.sectorNumber}${activeSub ? ` (Subsector ${activeSub})` : ''} resolved. Victor ${victorLabel} advances to fight the next opponent without repairing ship damage!`,
                'combat'
              );
              newState.activeCombat = null;
              checkAndTriggerCombat(newState);
              return;
            }

            // All combats in this subsector (or sector) are complete!
            const winnerLabel = getCombatParticipantFactionLabel(winnerId, newState.players, 'None');
            addLog(`Combat in Sector ${sector.sectorNumber}${activeSub ? ` (Subsector ${activeSub})` : ''} has concluded! Winner: ${winnerLabel}.`, 'combat');

            if (!newState.resolvedCombatSectorIds) {
              newState.resolvedCombatSectorIds = [];
            }
            if (sector.isNebula && activeSub) {
              if (!newState.resolvedCombatSectorIds.includes(`${sector.id}_sub_${activeSub}`)) {
                newState.resolvedCombatSectorIds.push(`${sector.id}_sub_${activeSub}`);
              }
              const hasRemainingCombatInNebula = ([1, 2, 3] as const).some((subIdx) => {
                if (newState.resolvedCombatSectorIds!.includes(`${sector.id}_sub_${subIdx}`)) return false;
                const subShips = sector.ships.filter((s) => (s.subsector ?? 1) === subIdx);
                const subOwners = Array.from(new Set(subShips.map((s) => s.ownerId)));
                if (subOwners.length === 2 && subOwners.includes('ancient')) {
                  const otherOwner = subOwners.find((o) => o !== 'ancient');
                  const otherPlayer = newState.players.find((p) => p.id === otherOwner);
                  if (coexistsPeacefullyWithNeutralAncients(otherPlayer)) {
                    return false;
                  }
                }
                return subOwners.length > 1;
              });
              if (!hasRemainingCombatInNebula && !newState.resolvedCombatSectorIds.includes(sector.id)) {
                newState.resolvedCombatSectorIds.push(sector.id);
              }
            } else {
              if (!newState.resolvedCombatSectorIds.includes(sector.id)) {
                newState.resolvedCombatSectorIds.push(sector.id);
              }
            }

            // 1. Resolve attacking population & influence conquest (only for non-nebula).
            // Ships carry combat damage into Attacking Population (for Rift Cannon self-damage checks)
            // and surviving ships repair immediately once Attacking Population completes (or here for Nebula).
            if (!sector.isNebula) {
              const winnerShiftModes = winnerId ? newState.activeCombat?.spiralShiftModes?.[winnerId] : undefined;
              resolveAttackingPopulationAndConquest(newState, sector, winnerId, winnerShiftModes);
              if (
                !newState.pendingCombatConquest?.bombardmentSummary?.isPendingConfirm &&
                !newState.pendingCombatConquest?.bombardmentSummary?.isPendingTargetSelection
              ) {
                cleanupTechnoMagicUpgrades(newState, sector.id);
              }
            } else {
              for (const ship of relevantShips) {
                ship.damage = 0;
              }
              cleanupTechnoMagicUpgrades(newState, sector.id);
            }

            newState.activeCombat = null;

            // 3. Compute reputation tiles for participating players across all battles in this sector (Bug 170 & Bug 187)
            const repDrawQueue: { playerId: string; drawnTiles: number[]; sectorId: string; isBattleWin?: boolean }[] = [];

            for (const pId of secRecord.participatingPlayerIds) {
              const participant = newState.players.find((p) => p.id === pId);
              const isKurita = participant?.faction.id === 'kurita_prefecture';
              const isWin = Boolean(winnerId && pId === winnerId);
              const isLoser = Boolean(winnerId && pId !== winnerId);
              const playerKills = secRecord.destroyedShips.filter(
                (casualty) => casualty.killerId === pId && casualty.ownerId !== pId
              );
              const attemptedRetreat = secRecord.retreatedPlayerIds.includes(pId) && !relevantShips.some((s) => s.ownerId === pId);

              // Kurita Prefecture Fight to the Death: retreating ANY ship yields 0 Battle Reputation regardless of kills.
              // Standard factions (Rulebook p. 21 & p. 30): lose participation tile on full retreat, still draw for kills.
              let tilesCount = 0;
              if (isKurita && secRecord.retreatedPlayerIds.includes(pId)) {
                tilesCount = 0;
              } else {
                tilesCount = attemptedRetreat ? 0 : 1;

                if (isLoser && playerKills.length === 0) {
                  tilesCount = attemptedRetreat ? 0 : 1;
                } else {
                  for (const casualty of playerKills) {
                    if (casualty.type === 'interceptor' || casualty.type === 'starbase' || casualty.type === 'ancient' || casualty.type === 'orbital') {
                      tilesCount += 1;
                    } else if (casualty.type === 'cruiser' || casualty.type === 'guardian') {
                      tilesCount += 2;
                    } else if (casualty.type === 'dreadnought' || casualty.type === 'gcds') {
                      tilesCount += 3;
                    }
                  }
                }

                if (attemptedRetreat && playerKills.length === 0) {
                  tilesCount = 0;
                }

                tilesCount = Math.min(5, tilesCount); // Maximum 5 tiles drawn per sector
              }

              if (tilesCount > 0 && newState.reputationBag.length > 0) {
                const isCommunityBalance = Boolean(newState.expansions && newState.expansions.includes('community_balance'));
                const maxAllowedVp = isCommunityBalance ? tilesCount : 4;

                const drawn: number[] = [];
                for (let k = 0; k < tilesCount && newState.reputationBag.length > 0; k++) {
                  if (isCommunityBalance) {
                    const eligibleIndices: number[] = [];
                    for (let idx = 0; idx < newState.reputationBag.length; idx++) {
                      if (newState.reputationBag[idx]! <= maxAllowedVp) {
                        eligibleIndices.push(idx);
                      }
                    }
                    if (eligibleIndices.length > 0) {
                      const pick = eligibleIndices[Math.floor(Math.random() * eligibleIndices.length)]!;
                      drawn.push(newState.reputationBag.splice(pick, 1)[0]!);
                    } else {
                      drawn.push(newState.reputationBag.pop()!);
                    }
                  } else {
                    drawn.push(newState.reputationBag.pop()!);
                  }
                }
                if (drawn.length > 0) {
                  const drawerName = participant?.name || newState.players.find((p) => p.id === pId)?.name || pId;
                  addLog(formatReputationDrawLog(drawerName, drawn), 'combat', pId);
                  repDrawQueue.push({
                    playerId: pId,
                    drawnTiles: drawn,
                    sectorId: scopeKey,
                    isBattleWin: participant?.faction.id === 'kurita_prefecture' ? isWin : undefined,
                  });
                  if (participant?.faction.id === 'rho_indi_syndicate') {
                    const bountyMoney = Math.max(0, drawn.length - 1);
                    if (bountyMoney > 0) {
                      participant.resources.money += bountyMoney;
                      addLog(`💰 Rho Indi Syndicate gained ${bountyMoney} Money from drawing ${drawn.length} Reputation Tiles!`, 'economy', pId);
                    }
                  }
                }
              }
            }

            delete newState.sectorCombatRecords[scopeKey];

            if (repDrawQueue.length > 0) {
              newState.pendingReputationDraw = repDrawQueue[0];
              newState.pendingReputationDrawQueue = repDrawQueue.slice(1);
              processAutoReputationDraws(newState, addLog);
            }
            if (!newState.pendingReputationDraw && !newState.pendingCombatConquest) {
              checkAndTriggerCombat(newState);
            }
          };

          const activeSub = sector.isNebula ? newState.activeCombat.subsector : undefined;
          const units = buildCombatUnitsForSector(
            sector.isNebula && activeSub
              ? { ...sector, ships: sector.ships.filter((s) => (s.subsector ?? 1) === activeSub) }
              : sector,
            newState.players,
            newState.activeCombat.participatingPlayerIds,
            newState.neutralShipBlueprints,
            newState.expansions,
            newState.activeCombat.spiralShiftModes,
            newState.activeCombat.divineInspirationChoice
          );

          // If combat is already in 'resolved' stage or explicitly flagged to conclude:
          if (newState.activeCombat.stage === 'resolved' || action.concludeCombat) {
            const winnerId = (newState.activeCombat as any).winnerOwnerId || getSectorDefenderOwnerId(sector, newState.players);
            concludeEngagement(winnerId, units);
            return { success: true, newState };
          }

          if (
            action.rerollRollIndex !== undefined &&
            ((player.faction.id === 'enlightened_of_lyra' && player.colonyShips.ready >= 1) ||
              canSentinelRerollCombatDie(player, newState.activeCombat))
          ) {
            applyCombatDieReroll(newState, player, action.rerollRollIndex);
            return { success: true, newState };
          }

          const defenderId = newState.activeCombat.defenderOwnerId || getSectorDefenderOwnerId(sector, newState.players);
          const destroyedBeforeCount = newState.activeCombat.destroyedShips?.length || 0;

          const combatRes = executeCombatStep(
            units,
            newState.activeCombat,
            {
              retreatShipIds: action.retreatShipIds,
              retreatDestinationSectorId: action.retreatDestinationSectorId,
            },
            defenderId,
            action.autoAssign,
            action.damageAssignments
          );

          if (combatRes.isPendingAssignment) {
            newState.activeCombat.lastRolls = combatRes.rolls;
            return { success: true, newState };
          }

          if (combatRes.declaredRetreat) {
            const p = newState.players.find((pl) => pl.id === combatRes.declaredRetreat!.ownerId);
            const destSec = newState.sectors.find((s) => s.id === combatRes.declaredRetreat!.destinationSectorId);
            addLog(
              `${p ? p.name : 'Ships'} declared retreat towards Sector ${destSec ? destSec.sectorNumber : combatRes.declaredRetreat.destinationSectorId}.`,
              'combat'
            );
          }

          if (combatRes.completedRetreats && combatRes.completedRetreats.length > 0) {
            newState.activeCombat.retreatAttemptedPlayerIds = newState.activeCombat.retreatAttemptedPlayerIds || [];
            for (const cr of combatRes.completedRetreats) {
              if (!newState.activeCombat.retreatAttemptedPlayerIds.includes(cr.ownerId)) {
                newState.activeCombat.retreatAttemptedPlayerIds.push(cr.ownerId);
              }
              const destSec = newState.sectors.find((s) => s.id === cr.destinationSectorId);
              const sIdx = sector.ships.findIndex((s) => s.id === cr.shipId);
              if (sIdx >= 0 && destSec) {
                const [retreatedShip] = sector.ships.splice(sIdx, 1);
                retreatedShip.damage = 0;
                destSec.ships.push(retreatedShip);
              }
            }
            const firstRetreat = combatRes.completedRetreats[0]!;
            const p = newState.players.find((pl) => pl.id === firstRetreat.ownerId);
            const destSec = newState.sectors.find((s) => s.id === firstRetreat.destinationSectorId);
            addLog(
              `${p ? p.name : 'Ships'} completed retreat into Sector ${destSec ? destSec.sectorNumber : firstRetreat.destinationSectorId}.`,
              'combat'
            );
          } else if (combatRes.completedRetreat) {
            newState.activeCombat.retreatAttemptedPlayerIds = newState.activeCombat.retreatAttemptedPlayerIds || [];
            if (!newState.activeCombat.retreatAttemptedPlayerIds.includes(combatRes.completedRetreat.ownerId)) {
              newState.activeCombat.retreatAttemptedPlayerIds.push(combatRes.completedRetreat.ownerId);
            }
            const p = newState.players.find((pl) => pl.id === combatRes.completedRetreat!.ownerId);
            const destSec = newState.sectors.find((s) => s.id === combatRes.completedRetreat!.destinationSectorId);
            const sIdx = sector.ships.findIndex((s) => s.id === combatRes.completedRetreat!.shipId);
            if (sIdx >= 0 && destSec) {
              const [retreatedShip] = sector.ships.splice(sIdx, 1);
              retreatedShip.damage = 0;
              destSec.ships.push(retreatedShip);
              addLog(
                `${p ? p.name : 'Ship'} completed retreat into Sector ${destSec.sectorNumber}.`,
                'combat'
              );
            }
          }

          // Update sector ship damage / casualties
          sector.ships = sector.ships.filter((s) => {
            const u = combatRes.updatedUnits.find((unit) => unit.id === s.id);
            if (!u) {
              // Ship was not a participant in this duel (e.g. Ancient ships coexisting with Draco) - preserve it! (Bug 151)
              return true;
            }
            s.damage = u.currentDamage;
            return s.damage < u.maxHull;
          });

          // Keep ancientsCount and hasGCDS synchronized with surviving neutral sector ships
          sector.ancientsCount = sector.ships.filter(
            (s) => s.ownerId === 'ancient'
          ).length;
          sector.hasGCDS = sector.ships.some(
            (s) => s.ownerId === 'gcds' || s.type === 'gcds'
          );

          newState.activeCombat.lastRolls = combatRes.rolls;
          newState.activeCombat.currentTurnIndex += 1;

          // Detailed Salvo Logs
          if (combatRes.rolls.length > 0) {
            const firstRoll = combatRes.rolls[0]!;
            const firingOwner = firstRoll.shipOwner;
            const firingPlayer = newState.players.find((p) => p.id === firingOwner);
            const firingLabel = firingPlayer ? firingPlayer.name : firingOwner?.toUpperCase() || 'Vessel';
            const rawShipType =
              firstRoll.shipType || sector.ships.find((s) => s.id === firstRoll.shipId)?.type;
            const shipTypeTag = rawShipType ? ` ${rawShipType.toUpperCase()}` : '';
            const missileTag = firstRoll.isMissile ? ' missile' : '';
            const hits = combatRes.rolls.filter((r) => r.isHit).length;
            const totalDmg = combatRes.rolls.reduce((sum, r) => sum + (r.isHit ? r.damage : 0), 0);
            const diceSummary = combatRes.rolls.map((r) => `${r.roll}${r.isHit ? '✓' : '✗'}`).join(' ');
            addLog(
              `⚔️ Sector ${sector.sectorNumber}: ${firingLabel}${shipTypeTag}${missileTag} salvo [${diceSummary}] ➔ ${hits} hit(s), ${totalDmg} dmg.`,
              'combat'
            );
          }

          // Log end-of-round ship regeneration (Morph Shield / Vorlons Regenerative Hull)
          if (combatRes.regeneratedShips && combatRes.regeneratedShips.length > 0) {
            for (const regen of combatRes.regeneratedShips) {
              const ownerPlayer = newState.players.find((pl) => pl.id === regen.ownerId);
              const ownerLabel = ownerPlayer ? ownerPlayer.name : regen.ownerId.toUpperCase();
              const sourceLabel = regen.sources
                .map((s) => (s === 'morph_shield' ? 'Morph Shield' : 'Regenerative Hull'))
                .join(' + ');
              addLog(
                `💚 Sector ${sector.sectorNumber}: ${ownerLabel} ${regen.shipType.toUpperCase()} regenerated ${regen.healedAmount} HP via ${sourceLabel} (remaining HP: ${regen.remainingHp}/${regen.maxHull}).`,
                'combat'
              );
            }
          }

          // Log any newly destroyed ships & trigger Call to Arms salvage for The Horde
          const newlyDestroyed = (newState.activeCombat.destroyedShips || []).slice(destroyedBeforeCount);
          applyHordeCallToArmsSalvage(newState, sector, newlyDestroyed, addLog);
          for (const des of newlyDestroyed) {
            const victimOwner = newState.players.find((p) => p.id === des.ownerId);
            const victimLabel = victimOwner ? victimOwner.name : des.ownerId.toUpperCase();
            addLog(
              `💥 ${victimLabel} ${des.type.toUpperCase()} was destroyed in Sector ${sector.sectorNumber}!`,
              'combat'
            );
            if (des.type === 'orbital' && victimOwner && victimOwner.faction.id === 'the_exiles') {
              const oIdx = sector.planets.findIndex((p) => p.isOrbital && p.colonizedBy === victimOwner.id);
              const orbitalPlanet = oIdx >= 0 ? sector.planets[oIdx] : undefined;
              if (orbitalPlanet) {
                const chosenRes = queueOrReturnDestroyedCube(newState, victimOwner, sector, orbitalPlanet, oIdx);
                addLog(
                  chosenRes
                    ? `🏛️ The Exiles Population Cube on the destroyed Orbital in Sector ${sector.sectorNumber} was returned to the ${chosenRes.toUpperCase()} graveyard!`
                    : `🏛️ The Exiles Population Cube on the destroyed Orbital in Sector ${sector.sectorNumber} awaits track selection (Money or Science).`,
                  'combat'
                );
                sector.planets.splice(oIdx, 1);
                if (!sector.planets.some((p) => p.isOrbital)) {
                  if (sector.structures) sector.structures.orbital = false;
                }
              }
            }
          }

          if (combatRes.isCombatOver) {
            (newState.activeCombat as any).winnerOwnerId = combatRes.winnerOwnerId;

            // If lethal rolls were rolled and concludeCombat was not requested, pause in 'resolved' stage so players see the final roll!
            if (combatRes.rolls.length > 0 && !action.concludeCombat) {
              newState.activeCombat.stage = 'resolved';
              const victorLabel = getCombatParticipantFactionLabel(combatRes.winnerOwnerId, newState.players, 'None');
              addLog(
                `🏁 Engagement resolved in Sector ${sector.sectorNumber}! Victor: ${victorLabel}. Review salvo and conclude to continue.`,
                'combat'
              );
              return { success: true, newState };
            }

            concludeEngagement(combatRes.winnerOwnerId, units);
          }
        }
      }
      return { success: true, newState };
    }

    case 'CLAIM_REPUTATION_TILE': {
      if (!newState.pendingReputationDraw || newState.pendingReputationDraw.playerId !== player.id) {
        return { success: false, newState: state, error: 'No reputation tile draw pending for this commander.' };
      }

      applyClaimReputationTileChoice(
        newState,
        player,
        action.selectedTileIndex,
        action.replaceTrackIndex,
        addLog
      );
      processAutoReputationDraws(newState, addLog);

      if (!newState.pendingReputationDraw && !newState.pendingCombatConquest && newState.phase === 'COMBAT_PHASE' && !newState.activeCombat) {
        checkAndTriggerCombat(newState);
      }

      return { success: true, newState };
    }

    case 'ALLOCATE_ARTIFACT_REWARD': {
      if (!newState.pendingArtifactReward || newState.pendingArtifactReward.playerId !== action.playerId) {
        return { newState: state, error: 'No pending Artifact Key reward for this player.' };
      }
      const totalReward = newState.pendingArtifactReward.totalResources;
      const m = Math.max(0, action.resources.money || 0);
      const sc = Math.max(0, action.resources.science || 0);
      const mat = Math.max(0, action.resources.materials || 0);
      if (m + sc + mat !== totalReward) {
        return {
          newState: state,
          error: `Total allocated resources (${m + sc + mat}) must equal exactly ${totalReward}.`,
        };
      }
      if (m % 5 !== 0 || sc % 5 !== 0 || mat % 5 !== 0) {
        return {
          newState: state,
          error: `Each artifact yields 5 resources of one type. Allocations must be multiples of 5.`,
        };
      }

      player.resources.money += m;
      player.resources.science += sc;
      player.resources.materials += mat;
      addLog(
        `${player.name} allocated Artifact Key rewards: ${m} Money, ${sc} Science, ${mat} Materials!`,
        'action'
      );
      newState.pendingArtifactReward = null;
      break;
    }

    case 'ABANDON_SECTOR_BANKRUPTCY': {
      if (!newState.pendingBankruptcy || newState.pendingBankruptcy.playerId !== action.playerId) {
        return { newState: state, error: 'No pending bankruptcy for this player.' };
      }

      const rawSectorIds = action.sectorIds || (action.sectorId ? [action.sectorId] : []);
      const sectorIds = [...new Set(rawSectorIds)];
      if (sectorIds.length === 0) {
        return { newState: state, error: 'No sectors specified to abandon.' };
      }

      let curPlayer = player;
      let totalSaved = 0;
      for (const secId of sectorIds) {
        const sector = newState.sectors.find((s) => s.id === secId);
        if (sector && sector.discOwner === curPlayer.id) {
          const { updatedPlayer, savedUpkeep } = abandonSectorForUpkeep(curPlayer, sector, action.abandonReturnTrack);
          curPlayer = updatedPlayer;
          totalSaved += savedUpkeep;
          addLog(
            `${curPlayer.name} abandoned Sector ${sector.sectorNumber}, returning an Influence Disc and population cubes (saved ${savedUpkeep} upkeep)!`,
            'economy'
          );
        }
      }

      const pIdx = newState.players.findIndex((p) => p.id === player.id);
      newState.players[pIdx] = curPlayer;

      if (curPlayer.resources.money >= 0) {
        addLog(`${curPlayer.name} restored budget solvency! Deficit cleared.`, 'economy');
        newState.pendingBankruptcy = null;
        checkNextBankruptcyOrCleanup(newState);
      } else {
        const remainingControlled = newState.sectors.filter((s) => s.discOwner === curPlayer.id);
        if (remainingControlled.length > 0) {
          newState.pendingBankruptcy = {
            playerId: curPlayer.id,
            deficit: Math.abs(curPlayer.resources.money),
          };
        } else {
          eliminatePlayerFromGame(
            newState,
            curPlayer,
            `🚨 CIVILIZATION COLLAPSE: ${curPlayer.name} has no sectors remaining to abandon and is ELIMINATED!`,
            'economy'
          );
          newState.pendingBankruptcy = null;
          checkNextBankruptcyOrCleanup(newState);
        }
      }

      return { success: true, newState };
    }

    case 'READY_FOR_UPKEEP': {
      if (!newState.upkeepReadyPlayers) {
        newState.upkeepReadyPlayers = {};
      }
      newState.upkeepReadyPlayers[action.playerId] = true;
      addLog(`${player.name} is ready for Upkeep.`);

      const allReady = newState.players
        .filter((p) => !p.isEliminated)
        .every((p) => newState.upkeepReadyPlayers?.[p.id]);

      if (allReady) {
        executeUpkeepCalculations(newState);
      } else {
        // Advance activePlayerIndex to the next unready player for turn-taking in hotseat mode
        const curIdx = newState.players.findIndex((p) => p.id === action.playerId);
        const numPlayers = newState.players.length;
        for (let step = 1; step <= numPlayers; step++) {
          const nextIdx = (curIdx + step) % numPlayers;
          const nextPlayer = newState.players[nextIdx];
          if (nextPlayer && !nextPlayer.isEliminated && !newState.upkeepReadyPlayers[nextPlayer.id]) {
            newState.activePlayerIndex = nextIdx;
            break;
          }
        }
      }
      return { success: true, newState };
    }

    case 'CONFIRM_TURN_ACTION': {
      const conf = newState.pendingActionConfirmation!;
      newState.pendingActionConfirmation = null;
      const actingPlayer = newState.players.find((p) => p.id === conf.playerId);

      // Bug 96: If Influence action has unused colony ship refreshes and player has exhausted ships, ready them now
      if (
        conf.actionType === 'INFLUENCE' &&
        conf.influenceRefreshesRemaining &&
        conf.influenceRefreshesRemaining > 0 &&
        actingPlayer &&
        actingPlayer.colonyShips.ready < actingPlayer.colonyShips.total
      ) {
        const toAdd = Math.min(
          conf.influenceRefreshesRemaining,
          actingPlayer.colonyShips.total - actingPlayer.colonyShips.ready
        );
        actingPlayer.colonyShips.ready += toAdd;
        conf.influenceRefreshesRemaining -= toAdd;
      }

      addLog(
        `${actingPlayer ? actingPlayer.name : 'Commander'} confirmed action (${conf.description}) and passed turn.`,
        'action'
      );

      // Record confirmed action highlight for all other players / map
      let highlightSummary = `${actingPlayer ? actingPlayer.name : 'Commander'} confirmed ${conf.description}`;
      let sectorIds: string[] | undefined = undefined;
      const payload = conf.actionPayload;

      if (conf.actionType === 'BUILD' && payload?.items) {
        sectorIds = Array.from(new Set(payload.items.map((i: any) => i.sectorId as string)));
        const itemNames = payload.items.map((i: any) => i.itemType).join(', ');
        const secLabels = sectorIds.map((s) => {
          const sec = newState.sectors.find((x) => x.id === s);
          return sec ? `Sector ${sec.sectorNumber}` : s;
        }).join(', ');
        highlightSummary = `${actingPlayer ? actingPlayer.name : 'Commander'} constructed ${itemNames} in ${secLabels}`;
      } else if (conf.actionType === 'MOVE' && payload?.moves) {
        sectorIds = Array.from(new Set(payload.moves.map((m: any) => m.toSectorId as string)));
        const secLabels = sectorIds.map((s) => {
          const sec = newState.sectors.find((x) => x.id === s);
          return sec ? `Sector ${sec.sectorNumber}` : s;
        }).join(', ');
        highlightSummary = `${actingPlayer ? actingPlayer.name : 'Commander'} moved fleet to ${secLabels}`;
      } else if (conf.actionType === 'EXPLORE') {
        if (conf.exploreTargetCoord) {
          const sec = newState.sectors.find((s) => areCoordsEqual(s.coord, conf.exploreTargetCoord!));
          if (sec) sectorIds = [sec.id];
        }
        highlightSummary = `${actingPlayer ? actingPlayer.name : 'Commander'} finished exploration${sectorIds && sectorIds.length > 0 ? ` of ${sectorIds.map(s => { const sc = newState.sectors.find(x => x.id === s); return sc ? `Sector ${sc.sectorNumber}` : s; }).join(', ')}` : ''}`;
      } else if (conf.actionType === 'RESEARCH' && payload?.researches) {
        const techList = payload.researches.map((r: any) => r.techId).join(', ');
        highlightSummary = `${actingPlayer ? actingPlayer.name : 'Commander'} researched ${techList}`;
      } else if (conf.actionType === 'UPGRADE') {
        highlightSummary = `${actingPlayer ? actingPlayer.name : 'Commander'} upgraded ship blueprints`;
      } else if (conf.actionType === 'INFLUENCE') {
        highlightSummary = `${actingPlayer ? actingPlayer.name : 'Commander'} refreshed colony ships & adjusted influence`;

      }

      newState.lastConfirmedAction = {
        playerId: conf.playerId,
        playerName: actingPlayer ? actingPlayer.name : 'Commander',
        actionType: conf.actionType,
        summary: highlightSummary,
        sectorIds,
        timestamp: Date.now(),
      };

      // Resolve any deferred Act of Aggression alliance break after the Move action is confirmed
      if (conf.betrayalAllyIds && conf.betrayalAllyIds.length > 0 && actingPlayer) {
        resolveAlliancesBreak(newState, actingPlayer, conf.betrayalAllyIds, addLog, true);
      }

      if (actingPlayer && applyHolyCommunionEndOfTurn(newState, actingPlayer, addLog)) {
        return { success: true, newState };
      }

      if (conf.actionType === 'INFLUENCE') {
        checkAndApplyPlayerEliminations(newState);
        if (checkLastSurvivorGameOver(newState)) {
          return { success: true, newState };
        }
      }

      // Advance turn or proceed to combat phase if all passed consecutively (with auto-pass reactions)
      advanceTurnOrAutoPass(newState);
      return { success: true, newState };
    }

    case 'RETURN_AMBASSADOR_CUBE': {
      const idx = (newState.pendingAmbassadorCubeReturns || []).findIndex(
        (r) => r.playerId === player.id && r.formerAllyId === action.formerAllyId
      );
      if (idx < 0) {
        return { success: false, newState: state, error: 'No pending Ambassador cube return found.' };
      }
      const entry = newState.pendingAmbassadorCubeReturns![idx]!;
      if (player.population[action.resource].cubesOnBoard >= 11) {
        return {
          success: false,
          newState: state,
          error: `Your ${action.resource.toUpperCase()} population track is already full.`,
        };
      }
      player.population[action.resource].cubesOnBoard = Math.min(
        11,
        player.population[action.resource].cubesOnBoard + 1
      );
      const remaining = (newState.pendingAmbassadorCubeReturns || []).filter((_, i) => i !== idx);
      newState.pendingAmbassadorCubeReturns = remaining.length > 0 ? remaining : null;
      addLog(
        `📦 ${player.name} returned an Ambassador cube (from former alliance with ${entry.formerAllyName}) to their ${action.resource.toUpperCase()} track.`,
        'economy'
      );

      if (!newState.pendingAmbassadorCubeReturns || newState.pendingAmbassadorCubeReturns.length === 0) {
        if (
          newState.phase === 'COMBAT_PHASE' &&
          !newState.activeCombat &&
          !newState.pendingCombatConquest &&
          !newState.pendingDiscovery &&
          !newState.pendingReputationDraw &&
          (!newState.pendingPopulationReturnChoices || newState.pendingPopulationReturnChoices.length === 0)
        ) {
          checkAndTriggerCombat(newState);
        } else if (
          newState.phase === 'UPKEEP_PHASE' &&
          !newState.pendingBankruptcy &&
          !newState.upkeepReadyPlayers
        ) {
          checkNextBankruptcyOrCleanup(newState);
        }
      }
      return { success: true, newState };
    }

    case 'REVERT_TURN_ACTION': {
      const conf = state.pendingActionConfirmation!;
      const restoredState: GameState = JSON.parse(conf.snapshot!);
      restoredState.pendingActionConfirmation = null;
      // Preserve any chat messages sent or received while the action preview was open
      restoredState.chatMessages = mergeChatMessages(restoredState.chatMessages, state.chatMessages);
      const actingPlayer = restoredState.players.find((p) => p.id === conf.playerId);
      if (actingPlayer) {
        restoredState.log.unshift({
          id: `log_${Date.now()}_revert`,
          timestamp: Date.now(),
          round: restoredState.round,
          phase: restoredState.phase,
          playerId: actingPlayer.id,
          message: `${actingPlayer.name} reverted their action (${conf.description}).`,
          type: 'action',
        });
      }
      return { success: true, newState: restoredState };
    }

    case 'CONVERT_COLONY_SHIP': {
      const count = action.count ?? 1;
      player.colonyShips.ready = Math.max(0, player.colonyShips.ready - count);
      player.resources[action.resource] += count;
      addLog(`${player.name} converted ${count} Colony Ship(s) to ${count} ${action.resource.toUpperCase()}!`, 'economy');
      return { success: true, newState };
    }

    case 'PLACE_SHRINE': {
      applyShrinePlacement(newState, player, action);
      return { success: true, newState };
    }

    case 'REROLL_COMBAT_DIE': {
      applyCombatDieReroll(newState, player, action.rollIndex);
      return { success: true, newState };
    }

    case 'REROLL_BOMBARDMENT_DIE': {
      const summary = newState.pendingCombatConquest!.bombardmentSummary!;
      const roll = { ...summary.rolls[action.rollIndex]! };
      player.colonyShips.ready = Math.max(0, player.colonyShips.ready - 1);

      let newRollVal = 0;
      let resultDesc = 'MISS';
      if (roll.diceColor === 'purple') {
        const pRes = rollPurpleDie();
        newRollVal = pRes.rawRoll;
        roll.roll = pRes.rawRoll;
        roll.symbol = pRes.symbol;
        roll.selfDamage = pRes.selfDamage;
        roll.isHit = pRes.isHit;
        roll.damage = pRes.targetDamage;
        if (pRes.isHit && pRes.selfDamage > 0) {
          resultDesc = `HIT! [${pRes.targetDamage} dmg + ${pRes.selfDamage} self]`;
        } else if (pRes.isHit) {
          resultDesc = `HIT! [${pRes.targetDamage} dmg]`;
        } else if (pRes.selfDamage > 0) {
          resultDesc = `BACKFIRE [${pRes.selfDamage} self]`;
        }
      } else {
        const baseDmg =
          roll.damage > 0
            ? roll.damage
            : roll.diceColor === 'red'
            ? 4
            : roll.diceColor === 'blue'
            ? 3
            : roll.diceColor === 'orange'
            ? 2
            : 1;
        const raw = rollD6();
        newRollVal = raw;
        const compBonus = roll.computerBonus ?? 0;
        const modified = raw + compBonus;
        const isHit = raw === 6 || (raw > 1 && modified >= 6);
        roll.roll = raw;
        roll.isHit = isHit;
        roll.damage = isHit ? baseDmg : 0;
        if (isHit) {
          resultDesc = `HIT! [${roll.damage} dmg]`;
        }
      }

      summary.rolls[action.rollIndex] = roll;
      summary.totalDamage = summary.rolls.reduce((sum, r) => sum + (r.isHit ? r.damage : 0), 0);
      addLog(
        `🎲 ${player.name} flipped 1 Colony Ship to reroll bombardment die #${action.rollIndex + 1}: rolled ${newRollVal} (${resultDesc})!`,
        'combat'
      );
      return { success: true, newState };
    }

    case 'CONFIRM_BOMBARDMENT': {
      const sector = newState.sectors.find((s) => s.id === action.sectorId);
      if (!sector) {
        return { success: false, newState: state, error: 'Sector not found.' };
      }
      finalizePendingBombardmentConquest(newState, sector, player);
      return { success: true, newState };
    }

    case 'SELECT_BOMBARDMENT_TARGETS': {
      const sector = newState.sectors.find((s) => s.id === action.sectorId);
      if (!sector) {
        return { success: false, newState: state, error: 'Sector not found.' };
      }
      const summary = newState.pendingCombatConquest!.bombardmentSummary!;
      applySelectedBombardmentDestruction(
        newState,
        sector,
        player,
        summary.rolls,
        Boolean(summary.neutronAbsorberActive),
        action.targetPlanetIndices,
        Boolean(summary.attackerFleetWipedOut)
      );
      return { success: true, newState };
    }

    case 'CHOOSE_POPULATION_RETURN_TRACK': {
      const list = newState.pendingPopulationReturnChoices || [];
      const idx = list.findIndex(
        (c) =>
          c.playerId === action.playerId &&
          c.sectorId === action.sectorId &&
          c.planetIndex === action.planetIndex
      );
      if (idx === -1) {
        return { success: false, newState: state, error: 'Pending population return choice not found.' };
      }
      const entry = list[idx]!;
      if (!player.graveyardCubes) {
        player.graveyardCubes = { money: 0, science: 0, material: 0 };
      }
      player.graveyardCubes[action.resource] = (player.graveyardCubes[action.resource] || 0) + 1;
      const remaining = list.filter((_, i) => i !== idx);
      newState.pendingPopulationReturnChoices = remaining.length > 0 ? remaining : null;
      addLog(
        `📦 ${player.name} placed destroyed ${entry.isOrbital ? 'Orbital' : 'Wild'} population cube from Sector ${entry.sectorNumber} in the ${action.resource.toUpperCase()} Casualty Slot (returns during Cleanup).`,
        'economy'
      );
      if (
        newState.phase === 'COMBAT_PHASE' &&
        !newState.activeCombat &&
        !newState.pendingCombatConquest &&
        !newState.pendingDiscovery &&
        !newState.pendingReputationDraw &&
        (!newState.pendingPopulationReturnChoices || newState.pendingPopulationReturnChoices.length === 0)
      ) {
        checkAndTriggerCombat(newState);
      } else {
        checkAndApplyPlayerEliminations(newState);
        checkLastSurvivorGameOver(newState);
      }
      return { success: true, newState };
    }

    case 'CHOOSE_EXILES_ORBITAL_CUBE': {
      if (!newState.pendingExilesOrbitalSetup) {
        return { success: false, newState: state, error: 'No pending Exiles orbital setup.' };
      }
      const sector = newState.sectors.find((s) => s.id === newState.pendingExilesOrbitalSetup!.sectorId);
      const planet = sector?.planets.find((p) => p.id === newState.pendingExilesOrbitalSetup!.planetId);
      if (planet) {
        const oldRes = planet.colonizedResource;
        planet.colonizedResource = action.resource;
        if (oldRes !== action.resource) {
          if (action.resource === 'money') {
            player.population.science.cubesOnBoard = Math.min(11, player.population.science.cubesOnBoard + 1);
            player.population.money.cubesOnBoard = Math.max(0, player.population.money.cubesOnBoard - 1);
          } else {
            player.population.money.cubesOnBoard = Math.min(11, player.population.money.cubesOnBoard + 1);
            player.population.science.cubesOnBoard = Math.max(0, player.population.science.cubesOnBoard - 1);
          }
        }
      }
      newState.pendingExilesOrbitalSetup = null;
      addLog(`🛰️ ${player.name} placed a ${action.resource.toUpperCase()} population cube on starting Orbital in Sector ${sector?.sectorNumber || 234}.`, 'action');
      triggerPendingAtlantiansStartingLabsDiscovery(newState);
      return { success: true, newState };
    }

    case 'CHOOSE_RA_ARTIFACT_CUBE': {
      if (!newState.pendingRaArtifactSetup) {
        return { success: false, newState: state, error: 'No pending Remnants of Ra Artifact setup.' };
      }
      const sector = newState.sectors.find((s) => s.id === newState.pendingRaArtifactSetup!.sectorId);
      const planet = sector?.planets.find((p) => p.id === newState.pendingRaArtifactSetup!.planetId);
      if (planet) {
        const oldRes = planet.colonizedBy === player.id ? planet.colonizedResource : undefined;
        if (oldRes && oldRes !== action.resource && (oldRes === 'money' || oldRes === 'science' || oldRes === 'material')) {
          player.population[oldRes].cubesOnBoard = Math.min(11, player.population[oldRes].cubesOnBoard + 1);
        }
        if (oldRes !== action.resource) {
          player.population[action.resource].cubesOnBoard = Math.max(
            0,
            player.population[action.resource].cubesOnBoard - 1
          );
        }
        planet.colonizedBy = player.id;
        planet.colonizedResource = action.resource;
      }
      newState.pendingRaArtifactSetup = null;
      addLog(
        `☀️ ${player.name} placed a ${action.resource.toUpperCase()} population cube on Osiris Seth’s [A] Artifact slot in Sector ${sector?.sectorNumber || 255} (Power of the Ancients).`,
        'action'
      );
      triggerPendingAtlantiansStartingLabsDiscovery(newState);
      return { success: true, newState };
    }

    case 'CHOOSE_SPIRAL_STARTING_TECH': {
      const idx = newState.techSupply.findIndex((t) => t.id === action.techId);
      if (idx >= 0) {
        const [tech] = newState.techSupply.splice(idx, 1);
        const placedTrack: 'military' | 'grid' | 'nano' =
          tech!.category === 'military' || tech!.category === 'grid' || tech!.category === 'nano'
            ? tech!.category
            : 'military';
        player.techTrack.researched.push({ ...tech!, placedTrack });
        if (placedTrack === 'military') player.techTrack.militaryCount += 1;
        else if (placedTrack === 'grid') player.techTrack.gridCount += 1;
        else player.techTrack.nanoCount += 1;
        addLog(
          `🌀 ${player.name} began with cheapest Tech Tile "${tech!.name}" (printed cost ${tech!.baseCost}) on Slot 1 of their single tech line (Mind).`,
          'action'
        );
      }
      newState.pendingSpiralTechSetup = null;
      triggerPendingAtlantiansStartingLabsDiscovery(newState);
      return { success: true, newState };
    }

    case 'CHOOSE_MIDAS_STARTING_CUBE': {
      if (!newState.pendingMidasStartingCubeSetup) {
        return { success: false, newState: state, error: 'No pending Legion of Midas starting cube setup.' };
      }
      const sector = newState.sectors.find((s) => s.id === newState.pendingMidasStartingCubeSetup!.sectorId);
      const planet = sector?.planets.find((p) => p.id === newState.pendingMidasStartingCubeSetup!.planetId);
      if (planet) {
        const oldRes = planet.colonizedBy === player.id ? planet.colonizedResource : undefined;
        if (oldRes && oldRes !== action.resource && (oldRes === 'money' || oldRes === 'science' || oldRes === 'material')) {
          player.population[oldRes].cubesOnBoard = Math.min(11, player.population[oldRes].cubesOnBoard + 1);
        }
        if (oldRes !== action.resource) {
          player.population[action.resource].cubesOnBoard = Math.max(
            0,
            player.population[action.resource].cubesOnBoard - 1
          );
        }
        planet.colonizedBy = player.id;
        planet.colonizedResource = action.resource;
      }
      newState.pendingMidasStartingCubeSetup = null;
      addLog(
        `🪙 ${player.name} placed a ${action.resource.toUpperCase()} population cube on the Gray planet in Sector ${sector?.sectorNumber || 277} (Phrygia-Giants).`,
        'action'
      );
      triggerPendingAtlantiansStartingLabsDiscovery(newState);
      return { success: true, newState };
    }

    case 'CONFIGURE_SPIRAL_SHIFT_PORT': {
      if (newState.activeCombat && newState.activeCombat.sectorId === action.sectorId) {
        newState.activeCombat.spiralShiftModes = newState.activeCombat.spiralShiftModes || {};
        newState.activeCombat.spiralShiftModes[player.id] = { ...action.choices };
        newState.activeCombat.spiralShiftConfiguredPlayerIds =
          newState.activeCombat.spiralShiftConfiguredPlayerIds || [];
        if (!newState.activeCombat.spiralShiftConfiguredPlayerIds.includes(player.id)) {
          newState.activeCombat.spiralShiftConfiguredPlayerIds.push(player.id);
        }
        const sec = newState.sectors.find((s) => s.id === action.sectorId);
        const phase2 = isSpiralPhase2(player.techTrack.researched);
        const summaryParts = Object.entries(action.choices).map(([st, mode]) => {
          const partName = mode ? getShiftPortResolvedPart(mode, phase2).name : 'Default';
          return `${st.toUpperCase()}: ${partName}`;
        });
        const secNum = sec?.sectorNumber || action.sectorId;
        addLog(
          `🌀 ${player.name} configured Shift Ports for combat in Sector ${secNum} (${summaryParts.join(', ') || 'No ships'}).`,
          'combat'
        );
        if ((newState.activeCombat.autoResolvePlayerIds?.length || 0) > 0) {
          return { success: true, newState: advanceAutoResolveCombatSteps(newState) };
        }
      }
      return { success: true, newState };
    }

    case 'CHOOSE_TECHNOMAGES_STARTING_TECH': {
      if (!newState.pendingTechnoMagesTechSetup) {
        return { success: false, newState: state, error: 'No pending Techno-Mages starting tech decision.' };
      }
      if (action.techId) {
        const techIdx = newState.techSupply.findIndex((t) => t.id === action.techId);
        if (techIdx >= 0) {
          const tech = newState.techSupply.splice(techIdx, 1)[0]!;
          const targetTrack: 'military' | 'grid' | 'nano' =
            tech.category === 'military' || tech.category === 'grid' || tech.category === 'nano'
              ? tech.category
              : action.targetTrack || 'nano';
          const cost = Math.max(
            tech.minCost,
            calculateTechCost(tech, 0, targetTrack, player.faction.id) - getMinorSpeciesTechDiscount(player)
          );
          player.resources.science = Math.max(0, player.resources.science - cost);
          player.techTrack.researched.push({ ...tech, placedTrack: targetTrack });
          if (targetTrack === 'military') player.techTrack.militaryCount += 1;
          else if (targetTrack === 'grid') player.techTrack.gridCount += 1;
          else player.techTrack.nanoCount += 1;

          if (tech.id === 'warp_portal') {
            const targetSec = newState.sectors.find((s) => s.discOwner === player.id) || null;
            if (targetSec) {
              targetSec.hasWarpPortal = true;
              targetSec.hasRareWarpPortal = true;
            }
          } else if (tech.id === 'quantum_grid') {
            player.influenceTrack.totalDiscs += 2;
            player.influenceTrack.discsOnTrack += 2;
          } else if (tech.id === 'advanced_robotics') {
            player.influenceTrack.totalDiscs += 1;
            player.influenceTrack.discsOnTrack += 1;
          }

          addLog(
            `🪄 ${player.name} spent ${cost} initial Science before the game began to acquire "${tech.name}".`,
            'action'
          );
        }
      } else {
        addLog(
          `🪄 ${player.name} kept all ${player.resources.science} initial Science instead of purchasing a starting Tech.`,
          'action'
        );
      }
      newState.pendingTechnoMagesTechSetup = null;
      triggerPendingAtlantiansStartingLabsDiscovery(newState);
      return { success: true, newState };
    }

    case 'SET_TECHNO_MAGIC_UPGRADES': {
      if (newState.activeCombat && newState.activeCombat.sectorId === action.sectorId) {
        const applied: { shipType: ShipType; slotIndex: number; partId: string; previousPartId: string | null }[] = [];
        const labels: string[] = [];
        for (const upg of action.upgrades || []) {
          const bp = player.blueprints[upg.shipType];
          const part = SHIP_PARTS[upg.partId];
          if (bp && part && upg.slotIndex >= 0 && upg.slotIndex < bp.slots.length) {
            const previousPartId = bp.slots[upg.slotIndex]?.id || null;
            bp.slots[upg.slotIndex] = part;
            applied.push({ shipType: upg.shipType, slotIndex: upg.slotIndex, partId: upg.partId, previousPartId });
            labels.push(`${upg.shipType.toUpperCase()} Slot #${upg.slotIndex + 1}: +${part.name}`);
          }
        }
        newState.activeCombat.technoMagicConfiguredPlayerIds =
          newState.activeCombat.technoMagicConfiguredPlayerIds || [];
        if (!newState.activeCombat.technoMagicConfiguredPlayerIds.includes(player.id)) {
          newState.activeCombat.technoMagicConfiguredPlayerIds.push(player.id);
        }
        newState.activeCombat.technoMagicAppliedUpgrades =
          newState.activeCombat.technoMagicAppliedUpgrades || {};
        newState.activeCombat.technoMagicAppliedUpgrades[player.id] = applied;
        if (applied.length > 0) {
          newState.activeTechnoMagicCleanups = newState.activeTechnoMagicCleanups || [];
          newState.activeTechnoMagicCleanups.push({
            playerId: player.id,
            sectorId: action.sectorId,
            entries: applied,
          });
        }
        const secNum = newState.sectors.find((s) => s.id === action.sectorId)?.sectorNumber || action.sectorId;
        addLog(
          applied.length > 0
            ? `🪄 Techno-Magic (${player.name}) temporarily upgraded blueprints for Sector ${secNum}: ${labels.join(', ')}.`
            : `🪄 Techno-Magic (${player.name}) entered combat in Sector ${secNum} with no temporary blueprint upgrades.`,
          'combat'
        );
        if ((newState.activeCombat.autoResolvePlayerIds?.length || 0) > 0) {
          return { success: true, newState: advanceAutoResolveCombatSteps(newState) };
        }
      }
      return { success: true, newState };
    }

    case 'SET_DIVINE_INSPIRATION': {
      if (newState.activeCombat && newState.activeCombat.sectorId === action.sectorId) {
        newState.activeCombat.divineInspirationChoice = newState.activeCombat.divineInspirationChoice || {};
        newState.activeCombat.divineInspirationChoice[player.id] = action.choice;
        const secNum = newState.sectors.find((s) => s.id === action.sectorId)?.sectorNumber || action.sectorId;
        const label = action.choice === 'hit' ? '+1 to Hit' : '-1 Shield';
        addLog(
          `🕊️ Divine Inspiration: ${player.name} chose ${label} for their non-Ancient ships in Sector ${secNum}!`,
          'combat'
        );
        if ((newState.activeCombat.autoResolvePlayerIds?.length || 0) > 0) {
          return { success: true, newState: advanceAutoResolveCombatSteps(newState) };
        }
      }
      return { success: true, newState };
    }

    case 'RESOLVE_HOLY_COMMUNION': {
      const sector = newState.sectors.find((s) => s.id === action.sectorId);
      newState.pendingHolyCommunion = null;
      if (action.claim && sector && !sector.discOwner && player.influenceTrack.discsOnTrack > 0) {
        player.influenceTrack.discsOnTrack -= 1;
        sector.discOwner = player.id;
        if (sector.isPulsar) {
          sector.pulsarSlot = 'move';
          if (!newState.galacticEvents) newState.galacticEvents = createGalacticEventsState();
          newState.galacticEvents.pulsars[sector.id] = { currentSlot: 'move', activatedThisRound: false };
        }
        addLog(
          `🙏 ${player.name} settled Sector ${sector.sectorNumber} through Holy Communion with an Influence Disc!`
        );
        convertSectorAncientsOnInfluence(newState, player, sector, addLog);
      } else if (sector) {
        addLog(
          `${player.name} chose not to settle Ancient Sector ${sector.sectorNumber} immediately.`,
          'action'
        );
      }
      if (newState.pendingDiscovery) {
        return { success: true, newState };
      }
      if (newState.pendingHolyCommunionQueue && newState.pendingHolyCommunionQueue.length > 0) {
        newState.pendingHolyCommunion = newState.pendingHolyCommunionQueue.shift() || null;
        if (newState.pendingHolyCommunionQueue.length === 0) {
          newState.pendingHolyCommunionQueue = undefined;
        }
        return { success: true, newState };
      }
      advanceTurnOrAutoPass(newState);
      return { success: true, newState };
    }

    case 'CLAIM_MINOR_SPECIES': {
      const tileIndex = (newState.minorSpeciesSupply || []).findIndex((t) => t.id === action.speciesId);
      if (tileIndex === -1) {
        return { success: false, newState: state, error: 'Minor Species tile not found in supply.' };
      }
      const [tile] = newState.minorSpeciesSupply!.splice(tileIndex, 1);
      player.resources.money -= tile.cost;
      player.ambassadorTiles = [...(player.ambassadorTiles || []), tile.id];

      if (tile.id === 'minor_species_population_cube' && action.populationTrack) {
        player.population[action.populationTrack].cubesOnBoard = Math.max(
          0,
          player.population[action.populationTrack].cubesOnBoard - 1
        );
        player.ambassadorCubes = player.ambassadorCubes || {};
        player.ambassadorCubes[tile.id] = action.populationTrack;
      }

      addLog(`🤝 ${player.name} formed Diplomatic Relations with Minor Species: ${tile.name} for ${tile.cost} Money!`, 'action');
      return { success: true, newState };
    }

    case 'ACTIVATE_PULSAR': {
      const pulsarSec = newState.sectors.find((s) => s.id === action.sectorId)!;
      pulsarSec.pulsarSlot = action.targetSlot;
      if (!newState.galacticEvents) {
        newState.galacticEvents = createGalacticEventsState();
      }
      newState.galacticEvents.pulsars[pulsarSec.id] = {
        currentSlot: action.targetSlot,
        activatedThisRound: true,
      };

      player.actionsTakenThisRound += 1;

      if (action.targetSlot === 'move' && action.move) {
        const fromSec = newState.sectors.find((s) => s.id === action.move!.fromSectorId)!;
        const toSec = newState.sectors.find((s) => s.id === action.move!.toSectorId)!;
        const sIdx = fromSec.ships.findIndex((s) => s.id === action.move!.shipId);
        if (sIdx >= 0) {
          const [moved] = fromSec.ships.splice(sIdx, 1);
          if (moved) {
            toSec.ships.push(moved);
            addLog(`🌟 ${player.name} activated Pulsar in Sector ${pulsarSec.sectorNumber} to Move a ${moved.type.toUpperCase()} from Sector ${fromSec.sectorNumber} to Sector ${toSec.sectorNumber}!`, 'action');
          }
        }
      } else if (action.targetSlot === 'build' && action.build) {
        const bSec = newState.sectors.find((s) => s.id === action.build!.sectorId)!;
        const isExiles = player.faction.id === 'the_exiles';
        const basePulsarCost = getBaseBuildItemCost(player, action.build.itemType);
        const discount = getMinorSpeciesBuildDiscount(player, action.build.itemType);
        const cost = Math.max(0, basePulsarCost - discount);
        player.resources.materials -= cost;

        if (action.build.itemType === 'monolith') {
          bSec.structures = bSec.structures || {};
          bSec.structures.monolith = true;
          addLog(`🏗️ ${player.name} activated Pulsar to build a Monolith in Sector ${bSec.sectorNumber} for ${cost} Materials.`, 'action');
        } else if (action.build.itemType === 'orbital') {
          bSec.structures = bSec.structures || {};
          bSec.structures.orbital = true;
          bSec.planets.push({
            id: `orbital_${bSec.id}_${Date.now()}`,
            resource: 'science',
            isAdvanced: false,
            isOrbital: true,
          });
          if (isExiles) {
            bSec.ships.push({
              id: `ship_${player.id}_orbital_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
              ownerId: player.id,
              type: 'orbital',
              damage: 0,
            });
          }
          addLog(`🛰️ ${player.name} activated Pulsar to build an Orbital in Sector ${bSec.sectorNumber} for ${cost} Materials.`, 'action');
        } else {
          bSec.ships.push({
            id: `ship_${player.id}_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
            ownerId: player.id,
            type: action.build.itemType as ShipType,
            damage: 0,
          });
          addLog(`🚀 ${player.name} activated Pulsar to construct a ${action.build.itemType.toUpperCase()} in Sector ${bSec.sectorNumber} for ${cost} Materials.`, 'action');
        }
      } else if (action.targetSlot === 'upgrade' && action.upgrade) {
        const bp = player.blueprints[action.upgrade.shipType]!;
        const part = action.upgrade.partId ? SHIP_PARTS[action.upgrade.partId] || null : null;
        if (player.faction.id === 'mega_war_inc') {
          applyModularSlotChange(player.blueprints, action.upgrade.shipType, action.upgrade.slotIndex, part);
        } else {
          bp.slots[action.upgrade.slotIndex] = part;
        }
        if (action.upgrade.partId && player.unlockedAncientParts && player.unlockedAncientParts.includes(action.upgrade.partId)) {
          player.unlockedAncientParts = player.unlockedAncientParts.filter((pid) => pid !== action.upgrade!.partId);
        }
        addLog(`🛠️ ${player.name} activated Pulsar to upgrade ${action.upgrade.shipType.toUpperCase()} blueprint.`, 'action');
      }

      break;
    }

    case 'RETURN_BLACK_HOLE_SHIP': {
      if (newState.galacticEvents?.blackHoleDelayedShips) {
        const shipIdx = newState.galacticEvents.blackHoleDelayedShips.findIndex(
          (s) => s.shipId === action.shipId && s.ownerId === action.playerId
        );
        if (shipIdx >= 0) {
          const [delayed] = newState.galacticEvents.blackHoleDelayedShips.splice(shipIdx, 1);
          const tSec = newState.sectors.find((s) => s.id === action.targetSectorId);
          if (delayed && tSec) {
            tSec.ships.push({
              id: delayed.shipId,
              ownerId: delayed.ownerId,
              type: delayed.shipType,
              damage: 0,
            });
            addLog(`🌀 ${player.name} returned a ${delayed.shipType.toUpperCase()} from Black Hole spacetime anomaly into Sector ${tSec.sectorNumber}!`, 'action');
          }
        }
      }
      return { success: true, newState };
    }

    case 'DRAFT_FACTION': {
      if (newState.phase !== 'DRAFT_PHASE' || !newState.factionDraft) {
        return { newState, error: 'Not currently in Faction Draft phase.' };
      }
      const draft = newState.factionDraft;
      const currentDrafterId = draft.draftOrder[draft.currentDraftIndex];
      if (action.playerId !== currentDrafterId) {
        return { newState, error: 'Not your turn to draft.' };
      }
      if (!draft.availableFactionIds.includes(action.factionId)) {
        return { newState, error: 'Faction is not available to draft.' };
      }

      const faction = ALL_FACTIONS.find((f) => f.id === action.factionId);
      if (!faction) {
        return { newState, error: 'Unknown faction.' };
      }

      if (action.factionId === 'atlantians') {
        newState.techSupply = newState.techSupply.filter((t) => t.id !== 'ancient_labs');
        newState.techBag = newState.techBag.filter((t) => t.id !== 'ancient_labs');
      }

      const pos = draft.assignedPositions[action.playerId]!;
      const startingCoords = newState.expansions?.includes('warped_universe')
        ? getWarpedUniverseStartingCoords(newState.players.length)
        : (STARTING_COORDS_BY_COUNT[newState.players.length] ?? STARTING_COORDS_BY_COUNT[2]!);
      const startCoord = startingCoords[pos]!;

      const { player: builtPlayer, homeSector: builtHomeSector } = buildPlayerAndHomeSector(
        action.playerId,
        faction.name,
        faction.defaultColor,
        faction,
        startCoord,
        newState.reputationBag,
        newState.discoveryBag,
        newState.expansions,
        newState.neutralShipBlueprints
      );

      const pIdx = newState.players.findIndex((p) => p.id === action.playerId);
      const prevPlayer = newState.players[pIdx];
      const wasBot = prevPlayer?.isBot;
      newState.players[pIdx] = wasBot
        ? {
            ...builtPlayer,
            isBot: true,
            botDifficulty: prevPlayer?.botDifficulty ?? 'normal',
          }
        : builtPlayer;

      if (builtPlayer.faction.id === 'mega_war_inc') {
        assignUnusedTerranHomeworldForMegaWar(
          newState.players,
          newState.sectors,
          newState.players[pIdx]!,
          builtHomeSector
        );
      }

      const secIdx = newState.sectors.findIndex((s) => s.id === `draft_slot_${action.playerId}`);
      if (secIdx >= 0) {
        newState.sectors[secIdx] = builtHomeSector;
      } else {
        newState.sectors.push(builtHomeSector);
      }

      draft.availableFactionIds = draft.availableFactionIds.filter(
        (id) => !areFactionsConflictingColor(id, action.factionId)
      );
      draft.currentDraftIndex += 1;

      const drafterHumanName = getSeatedPlayerName(prevPlayer, pIdx >= 0 ? pIdx : undefined, newState.members);
      addLog(
        `🏛️ ${drafterHumanName} drafted ${faction.name}! (Seated at Ring 2 Position ${pos + 1})`,
        'action'
      );
      if (builtPlayer.reputationTiles.length > 0) {
        addLog(formatReputationDrawLog(builtPlayer.name, builtPlayer.reputationTiles), 'system', action.playerId);
      }

      if (draft.currentDraftIndex >= draft.draftOrder.length) {
        newState.phase = 'ACTION_PHASE';
        const warpedRing = getClockwiseWarpedPlayerRing(newState);
        if (warpedRing) {
          const syncedOrder = buildRingTurnOrder(newState, warpedRing, newState.turnOrder[0] ?? warpedRing[0]);
          if (syncedOrder.length > 0) {
            newState.turnOrder = syncedOrder;
          }
        }
        newState.activePlayerIndex = newState.players.findIndex((p) => p.id === newState.turnOrder[0]);
        newState.firstPlayerIndex = newState.activePlayerIndex;

        const exilePlayer = newState.players.find((p) => p.faction.id === 'the_exiles');
        if (exilePlayer) {
          const homeSector = newState.sectors.find(
            (s) => s.id === `home_sector_${exilePlayer.id}` || s.sectorNumber === 234
          );
          const orbitalPlanet = homeSector?.planets.find((p) => p.isOrbital);
          if (orbitalPlanet && homeSector) {
            newState.pendingExilesOrbitalSetup = {
              playerId: exilePlayer.id,
              sectorId: homeSector.id,
              planetId: orbitalPlanet.id,
            };
          }
        }

        const raPlayer = newState.players.find((p) => p.faction.id === 'remnants_of_ra');
        if (raPlayer) {
          const homeSector = newState.sectors.find(
            (s) => s.id === `home_sector_${raPlayer.id}` || s.sectorNumber === 255
          );
          const raPlanet = homeSector?.planets.find((p) => p.isRaArtifactSlot && !p.colonizedBy);
          if (raPlanet && homeSector) {
            newState.pendingRaArtifactSetup = {
              playerId: raPlayer.id,
              sectorId: homeSector.id,
              planetId: raPlanet.id,
            };
          }
        }

        const spiralPlayer = newState.players.find((p) => p.faction.id === 'the_spiral');
        if (spiralPlayer) {
          newState.pendingSpiralTechSetup = { playerId: spiralPlayer.id };
        }

        const midasPlayer = newState.players.find((p) => p.faction.id === 'legion_of_midas');
        if (midasPlayer) {
          const homeSector = newState.sectors.find(
            (s) => s.id === `home_sector_${midasPlayer.id}` || s.sectorNumber === 277
          );
          const wildPlanet = homeSector?.planets.find((p) => p.resource === 'any' && !p.isAdvanced && !p.colonizedBy);
          if (wildPlanet && homeSector) {
            newState.pendingMidasStartingCubeSetup = {
              playerId: midasPlayer.id,
              sectorId: homeSector.id,
              planetId: wildPlanet.id,
            };
          }
        }

        const tmPlayer = newState.players.find((p) => p.faction.id === 'techno_mages');
        if (tmPlayer) {
          newState.pendingTechnoMagesTechSetup = { playerId: tmPlayer.id };
        }

        triggerPendingAtlantiansStartingLabsDiscovery(newState);

        addLog(
          `⚔️ Faction Draft complete! Round 1 begins with ${newState.players[newState.activePlayerIndex]?.name}.`,
          'action'
        );
      } else {
        const nextDrafterId = draft.draftOrder[draft.currentDraftIndex];
        newState.activePlayerIndex = newState.players.findIndex((p) => p.id === nextDrafterId);
      }

      return { success: true, newState };
    }

    case 'SET_AUTO_PASS': {
      // Private player toggle: intentionally omitted from public Chronicle (state.log) so opponents cannot infer reaction plans.
      const autoPassAct = action as SetAutoPassAction;
      player.autoPassReactions = autoPassAct.enabled;
      player.forceAutoPassReactions = autoPassAct.enabled ? Boolean(autoPassAct.force) : false;
      // If enabled, and it is currently this player's reaction turn:
      const isPlayerTurn =
        newState.phase === 'ACTION_PHASE' &&
        newState.activePlayerIndex === newState.players.findIndex((p) => p.id === player.id);
      const hasPassed = player.hasPassed || newState.passedPlayerIds.includes(player.id);
      if (
        autoPassAct.enabled &&
        isPlayerTurn &&
        hasPassed &&
        !newState.pendingActionConfirmation &&
        !newState.pendingExplore
      ) {
        if (!player.forceAutoPassReactions && isPlayerInvaded(newState, player.id)) {
          player.autoPassReactions = false;
        } else {
          advanceTurnOrAutoPass(newState, true);
        }
      }
      return { success: true, newState };
    }

    case 'SET_PASS_IN_ADVANCE': {
      // Private player toggle: intentionally omitted from public Chronicle (state.log) so opponents cannot infer passing plans.
      const passInAdvAct = action as SetPassInAdvanceAction;
      player.passInAdvance = passInAdvAct.enabled;
      const isPlayerTurn =
        newState.phase === 'ACTION_PHASE' &&
        newState.activePlayerIndex === newState.players.findIndex((p) => p.id === player.id);
      if (
        passInAdvAct.enabled &&
        isPlayerTurn &&
        !newState.pendingActionConfirmation &&
        !newState.pendingExplore
      ) {
        advanceTurnOrAutoPass(newState, true);
      }
      return { success: true, newState };
    }

    case 'SET_COMBAT_AUTO_RESOLVE': {
      const autoAct = action as SetCombatAutoResolveAction;
      if (newState.activeCombat) {
        const currentIds = newState.activeCombat.autoResolvePlayerIds || [];
        if (autoAct.enabled) {
          if (!currentIds.includes(player.id)) {
            newState.activeCombat.autoResolvePlayerIds = [...currentIds, player.id];
          }
          addLog(`${player.name} enabled Combat Auto-Resolve.`, 'combat');
        } else {
          newState.activeCombat.autoResolvePlayerIds = currentIds.filter((id) => id !== player.id);
          addLog(`${player.name} disabled Combat Auto-Resolve.`, 'combat');
        }
      }
      return { success: true, newState };
    }

    case 'SET_COMBAT_AUTO_ASSIGN': {
      const assignAct = action as SetCombatAutoAssignAction;
      player.autoAssignDamage = Boolean(assignAct.autoAssign);
      return { success: true, newState };
    }

    case 'SET_COMBAT_PLAN': {
      const planAct = action as SetCombatPlanAction;
      if (planAct.isDefault) {
        // Snapshot any already-existing combats BEFORE mutating default preferences so existing combats stay independent
        syncNewCombatPlansFromDefaults(newState);
        const existingDefaults = newState.combatPlanDefaults || {};
        const prevDefault = existingDefaults[player.id] || {};
        const nextDefault = {
          autoResolve:
            planAct.autoResolve !== undefined ? Boolean(planAct.autoResolve) : Boolean(prevDefault.autoResolve),
          autoReputation:
            planAct.autoReputation !== undefined
              ? Boolean(planAct.autoReputation)
              : Boolean(prevDefault.autoReputation),
          updatedAt: Date.now(),
        };
        newState.combatPlanDefaults = {
          ...existingDefaults,
          [player.id]: nextDefault,
        };
        return { success: true, newState };
      }

      const targetSectorId = planAct.sectorId!;
      const existingPlans = newState.combatPlans || {};
      const playerPlans = existingPlans[player.id] || {};
      const prevEntry = playerPlans[targetSectorId] || {};
      const nextEntry = {
        autoResolve:
          planAct.autoResolve !== undefined ? Boolean(planAct.autoResolve) : Boolean(prevEntry.autoResolve),
        autoReputation:
          planAct.autoReputation !== undefined
            ? Boolean(planAct.autoReputation)
            : Boolean(prevEntry.autoReputation),
        updatedAt: Date.now(),
      };
      newState.combatPlans = {
        ...existingPlans,
        [player.id]: {
          ...playerPlans,
          [targetSectorId]: nextEntry,
        },
      };
      if (newState.activeCombat && newState.activeCombat.sectorId === targetSectorId && planAct.autoResolve !== undefined) {
        const currentIds = newState.activeCombat.autoResolvePlayerIds || [];
        if (nextEntry.autoResolve) {
          if (!currentIds.includes(player.id)) {
            newState.activeCombat.autoResolvePlayerIds = [...currentIds, player.id];
          }
        } else {
          newState.activeCombat.autoResolvePlayerIds = currentIds.filter((id) => id !== player.id);
        }
      }
      return { success: true, newState };
    }

    case 'SEND_CHAT': {
      const chatAct = action as SendChatAction;
      const text = chatAct.message.trim();
      const pIdx = newState.players.findIndex((p) => p.id === (player?.id || action.playerId));
      const senderPlayer = pIdx >= 0 ? newState.players[pIdx] : player;
      const factionName = chatAct.senderFactionName || senderPlayer?.faction?.name;
      const resolvedHumanName =
        chatAct.senderName &&
        chatAct.senderName.toLowerCase() !== (factionName || '').toLowerCase() &&
        chatAct.senderName.toLowerCase() !== getFactionShortName(factionName || '').toLowerCase()
          ? chatAct.senderName
          : getPlayerHumanName(senderPlayer, pIdx >= 0 ? pIdx : undefined, newState.members, null);

      const resolvedFactionColor = getFactionDisplayColor(
        chatAct.senderFactionColor || senderPlayer?.color,
        factionName
      );

      const chatMsg: ChatMessage = {
        id: `chat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        senderPlayerId: senderPlayer?.id,
        senderName: resolvedHumanName,
        senderFactionName: factionName,
        senderFactionColor: resolvedFactionColor,
        text,
        timestamp: Date.now(),
      };
      if (!Array.isArray(newState.chatMessages)) {
        newState.chatMessages = [];
      }
      newState.chatMessages.push(chatMsg);
      return { success: true, newState };
    }
  }

  // Turn management during ACTION_PHASE
  if (newState.phase === 'ACTION_PHASE') {
    // If the active player has passed, pending explore activations must be 0 (Bug 114)
    if (player.hasPassed || newState.passedPlayerIds.includes(player.id)) {
      newState.pendingExploreActivations = 0;
    }
    autoFinishExploreActivationsIfExhausted();
    if (newState.pendingExploreActivations && newState.pendingExploreActivations > 0) {
      // Multiple explore activations (e.g. Planta): do not advance turn yet!
      return { success: true, newState };
    }
    if (newState.pendingArtifactReward) {
      // Multiple resources choice pending for Artifact Key: do not advance turn yet!
      return { success: true, newState };
    }
    if (newState.pendingDiscovery) {
      // Discovery tile choice pending: do not advance turn or prompt confirmation yet!
      return { success: true, newState };
    }
    if (newState.pendingExploreControl) {
      // Explore sector control decision pending: do not advance turn or prompt confirmation yet!
      return { success: true, newState };
    }

    if (action.requireConfirmation) {
      const canRevert = action.type !== 'FINISH_EXPLORE';
      let description = `${action.type} Action`;
      if (action.type === 'BUILD') {
        const buildAct = action as BuildAction;
        const count = buildAct.items?.length || 0;
        description = `Built ${count} unit(s) / structure(s)`;
        if (buildAct.regroupMoves && buildAct.regroupMoves.length > 0) {
          description = `${description} + Regroup Move (${buildAct.regroupMoves.length} step${buildAct.regroupMoves.length > 1 ? 's' : ''})`;
        }
        if (buildAct.dreadnoughtBonus?.upgrade) {
          description = `${description} + Dread Nought Upgrade`;
        } else if (buildAct.dreadnoughtBonus?.move?.length) {
          description = `${description} + Dread Nought Move (${buildAct.dreadnoughtBonus.move.length} step${buildAct.dreadnoughtBonus.move.length > 1 ? 's' : ''})`;
        }
      } else if (action.type === 'UPGRADE') {
        const upAct = action as UpgradeAction;
        description = `Upgraded ${upAct.upgrades?.length || 0} blueprint part(s)`;
        if (upAct.dreadnoughtBonus?.build) {
          description = `${description} + Dread Nought Build (DREADNOUGHT)`;
        } else if (upAct.dreadnoughtBonus?.move?.length) {
          description = `${description} + Dread Nought Move (${upAct.dreadnoughtBonus.move.length} step${upAct.dreadnoughtBonus.move.length > 1 ? 's' : ''})`;
        }
      } else if (action.type === 'MOVE') {
        const mvAct = action as MoveAction;
        const count = mvAct.moves?.length || 0;
        if (count === 1 && mvAct.moves && mvAct.moves.length > 0) {
          const m = mvAct.moves[0];
          const toSec = newState.sectors.find((s) => s.id === m.toSectorId);
          if (toSec?.isNebula) {
            const targetSub = m.targetSubsector || (toSec.ships.find((s) => s.id === m.shipId)?.subsector ?? 1);
            description = `Moved fleet to Sector ${toSec.sectorNumber} Sub ${targetSub}`;
          } else if (toSec) {
            description = `Moved fleet to Sector ${toSec.sectorNumber}`;
          } else {
            description = `Executed 1 fleet move`;
          }
        } else {
          description = `Executed ${count} fleet move(s)`;
        }
        if (mvAct.raidBuild) {
          description = `${description} + Raid Build (${mvAct.raidBuild.itemType.toUpperCase()})`;
        }
        if (mvAct.dreadnoughtBonus?.build) {
          description = `${description} + Dread Nought Build (DREADNOUGHT)`;
        } else if (mvAct.dreadnoughtBonus?.upgrade) {
          description = `${description} + Dread Nought Upgrade`;
        }
      } else if (action.type === 'RESEARCH') {
        const resAct = action as ResearchAction;
        const count = resAct.researches?.length || 1;
        description = `Researched ${count} technology(ies)`;
      } else if (action.type === 'INFLUENCE') {
        description = `Updated influence discs & colony ships`;
      } else if (action.type === 'TRADE') {
        description = `Traded resources at treasury`;
      } else if (action.type === 'EXPLORE' || action.type === 'FINISH_EXPLORE') {
        description = `Explored sector hexes`;
      } else if (action.type === 'DISCOVERY_CHOICE' || action.type === 'EXPLORE_CONTROL') {
        description = `Explored sector & resolved discovery`;
      } else if (action.type === 'PASS') {
        description = `Passed turn for this round`;
      }

      const exploreAct = action.type === 'EXPLORE' ? (action as ExploreAction) : undefined;

      const moveBetrayalAllyIds =
        action.type === 'MOVE' ||
        (action.type === 'BUILD' && Boolean((action as BuildAction).regroupMoves?.length || (action as BuildAction).dreadnoughtBonus?.move?.length)) ||
        (action.type === 'UPGRADE' && Boolean((action as UpgradeAction).dreadnoughtBonus?.move?.length))
          ? getMoveAggressionAllyIds(newState.sectors, player)
          : undefined;

      newState.pendingActionConfirmation = {
        actionType: (action.type === 'DISCOVERY_CHOICE' || action.type === 'EXPLORE_CONTROL') ? 'EXPLORE' : action.type,
        playerId: action.playerId,
        description,
        canRevert,
        snapshot: canRevert ? snapshotJson : undefined,
        exploreTargetCoord: exploreAct?.targetCoord,
        exploreFromCoord: exploreAct?.fromCoord,
        actionPayload: action,
        influenceRefreshesRemaining: action.type === 'INFLUENCE' ? influenceRefreshesRemaining : undefined,
        betrayalAllyIds:
          moveBetrayalAllyIds && moveBetrayalAllyIds.length > 0 ? moveBetrayalAllyIds : undefined,
      };
      return { success: true, newState };
    }

    if (action.type === 'FINISH_EXPLORE') {
      newState.lastConfirmedAction = {
        playerId: player.id,
        playerName: player.name,
        actionType: 'EXPLORE',
        summary: `${player.name} finished exploration`,
        timestamp: Date.now(),
      };
    }

    const isTurnEndingForHolyCommunion =
      action.type === 'MOVE' ||
      action.type === 'EXPLORE' ||
      action.type === 'FINISH_EXPLORE' ||
      action.type === 'BUILD' ||
      action.type === 'UPGRADE' ||
      action.type === 'RESEARCH' ||
      action.type === 'INFLUENCE' ||
      action.type === 'PASS' ||
      action.type === 'ACTIVATE_PULSAR' ||
      action.type === 'EXPLORE_CONTROL' ||
      (action.type === 'DISCOVERY_CHOICE' && Boolean(action.claimInfluence !== undefined || (state.pendingDiscovery?.fromExplore)));
    if (isTurnEndingForHolyCommunion && applyHolyCommunionEndOfTurn(newState, player, addLog)) {
      syncExilesOrbitalShips(newState);
      return { success: true, newState };
    }

    if (action.type === 'INFLUENCE') {
      checkAndApplyPlayerEliminations(newState);
      if (checkLastSurvivorGameOver(newState)) {
        syncExilesOrbitalShips(newState);
        return { success: true, newState };
      }
    }

    advanceTurnOrAutoPass(newState);
  }

  syncExilesOrbitalShips(newState);
  return { success: true, newState };
}

/**
 * Automatically advances combat turns for any NPCs (when all human combatants opted in)
 * and any human players listed in `activeCombat.autoResolvePlayerIds`.
 * Stops immediately if a non-opted-in human player needs to act or manually assign damage.
 */
function advanceAutoResolveCombatSteps(initialState: GameState): GameState {
  let current = initialState;
  let iterations = 0;

  while (current.activeCombat && iterations < 100) {
    iterations++;
    const combat = current.activeCombat;
    const autoIds = combat.autoResolvePlayerIds || [];
    if (autoIds.length === 0) break;

    const sector = current.sectors.find((s) => s.id === combat.sectorId);
    if (!sector) break;

    const pendingSpiralId = getPendingSpiralShiftPlayerId(current.players, sector, combat);
    if (pendingSpiralId) {
      if (!autoIds.includes(pendingSpiralId)) break;
      const spiralPl = current.players.find((p) => p.id === pendingSpiralId);
      if (spiralPl) {
        const phase2 = isSpiralPhase2(spiralPl.techTrack.researched);
        const choices: Partial<Record<ShipType, import('../types/state').ShiftPortMode>> = {};
        for (const st of ['interceptor', 'cruiser', 'dreadnought', 'starbase'] as ShipType[]) {
          const bp = spiralPl.blueprints[st];
          if (bp && getShiftPortSlotIndex(bp) !== -1 && sector.ships.some((sh) => sh.ownerId === spiralPl.id && sh.type === st)) {
            choices[st] = getDefaultShiftPortMode(bp, phase2, current.expansions);
          }
        }
        const cfgRes = executeAction(
          current,
          {
            type: 'CONFIGURE_SPIRAL_SHIFT_PORT',
            playerId: pendingSpiralId,
            sectorId: combat.sectorId,
            choices,
          },
          true
        );
        if (!cfgRes.success) break;
        current = cfgRes.newState;
        continue;
      }
    }

    const pendingTechnoMagicId = getPendingTechnoMagicPlayerId(current.players, sector, combat);
    if (pendingTechnoMagicId) {
      if (!autoIds.includes(pendingTechnoMagicId)) break;
      const tmPl = current.players.find((p) => p.id === pendingTechnoMagicId);
      if (tmPl) {
        const activeSub = sector.isNebula ? combat.subsector : undefined;
        const scopedShips = activeSub
          ? sector.ships.filter((sh) => (sh.subsector ?? 1) === activeSub)
          : sector.ships;
        const upgrades = buildDefaultTechnoMagicUpgrades(tmPl, current.expansions, scopedShips);
        const tmRes = executeAction(
          current,
          {
            type: 'SET_TECHNO_MAGIC_UPGRADES',
            playerId: pendingTechnoMagicId,
            sectorId: combat.sectorId,
            upgrades,
          },
          true
        );
        if (!tmRes.success) break;
        current = tmRes.newState;
        continue;
      }
    }

    const pendingDivineId = getPendingDivineInspirationPlayerId(current.players, sector, combat);
    if (pendingDivineId) {
      if (!autoIds.includes(pendingDivineId)) break;
      const diRes = executeAction(
        current,
        {
          type: 'SET_DIVINE_INSPIRATION',
          playerId: pendingDivineId,
          sectorId: combat.sectorId,
          choice: 'hit',
        },
        true
      );
      if (!diRes.success) break;
      current = diRes.newState;
      continue;
    }

    const units = buildCombatUnitsForSector(
      sector,
      current.players,
      combat.participatingPlayerIds,
      current.neutralShipBlueprints,
      current.expansions,
      combat.spiralShiftModes,
      combat.divineInspirationChoice
    );
    const activeHumanParticipants = Array.from(
      new Set([
        ...(combat.participatingPlayerIds || []).filter((id) =>
          current.players.some((p) => p.id === id)
        ),
        ...units.map((u) => u.ownerId).filter((id) => current.players.some((p) => p.id === id)),
      ])
    );
    const allHumansAutoResolving =
      activeHumanParticipants.length > 0 &&
      activeHumanParticipants.every((id) => autoIds.includes(id));

    if (combat.stage === 'resolved') {
      if (!allHumansAutoResolving) break;
      const res = executeAction(
        current,
        {
          type: 'RESOLVE_COMBAT_STEP',
          playerId: autoIds[0]!,
          sectorId: combat.sectorId,
          concludeCombat: true,
        },
        true
      );
      if (!res.success) break;
      current = res.newState;
      continue;
    }

    if (combat.pendingDamageAssignment) {
      const attackerId = combat.pendingDamageAssignment.attackerOwnerId;
      if (!autoIds.includes(attackerId)) break;
      const res = executeAction(
        current,
        {
          type: 'RESOLVE_COMBAT_STEP',
          playerId: attackerId,
          sectorId: combat.sectorId,
          autoAssign: true,
        },
        true
      );
      if (!res.success) break;
      current = res.newState;
      continue;
    }

    const defenderId = combat.defenderOwnerId || getSectorDefenderOwnerId(sector, current.players);
    const aliveUnits = sortUnitsByInitiative(
      units.filter((u) => u.currentDamage < u.maxHull),
      defenderId
    );
    const groups = getCombatShipTypeGroups(aliveUnits, defenderId);
    const activeGroup = getActiveCombatGroup(combat, groups);

    if (!activeGroup) {
      if (!allHumansAutoResolving) break;
      const res = executeAction(
        current,
        {
          type: 'RESOLVE_COMBAT_STEP',
          playerId: autoIds[0]!,
          sectorId: combat.sectorId,
          autoAssign: true,
        },
        true
      );
      if (!res.success) break;
      current = res.newState;
      continue;
    }

    const isNpcGroup = !current.players.some((p) => p.id === activeGroup.ownerId);
    const canAutoAdvanceThisGroup = isNpcGroup
      ? allHumansAutoResolving
      : autoIds.includes(activeGroup.ownerId);

    if (!canAutoAdvanceThisGroup) break;

    const actingPlayerId = isNpcGroup ? autoIds[0]! : activeGroup.ownerId;
    const res = executeAction(
      current,
      {
        type: 'RESOLVE_COMBAT_STEP',
        playerId: actingPlayerId,
        sectorId: combat.sectorId,
        autoAssign: true,
      },
      true
    );
    if (!res.success) break;
    current = res.newState;
  }

  return current;
}

export function executeAction(
  state: GameState,
  action: GameAction,
  skipAutoCombatAdvance = false
): ActionResult {
  const result = internalExecuteAction(state, action);
  if (!result.success) return result;

  const newState = result.newState;
  syncRemnantsOfRaArtifactWildSlots(newState.sectors, newState.players);
  if (state.members && (!newState.members || newState.members.length === 0)) {
    newState.members = state.members;
  }
  if ((state as any).tableNumber && !(newState as any).tableNumber) {
    (newState as any).tableNumber = (state as any).tableNumber;
  }

  // Unconfirmed actions are pending player confirmation/revert; do not record a replay step yet
  if (newState.pendingActionConfirmation) {
    return result;
  }

  // Copy defaults onto any newly-appeared combat sectors (and prune resolved sectors) once state settles
  if (action.type !== 'SET_COMBAT_PLAN' && action.type !== 'REVERT_TURN_ACTION') {
    syncNewCombatPlansFromDefaults(newState);
  }

  // Revert actions restore previous state; do not record a step
  if (action.type === 'REVERT_TURN_ACTION') {
    return result;
  }

  // Pure client UI setting toggles, drawn tile preview step, and chat messages do not record standalone replay steps
  if (
    action.type === 'SET_AUTO_PASS' ||
    action.type === 'SET_PASS_IN_ADVANCE' ||
    action.type === 'SET_COMBAT_AUTO_ASSIGN' ||
    action.type === 'SEND_CHAT' ||
    action.type === 'START_EXPLORE'
  ) {
    return result;
  }

  // Remember the commander's manual vs auto-assign damage preference across future combats
  // (never overwrite during Auto-Resolve or when rolling for neutral NPC ships)
  if (
    action.type === 'RESOLVE_COMBAT_STEP' &&
    !skipAutoCombatAdvance &&
    action.autoAssign !== undefined &&
    !action.concludeCombat &&
    state.activeCombat
  ) {
    const preSec = state.sectors.find((s) => s.id === state.activeCombat!.sectorId);
    const actingPlayer = newState.players?.find((p) => p.id === action.playerId);
    if (actingPlayer && preSec) {
      let isOwnShipCommand = state.activeCombat.pendingDamageAssignment?.attackerOwnerId === actingPlayer.id;
      if (!state.activeCombat.pendingDamageAssignment && state.activeCombat.stage !== 'resolved') {
        const preScoped =
          preSec.isNebula && state.activeCombat.subsector
            ? { ...preSec, ships: preSec.ships.filter((s) => (s.subsector ?? 1) === state.activeCombat!.subsector) }
            : preSec;
        const preUnits = buildCombatUnitsForSector(
          preScoped,
          state.players,
          state.activeCombat.participatingPlayerIds,
          state.neutralShipBlueprints,
          state.expansions,
          state.activeCombat.spiralShiftModes,
          state.activeCombat.divineInspirationChoice
        );
        const preDefId = state.activeCombat.defenderOwnerId || getSectorDefenderOwnerId(preScoped, state.players);
        const preAlive = sortUnitsByInitiative(
          preUnits.filter((u) => u.currentDamage < u.maxHull),
          preDefId
        );
        const preGroups = getCombatShipTypeGroups(preAlive, preDefId);
        const preActiveGroup = getActiveCombatGroup(state.activeCombat, preGroups);
        isOwnShipCommand = Boolean(preActiveGroup && preActiveGroup.ownerId === actingPlayer.id);
      }
      if (isOwnShipCommand) {
        actingPlayer.autoAssignDamage = Boolean(action.autoAssign);
      }
    }
  }

  if (action.type === 'SET_COMBAT_AUTO_RESOLVE' || action.type === 'SET_COMBAT_PLAN') {
    if (!skipAutoCombatAdvance && newState.activeCombat && (newState.activeCombat.autoResolvePlayerIds?.length || 0) > 0) {
      return { success: true, newState: advanceAutoResolveCombatSteps(newState) };
    }
    return result;
  }

  // Determine actionType and summary
  let actionType = action.type;
  let summary = '';
  const actor = newState.players?.find((p) => p.id === action.playerId);
  const actorName = actor ? actor.name : (action.playerId || 'Commander');

  if (action.type === 'CONFIRM_TURN_ACTION') {
    actionType = newState.lastConfirmedAction?.actionType || 'CONFIRM_ACTION';
    summary = newState.lastConfirmedAction?.summary || `${actorName} confirmed action`;
  } else if (action.type === 'PASS') {
    summary = `${actorName} passed`;
  } else if (action.type === 'COLONIZE') {
    summary = `${actorName} colonized a planet`;
  } else if (action.type === 'TRADE') {
    summary = `${actorName} traded resources`;
  } else if (action.type === 'RESOLVE_COMBAT_STEP') {
    const combatLogs = newState.log?.filter((l) => l.type === 'combat') || [];
    if (newState.activeCombat?.lastRolls && newState.activeCombat.lastRolls.length > 0) {
      const rolls = newState.activeCombat.lastRolls;
      const firstRoll = rolls[0]!;
      const firingOwner = firstRoll.shipOwner;
      const firingPlayer = newState.players.find((p) => p.id === firingOwner);
      const firingLabel = firingPlayer ? firingPlayer.name : firingOwner?.toUpperCase() || 'Fleet';
      const rawShipType =
        firstRoll.shipType ||
        newState.sectors.flatMap((s) => s.ships).find((s) => s.id === firstRoll.shipId)?.type;
      const shipTypeTag = rawShipType ? ` ${rawShipType.toUpperCase()}` : '';
      const missileTag = firstRoll.isMissile ? ' missile' : '';
      const hits = rolls.filter((r) => r.isHit).length;
      const totalDmg = rolls.reduce((sum, r) => sum + (r.isHit ? r.damage : 0), 0);
      const diceSummary = rolls.map((r) => `${r.roll}${r.isHit ? '✓' : '✗'}`).join(' ');

      const assignedTargets: string[] = [];
      for (const r of rolls) {
        if (r.isHit && r.targetShipId) {
          const targetUnit = newState.sectors
            .flatMap((s) => s.ships)
            .find((s) => s.id === r.targetShipId);
          if (targetUnit) {
            const targetOwner = newState.players.find((p) => p.id === targetUnit.ownerId)?.name || targetUnit.ownerId;
            assignedTargets.push(`${targetOwner} ${targetUnit.type} [${r.damage} dmg]`);
          }
        }
      }
      const assignStr = assignedTargets.length > 0 ? ` ➔ Damage: ${assignedTargets.join(', ')}` : '';
      summary = `⚔️ ${firingLabel}${shipTypeTag}${missileTag} salvo [${diceSummary}] (${hits} hits, ${totalDmg} dmg)${assignStr}`;
    } else if (combatLogs.length > 0) {
      summary = combatLogs[0].message;
    } else {
      summary = `Combat step resolved in sector ${newState.activeCombat?.sectorId || ''}`;
    }
  } else if (action.type === 'COMBAT_CONQUEST') {
    summary = `${actorName} resolved sector conquest`;
  } else if (action.type === 'CLAIM_REPUTATION_TILE') {
    summary = `${actorName} drew reputation tile`;
  } else if (action.type === 'DRAFT_FACTION') {
    summary = `${actorName} drafted faction`;
  } else if (newState.log && newState.log.length > 0 && newState.log[0].message) {
    summary = newState.log[0].message;
  } else {
    summary = `${actorName} performed ${actionType}`;
  }

  let actionData: any = undefined;
  if (action.type === 'RESOLVE_COMBAT_STEP') {
    actionData = {
      type: action.type,
      sectorId: newState.activeCombat?.sectorId,
      rolls: newState.activeCombat?.lastRolls,
    };
  } else if (action.type === 'CONFIRM_TURN_ACTION') {
    actionData = newState.lastConfirmedAction?.actionPayload || { type: actionType };
  } else if (action.type === 'EXPLORE') {
    actionData = {
      ...action,
      drawnSectorNumber: newState.pendingExplore?.tile?.sectorNumber,
      discoveryTile: newState.pendingExplore?.tile?.discoveryTile?.id,
    };
  } else {
    actionData = { ...action };
  }

  let replayPreviousState = state;
  if (action.type === 'CONFIRM_TURN_ACTION') {
    if (state.pendingActionConfirmation?.snapshot) {
      try {
        replayPreviousState = JSON.parse(state.pendingActionConfirmation.snapshot) as GameState;
      } catch {}
    } else if (newState.replaySteps && newState.replaySteps.length > 0) {
      try {
        replayPreviousState = resolveStepState(newState.replaySteps, newState.replaySteps.length - 1);
      } catch {}
    }
  }

  commitReplayStep(newState, actionType, summary, action.playerId, replayPreviousState, actionData);

  if (
    !skipAutoCombatAdvance &&
    newState.phase === 'COMBAT_PHASE' &&
    newState.activeCombat &&
    (newState.activeCombat.autoResolvePlayerIds?.length || 0) > 0
  ) {
    return { success: true, newState: advanceAutoResolveCombatSteps(newState) };
  }

  return result;
}

function queueOrReturnDestroyedCube(
  state: GameState,
  defPlayer: PlayerState,
  sector: SectorTile,
  planet: PlanetSlot,
  planetIndex: number
): 'money' | 'science' | 'material' | null {
  const isFlexible = Boolean(planet.isOrbital) || planet.resource === 'any';
  const prevRes = planet.colonizedResource;
  planet.colonizedBy = undefined;
  planet.colonizedResource = undefined;

  if (isFlexible && !defPlayer.isBot && !defPlayer.isEliminated) {
    const allowedTracks: ('money' | 'science' | 'material')[] = planet.isOrbital
      ? ['money', 'science']
      : ['money', 'science', 'material'];
    state.pendingPopulationReturnChoices = [
      ...(state.pendingPopulationReturnChoices || []),
      {
        playerId: defPlayer.id,
        sectorId: sector.id,
        sectorNumber: sector.sectorNumber,
        planetId: planet.id,
        planetIndex,
        isOrbital: Boolean(planet.isOrbital),
        previousResource: prevRes,
        allowedTracks,
      },
    ];
    return null;
  }

  const res = resolveCubeReturnTrack(defPlayer, { ...planet, colonizedResource: prevRes });
  if (res === 'money' || res === 'science' || res === 'material') {
    if (!defPlayer.graveyardCubes) {
      defPlayer.graveyardCubes = { money: 0, science: 0, material: 0 };
    }
    defPlayer.graveyardCubes[res] = (defPlayer.graveyardCubes[res] || 0) + 1;
  }
  return res;
}

function flushPendingPopulationReturnChoices(state: GameState): void {
  if (!state.pendingPopulationReturnChoices || state.pendingPopulationReturnChoices.length === 0) {
    return;
  }
  for (const entry of state.pendingPopulationReturnChoices) {
    const pl = state.players.find((p) => p.id === entry.playerId);
    if (!pl) continue;
    const { selectableTracks } = getAllowedReturnTracksForPlanet(pl, entry.allowedTracks);
    const chosen =
      (entry.previousResource && selectableTracks.includes(entry.previousResource)
        ? entry.previousResource
        : selectableTracks[0]) || 'money';
    if (!pl.graveyardCubes) {
      pl.graveyardCubes = { money: 0, science: 0, material: 0 };
    }
    pl.graveyardCubes[chosen] = (pl.graveyardCubes[chosen] || 0) + 1;
  }
  state.pendingPopulationReturnChoices = null;
}

function applySelectedBombardmentDestruction(
  state: GameState,
  sector: SectorTile,
  attackerPlayer: PlayerState,
  rolls: import('../types/state').BombardmentRoll[],
  neutronAbsorberActive: boolean,
  selectedTargetPlanetIndices: number[] | undefined,
  attackerWiped: boolean
): void {
  const actualWinnerId = attackerPlayer.id;
  const targetPlanetsWithIndices = sector.planets
    .map((p, idx) => ({ p, idx }))
    .filter(({ p }) => p.colonizedBy && p.colonizedBy !== actualWinnerId);
  const firstDefPlayer = state.players.find(
    (pl) => pl.id === targetPlanetsWithIndices[0]?.p.colonizedBy
  );
  const cannonDamage = rolls.reduce((sum, r) => sum + (r.isHit ? r.damage : 0), 0);
  const cubesDestroyed: { resource: string; planetIndex: number }[] = [];

  const sortedNonPlanta = targetPlanetsWithIndices
    .filter(({ p }) => state.players.find((pl) => pl.id === p.colonizedBy)?.faction.id !== 'planta')
    .sort((a, b) => {
      const resA = a.p.colonizedResource || a.p.resource;
      const resB = b.p.colonizedResource || b.p.resource;
      const order = { money: 1, material: 2, science: 3, any: 4 };
      return ((order as any)[resA] || 5) - ((order as any)[resB] || 5);
    });

  const chosenNonPlantaIndices =
    selectedTargetPlanetIndices !== undefined
      ? selectedTargetPlanetIndices
      : sortedNonPlanta.slice(0, Math.max(0, cannonDamage)).map(({ idx }) => idx);
  const chosenSet = new Set(chosenNonPlantaIndices);

  let cannonCubesDestroyed = 0;
  for (const { p, idx } of targetPlanetsWithIndices) {
    const defPlayer = state.players.find((pl) => pl.id === p.colonizedBy);
    const isPlanta = defPlayer?.faction.id === 'planta';
    if (!isPlanta && !chosenSet.has(idx)) {
      continue;
    }

    const resName = p.colonizedResource || p.resource;
    if (defPlayer) {
      queueOrReturnDestroyedCube(state, defPlayer, sector, p, idx);
    } else {
      p.colonizedBy = undefined;
      p.colonizedResource = undefined;
    }
    cubesDestroyed.push({ resource: resName, planetIndex: idx });
    cannonCubesDestroyed++;
  }

  const remainingOpponentCubes = sector.planets.filter(
    (p) => p.colonizedBy && p.colonizedBy !== actualWinnerId
  );

  state.log.unshift({
    id: `log_${Date.now()}_${Math.random()}`,
    timestamp: Date.now(),
    round: state.round,
    phase: state.phase,
    message: `${attackerPlayer.name} bombarded Sector ${sector.sectorNumber} population with cannons: rolled ${cannonDamage} damage, destroying ${cannonCubesDestroyed} cube(s) (${remainingOpponentCubes.length} remaining). Destroyed cubes placed in Casualty Slot until Cleanup.`,
    type: 'combat',
  });

  const hasAttackerShips = sector.ships.some((s) => s.ownerId === actualWinnerId);
  const bombardmentSummary: import('../types/state').BombardmentSummary = {
    attackerName: attackerPlayer.name,
    defenderName: firstDefPlayer?.name || 'Defender',
    totalDamage: cannonDamage,
    rolls,
    cubesDestroyed,
    cubesRemaining: remainingOpponentCubes.length,
    hasNeutronBombs: false,
    neutronAbsorberActive,
    isPendingConfirm: false,
    isPendingTargetSelection: false,
    attackerFleetWipedOut: attackerWiped,
  };

  if (remainingOpponentCubes.length === 0) {
    if (sector.discOwner && sector.discOwner !== actualWinnerId) {
      const loserPlayer = state.players.find((p) => p.id === sector.discOwner);
      if (loserPlayer) {
        loserPlayer.influenceTrack.discsOnTrack = Math.min(
          loserPlayer.influenceTrack.totalDiscs,
          loserPlayer.influenceTrack.discsOnTrack + 1
        );
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random()}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          message: `${loserPlayer.name}'s Influence Disc in Sector ${sector.sectorNumber} was overthrown!`,
          type: 'combat',
        });
      }
      sector.discOwner = undefined;
    }

    if (hasAttackerShips && sector.discOwner !== actualWinnerId) {
      let discoveryToClaim = sector.discoveryTile && !sector.discoveryClaimed ? sector.discoveryTile : undefined;
      if (!discoveryToClaim && sector.hasDiscovery && !sector.discoveryClaimed && state.discoveryBag && state.discoveryBag.length > 0) {
        sector.discoveryTile = state.discoveryBag.pop();
        discoveryToClaim = sector.discoveryTile;
      }
      state.pendingCombatConquest = {
        sectorId: sector.id,
        winnerPlayerId: actualWinnerId,
        discoveryToClaim,
        bombardmentSummary,
        canClaimInfluence: true,
      };
    } else if (attackerWiped && rolls.length > 0) {
      state.pendingCombatConquest = {
        sectorId: sector.id,
        winnerPlayerId: actualWinnerId,
        discoveryToClaim: undefined,
        bombardmentSummary,
        canClaimInfluence: false,
      };
    } else {
      state.pendingCombatConquest = null;
    }
  } else {
    state.log.unshift({
      id: `log_${Date.now()}_${Math.random()}`,
      timestamp: Date.now(),
      round: state.round,
      phase: state.phase,
      message: `Defender retains control of Sector ${sector.sectorNumber} because ${remainingOpponentCubes.length} population cube(s) survived bombardment.`,
      type: 'combat',
    });

    if (hasAttackerShips || attackerWiped) {
      state.pendingCombatConquest = {
        sectorId: sector.id,
        winnerPlayerId: actualWinnerId,
        discoveryToClaim: undefined,
        bombardmentSummary,
        canClaimInfluence: false,
      };
    } else {
      state.pendingCombatConquest = null;
    }
  }
  cleanupTechnoMagicUpgrades(state, sector.id);
  if (!state.pendingCombatConquest) {
    checkAndApplyPlayerEliminations(state);
    checkLastSurvivorGameOver(state);
  }
}

function finalizeBombardmentAndOverthrow(
  state: GameState,
  sector: SectorTile,
  attackerPlayer: PlayerState,
  rolls: import('../types/state').BombardmentRoll[],
  neutronAbsorberActive: boolean,
  attackerDiedByRift?: boolean
): void {
  const actualWinnerId = attackerPlayer.id;
  const opponentCubes = sector.planets.filter(
    (p) => p.colonizedBy && p.colonizedBy !== actualWinnerId
  );
  const firstDefPlayer = state.players.find((pl) => pl.id === opponentCubes[0]?.colonizedBy);

  // 1. Apply any purple Rift Cannon self-damage to surviving attacker ships before repairing post-combat damage
  const riftSelfRolls = rolls.filter((r) => r.diceColor === 'purple' && (r.selfDamage || 0) > 0);
  if (riftSelfRolls.length > 0) {
    const units = buildCombatUnitsForSector(
      sector,
      state.players,
      undefined,
      state.neutralShipBlueprints,
      state.expansions
    );
    const dummyCombat: any = { destroyedShips: [] };
    for (const r of riftSelfRolls) {
      applyRiftSelfDamage(units, actualWinnerId, r.selfDamage || 0, dummyCombat);
    }
    const destroyedIds = new Set((dummyCombat.destroyedShips || []).map((ds: any) => ds.shipId));
    if (destroyedIds.size > 0) {
      sector.ships = sector.ships.filter((sh) => !destroyedIds.has(sh.id));
    }
    for (const sh of sector.ships) {
      const u = units.find((unit) => unit.id === sh.id);
      if (u) sh.damage = u.currentDamage;
    }
    if (dummyCombat.destroyedShips.length > 0) {
      applyHordeCallToArmsSalvage(state, sector, dummyCombat.destroyedShips);
      state.log.unshift({
        id: `log_${Date.now()}_${Math.random()}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        message: `💥 Rift Cannon backfire during bombardment destroyed ${dummyCombat.destroyedShips.length} ship(s) of ${attackerPlayer.name}!`,
        type: 'combat',
      });
    }
  }

  // Repair surviving ships in this sector once Attacking Population dice settle (Rulebook Step 4)
  for (const sh of sector.ships) {
    sh.damage = 0;
  }

  const cannonDamage = rolls.reduce((sum, r) => sum + (r.isHit ? r.damage : 0), 0);
  const hasAttackerShips = sector.ships.some((s) => s.ownerId === actualWinnerId);
  const attackerWiped = attackerDiedByRift ?? !hasAttackerShips;

  const nonPlantaTargets = sector.planets.filter(
    (p) =>
      p.colonizedBy &&
      p.colonizedBy !== actualWinnerId &&
      state.players.find((pl) => pl.id === p.colonizedBy)?.faction.id !== 'planta'
  );

  // When partial damage cannot wipe all non-Planta defender population cubes,
  // the attacker must choose which cube(s) to destroy.
  if (
    cannonDamage > 0 &&
    nonPlantaTargets.length > 0 &&
    cannonDamage < nonPlantaTargets.length &&
    !attackerPlayer.isBot
  ) {
    state.pendingCombatConquest = {
      sectorId: sector.id,
      winnerPlayerId: actualWinnerId,
      discoveryToClaim: undefined,
      bombardmentSummary: {
        attackerName: attackerPlayer.name,
        defenderName: firstDefPlayer?.name || 'Defender',
        totalDamage: cannonDamage,
        rolls,
        cubesDestroyed: [],
        cubesRemaining: opponentCubes.length,
        hasNeutronBombs: false,
        neutronAbsorberActive,
        isPendingConfirm: false,
        isPendingTargetSelection: true,
        attackerFleetWipedOut: attackerWiped,
      },
      canClaimInfluence: false,
    };
    state.log.unshift({
      id: `log_${Date.now()}_${Math.random()}`,
      timestamp: Date.now(),
      round: state.round,
      phase: state.phase,
      message: `🎯 ${attackerPlayer.name} dealt ${cannonDamage} bombardment damage against ${nonPlantaTargets.length} population cubes in Sector ${sector.sectorNumber} — awaiting attacker's selection of cubes to destroy.`,
      type: 'combat',
    });
    return;
  }

  applySelectedBombardmentDestruction(
    state,
    sector,
    attackerPlayer,
    rolls,
    neutronAbsorberActive,
    undefined,
    attackerWiped
  );
}

export function finalizePendingBombardmentConquest(
  state: GameState,
  sector: SectorTile,
  attackerPlayer: PlayerState
): void {
  const pending = state.pendingCombatConquest;
  if (!pending?.bombardmentSummary?.isPendingConfirm) return;
  finalizeBombardmentAndOverthrow(
    state,
    sector,
    attackerPlayer,
    pending.bombardmentSummary.rolls,
    Boolean(pending.bombardmentSummary.neutronAbsorberActive)
  );
  if (!state.pendingCombatConquest?.bombardmentSummary?.isPendingTargetSelection) {
    cleanupTechnoMagicUpgrades(state, sector.id);
  }
}

export function resolveAttackingPopulationAndConquest(
  state: GameState,
  sector: SectorTile,
  winnerId?: string | { id: string },
  spiralShiftModes?: Partial<Record<ShipType, import('../types/state').ShiftPortMode>>
): void {
  const actualWinnerId = typeof winnerId === 'string' ? winnerId : winnerId?.id;
  if (!actualWinnerId || typeof actualWinnerId !== 'string' || !actualWinnerId.startsWith('player_')) {
    return;
  }

  const attackerPlayer = state.players.find((p) => p.id === actualWinnerId);
  if (!attackerPlayer) return;

  const opponentCubes = sector.planets.filter(
    (p) => p.colonizedBy && p.colonizedBy !== actualWinnerId
  );

  let bombardmentSummary: import('../types/state').BombardmentSummary | undefined = undefined;

  if (opponentCubes.length > 0) {
    const hasNeutronBombs = attackerPlayer.techTrack.researched.some(
      (t) => t.id === 'neutron_bombs'
    );
    const survivingAttackerShips = sector.ships.filter((s) => s.ownerId === actualWinnerId);
    const rolls: import('../types/state').BombardmentRoll[] = [];
    const cubesDestroyed: { resource: string; planetIndex: number }[] = [];
    const firstDefPlayer = state.players.find((pl) => pl.id === opponentCubes[0]?.colonizedBy);
    let neutronAbsorberActive = false;
    let plantaDestroyedCount = 0;
    let neutronDestroyedCount = 0;

    if (survivingAttackerShips.length > 0) {
      let plantaDefenderName = 'Planta';
      sector.planets.forEach((p, pIdx) => {
        if (p.colonizedBy && p.colonizedBy !== actualWinnerId) {
          const defPlayer = state.players.find((pl) => pl.id === p.colonizedBy);
          const isPlanta = defPlayer?.faction.id === 'planta';
          if (isPlanta) {
            // Planta Species Weakness: Population Cubes are automatically destroyed by opponent Ships
            // at the end of the Combat Phase without rolling dice (Neutron Absorber does NOT prevent this).
            if (defPlayer?.name) plantaDefenderName = defPlayer.name;
            const resName = p.colonizedResource || p.resource;
            if (defPlayer) {
              queueOrReturnDestroyedCube(state, defPlayer, sector, p, pIdx);
            } else {
              p.colonizedBy = undefined;
              p.colonizedResource = undefined;
            }
            cubesDestroyed.push({ resource: resName, planetIndex: pIdx });
            plantaDestroyedCount++;
            return;
          }
          if (hasNeutronBombs) {
            const hasAbsorber = defPlayer?.techTrack.researched.some((t) => t.id === 'neutron_absorber');
            if (hasAbsorber) {
              // Absorber shields against neutron bombs
              neutronAbsorberActive = true;
              return;
            }
            const resName = p.colonizedResource || p.resource;
            if (defPlayer) {
              queueOrReturnDestroyedCube(state, defPlayer, sector, p, pIdx);
            } else {
              p.colonizedBy = undefined;
              p.colonizedResource = undefined;
            }
            cubesDestroyed.push({ resource: resName, planetIndex: pIdx });
            neutronDestroyedCount++;
          }
        }
      });
      if (plantaDestroyedCount > 0) {
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random()}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          message: `🌿 ${plantaDefenderName}'s ${plantaDestroyedCount} Planta population cube(s) in Sector ${sector.sectorNumber} were automatically destroyed without rolling dice! (Cubes placed in Casualty Slot)`,
          type: 'combat',
        });
      }
      if (neutronAbsorberActive) {
        const absorberPlayer = state.players.find((pl) =>
          opponentCubes.some(
            (c) =>
              c.colonizedBy === pl.id &&
              pl.faction.id !== 'planta' &&
              pl.techTrack.researched.some((t) => t.id === 'neutron_absorber')
          )
        );
        const absorberPlayerName = absorberPlayer?.name || firstDefPlayer?.name || 'Defender';
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random()}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          message: `🛡️ ${absorberPlayerName}'s Neutron Absorber shielded population in Sector ${sector.sectorNumber} from ${attackerPlayer.name}'s Neutron Bombs! Attacker must bombard with conventional cannons.`,
          type: 'combat',
        });
      }
      if (neutronDestroyedCount > 0) {
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random()}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          message: `${attackerPlayer.name}'s Neutron Bombs annihilated ${neutronDestroyedCount} opponent population cube(s) in Sector ${sector.sectorNumber}! (Cubes placed in Casualty Slot)`,
          type: 'combat',
        });
      }
    }

    const remainingOppCubesBeforeCannons = sector.planets.filter(
      (p) => p.colonizedBy && p.colonizedBy !== actualWinnerId
    );

    // If opponent cubes remain (either no neutron bombs, or defender has neutron_absorber - Bug 59), resolve standard cannon bombardment
    if (remainingOppCubesBeforeCannons.length > 0) {

      for (const s of survivingAttackerShips) {
        const rawBp = attackerPlayer.blueprints[s.type];
        if (!rawBp) continue;
        const bp = resolveBlueprintWithShiftPort(
          rawBp,
          attackerPlayer,
          spiralShiftModes?.[s.type],
          state.expansions || rawBp.activeExpansions
        );
        const stats = calculateBlueprintStats(bp, state.expansions || rawBp.activeExpansions);
        const compBonus = stats.computerBonus;
        const allParts = [...(bp.slots || []), ...(bp.externalParts || [])];

        for (const slot of allParts) {
          if (slot?.dice) {
            for (const d of slot.dice) {
              if (d.isMissile) continue; // Missiles cannot bombard population
              for (let r = 0; r < d.count; r++) {
                if (d.color === 'purple') {
                  const pRes = rollPurpleDie();
                  const dmg = pRes.targetDamage;
                  rolls.push({
                    shipId: s.id,
                    shipType: s.type,
                    diceColor: 'purple',
                    roll: pRes.rawRoll,
                    symbol: pRes.symbol,
                    selfDamage: pRes.selfDamage,
                    isHit: pRes.isHit,
                    damage: dmg,
                  });
                } else {
                  const roll = rollD6();
                  const modified = roll + compBonus;
                  const isHit = roll === 6 || (roll > 1 && modified >= 6);
                  const dmg = isHit ? d.damagePerHit : 0;
                  rolls.push({
                    shipId: s.id,
                    shipType: s.type,
                    diceColor: d.color,
                    roll,
                    computerBonus: compBonus,
                    isHit,
                    damage: dmg,
                  });
                }
              }
            }
          }
        }
      }

      // If Enlightened of Lyra has ready Colony Ships and rolled bombardment dice,
      // pause before applying damage / Rift backfire so Lyra can reroll using Colony Ships.
      if (
        attackerPlayer.faction.id === 'enlightened_of_lyra' &&
        !attackerPlayer.isBot &&
        attackerPlayer.colonyShips.ready > 0 &&
        rolls.length > 0
      ) {
        const pendingDamage = rolls.reduce((sum, r) => sum + (r.isHit ? r.damage : 0), 0);
        state.pendingCombatConquest = {
          sectorId: sector.id,
          winnerPlayerId: actualWinnerId,
          discoveryToClaim: undefined,
          bombardmentSummary: {
            attackerName: attackerPlayer.name,
            defenderName: firstDefPlayer?.name || 'Defender',
            totalDamage: pendingDamage,
            rolls,
            cubesDestroyed: [],
            cubesRemaining: remainingOppCubesBeforeCannons.length,
            hasNeutronBombs: false,
            neutronAbsorberActive,
            isPendingConfirm: true,
          },
          canClaimInfluence: false,
        };
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random()}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          message: `⏳ ${attackerPlayer.name} rolled planetary bombardment in Sector ${sector.sectorNumber} (${rolls.length} dice, ${pendingDamage} potential dmg) — may flip Colony Ships to reroll before confirming.`,
          type: 'combat',
        });
        return;
      }

      finalizeBombardmentAndOverthrow(state, sector, attackerPlayer, rolls, neutronAbsorberActive);
      return;
    }

    const finalRemainingOppCubes = sector.planets.filter(
      (p) => p.colonizedBy && p.colonizedBy !== actualWinnerId
    ).length;

    const bombsEffective = hasNeutronBombs && !neutronAbsorberActive && neutronDestroyedCount > 0;
    const plantaWeaknessActive = plantaDestroyedCount > 0;

    bombardmentSummary = {
      attackerName: attackerPlayer.name,
      defenderName: firstDefPlayer?.name || 'Defender',
      totalDamage: bombsEffective ? 99 : rolls.reduce((sum, r) => sum + (r.isHit ? r.damage : 0), 0),
      rolls,
      cubesDestroyed,
      cubesRemaining: finalRemainingOppCubes,
      hasNeutronBombs: bombsEffective,
      plantaWeaknessActive,
      neutronAbsorberActive,
    };
  }

  // Repair surviving ships when conquest concludes without cannon bombardment (Neutron Bombs or no enemy cubes)
  for (const sh of sector.ships) {
    sh.damage = 0;
  }

  // --- INFLUENCE SECTOR OVERTHROW / CONQUEST ---
  // Rule: Only remove defender influence disc if sector has NO population cubes remaining!
  const remainingOpponentCubes = sector.planets.filter(
    (p) => p.colonizedBy && p.colonizedBy !== actualWinnerId
  );

  if (remainingOpponentCubes.length === 0) {
    // If defender lost all population & ships, remove overthrown influence disc
    if (sector.discOwner && sector.discOwner !== actualWinnerId) {
      const loserPlayer = state.players.find((p) => p.id === sector.discOwner);
      if (loserPlayer) {
        loserPlayer.influenceTrack.discsOnTrack = Math.min(
          loserPlayer.influenceTrack.totalDiscs,
          loserPlayer.influenceTrack.discsOnTrack + 1
        );
        state.log.unshift({
          id: `log_${Date.now()}_${Math.random()}`,
          timestamp: Date.now(),
          round: state.round,
          phase: state.phase,
          message: `${loserPlayer.name}'s Influence Disc in Sector ${sector.sectorNumber} was overthrown!`,
          type: 'combat',
        });
      }
      sector.discOwner = undefined;
    }

    // If attacker has surviving ships and sector is uncontrolled by them, prompt conquest
    const hasAttackerShips = sector.ships.some((s) => s.ownerId === actualWinnerId);
    if (hasAttackerShips && sector.discOwner !== actualWinnerId) {
      let discoveryToClaim = sector.discoveryTile && !sector.discoveryClaimed ? sector.discoveryTile : undefined;
      if (!discoveryToClaim && sector.hasDiscovery && !sector.discoveryClaimed && state.discoveryBag && state.discoveryBag.length > 0) {
        sector.discoveryTile = state.discoveryBag.pop();
        discoveryToClaim = sector.discoveryTile;
      }
      state.pendingCombatConquest = {
        sectorId: sector.id,
        winnerPlayerId: actualWinnerId,
        discoveryToClaim,
        bombardmentSummary,
        canClaimInfluence: true,
      };
    }
  } else {
    // Some defender cubes survived bombardment: Defender retains control!
    state.log.unshift({
      id: `log_${Date.now()}_${Math.random()}`,
      timestamp: Date.now(),
      round: state.round,
      phase: state.phase,
      message: `Defender retains control of Sector ${sector.sectorNumber} because ${remainingOpponentCubes.length} population cube(s) survived bombardment.`,
      type: 'combat',
    });

    const hasAttackerShips = sector.ships.some((s) => s.ownerId === actualWinnerId);
    if (hasAttackerShips && bombardmentSummary) {
      state.pendingCombatConquest = {
        sectorId: sector.id,
        winnerPlayerId: actualWinnerId,
        discoveryToClaim: undefined,
        bombardmentSummary,
        canClaimInfluence: false,
      };
    }
  }
}

export interface PinningState {
  pinnedShipIds: Set<string>;
  isShipPinned: (shipId: string) => boolean;
}

export interface ReachableMoveStep {
  fromSectorId: string;
  toSectorId: string;
  targetSubsector?: 1 | 2 | 3;
  usedJumpDrive: boolean;
}

export interface ReachableMoveOption {
  sectorId: string;
  targetSubsector?: 1 | 2 | 3;
  steps: ReachableMoveStep[];
  totalSteps: number;
  usesJumpDrive: boolean;
}

interface SimSectorShipEntry {
  id: string;
  ownerId: string;
  type: string;
  subsector?: 1 | 2 | 3;
}

function createHostilesCounter(
  state: GameState,
  playerId: string,
  peacefulWithAncients: boolean
) {
  return (
    sec: SectorTile,
    shipsList: SimSectorShipEntry[],
    subsector?: 1 | 2 | 3
  ): number => {
    const targetSub = subsector ?? 1;
    const filteredList = sec.isNebula ? shipsList.filter((s) => (s.subsector ?? 1) === targetSub) : shipsList;
    let ancients = sec.isNebula
      ? filteredList.filter((s) => s.ownerId === 'ancient').length
      : Math.max(
          sec.ancientsCount || 0,
          filteredList.filter((s) => s.ownerId === 'ancient').length
        );
    if (peacefulWithAncients) ancients = 0;
    const gcdsShips = filteredList.filter((s) => s.ownerId === 'gcds' || s.type === 'gcds').length;
    const gcdsCount = sec.hasGCDS && !sec.isNebula && gcdsShips === 0 ? 1 : gcdsShips;
    const guardianShips = filteredList.filter((s) => s.ownerId === 'guardian' || s.type === 'guardian').length;
    const otherPlayerShips = filteredList.filter(
      (s) => s.ownerId !== playerId && s.ownerId !== 'ancient' && s.ownerId !== 'gcds' && s.ownerId !== 'guardian'
    ).length;
    return ancients + gcdsCount + guardianShips + otherPlayerShips;
  };
}

function replayPlannedMovesForSimulation(
  state: GameState,
  playerId: string,
  plannedMoves: { shipId: string; fromSectorId: string; toSectorId: string; targetSubsector?: 1 | 2 | 3 }[]
) {
  const player = state.players.find((p) => p.id === playerId);
  const peacefulWithAncients = coexistsPeacefullyWithNeutralAncients(player);
  const hasCloaking = Boolean(player?.techTrack.researched.some((t) => t.id === 'cloaking_device'));
  const pinnedShipIds = new Set<string>();
  const sectorById = new Map<string, SectorTile>(state.sectors.map((s) => [s.id, s]));

  const simSectorShips = new Map<string, SimSectorShipEntry[]>();
  for (const s of state.sectors) {
    simSectorShips.set(s.id, s.ships.map((sh) => ({ id: sh.id, ownerId: sh.ownerId, type: sh.type, subsector: sh.subsector })));
  }

  const getHostilesInSec = createHostilesCounter(state, playerId, peacefulWithAncients);

  // Replay planned moves step by step
  for (const m of plannedMoves) {
    const fromList = simSectorShips.get(m.fromSectorId) || [];
    const shipIdx = fromList.findIndex((s) => s.id === m.shipId);
    let movedShip: SimSectorShipEntry | undefined;
    if (shipIdx >= 0) {
      [movedShip] = fromList.splice(shipIdx, 1);
    }
    const toList = simSectorShips.get(m.toSectorId) || [];
    const toSec = sectorById.get(m.toSectorId);
    const fromSec = sectorById.get(m.fromSectorId);
    let resolvedSub = m.targetSubsector;
    if (toSec?.isNebula && fromSec && fromSec.id !== toSec.id) {
      const edgeFromTo = getEdgeBetween(fromSec.coord, toSec.coord);
      const entryEdge = edgeFromTo !== null ? ((edgeFromTo + 3) % 6) : 0;
      resolvedSub = getNebulaSubsectorForOuterEdge(entryEdge as HexEdge, toSec.rotation || 0);
    }
    if (movedShip) {
      if (toSec?.isNebula) {
        movedShip.subsector = resolvedSub ?? (movedShip.subsector || 1);
      } else {
        movedShip.subsector = undefined;
      }
      toList.push(movedShip);
      simSectorShips.set(m.toSectorId, toList);
    }

    if (toSec) {
      const targetSub = toSec.isNebula ? (resolvedSub ?? movedShip?.subsector ?? 1) : undefined;
      const hasLiveGcdsInTo = !toSec.isNebula && (toSec.hasGCDS || toList.some((s) => s.ownerId === 'gcds' || s.type === 'gcds'));
      const friendlyInTo = toSec.isNebula && targetSub
        ? toList.filter((s) => s.ownerId === playerId && (s.subsector ?? 1) === targetSub).length
        : toList.filter((s) => s.ownerId === playerId).length;
      const hostilesInTo = getHostilesInSec(toSec, toList, targetSub);
      const pinningThresholdInTo = hasCloaking ? friendlyInTo * 2 : friendlyInTo;
      if (hasLiveGcdsInTo || (hostilesInTo > 0 && hostilesInTo >= pinningThresholdInTo)) {
        pinnedShipIds.add(m.shipId);
      }
    }
  }

  // Check currently simulated sector for each friendly ship
  for (const s of state.sectors) {
    const shipsInSec = simSectorShips.get(s.id) || [];
    const friendlyShips = shipsInSec.filter((sh) => sh.ownerId === playerId);
    const hasLiveGcds = !s.isNebula && (s.hasGCDS || shipsInSec.some((sh) => sh.ownerId === 'gcds' || sh.type === 'gcds'));

    if (hasLiveGcds) {
      for (const sh of friendlyShips) {
        pinnedShipIds.add(sh.id);
      }
    } else if (s.isNebula) {
      for (const subIdx of [1, 2, 3] as const) {
        const friendlyInSub = friendlyShips.filter((sh) => (sh.subsector ?? 1) === subIdx);
        const hostilesInSub = getHostilesInSec(s, shipsInSec, subIdx);
        const pinningThreshold = hasCloaking ? friendlyInSub.length * 2 : friendlyInSub.length;
        if (hostilesInSub > 0 && hostilesInSub >= pinningThreshold) {
          for (const sh of friendlyInSub) {
            pinnedShipIds.add(sh.id);
          }
        }
      }
    } else {
      const hostiles = getHostilesInSec(s, shipsInSec);
      const pinningThreshold = hasCloaking ? friendlyShips.length * 2 : friendlyShips.length;
      if (hostiles > 0 && hostiles >= pinningThreshold) {
        for (const sh of friendlyShips) {
          pinnedShipIds.add(sh.id);
        }
      }
    }
  }

  return {
    player,
    hasCloaking,
    sectorById,
    simSectorShips,
    getHostilesInSec,
    pinnedShipIds,
  };
}

export function computePinningState(
  state: GameState,
  playerId: string,
  plannedMoves: { shipId: string; fromSectorId: string; toSectorId: string; targetSubsector?: 1 | 2 | 3 }[] = []
): PinningState {
  const { pinnedShipIds } = replayPlannedMovesForSimulation(state, playerId, plannedMoves);

  return {
    pinnedShipIds,
    isShipPinned: (shipId: string) => pinnedShipIds.has(shipId),
  };
}

/**
 * Computes all reachable single- and multi-step destinations for a ship during the current Move activation,
 * respecting dynamic pinning from `plannedMoves`, Cloaking Device, Draco ancient immunity, GCDS,
 * Jump Drive (1 non-wormhole hop per activation), Nebula subsectors, and Black Hole termination.
 */
export function computeReachableMoveDestinations(
  state: GameState,
  playerId: string,
  shipId: string,
  plannedMoves: {
    shipId: string;
    fromSectorId: string;
    toSectorId: string;
    activationIndex?: number;
    targetSubsector?: 1 | 2 | 3;
  }[] = [],
  activeActivationIndex: number = 0
): ReachableMoveOption[] {
  const {
    player,
    hasCloaking,
    sectorById,
    simSectorShips,
    getHostilesInSec,
    pinnedShipIds,
  } = replayPlannedMovesForSimulation(state, playerId, plannedMoves);

  if (!player) return [];

  let startSectorId: string | null = null;
  let simShip: SimSectorShipEntry | null = null;
  for (const [secId, shipsList] of simSectorShips.entries()) {
    const found = shipsList.find((s) => s.id === shipId && s.ownerId === playerId);
    if (found) {
      startSectorId = secId;
      simShip = found;
      break;
    }
  }
  if (!startSectorId || !simShip) return [];

  const startSec = sectorById.get(startSectorId);
  if (!startSec) return [];

  const bp = player.blueprints[simShip.type as ShipType];
  const stats = bp ? calculateBlueprintStats(bp) : null;
  const driveSpeed = stats ? stats.totalDriveSpeed : 1;
  const hasJumpDrive = Boolean(
    stats?.hasJumpDrive || bp?.slots.some((sl) => sl?.id === 'jump_drive' || sl?.isJumpDrive)
  );
  const maxSteps = driveSpeed + (hasJumpDrive ? 1 : 0);
  if (maxSteps <= 0) return [];

  if (pinnedShipIds.has(shipId)) return [];

  const currentActMoves = plannedMoves.filter(
    (m) => (m.activationIndex ?? 0) === activeActivationIndex
  );
  if (currentActMoves.length > 0 && currentActMoves[0]!.shipId !== shipId) {
    return [];
  }

  const remainingSteps = maxSteps - currentActMoves.length;
  if (remainingSteps <= 0) return [];

  if (currentActMoves.length > 0) {
    const lastMove = currentActMoves[currentActMoves.length - 1]!;
    const lastDestSec = sectorById.get(lastMove.toSectorId);
    if (lastDestSec?.isBlackHole && lastDestSec.id !== lastMove.fromSectorId) {
      return [];
    }
  }

  const hasWormholeGen = playerHasWormholeGenerator(player);
  const warpConduits = state.warpedUniverse?.conduits;

  let initialJumpUsed = false;
  for (const m of currentActMoves) {
    const fromSec = sectorById.get(m.fromSectorId);
    const toSec = sectorById.get(m.toSectorId);
    if (fromSec && toSec && !(fromSec.id === toSec.id && fromSec.isNebula)) {
      if (!areSectorsConnected(fromSec, toSec, hasWormholeGen, warpConduits)) {
        initialJumpUsed = true;
        break;
      }
    }
  }

  const startSub: 1 | 2 | 3 | undefined = startSec.isNebula
    ? ((simShip.subsector ?? 1) as 1 | 2 | 3)
    : undefined;

  const isPinnedOnArrival = (toSec: SectorTile, targetSub?: 1 | 2 | 3): boolean => {
    const shipsInTo = simSectorShips.get(toSec.id) || [];
    const effectiveSub = toSec.isNebula ? (targetSub ?? 1) : undefined;
    const hasLiveGcdsInTo =
      !toSec.isNebula &&
      (toSec.hasGCDS || shipsInTo.some((s) => s.ownerId === 'gcds' || s.type === 'gcds'));
    if (hasLiveGcdsInTo) return true;

    const alreadyAtDest =
      toSec.id === startSectorId && (!toSec.isNebula || effectiveSub === startSub);
    const baseFriendly =
      toSec.isNebula && effectiveSub
        ? shipsInTo.filter((s) => s.ownerId === playerId && (s.subsector ?? 1) === effectiveSub).length
        : shipsInTo.filter((s) => s.ownerId === playerId).length;
    const friendlyInTo = baseFriendly + (alreadyAtDest ? 0 : 1);
    const hostilesInTo = getHostilesInSec(toSec, shipsInTo, effectiveSub);
    const pinningThreshold = hasCloaking ? friendlyInTo * 2 : friendlyInTo;
    return hostilesInTo > 0 && hostilesInTo >= pinningThreshold;
  };

  interface SearchNode {
    sectorId: string;
    subsector?: 1 | 2 | 3;
    usedJump: boolean;
    steps: ReachableMoveStep[];
  }

  const stateKey = (sectorId: string, subsector: 1 | 2 | 3 | undefined, usedJump: boolean) =>
    `${sectorId}:${subsector ?? 0}:${usedJump ? 1 : 0}`;
  const destKey = (sectorId: string, subsector: 1 | 2 | 3 | undefined) =>
    `${sectorId}:${subsector ?? 0}`;

  const visitedState = new Set<string>([stateKey(startSectorId, startSub, initialJumpUsed)]);
  if (!initialJumpUsed) {
    // Also mark root with usedJump=true so BFS never loops back to the exact origin
    visitedState.add(stateKey(startSectorId, startSub, true));
  }

  const bestByDest = new Map<string, ReachableMoveOption>();

  const recordOption = (node: SearchNode) => {
    const dKey = destKey(node.sectorId, node.subsector);
    const existing = bestByDest.get(dKey);
    const candidateSteps = node.steps.length;
    const candidateJumpPenalty = node.usedJump && !initialJumpUsed ? 1 : 0;
    const existingJumpPenalty = existing && existing.usesJumpDrive && !initialJumpUsed ? 1 : 0;

    if (
      !existing ||
      candidateSteps < existing.totalSteps ||
      (candidateSteps === existing.totalSteps && candidateJumpPenalty < existingJumpPenalty)
    ) {
      bestByDest.set(dKey, {
        sectorId: node.sectorId,
        targetSubsector: node.subsector,
        steps: node.steps,
        totalSteps: candidateSteps,
        usesJumpDrive: node.steps.some((st) => st.usedJumpDrive),
      });
    }
  };

  let frontier: SearchNode[] = [
    {
      sectorId: startSectorId,
      subsector: startSub,
      usedJump: initialJumpUsed,
      steps: [],
    },
  ];

  for (let depth = 0; depth < remainingSteps && frontier.length > 0; depth++) {
    // Expand non-jump states before jump states at the same depth so jump-conserving paths win ties
    frontier.sort((a, b) => Number(a.usedJump) - Number(b.usedJump));
    const nextFrontier: SearchNode[] = [];

    for (const node of frontier) {
      const fromSec = sectorById.get(node.sectorId);
      if (!fromSec) continue;

      const tryPushNeighbor = (
        toSec: SectorTile,
        targetSub: 1 | 2 | 3 | undefined,
        stepUsesJump: boolean
      ) => {
        const nextUsedJump = node.usedJump || stepUsesJump;
        const sKey = stateKey(toSec.id, targetSub, nextUsedJump);
        if (visitedState.has(sKey)) return;
        visitedState.add(sKey);

        const nextStep: ReachableMoveStep = {
          fromSectorId: fromSec.id,
          toSectorId: toSec.id,
          targetSubsector: targetSub,
          usedJumpDrive: stepUsesJump,
        };
        const nextNode: SearchNode = {
          sectorId: toSec.id,
          subsector: targetSub,
          usedJump: nextUsedJump,
          steps: [...node.steps, nextStep],
        };

        recordOption(nextNode);

        // Entering a Black Hole or a pinning sector terminates movement for this activation
        const hitsBlackHole = Boolean(toSec.isBlackHole && toSec.id !== fromSec.id);
        if (hitsBlackHole || isPinnedOnArrival(toSec, targetSub)) {
          return;
        }

        if (depth + 1 < remainingSteps) {
          nextFrontier.push(nextNode);
        }
      };

      // 1. Internal Nebula subsector shifts (1 MP)
      if (fromSec.isNebula) {
        const curSub = (node.subsector ?? 1) as 1 | 2 | 3;
        for (const nextSub of [1, 2, 3] as const) {
          if (nextSub === curSub) continue;
          tryPushNeighbor(fromSec, nextSub, false);
        }
      }

      // 2. External wormhole / conduit / Jump Drive moves
      for (const toSec of state.sectors) {
        if (toSec.id === fromSec.id) continue;
        if (simShip.type === 'starbase' && player.faction.id === 'the_sentinels') {
          if (fromSec.discOwner !== playerId || toSec.discOwner !== playerId) continue;
        }

        if (fromSec.isNebula) {
          const exitEdge = getEdgeBetween(fromSec.coord, toSec.coord);
          if (exitEdge !== null) {
            const allowedSub = getNebulaSubsectorForOuterEdge(exitEdge as HexEdge, fromSec.rotation || 0);
            if (allowedSub !== (node.subsector ?? 1)) continue;
          }
        }

        const isWormholeConnected = areSectorsConnected(fromSec, toSec, hasWormholeGen, warpConduits);
        let stepUsesJump = false;
        if (!isWormholeConnected) {
          const areAdjacent = getEdgeBetween(fromSec.coord, toSec.coord) !== null;
          if (hasJumpDrive && !node.usedJump && areAdjacent) {
            stepUsesJump = true;
          } else {
            continue;
          }
        }

        let targetSub: 1 | 2 | 3 | undefined;
        if (toSec.isNebula) {
          const edgeFromTo = getEdgeBetween(fromSec.coord, toSec.coord);
          const entryEdge = edgeFromTo !== null ? ((edgeFromTo + 3) % 6) : 0;
          targetSub = getNebulaSubsectorForOuterEdge(entryEdge as HexEdge, toSec.rotation || 0);
        }

        tryPushNeighbor(toSec, targetSub, stepUsesJump);
      }
    }

    frontier = nextFrontier;
  }

  return Array.from(bestByDest.values()).sort((a, b) => {
    if (a.totalSteps !== b.totalSteps) return a.totalSteps - b.totalSteps;
    if (a.usesJumpDrive !== b.usesJumpDrive) return Number(a.usesJumpDrive) - Number(b.usesJumpDrive);
    return a.sectorId.localeCompare(b.sectorId);
  });
}

function isDracoAncientPeacefulOnly(owners: string[], players: PlayerState[]): boolean {
  if (owners.length !== 2 || !owners.includes('ancient')) return false;
  const otherOwner = owners.find((o) => o !== 'ancient');
  const otherPlayer = players.find((p) => p.id === otherOwner);
  return coexistsPeacefullyWithNeutralAncients(otherPlayer);
}

function getUnresolvedFleetCombatSubsector(state: GameState, sec: SectorTile): 1 | 2 | 3 | undefined {
  if (!sec.isNebula) return undefined;
  const resolvedIds = state.resolvedCombatSectorIds || [];
  const ships = sec.ships || [];
  return ([1, 2, 3] as const).find((subIdx) => {
    if (resolvedIds.includes(`${sec.id}_sub_${subIdx}`)) return false;
    const subShips = ships.filter((s) => (s.subsector ?? 1) === subIdx);
    const subOwners = Array.from(new Set(subShips.map((s) => s.ownerId)));
    if (isDracoAncientPeacefulOnly(subOwners, state.players)) return false;
    return subOwners.length > 1;
  });
}

function hasUnresolvedFleetCombat(state: GameState, sec: SectorTile): boolean {
  if (sec.isNebula) {
    return getUnresolvedFleetCombatSubsector(state, sec) !== undefined;
  }
  const owners = Array.from(new Set((sec.ships || []).map((s) => s.ownerId)));
  if (isDracoAncientPeacefulOnly(owners, state.players)) return false;
  return owners.length > 1;
}

function hasUnresolvedHostilePopulation(sec: SectorTile): boolean {
  if (sec.isNebula) return false;
  const shipOwners = Array.from(new Set((sec.ships || []).map((s) => s.ownerId))).filter(
    (id) => id.startsWith('player_')
  );
  if (shipOwners.length === 0) return false;
  const hasHostileDisc = !!sec.discOwner && !shipOwners.includes(sec.discOwner);
  const hasHostileCubes = (sec.planets || []).some(
    (p) => p.colonizedBy && !shipOwners.includes(p.colonizedBy)
  );
  return hasHostileDisc || hasHostileCubes;
}

export interface UpcomingCombatItem {
  sectorId: string;
  sectorNumber: number;
  sectorName: string;
  kind: 'fleet' | 'bombardment';
  subsector?: 1 | 2 | 3;
  participantPlayerIds: string[];
  npcOwners: string[];
  defenderPlayerId?: string;
  isActive: boolean;
}

/**
 * Returns the ordered list of sectors that will undergo combat resolution at the end of the round
 * (strictly descending by sectorNumber, matching checkAndTriggerCombat order).
 */
export function getUpcomingCombatQueue(state: GameState): UpcomingCombatItem[] {
  const resolvedIds = state.resolvedCombatSectorIds || [];
  const contestedSectorsDescending = state.sectors
    .filter(
      (sec) =>
        !resolvedIds.includes(sec.id) &&
        (hasUnresolvedFleetCombat(state, sec) || hasUnresolvedHostilePopulation(sec))
    )
    .sort((a, b) => b.sectorNumber - a.sectorNumber);

  return contestedSectorsDescending.map((sec) => {
    const isFleet = hasUnresolvedFleetCombat(state, sec);
    const activeSub =
      state.activeCombat?.sectorId === sec.id && state.activeCombat?.subsector
        ? state.activeCombat.subsector
        : getUnresolvedFleetCombatSubsector(state, sec);

    let ownerIds: string[] = [];
    if (isFleet) {
      if (sec.isNebula) {
        const subOwners = new Set<string>();
        for (const subIdx of [1, 2, 3] as const) {
          if (resolvedIds.includes(`${sec.id}_sub_${subIdx}`)) continue;
          const subShips = sec.ships.filter((s) => (s.subsector ?? 1) === subIdx);
          const owners = Array.from(new Set(subShips.map((s) => s.ownerId)));
          if (owners.length > 1 && !isDracoAncientPeacefulOnly(owners, state.players)) {
            for (const o of owners) subOwners.add(o);
          }
        }
        ownerIds = Array.from(subOwners);
      } else {
        ownerIds = Array.from(new Set(sec.ships.map((s) => s.ownerId)));
      }
    } else {
      ownerIds = Array.from(new Set(sec.ships.map((s) => s.ownerId)));
    }

    const participantPlayerIds = ownerIds.filter((id) => id.startsWith('player_'));
    const npcOwners = ownerIds.filter((id) => !id.startsWith('player_'));

    return {
      sectorId: sec.id,
      sectorNumber: sec.sectorNumber,
      sectorName: sec.name,
      kind: isFleet ? 'fleet' : 'bombardment',
      subsector: activeSub,
      participantPlayerIds,
      npcOwners,
      defenderPlayerId: sec.discOwner && sec.discOwner.startsWith('player_') ? sec.discOwner : undefined,
      isActive: state.activeCombat?.sectorId === sec.id,
    };
  });
}

/**
 * Counts how many upcoming or active combat engagements involve the given player
 * (either as a fleet combatant/bomber or as the defending sector owner).
 */
export function getPlayerUpcomingCombatCount(state: GameState, playerId?: string): number {
  if (!playerId) return 0;
  return getUpcomingCombatQueue(state).filter(
    (item) => item.participantPlayerIds.includes(playerId) || item.defenderPlayerId === playerId
  ).length;
}

export function checkAndTriggerCombat(state: GameState): void {
  // If a player still has a pending conquest, discovery, sector control, reputation draw, or destroyed population track choice, wait for resolution
  if (
    state.pendingCombatConquest ||
    state.pendingDiscovery ||
    state.pendingExploreControl ||
    state.pendingReputationDraw ||
    (state.pendingPopulationReturnChoices && state.pendingPopulationReturnChoices.length > 0) ||
    state.activeCombat
  ) {
    return;
  }

  if (!state.resolvedCombatSectorIds) {
    state.resolvedCombatSectorIds = [];
  }

  // 1. Resolve all contested sectors (fleet battles AND planetary bombardments) strictly in descending
  // Sector Number order (Rulebook pp. 20-21). Only move to the next lower sector once the current sector
  // is completely resolved. Peaceful coexistence (e.g. Draco + Ancients alone) is skipped.
  const contestedSectorsDescending = state.sectors
    .filter(
      (sec) =>
        !state.resolvedCombatSectorIds!.includes(sec.id) &&
        (hasUnresolvedFleetCombat(state, sec) || hasUnresolvedHostilePopulation(sec))
    )
    .sort((a, b) => b.sectorNumber - a.sectorNumber);

  if (contestedSectorsDescending.length > 0) {
    const sector = contestedSectorsDescending[0]!;
    if (hasUnresolvedFleetCombat(state, sector)) {
      let relevantShips = sector.ships;
      const activeSub = getUnresolvedFleetCombatSubsector(state, sector);
      if (sector.isNebula && activeSub) {
        relevantShips = sector.ships.filter((s) => (s.subsector ?? 1) === activeSub);
      }
      const distinctOwners = Array.from(new Set(relevantShips.map((s) => s.ownerId)));

    // Order owners by entry order (Rulebook page 20 & Bug 66):
    // "the person who last enter the system is the first attacker then attack the player who enter the system second last,
    // then the winner continue to attack the next player without repairing the ship. The player who control the sector is always consider the one who enter the system first."
    // Descendants of Draco faction ability:
    // "If other players enter a sector containing your ships and Ancients, they must fight you first. If they defeat your ships, they then fight the Ancients."
    // Note: Applies strictly to Ancients — NOT Guardians or GCDS.
    const dracoPlayerInSector = state.players.find(
      (p) => p.faction.id === 'descendants_of_draco' && distinctOwners.includes(p.id)
    );
    const hasAncientShips = distinctOwners.includes('ancient');

    const orderedOwners: string[] = [];
    if (dracoPlayerInSector && hasAncientShips) {
      // Ancients are placed before Draco so that in reverse entry order, Draco is fought first!
      orderedOwners.push('ancient');
      if (sector.discOwner && distinctOwners.includes(sector.discOwner) && !orderedOwners.includes(sector.discOwner)) {
        orderedOwners.push(sector.discOwner);
      }
      if (!orderedOwners.includes(dracoPlayerInSector.id)) {
        orderedOwners.push(dracoPlayerInSector.id);
      }
      for (const npc of ['guardian', 'gcds']) {
        if (distinctOwners.includes(npc) && !orderedOwners.includes(npc)) {
          orderedOwners.push(npc);
        }
      }
    } else {
      if (sector.discOwner && distinctOwners.includes(sector.discOwner)) {
        orderedOwners.push(sector.discOwner);
      }
      for (const npc of ['ancient', 'guardian', 'gcds']) {
        if (distinctOwners.includes(npc) && !orderedOwners.includes(npc)) {
          orderedOwners.push(npc);
        }
      }
    }

    for (const o of distinctOwners) {
      if (!orderedOwners.includes(o) && !(sector.playerEntryOrder || []).includes(o)) {
        orderedOwners.push(o);
      }
    }
    for (const o of (sector.playerEntryOrder || [])) {
      if (distinctOwners.includes(o) && !orderedOwners.includes(o)) {
        orderedOwners.push(o);
      }
    }

    let attackerOwnerId = orderedOwners[orderedOwners.length - 1];
    let defenderOwnerId = orderedOwners[orderedOwners.length - 2];

    // Draco does not battle Ancients (but DOES battle Guardians and GCDS normally).
    // If other players enter a sector containing Draco's ships and Ancients, they must fight Draco first!
    if (dracoPlayerInSector && hasAncientShips) {
      if (attackerOwnerId === 'ancient' || defenderOwnerId === 'ancient') {
        const nonDracoPlayerId = [attackerOwnerId, defenderOwnerId].find(
          (id) => id !== 'ancient' && id !== dracoPlayerInSector.id
        ) || orderedOwners.slice().reverse().find(
          (id) => id !== 'ancient' && id !== dracoPlayerInSector.id
        );
        if (nonDracoPlayerId) {
          attackerOwnerId = nonDracoPlayerId;
          defenderOwnerId = dracoPlayerInSector.id;
        }
      }
    } else if (
      attackerOwnerId &&
      defenderOwnerId &&
      ((attackerOwnerId === 'ancient' && coexistsPeacefullyWithNeutralAncients(state.players.find((p) => p.id === defenderOwnerId))) ||
       (defenderOwnerId === 'ancient' && coexistsPeacefullyWithNeutralAncients(state.players.find((p) => p.id === attackerOwnerId))))
    ) {
      const otherOpponent = orderedOwners
        .slice(0, orderedOwners.length - 2)
        .reverse()
        .find((o) => !(o === 'ancient' || coexistsPeacefullyWithNeutralAncients(state.players.find((p) => p.id === o))));
      if (otherOpponent) {
        defenderOwnerId = otherOpponent;
      }
    }

    const duelParticipants = [attackerOwnerId, defenderOwnerId].filter(Boolean) as string[];
    const combatUnits = buildCombatUnitsForSector(
      sector.isNebula ? { ...sector, ships: relevantShips } : sector,
      state.players,
      duelParticipants,
      state.neutralShipBlueprints,
      state.expansions
    );
    const hasMissiles = combatUnits.some((u) => u.weapons.some((w) => w.isMissile));
    const kuritaDelayedPlayerIds = duelParticipants.filter(
      (id) => state.players.find((p) => p.id === id)?.faction.id === 'kurita_prefecture'
    );
    const hasKuritaFirstShotDelay =
      kuritaDelayedPlayerIds.length > 0 && kuritaDelayedPlayerIds.length < duelParticipants.length;
    const hasInitialMissiles = hasKuritaFirstShotDelay
      ? combatUnits.some(
          (u) => !kuritaDelayedPlayerIds.includes(u.ownerId) && u.weapons.some((w) => w.isMissile)
        )
      : hasMissiles;

      const plannedAutoResolveIds = duelParticipants.filter(
        (id) => getEffectiveCombatPlan(state, id, sector.id).autoResolve
      );
      state.activeCombat = {
        sectorId: sector.id,
        subsector: activeSub,
        attackerOwnerId,
        defenderOwnerId: defenderOwnerId || getSectorDefenderOwnerId(sector, state.players),
        participatingPlayerIds: duelParticipants,
        roundNumber: 1,
        stage: hasInitialMissiles ? 'missile' : 'regular',
        initiativeOrder: [],
        currentTurnIndex: 0,
        lastRolls: [],
        retreatDeclared: {},
        missileFiredShipIds: [],
        roundActedGroupKeys: [],
        kuritaDelayedPlayerIds: hasKuritaFirstShotDelay ? kuritaDelayedPlayerIds : undefined,
        autoResolvePlayerIds: plannedAutoResolveIds.length > 0 ? plannedAutoResolveIds : undefined,
      };
      state.phase = 'COMBAT_PHASE';
      return;
    }

    // Unopposed hostile population / sector control bombardment at this sector
    state.resolvedCombatSectorIds!.push(sector.id);
    const attackerId = sector.ships.find((s) => s.ownerId.startsWith('player_'))?.ownerId;
    state.phase = 'COMBAT_PHASE';
    resolveAttackingPopulationAndConquest(state, sector, attackerId);
    if (state.pendingCombatConquest) {
      return;
    }
    // If no conquest was pending (e.g. cubes survived), continue processing remaining sectors
    checkAndTriggerCombat(state);
    return;
  }

  // 3. Uncontested Discovery Tiles (Rulebook page 21)
  for (const sec of state.sectors) {
    if (sec.isNebula) continue;
    if (sec.discoveryTile && !sec.discoveryClaimed) {
      const shipOwners = Array.from(new Set(sec.ships.map((s) => s.ownerId))).filter(
        (id) => id.startsWith('player_')
      );
      const hasHostiles = sec.ships.some((s) => !s.ownerId.startsWith('player_'));

      // Descendants of Draco FAQ Special Case:
      // If a sector is controlled by Descendants of Draco, and Draco retained control
      // (their population survived the attack), but the Ancients guarding the discovery tile were destroyed,
      // the Discovery Tile goes to Draco because Draco controls the hex!
      const controller = sec.discOwner ? state.players.find((p) => p.id === sec.discOwner) : undefined;
      const isDracoControlled = controller && controller.faction.id === 'descendants_of_draco';

      if (isDracoControlled && !hasHostiles) {
        state.pendingDiscovery = buildPendingDiscoveryForPlayer(
          state.discoveryBag,
          controller,
          sec.id,
          sec.discoveryTile,
          false
        );
        state.log.unshift({
          id: `log_${Date.now()}_claim_draco_${sec.sectorNumber}`,
          timestamp: Date.now(),
          round: state.round,
          phase: 'COMBAT_PHASE',
          message: `✨ Descendants of Draco (${controller.name}) retained control of Sector ${sec.sectorNumber} and claimed Discovery Tile "${state.pendingDiscovery.discovery.name}" now that the guarding Ancients have been destroyed!`,
          type: 'system',
        });
        return;
      }

      if (shipOwners.length === 1 && !hasHostiles) {
        const pClaimant = state.players.find((p) => p.id === shipOwners[0]!);
        state.pendingDiscovery = pClaimant
          ? buildPendingDiscoveryForPlayer(state.discoveryBag, pClaimant, sec.id, sec.discoveryTile, false)
          : {
              sectorId: sec.id,
              discovery: sec.discoveryTile,
              playerId: shipOwners[0]!,
            };
        state.log.unshift({
          id: `log_${Date.now()}_claim_${sec.sectorNumber}`,
          timestamp: Date.now(),
          round: state.round,
          phase: 'COMBAT_PHASE',
          message: `✨ ${pClaimant?.name || shipOwners[0]} uncovered Ancient Discovery Cache "${state.pendingDiscovery.discovery.name}" in Sector ${sec.sectorNumber}! Awaiting commander's decision...`,
          type: 'system',
        });
        return;
      }
    }
  }

  // 3b. Conquest of Uncontrolled Sectors with Ships (Official Rules page 21)
  // At the end of the Combat Phase, a player may conquer an uncontrolled sector where they have ships and no hostiles
  const unconqueredSectors = state.sectors
    .filter((sec) => {
      if (sec.isNebula) return false;
      if (state.resolvedCombatSectorIds!.includes(sec.id)) return false;
      if (sec.discOwner) return false; // Already controlled
      const playerShipOwners = Array.from(new Set(sec.ships.map((s) => s.ownerId))).filter(
        (id) => id.startsWith('player_')
      );
      if (playerShipOwners.length !== 1) return false; // Exactly one player has ships here
      const solePlayerId = playerShipOwners[0]!;
      const solePlayer = state.players.find((p) => p.id === solePlayerId);
      if (!solePlayer || solePlayer.isEliminated) return false;

      // Check if there are any hostile ships
      const isDraco = solePlayer.faction.id === 'descendants_of_draco';
      const hasHostiles = sec.ships.some((s) => {
        if (s.ownerId === solePlayerId) return false;
        if (isDraco && s.ownerId === 'ancient') return false;
        return true;
      });
      if (hasHostiles) return false;

      // Check if there are any hostile population cubes
      const hasOpponentCubes = sec.planets.some(
        (p) => p.colonizedBy && p.colonizedBy !== solePlayerId
      );
      if (hasOpponentCubes) return false;

      return true;
    })
    .sort((a, b) => b.sectorNumber - a.sectorNumber);

  if (unconqueredSectors.length > 0) {
    const sector = unconqueredSectors[0]!;
    state.resolvedCombatSectorIds!.push(sector.id);
    const winnerId = sector.ships.find((s) => s.ownerId.startsWith('player_'))!.ownerId;
    state.phase = 'COMBAT_PHASE';
    let discoveryToClaim = sector.discoveryTile && !sector.discoveryClaimed ? sector.discoveryTile : undefined;
    if (!discoveryToClaim && sector.hasDiscovery && !sector.discoveryClaimed && state.discoveryBag && state.discoveryBag.length > 0) {
      sector.discoveryTile = state.discoveryBag.pop();
      discoveryToClaim = sector.discoveryTile;
    }
    state.pendingCombatConquest = {
      sectorId: sector.id,
      winnerPlayerId: winnerId,
      discoveryToClaim,
      canClaimInfluence: true,
    };
    return;
  }

  // 4. Repair damage on all ships across the galaxy (Rulebook page 21)
  for (const sec of state.sectors) {
    for (const ship of sec.ships) {
      ship.damage = 0;
    }
  }

  // 5. Nebula Discovery Tile claims at end of Combat Phase (Rulebook page 4)
  for (const sec of state.sectors) {
    if (sec.isNebula && sec.subsectors) {
      for (const sub of sec.subsectors) {
        if (sub.discoveryTile) {
          const shipsInSub = sec.ships.filter((s) => (s.subsector ?? 1) === sub.subsectorIndex);
          const friendlyOwners = Array.from(new Set(shipsInSub.filter((s) => s.ownerId.startsWith('player_')).map((s) => s.ownerId)));
          const hasHostiles = shipsInSub.some((s) => s.ownerId === 'ancient' || s.ownerId === 'gcds' || s.ownerId === 'guardian') || friendlyOwners.length > 1;
          if (friendlyOwners.length === 1 && !hasHostiles) {
            const claimantId = friendlyOwners[0]!;
            const pClaimant = state.players.find((p) => p.id === claimantId);
            const disc = sub.discoveryTile;
            sub.discoveryTile = null;
            enqueuePendingDiscovery(
              state,
              pClaimant
                ? buildPendingDiscoveryForPlayer(state.discoveryBag, pClaimant, sec.id, disc, false)
                : {
                    sectorId: sec.id,
                    discovery: disc,
                    playerId: claimantId,
                  }
            );
            state.log.unshift({
              id: `log_${Date.now()}_nebula_claim_${sec.sectorNumber}_sub${sub.subsectorIndex}`,
              timestamp: Date.now(),
              round: state.round,
              phase: 'COMBAT_PHASE',
              message: `🌌 Commander ${claimantId} secured Subsector ${sub.subsectorIndex} in Nebula ${sec.sectorNumber} and claimed the Discovery Tile!`,
              type: 'system',
            });
            return;
          }
        }
      }
    }
  }

  // Check if any player lost all board presence (0 controlled sectors & 0 ships) before Upkeep
  checkAndApplyPlayerEliminations(state);
  if (checkLastSurvivorGameOver(state)) {
    return;
  }

  if (state.pendingAmbassadorCubeReturns && state.pendingAmbassadorCubeReturns.length > 0) {
    return;
  }

  // If no combat or hostile sector remaining, advance to UPKEEP_PHASE
  transitionToUpkeep(state);
}

export function getColonizablePlanetsForPlayer(
  state: GameState,
  playerId: string
): { sectorId: string; planetIndex: number }[] {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.isEliminated || player.colonyShips.ready <= 0) return [];

  const isTechnoMages = player.faction.id === 'techno_mages';
  const colonizable: { sectorId: string; planetIndex: number }[] = [];
  for (const sector of state.sectors) {
    if (sector.discOwner !== playerId) continue;
    if (state.phase === 'UPKEEP_PHASE' && hasOpponentShipsForUpkeepColonize(sector, player)) continue;
    for (let i = 0; i < sector.planets.length; i++) {
      const planet = sector.planets[i];
      if (planet.colonizedBy) continue;
      // Check advanced requirement (Techno-Mages may populate without tech for 2 Colony Ships)
      if (planet.isAdvanced) {
        const hasAdvTech = playerHasAdvancedPlanetTech(player, planet);
        if (!hasAdvTech) {
          if (!isTechnoMages || player.colonyShips.ready < 2) continue;
        }
      }
      // Check population cubes available
      const res = planet.resource;
      if (res === 'any' || planet.isOrbital) {
        if (
          player.population.money.cubesOnBoard > 0 ||
          player.population.science.cubesOnBoard > 0 ||
          player.population.material.cubesOnBoard > 0
        ) {
          colonizable.push({ sectorId: sector.id, planetIndex: i });
        }
      } else {
        if (player.population[res as 'money' | 'science' | 'material']?.cubesOnBoard > 0) {
          colonizable.push({ sectorId: sector.id, planetIndex: i });
        }
      }
    }
  }
  return colonizable;
}

export function transitionToUpkeep(state: GameState, immediate: boolean = false): void {
  cleanupTechnoMagicUpgrades(state);
  state.phase = 'UPKEEP_PHASE';
  state.upkeepReadyPlayers = {};

  const playersWithChance = state.players.filter(
    (p) => !p.isEliminated && getColonizablePlanetsForPlayer(state, p.id).length > 0
  );

  if (immediate || playersWithChance.length === 0) {
    executeUpkeepCalculations(state);
    return;
  }

  // Pre-ready any players who have no colonizable spots so only players with chances need to ready
  for (const p of state.players) {
    if (p.isEliminated || getColonizablePlanetsForPlayer(state, p.id).length === 0) {
      state.upkeepReadyPlayers[p.id] = true;
    } else {
      state.upkeepReadyPlayers[p.id] = false;
    }
  }

  // Set activePlayerIndex to the first unready player for turn-taking
  const firstUnreadyIdx = state.players.findIndex(
    (p) => !p.isEliminated && !state.upkeepReadyPlayers?.[p.id]
  );
  if (firstUnreadyIdx !== -1) {
    state.activePlayerIndex = firstUnreadyIdx;
  }

  state.log.unshift({
    id: `log_${Date.now()}_upkeep_colonization`,
    timestamp: Date.now(),
    round: state.round,
    phase: 'UPKEEP_PHASE',
    message: `🌱 PRE-UPKEEP COLONIZATION: Commanders may place population cubes with ready Colony Ships before income is calculated.`,
    type: 'system',
  });
}

export function executeUpkeepCalculations(state: GameState): void {
  state.upkeepReadyPlayers = undefined;
  flushPendingAmbassadorCubeReturns(state);

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i]!;
    if (p.isEliminated) continue;

    // 1. Add round Money production and deduct Upkeep
    const moneyIncome = getIncomeForTrack(p.population.money.cubesOnBoard);
    const upkeep = getUpkeepForDiscs(p.influenceTrack.discsOnTrack);
    p.resources.money += moneyIncome - upkeep;
    state.log.unshift({
      id: `log_${Date.now()}_upkeep_${p.id}`,
      timestamp: Date.now(),
      round: state.round,
      phase: 'UPKEEP_PHASE',
      playerId: p.id,
      message: `💰 UPKEEP: ${p.name} earned ${moneyIncome} Credits income, paid ${upkeep} Upkeep (Net: ${moneyIncome - upkeep >= 0 ? '+' : ''}${moneyIncome - upkeep}, Treasury: ${p.resources.money}).`,
      type: 'economy',
    });
  }

  // Check if any player entered tactical bankruptcy (colony ships refresh only once in Cleanup after bankruptcy clears)
  checkNextBankruptcyOrCleanup(state);
}

export function canPlayerResign(
  state: GameState,
  playerId?: string | null
): { allowed: boolean; reason?: string } {
  if (!playerId) {
    return { allowed: false, reason: 'No active player seat.' };
  }
  if (state.phase !== 'ACTION_PHASE') {
    return { allowed: false, reason: 'You can only resign during the Action Phase.' };
  }
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.isEliminated) {
    return { allowed: false, reason: 'Player is not active in this game.' };
  }
  if (state.players[state.activePlayerIndex]?.id !== player.id) {
    return { allowed: false, reason: 'You can only resign on your own turn.' };
  }
  if (
    state.activeCombat ||
    state.pendingExplore ||
    state.pendingExploreControl ||
    state.pendingDiscovery ||
    (state.pendingExploreActivations && state.pendingExploreActivations > 0) ||
    state.pendingCombatConquest ||
    state.pendingReputationDraw ||
    state.pendingArtifactReward ||
    state.pendingBankruptcy ||
    state.pendingActionConfirmation ||
    state.pendingDiplomacyProposal ||
    (state.pendingPopulationReturnChoices && state.pendingPopulationReturnChoices.length > 0) ||
    (state.pendingAmbassadorCubeReturns && state.pendingAmbassadorCubeReturns.length > 0)
  ) {
    return { allowed: false, reason: 'Finish all pending prompts or confirmations before resigning.' };
  }
  return { allowed: true };
}

export function eliminatePlayerFromGame(
  state: GameState,
  target: PlayerState,
  logMessage: string,
  logType: 'economy' | 'combat' = 'economy'
): void {
  // Compute next living active player BEFORE clearEliminatedTurnState strips target.id from state.turnOrder
  // (otherwise turnOrder.indexOf(target.id) returns -1, defaulting to 0 and accidentally skipping the next player).
  const wasActiveTurn =
    state.phase === 'ACTION_PHASE' && state.players[state.activePlayerIndex]?.id === target.id;
  const preComputedNextActiveIdx = wasActiveTurn ? getNextActivePlayerIndex(state) : -1;

  clearEliminatedTurnState(state, target);
  target.resources.money = 0;

  if (state.players[state.firstPlayerIndex]?.id === target.id) {
    const firstLiving = state.players.findIndex((p) => !p.isEliminated);
    if (firstLiving !== -1) {
      state.firstPlayerIndex = firstLiving;
    }
  }
  if (wasActiveTurn) {
    if (
      preComputedNextActiveIdx !== -1 &&
      state.players[preComputedNextActiveIdx] &&
      !state.players[preComputedNextActiveIdx]!.isEliminated &&
      state.players[preComputedNextActiveIdx]!.id !== target.id
    ) {
      state.activePlayerIndex = preComputedNextActiveIdx;
    } else {
      const firstLiving = state.players.findIndex((p) => !p.isEliminated);
      if (firstLiving !== -1) {
        state.activePlayerIndex = firstLiving;
      }
    }
  }

  for (const sec of state.sectors) {
    sec.ships = sec.ships.filter((s) => s.ownerId !== target.id);
    if (sec.playerEntryOrder) {
      sec.playerEntryOrder = sec.playerEntryOrder.filter((id) => id !== target.id);
    }
    if (sec.discOwner === target.id) {
      sec.discOwner = undefined;
      if (sec.structures) {
        if (sec.structures.orbital) sec.structures.orbital = false;
        if (sec.structures.monolith) sec.structures.monolith = false;
      }
      if (sec.hasMonolith) sec.hasMonolith = false;
      if (sec.isPulsar) {
        sec.pulsarSlot = undefined;
        if (state.galacticEvents?.pulsars?.[sec.id]) {
          delete state.galacticEvents.pulsars[sec.id];
        }
      }
    }
    if (sec.shrineOwner === target.id) {
      sec.shrineOwner = undefined;
    }
    for (const pl of sec.planets) {
      if (pl.colonizedBy === target.id) {
        pl.colonizedBy = undefined;
        pl.colonizedResource = undefined;
      }
      if (pl.shrineOwner === target.id) {
        pl.shrineOwner = undefined;
      }
    }
  }
  if (state.galacticEvents?.blackHoleDelayedShips?.length) {
    state.galacticEvents.blackHoleDelayedShips = state.galacticEvents.blackHoleDelayedShips.filter(
      (b) => b.ownerId !== target.id
    );
  }
  if (state.pendingActionConfirmation?.playerId === target.id) {
    state.pendingActionConfirmation = null;
  }

  if (
    state.pendingDiplomacyProposal &&
    (state.pendingDiplomacyProposal.initiatorId === target.id ||
      state.pendingDiplomacyProposal.targetId === target.id)
  ) {
    state.pendingDiplomacyProposal = null;
  }
  if (state.pendingBankruptcy?.playerId === target.id) {
    state.pendingBankruptcy = null;
  }
  if (state.upkeepReadyPlayers) {
    state.upkeepReadyPlayers[target.id] = true;
  }
  if (state.pendingPopulationReturnChoices) {
    const remainingPop = state.pendingPopulationReturnChoices.filter((c) => c.playerId !== target.id);
    state.pendingPopulationReturnChoices = remainingPop.length > 0 ? remainingPop : null;
  }
  if (state.pendingAmbassadorCubeReturns) {
    const remainingAmb = state.pendingAmbassadorCubeReturns.filter((c) => c.playerId !== target.id);
    state.pendingAmbassadorCubeReturns = remainingAmb.length > 0 ? remainingAmb : null;
  }

  // Dissolve active diplomatic relations and return surviving allies' cubes without issuing a Traitor Tile
  for (const ally of state.players) {
    if (ally.id === target.id) continue;
    const hadTile = Boolean(ally.ambassadorTiles?.includes(target.id));
    if (hadTile) {
      ally.ambassadorTiles = (ally.ambassadorTiles || []).filter((id) => id !== target.id);
    }
    const preferred = ally.ambassadorCubes?.[target.id];
    if (ally.ambassadorCubes && target.id in ally.ambassadorCubes) {
      delete ally.ambassadorCubes[target.id];
    }
    if (hadTile && !ally.isEliminated) {
      const openTrack = findOpenPopulationTrack(ally, preferred);
      if (openTrack) {
        const alreadyQueued = state.pendingAmbassadorCubeReturns?.some(
          (r) => r.playerId === ally.id && r.formerAllyId === target.id
        );
        if (!alreadyQueued) {
          state.pendingAmbassadorCubeReturns = [
            ...(state.pendingAmbassadorCubeReturns || []),
            {
              playerId: ally.id,
              formerAllyId: target.id,
              formerAllyName: target.name,
              preferredTrack: preferred,
              reason: 'elimination',
            },
          ];
        }
      }
      state.log.unshift({
        id: `log_${Date.now()}_amb_dissolved_${ally.id}_${target.id}`,
        timestamp: Date.now(),
        round: state.round,
        phase: state.phase,
        playerId: ally.id,
        message: `🤝 Diplomatic pact with ${target.name} ended due to civilization collapse — ${ally.name} must return their Ambassador cube without Traitor penalty.`,
        type: 'action',
      });
    }
  }
  target.ambassadorTiles = [];
  target.ambassadorCubes = {};

  // Official Eclipse: Second Dawn rule — eliminated players count their VP immediately
  // (including Reputation Tiles, which stay out of the bag & are now scored/known).
  target.eliminatedScoreBreakdown = computePlayerScoreBreakdown(state, target);

  state.log.unshift({
    id: `log_${Date.now()}_eliminated_${target.id}`,
    timestamp: Date.now(),
    round: state.round,
    phase: state.phase,
    playerId: target.id,
    message: logMessage,
    type: logType,
  });
}

export function checkAndApplyPlayerEliminations(state: GameState): PlayerState[] {
  if (state.phase === 'DRAFT_PHASE' || state.phase === 'GAME_OVER' || state.activeCombat) {
    return [];
  }
  const eliminatedNow: PlayerState[] = [];
  for (const p of state.players) {
    if (p.isEliminated) continue;
    const hasControlledSector = state.sectors.some((s) => s.discOwner === p.id);
    const hasShipsOnBoard = state.sectors.some((s) => s.ships.some((sh) => sh.ownerId === p.id));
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
      eliminatePlayerFromGame(
        state,
        p,
        `🚨 CIVILIZATION COLLAPSE: ${p.name} has no controlled sectors or ships remaining and is ELIMINATED from the galaxy!`,
        'combat'
      );
      eliminatedNow.push(p);
    }
  }
  return eliminatedNow;
}

export function checkLastSurvivorGameOver(state: GameState): boolean {
  if (state.players.length <= 1 || state.phase === 'DRAFT_PHASE' || state.phase === 'GAME_OVER') {
    return false;
  }
  if (
    state.activeCombat ||
    state.pendingCombatConquest ||
    state.pendingDiscovery ||
    state.pendingReputationDraw ||
    state.pendingBankruptcy ||
    (state.pendingPopulationReturnChoices && state.pendingPopulationReturnChoices.length > 0)
  ) {
    return false;
  }

  const survivors = state.players.filter((p) => !p.isEliminated);
  if (survivors.length <= 1) {
    state.pendingAmbassadorCubeReturns = null;
    state.phase = 'GAME_OVER';
    state.log.unshift({
      id: `log_${Date.now()}_last_survivor`,
      timestamp: Date.now(),
      round: state.round,
      phase: 'GAME_OVER',
      playerId: survivors[0]?.id,
      message: survivors[0]
        ? `🏆 GALACTIC VICTORY: ${survivors[0].name} is the last remaining civilization in the galaxy!`
        : '🏆 GALACTIC VICTORY: All civilizations collapsed!',
      type: 'system',
    });
    calculateFinalScores(state);
    return true;
  }
  return false;
}

export function checkNextBankruptcyOrCleanup(state: GameState): void {
  const bankruptPlayer = state.players.find(
    (p) => !p.isEliminated && p.resources.money < 0
  );

  if (bankruptPlayer) {
    const controlledSectors = state.sectors.filter(
      (s) => s.discOwner === bankruptPlayer.id
    );

    if (controlledSectors.length > 0) {
      state.pendingBankruptcy = {
        playerId: bankruptPlayer.id,
        deficit: Math.abs(bankruptPlayer.resources.money),
      };
      state.log.unshift({
        id: `log_${Date.now()}_bankrupt_${bankruptPlayer.id}`,
        timestamp: Date.now(),
        round: state.round,
        phase: 'UPKEEP_PHASE',
        playerId: bankruptPlayer.id,
        message: `⚠️ TACTICAL BANKRUPTCY: ${bankruptPlayer.name} has a budget deficit of ${Math.abs(bankruptPlayer.resources.money)} Credits! Must abandon controlled sectors to balance the budget.`,
        type: 'economy',
      });
      return;
    } else {
      // Deficit persists after abandoning all sectors -> eliminate player immediately!
      eliminatePlayerFromGame(
        state,
        bankruptPlayer,
        `🚨 CIVILIZATION COLLAPSE: ${bankruptPlayer.name} has no sectors remaining to abandon and is ELIMINATED from the galaxy!`,
        'economy'
      );

      checkNextBankruptcyOrCleanup(state);
      return;
    }
  }

  state.pendingBankruptcy = null;

  checkAndApplyPlayerEliminations(state);
  if (checkLastSurvivorGameOver(state)) {
    return;
  }

  if (state.pendingAmbassadorCubeReturns && state.pendingAmbassadorCubeReturns.length > 0) {
    return;
  }

  // Official Eclipse Upkeep Sequence: Science and Materials production are collected
  // AFTER all budget deficits and bankruptcy/sector abandonments are resolved!
  for (const p of state.players) {
    if (p.isEliminated) continue;
    const scienceIncome = getIncomeForTrack(p.population.science.cubesOnBoard);
    const materialsIncome = getIncomeForTrack(p.population.material.cubesOnBoard);
    p.resources.science += scienceIncome;
    p.resources.materials += materialsIncome;
    state.log.unshift({
      id: `log_${Date.now()}_prod_${p.id}`,
      timestamp: Date.now(),
      round: state.round,
      phase: 'UPKEEP_PHASE',
      playerId: p.id,
      message: `🔬 PRODUCTION: ${p.name} collected +${scienceIncome} Science (Total: ${p.resources.science}) and +${materialsIncome} Materials (Total: ${p.resources.materials}).`,
      type: 'economy',
    });
  }

  transitionToCleanup(state);
}

export function transitionToCleanup(state: GameState): void {
  state.phase = 'CLEANUP_PHASE';

  // Galactic Events: Supernova Instability Check at beginning of Cleanup Phase
  for (const sec of state.sectors) {
    if (sec.isSupernova && !sec.isSupernovaExploded) {
      const controllingPlayer = state.players.find((p) => p.id === sec.discOwner);
      const res = evaluateSupernovaStability(controllingPlayer, state.round);
      if (!state.galacticEvents) {
        state.galacticEvents = createGalacticEventsState();
      }
      state.galacticEvents.supernovas[sec.id] = {
        isExploded: res.exploded,
        lastCheck: {
          round: state.round,
          dice: res.dice,
          techBonus: res.techBonus,
          sum: res.sum,
          exploded: res.exploded,
        },
      };

      if (res.exploded) {
        sec.isSupernovaExploded = true;
        sec.wormholes = [false, false, false, false, false, false];
        sec.ships = [];
        sec.structures = {};
        if (sec.discOwner && controllingPlayer) {
          controllingPlayer.influenceTrack.discsOnTrack += 1;
          sec.discOwner = undefined;
        }
        for (const pl of sec.planets) {
          if (pl.colonizedBy) {
            const cp = state.players.find((p) => p.id === pl.colonizedBy);
            if (cp) {
              const resType = pl.colonizedResource || (pl.resource === 'any' ? 'money' : pl.resource);
              if (resType === 'money') cp.population.money.cubesOnBoard = Math.min(11, cp.population.money.cubesOnBoard + 1);
              else if (resType === 'science') cp.population.science.cubesOnBoard = Math.min(11, cp.population.science.cubesOnBoard + 1);
              else if (resType === 'material') cp.population.material.cubesOnBoard = Math.min(11, cp.population.material.cubesOnBoard + 1);
            }
            pl.colonizedBy = undefined;
            pl.colonizedResource = undefined;
          }
        }
        sec.planets = [];
        sec.victoryPoints = 0;
        sec.hasArtifact = false;
        sec.hasDiscovery = false;
        sec.discoveryTile = undefined;
        state.log.unshift({
          id: `log_${Date.now()}_supernova_exploded_${sec.sectorNumber}`,
          timestamp: Date.now(),
          round: state.round,
          phase: 'CLEANUP_PHASE',
          message: `💥 SUPERNOVA EXPLOSION! Supernova Sector ${sec.sectorNumber} (${sec.name}) rolled [${res.dice[0]}, ${res.dice[1]}] + Tech ${res.techBonus} = ${res.sum} < Round ${state.round}! The star went supernova and obliterated all ships, structures, and populations!`,
          type: 'system',
        });
      } else {
        state.log.unshift({
          id: `log_${Date.now()}_supernova_stable_${sec.sectorNumber}`,
          timestamp: Date.now(),
          round: state.round,
          phase: 'CLEANUP_PHASE',
          message: `🌟 Supernova Sector ${sec.sectorNumber} (${sec.name}) remains stable for Round ${state.round} (Dice [${res.dice[0]}, ${res.dice[1]}] + Tech ${res.techBonus} = ${res.sum} >= Round ${state.round}).`,
          type: 'system',
        });
      }
    }
  }

  // Galactic Events: Reset pulsars
  if (state.galacticEvents?.pulsars) {
    for (const pid of Object.keys(state.galacticEvents.pulsars)) {
      state.galacticEvents.pulsars[pid].activatedThisRound = false;
    }
  }

  // Galactic Events: Delayed Black Hole ships emerging or remaining (Bug 145)
  if (state.galacticEvents?.blackHoleDelayedShips) {
    const remaining: BlackHoleDelayedShip[] = [];
    for (const ship of state.galacticEvents.blackHoleDelayedShips) {
      if (ship.returnRound <= state.round) {
        // Automatically return any unreturned ship to the best legal sector instead of discarding it!
        const legalSectors = getLegalBlackHoleReturnSectors(ship.blackHoleSectorNumber, state.sectors);
        const ownerPlayer = state.players.find((p) => p.id === ship.ownerId);
        const ownerName = ownerPlayer ? ownerPlayer.name : ship.ownerId;
        const targetSec =
          legalSectors.find((s) => s.discOwner === ship.ownerId) ||
          legalSectors.find((s) => s.ships.some((sh) => sh.ownerId === ship.ownerId)) ||
          legalSectors[0];

        if (targetSec) {
          targetSec.ships.push({
            id: ship.shipId,
            ownerId: ship.ownerId,
            type: ship.shipType,
            damage: ship.damage || 0,
          });
          state.log.unshift({
            id: `log_${Date.now()}_bh_returned_${ship.shipId}`,
            timestamp: Date.now(),
            round: state.round,
            phase: 'CLEANUP_PHASE',
            message: `🌀 ${ownerName}'s ${ship.shipType.toUpperCase()} emerged from Black Hole ${ship.blackHoleSectorNumber} spacetime anomaly and returned to Sector ${targetSec.sectorNumber}!`,
            type: 'system',
          });
        } else {
          // If no legal sector exists, return to reserve
          state.log.unshift({
            id: `log_${Date.now()}_bh_lost_${ship.shipId}`,
            timestamp: Date.now(),
            round: state.round,
            phase: 'CLEANUP_PHASE',
            message: `⚠️ Commander ${ownerName}'s ${ship.shipType} could not find a legal return sector from Black Hole ${ship.blackHoleSectorNumber} and returned to reserve.`,
            type: 'system',
          });
        }
      } else {
        remaining.push(ship);
      }
    }
    state.galacticEvents.blackHoleDelayedShips = remaining;
  }

  checkAndApplyPlayerEliminations(state);
  if (checkLastSurvivorGameOver(state)) {
    return;
  }

  if (state.round >= state.maxRounds) {
    state.phase = 'GAME_OVER';
    calculateFinalScores(state);
    return;
  }

  const previousRoundPassedPlayerIds = [...(state.passedPlayerIds || [])];

  // Advance round
  state.round += 1;
  state.phase = 'ACTION_PHASE';
  state.passedPlayerIds = [];
  state.firstPlayerPassedThisRound = undefined;
  state.consecutivePasses = 0;
  state.resolvedCombatSectorIds = [];
  state.combatPlans = undefined;
  state.log.unshift({
    id: `log_${Date.now()}_round_${state.round}`,
    timestamp: Date.now(),
    round: state.round,
    phase: 'ACTION_PHASE',
    message: `🚀 ROUND ${state.round} has begun! Action Phase is now active. Influence discs refreshed.`,
    type: 'system',
  });

  flushPendingPopulationReturnChoices(state);

  // Reset players action discs and passing status
  for (const player of state.players) {
    if (player.isEliminated) {
      clearEliminatedTurnState(state, player);
      continue;
    }
    player.hasPassed = false;
    player.autoPassReactions = false;
    player.forceAutoPassReactions = false;
    player.passInAdvance = false;
    // Discs used on actions return to the influence track!
    // Discs placed on sectors remain on sectors.
    const sectorsClaimed = state.sectors.filter((s) => s.discOwner === player.id).length;
    player.influenceTrack.discsOnTrack = Math.max(0, player.influenceTrack.totalDiscs - sectorsClaimed);
    player.actionsTakenThisRound = 0;
    // Turn all colony ships face up (refresh) during cleanup phase
    player.colonyShips.ready = player.colonyShips.total;
    // Return population cubes from the casualty graveyard back to the player board tracks
    if (player.graveyardCubes) {
      player.population.money.cubesOnBoard = Math.min(11, player.population.money.cubesOnBoard + (player.graveyardCubes.money || 0));
      player.population.science.cubesOnBoard = Math.min(11, player.population.science.cubesOnBoard + (player.graveyardCubes.science || 0));
      player.population.material.cubesOnBoard = Math.min(11, player.population.material.cubesOnBoard + (player.graveyardCubes.material || 0));
      player.graveyardCubes = { money: 0, science: 0, material: 0 };
    }
  }

  // Official Cleanup: Replenish tech supply from bag
  // Draw until (playerCount + 3) regular tiles are drawn (rare tiles do not count towards the limit)
  const { drawn: newTechs, remainingBag, regularDrawn, rareDrawn } = drawTechTilesForRound(
    state.techBag,
    state.players.length
  );
  state.techSupply.push(...newTechs);
  state.techBag = remainingBag;
  const drawnNames = newTechs.map((t) => t.name).join(', ');
  const drawnDetail = drawnNames ? `: ${drawnNames}.` : '.';
  state.log.unshift({
    id: `log_${Date.now()}_tech_replenish`,
    timestamp: Date.now(),
    round: state.round,
    phase: 'CLEANUP_PHASE',
    message: `Tech Tray replenished: ${regularDrawn} regular and ${rareDrawn} rare tiles added (${state.techBag.length} left in bag)${drawnDetail}`,
    type: 'system',
  });

  if (state.expansions?.includes('turn_order')) {
    const newTurnOrder: string[] = [];
    // 1. Players in ascending Next Turn Order Tile sequence (the order they passed)
    for (const pid of previousRoundPassedPlayerIds) {
      const pl = state.players.find((p) => p.id === pid);
      if (pl && !pl.isEliminated && !newTurnOrder.includes(pid)) {
        newTurnOrder.push(pid);
      }
    }
    // 2. Any active players from previous turnOrder who didn't pass (fallback)
    for (const pid of state.turnOrder || []) {
      const pl = state.players.find((p) => p.id === pid);
      if (pl && !pl.isEliminated && !newTurnOrder.includes(pid)) {
        newTurnOrder.push(pid);
      }
    }
    // 3. Any active players in state.players
    for (const pl of state.players) {
      if (!pl.isEliminated && !newTurnOrder.includes(pl.id)) {
        newTurnOrder.push(pl.id);
      }
    }

    if (newTurnOrder.length > 0) {
      state.turnOrder = newTurnOrder;
      const firstPlayerId = newTurnOrder[0];
      const firstIdx = state.players.findIndex((p) => p.id === firstPlayerId);
      state.firstPlayerIndex = firstIdx !== -1 ? firstIdx : 0;
      state.activePlayerIndex = state.firstPlayerIndex;

      const orderNames = newTurnOrder
        .map((pid) => state.players.find((p) => p.id === pid)?.name || pid)
        .join(' ➔ ');
      state.log.unshift({
        id: `log_${Date.now()}_turn_order_round_${state.round}`,
        timestamp: Date.now(),
        round: state.round,
        phase: 'ACTION_PHASE',
        message: `Turn Order Track updated for Round ${state.round}: ${orderNames}`,
        type: 'system',
      });
    }
    for (const p of state.players) p.isFirstPasser = false;
  } else {
    // Base game: first passer becomes first player, rotation is clockwise around the galaxy
    const firstPasserIndex = state.players.findIndex((p) => p.isFirstPasser && !p.isEliminated);
    if (firstPasserIndex !== -1) {
      state.firstPlayerIndex = firstPasserIndex;
      state.activePlayerIndex = firstPasserIndex;
    } else if (state.players[state.firstPlayerIndex]?.isEliminated) {
      const nextFirstIdx = state.players.findIndex((p) => !p.isEliminated);
      if (nextFirstIdx !== -1) {
        state.firstPlayerIndex = nextFirstIdx;
        state.activePlayerIndex = nextFirstIdx;
      }
    }
    for (const p of state.players) p.isFirstPasser = false;
    if (state.players[state.activePlayerIndex]?.isEliminated) {
      state.activePlayerIndex = getNextActivePlayerIndex(state);
    }
    // Update base game turnOrder clockwise from firstPlayerIndex.
    // For Warped Universe, always use geometric homeworld angles so existing pre-fix games self-heal;
    // in standard draft mode, sort by assignedPositions rather than state.players array order.
    const startIdx = state.firstPlayerIndex >= 0 ? state.firstPlayerIndex : 0;
    const firstPlayerId = state.players[startIdx]?.id;
    const warpedRing = getClockwiseWarpedPlayerRing(state);
    const assignedPositions = state.factionDraft?.assignedPositions;
    let baseTurnOrder: string[];
    if (warpedRing) {
      baseTurnOrder = buildRingTurnOrder(state, warpedRing, firstPlayerId);
    } else if (assignedPositions && Object.keys(assignedPositions).length > 0) {
      const ringIds = [...state.players]
        .sort((a, b) => (assignedPositions[a.id] ?? 0) - (assignedPositions[b.id] ?? 0))
        .map((p) => p.id);
      baseTurnOrder = buildRingTurnOrder(state, ringIds, firstPlayerId);
    } else {
      baseTurnOrder = buildRingTurnOrder(
        state,
        state.players.map((p) => p.id),
        firstPlayerId
      );
    }
    state.turnOrder = baseTurnOrder;
  }

  // If the starting player already begins the round with 0 discs and no Pulsar, auto-pass cleanly
  advanceTurnOrAutoPass(state, true);
}

export type { PlayerScoreBreakdown };

export function computePlayerScoreBreakdown(state: GameState, p: PlayerState): PlayerScoreBreakdown {
  // 1. Controlled Sectors VP
  // Sector printed VP + Rare Tech Warp Portal (+1 VP per controlled sector with a rare warp portal)
  const controlledSectors = state.sectors.filter((s) => s.discOwner === p.id);
  const rareWarpPortalVP = controlledSectors.filter((s) => s.hasRareWarpPortal).length * 1;
  const sectorVP = controlledSectors.reduce((sum, s) => sum + s.victoryPoints, 0) + rareWarpPortalVP;

  // 2. Monoliths VP (3 per monolith in controlled sectors per official Second Dawn rules)
  const monolithCount = controlledSectors.filter((s) => s.structures?.monolith || s.hasMonolith).length;
  const monolithVP = monolithCount * 3;

  // 3. Reputation tiles (sum of tiles, including Kurita Prefecture +1 win / -1 loss modifiers)
  const repVP = getPlayerReputationVP(p);

  // 4. Technology VP: Track VP (1/2/3/5 VP for 4/5/6/7 techs per track) + printed tile VP
  const mCount = Math.max(
    p.techTrack.militaryCount || 0,
    p.techTrack.researched.filter((t) => (t.placedTrack || t.category) === 'military').length
  );
  const gCount = Math.max(
    p.techTrack.gridCount || 0,
    p.techTrack.researched.filter((t) => (t.placedTrack || t.category) === 'grid').length
  );
  const nCount = Math.max(
    p.techTrack.nanoCount || 0,
    p.techTrack.researched.filter((t) => (t.placedTrack || t.category) === 'nano').length
  );

  const trackVP =
    p.faction.id === 'the_spiral'
      ? getTechTrackVPForPlayer('military', p.techTrack.researched.length, p.faction.id)
      : getTechTrackVPForPlayer('military', mCount, p.faction.id) +
        getTechTrackVPForPlayer('grid', gCount, p.faction.id) +
        getTechTrackVPForPlayer('nano', nCount, p.faction.id);
  const tileVP = p.techTrack.researched.reduce((sum, t) => sum + (t.victoryPoints || 0), 0);
  const techVP = trackVP + tileVP;

  // 5. Ambassadors
  const playerAmbassadorCount = p.ambassadorTiles.filter((id) => !id.startsWith('minor_species_')).length;
  const minorSpeciesVP = calculateMinorSpeciesScores(p);
  const ambassadorVP = playerAmbassadorCount + minorSpeciesVP;

  // 6. Kept Discovery Tiles (2 VP each)
  const discoveryVP = (p.keptDiscoveryTiles?.length || 0) * 2;

  // 7. Discovery Warp Portal VP:
  // Discovery tile warp portal in controlled sector: +2 VP
  let discoveryWarpPortalVP = 0;
  for (const s of controlledSectors) {
    if (s.hasDiscoveryWarpPortal) {
      discoveryWarpPortalVP += 2;
    } else if (s.hasWarpPortal && !s.hasRareWarpPortal && s.sectorNumber !== 281 && s.sectorNumber !== 381 && s.sectorNumber !== 382) {
      discoveryWarpPortalVP += 2;
    }
  }

  // 7b. Remnants of Worlds Afar Discoveries:
  // Artifact Codex: +1 VP per controlled artifact
  let artifactCodexVP = 0;
  if (p.hasArtifactCodex) {
    artifactCodexVP = controlledSectors.filter((s) => s.hasArtifact).length * 1;
  }

  // Ancient Might: +1 VP per 3 VP in reputation tiles
  let ancientMightVP = 0;
  if (p.hasAncientMight) {
    ancientMightVP = Math.floor(repVP / 3);
  }

  // 8. Species Bonus VP
  let speciesBonus = 0;
  if (p.faction.id === 'planta') {
    speciesBonus += controlledSectors.length * 1;
  } else if (p.faction.id === 'descendants_of_draco') {
    const totalAncientsOnBoard = state.sectors.reduce((sum, s) => {
      const shipsCount = s.ships.filter((ship) => ship.ownerId === 'ancient').length;
      return sum + Math.max(s.ancientsCount, shipsCount);
    }, 0);
    speciesBonus += totalAncientsOnBoard;
  } else if (p.faction.id === 'wardens_of_magellan') {
    // 1 VP per Discovery Tile used as a Ship Part
    speciesBonus += p.discoveryTilesUsedAsShipPartsCount || 0;
  } else if (p.faction.id === 'enlightened_of_lyra') {
    // 1 VP per Shrine you control at the end of the game
    let controlledShrines = 0;
    for (const s of controlledSectors) {
      for (const pl of s.planets || []) {
        if (pl.shrineOwner === p.id) {
          controlledShrines += 1;
        }
      }
    }
    speciesBonus += controlledShrines;
  } else if (p.faction.id === 'the_exiles') {
    // 1 VP per Orbital with your Population Cube at the end of the game
    let orbitalsWithCube = 0;
    for (const s of state.sectors) {
      for (const pl of s.planets || []) {
        if (pl.isOrbital && pl.colonizedBy === p.id) {
          orbitalsWithCube += 1;
        }
      }
    }
    speciesBonus += orbitalsWithCube;
  } else if (p.faction.id === 'atlantians') {
    // Ancient Power: +1 VP for each discovery tile placed on a ship blueprint
    speciesBonus += getPlayerDiscoveryShipPartsCount(p);
  } else if (p.faction.id === 'remnants_of_ra') {
    // Secrets of the Ancients: +1 VP for each controlled sector with an artifact key
    speciesBonus += controlledSectors.filter((s) => s.hasArtifact).length;
  } else if (p.faction.id === 'jotunn') {
    // Bonus VPs: +1 VP per Dreadnought at end of game
    const dreadnoughtsOnBoard = state.sectors.reduce(
      (sum, s) => sum + s.ships.filter((sh) => sh.ownerId === p.id && sh.type === 'dreadnought').length,
      0
    );
    speciesBonus += dreadnoughtsOnBoard;
  } else if (p.faction.id === 'children_of_light') {
    // Holy Crusade: +1 Bonus VP per Ancient ship under your control at end of game
    const controlledAncientsOnBoard = state.sectors.reduce(
      (sum, s) => sum + s.ships.filter((sh) => sh.ownerId === p.id && sh.type === 'ancient').length,
      0
    );
    speciesBonus += controlledAncientsOnBoard;
  } else if (p.faction.id === 'vorlons') {
    // Bonus VPs: +2 VP if Vorlons or an Ally control the Galactic Center (#1)
    const centerSector = state.sectors.find((s) => s.sectorNumber === 1);
    const centerController = centerSector?.discOwner;
    if (
      centerController &&
      (centerController === p.id || (p.ambassadorTiles || []).includes(centerController))
    ) {
      speciesBonus += 2;
    }
  }

  // 9. Traitor Tile Penalty (-2 VP normally, -4 VP for Kurita Prefecture, 0 for Rho Indi)
  const traitorVP = state.traitorPlayerId === p.id ? getTraitorTilePenalty(p) : 0;

  const total =
    sectorVP + monolithVP + repVP + techVP + ambassadorVP + discoveryVP + discoveryWarpPortalVP + artifactCodexVP + ancientMightVP + speciesBonus + traitorVP;

  return {
    sectors: sectorVP,
    monoliths: monolithVP,
    reputation: repVP,
    techs: techVP,
    ambassadors: ambassadorVP,
    discoveries: discoveryVP + discoveryWarpPortalVP + artifactCodexVP + ancientMightVP,
    speciesBonus,
    traitor: traitorVP,
    total,
  };
}

export function computeCurrentScores(state: GameState): {
  scores: Record<string, PlayerScoreBreakdown>;
  leaderPlayerId: string;
} {
  const scores: Record<string, PlayerScoreBreakdown> = {};
  let leaderPlayerId = state.players.find((p) => !p.isEliminated)?.id || state.players[0]?.id || '';
  let maxScore = -999;

  for (const p of state.players) {
    const breakdown =
      p.isEliminated && p.eliminatedScoreBreakdown
        ? { ...p.eliminatedScoreBreakdown }
        : computePlayerScoreBreakdown(state, p);

    scores[p.id] = breakdown;

    if (!p.isEliminated && breakdown.total > maxScore) {
      maxScore = breakdown.total;
      leaderPlayerId = p.id;
    }
  }

  return { scores, leaderPlayerId };
}

export function calculateFinalScores(state: GameState): void {
  const { scores, leaderPlayerId } = computeCurrentScores(state);
  state.finalScores = scores;
  state.winnerId = leaderPlayerId;
}

export type MidasTouchActionType = 'EXPLORE' | 'RESEARCH' | 'UPGRADE' | 'BUILD' | 'MOVE' | 'INFLUENCE';

export const MIDAS_TOUCH_BASE_COSTS: Record<MidasTouchActionType, number> = {
  EXPLORE: 4,
  RESEARCH: 3,
  UPGRADE: 1,
  BUILD: 1,
  MOVE: 1,
  INFLUENCE: 1,
};

/**
 * Returns the Gold cost for Legion of Midas to activate Midas Touch (+1 activation)
 * BEFORE performing an action. If 7 or less action discs remain on track, cost increases by +1.
 */
export function getMidasTouchCost(
  player: Pick<PlayerState, 'faction' | 'influenceTrack'>,
  actionType: MidasTouchActionType
): number {
  const base = MIDAS_TOUCH_BASE_COSTS[actionType];
  const lowDiscSurcharge = player.influenceTrack.discsOnTrack <= 7 ? 1 : 0;
  return base + lowDiscSurcharge;
}

function validateMidasTouchUsage(
  player: PlayerState,
  actionType: MidasTouchActionType,
  options?: { isPassed?: boolean; pulsarSectorId?: string; isSecondActivation?: boolean }
): { valid: boolean; error?: string; cost?: number } {
  if (player.faction.id !== 'legion_of_midas') {
    return { valid: false, error: 'Only Legion of Midas may use Midas Touch.' };
  }
  if (options?.isPassed) {
    return { valid: false, error: 'Midas Touch cannot be used during a Reaction action.' };
  }
  if (options?.pulsarSectorId) {
    return { valid: false, error: 'Midas Touch cannot be used during a Pulsar activation.' };
  }
  if (options?.isSecondActivation) {
    return { valid: false, error: 'Midas Touch can only be activated once before performing an Explore action.' };
  }
  const cost = getMidasTouchCost(player, actionType);
  if (player.resources.money < cost) {
    return {
      valid: false,
      error: `Midas Touch (${actionType}) requires ${cost} Gold (${player.influenceTrack.discsOnTrack <= 7 ? 'includes +1 cost for ≤7 action discs remaining' : 'base cost'}), but player has ${player.resources.money}.`,
    };
  }
  return { valid: true, cost };
}

function consumeMidasTouchCost(
  player: PlayerState,
  actionType: MidasTouchActionType,
  addLog: (msg: string, type?: GameLogEntry['type']) => void
): void {
  const cost = getMidasTouchCost(player, actionType);
  player.resources.money = Math.max(0, player.resources.money - cost);
  addLog(
    `✨ Midas Touch (${player.name}): spent ${cost} Gold for +1 ${actionType} activation.`,
    'action'
  );
}

export function getMaxExploreActivations(player: PlayerState, useMidasTouch?: boolean): number {
  return (player.faction.exploreActivations ?? 1) + (useMidasTouch && player.faction.id === 'legion_of_midas' ? 1 : 0);
}

export function getMaxResearchActivations(player: PlayerState, useMidasTouch?: boolean): number {
  return (player.faction.researchActivations ?? 1) + (useMidasTouch && player.faction.id === 'legion_of_midas' ? 1 : 0);
}

function getJotunnSameTypeBonus(player: PlayerState, hasCrossBonus?: boolean): number {
  return player.faction.id === 'jotunn' && !hasCrossBonus ? 1 : 0;
}

export function getMaxUpgradeActivations(
  player: PlayerState,
  useMidasTouch?: boolean,
  hasDreadnoughtCrossBonus?: boolean
): number {
  const base = player.faction.upgradeActivations ?? 2;
  const hasPicoModulator = player.techTrack.researched.some((t) => t.id === 'pico_modulator');
  return (
    base +
    getJotunnSameTypeBonus(player, hasDreadnoughtCrossBonus) +
    (hasPicoModulator ? 2 : 0) +
    (useMidasTouch && player.faction.id === 'legion_of_midas' ? 1 : 0)
  );
}

export function getMaxBuildActivations(
  player: PlayerState,
  useMidasTouch?: boolean,
  hasDreadnoughtCrossBonus?: boolean
): number {
  const base = player.faction.buildActivations ?? 2;
  const hasNanorobots = player.techTrack.researched.some((t) => t.id === 'nanorobots');
  return (
    base +
    getJotunnSameTypeBonus(player, hasDreadnoughtCrossBonus) +
    (hasNanorobots ? 1 : 0) +
    (useMidasTouch && player.faction.id === 'legion_of_midas' ? 1 : 0)
  );
}

export function getMaxMoveActivations(
  player: PlayerState,
  useMidasTouch?: boolean,
  hasDreadnoughtCrossBonus?: boolean
): number {
  const base = player.faction.moveActivations ?? (player.faction.isHuman ? 3 : 2);
  const hasImprovedLogistics = player.techTrack.researched.some((t) => t.id === 'improved_logistics');
  return (
    base +
    getJotunnSameTypeBonus(player, hasDreadnoughtCrossBonus) +
    (hasImprovedLogistics ? 1 : 0) +
    (useMidasTouch && player.faction.id === 'legion_of_midas' ? 1 : 0)
  );
}

export function hasSentinelReactStarbaseBonus(
  player: Pick<PlayerState, 'faction'>,
  isPassed: boolean,
  pulsarSectorId?: string | null
): boolean {
  return player.faction?.id === 'the_sentinels' && isPassed && !pulsarSectorId;
}

export function validateReactWithStarbaseBonus(
  actionLabel: 'Upgrade' | 'Build' | 'Move',
  totalCount: number,
  nonStarbaseCount: number
): { valid: boolean; error?: string } {
  if (totalCount > 2) {
    return {
      valid: false,
      error: `Reaction ${actionLabel} (Mobile Monasteries) allows at most 2 activations (1 regular + 1 Starbase-only, or 2 Starbase-only).`,
    };
  }
  if (nonStarbaseCount > 1) {
    return {
      valid: false,
      error: `Mobile Monasteries bonus Reaction ${actionLabel} can only be used on Starbases (at most 1 non-Starbase ${actionLabel} allowed).`,
    };
  }
  return { valid: true };
}

export function getSentinelRerollRoundKey(
  playerId: string,
  combat: Pick<CombatState, 'stage' | 'roundNumber'> | null | undefined
): string | null {
  if (!combat) return null;
  if (combat.stage === 'missile') return `${playerId}:missile`;
  if (combat.stage === 'regular') return `${playerId}:regular:${combat.roundNumber}`;
  return null;
}

export function canSentinelRerollCombatDie(
  player: Pick<PlayerState, 'id' | 'faction'>,
  combat: Pick<CombatState, 'stage' | 'roundNumber' | 'sentinelRerollUsedKeys'> | null | undefined,
  rollOwnerId?: string
): boolean {
  if (player.faction?.id !== 'the_sentinels') return false;
  if (rollOwnerId !== undefined && rollOwnerId !== player.id) return false;
  const key = getSentinelRerollRoundKey(player.id, combat);
  if (!key) return false;
  return !(combat?.sentinelRerollUsedKeys || []).includes(key);
}

/**
 * Computes effective Move activation count for the current UI/action context:
 * Pulsar anomaly free Move allows 1 ship activation; Reaction Move (when passed) allows 1,
 * or 2 for The Sentinels (1 regular + 1 Starbase-only via Mobile Monasteries).
 */
export function getEffectiveMoveActivationLimit(
  player: PlayerState,
  pulsarSectorId?: string | null,
  isPassedOverride?: boolean,
  useMidasTouch?: boolean,
  hasDreadnoughtCrossBonus?: boolean
): number {
  if (pulsarSectorId) {
    return 1;
  }
  const isPassed = Boolean(isPassedOverride || player.hasPassed);
  if (isPassed) {
    return hasSentinelReactStarbaseBonus(player, isPassed, pulsarSectorId) ? 2 : 1;
  }
  return getMaxMoveActivations(player, useMidasTouch, hasDreadnoughtCrossBonus);
}

export function getMaxInfluenceActivations(player: PlayerState, useMidasTouch?: boolean): number {
  return (player.faction.influenceActivations ?? 2) + (useMidasTouch && player.faction.id === 'legion_of_midas' ? 1 : 0);
}

export function getInfluenceColonyShipRefreshes(player: PlayerState): number {
  return player.faction.influenceColonyShipRefreshes ?? (player.faction.id === 'wardens_of_magellan' ? 1 : 2);
}

/**
 * Formats a combat participant's owner ID into their faction display name (never raw player_N IDs).
 */
export function getCombatParticipantFactionLabel(
  ownerId: string | undefined,
  players: Pick<PlayerState, 'id' | 'name' | 'faction'>[],
  emptyFallback: string = 'None'
): string {
  if (!ownerId) return emptyFallback;
  const matched = players.find((pl) => pl.id === ownerId);
  if (matched) return matched.faction?.name || matched.name;
  if (ownerId === 'ancient') return 'Ancient';
  if (ownerId === 'guardian') return 'Guardian';
  if (ownerId === 'gcds') return 'GCDS';
  return ownerId;
}

/**
 * Finds a valid sequential ordering of sector claims for an Influence Action.
 * In Eclipse: Second Dawn, influence modifications are executed one at a time,
 * so claiming sector A can open a wormhole connection that allows claiming sector B.
 */
export function findValidClaimSequence(
  claimedSectorIds: string[],
  sectors: SectorTile[],
  playerId: string,
  abandonedSectorIds: string[] = [],
  hasWormholeGen: boolean = false,
  warpConduits?: WarpConduit[],
  isDraco: boolean = false,
  player?: PlayerState | null
): string[] | null {
  if (claimedSectorIds.length === 0) return [];

  // Duplicates are not allowed
  if (new Set(claimedSectorIds).size !== claimedSectorIds.length) {
    return null;
  }

  // Verify all claimed sectors exist and are eligible on basic criteria
  for (const secId of claimedSectorIds) {
    const sec = sectors.find((s) => s.id === secId);
    if (!sec) return null;
    if (sec.isNebula || sec.isBlackHole || sec.isSupernovaExploded) return null;
    if (sec.discOwner) return null;
    const allowsNeutralAncientsHere = player ? canPlayerClaimAncientSectorWithInfluence(sec, player) : isDraco;
    const neutralAncientCount = getNeutralAncientCountInSector(sec);
    const hasHostiles =
      (!allowsNeutralAncientsHere && neutralAncientCount > 0) ||
      sec.hasGCDS ||
      sec.ships.some(
        (s) => s.ownerId !== playerId && (!allowsNeutralAncientsHere || s.ownerId !== 'ancient')
      );
    if (hasHostiles) return null;
  }

  const remaining = [...claimedSectorIds];
  const sequence: string[] = [];
  const currentControlled = new Set(
    sectors
      .filter((s) => s.discOwner === playerId && !abandonedSectorIds.includes(s.id))
      .map((s) => s.id)
  );

  while (remaining.length > 0) {
    const nextIdx = remaining.findIndex((secId) => {
      const sec = sectors.find((s) => s.id === secId);
      if (!sec) return false;
      const hasShips = sec.ships.some((s) => s.ownerId === playerId);
      if (hasShips) return true;
      return sectors.some((other) => {
        if (other.id === sec.id) return false;
        const isFriendly =
          currentControlled.has(other.id) ||
          other.ships.some((s) => s.ownerId === playerId);
        if (!isFriendly) return false;
        return areSectorsConnected(other, sec, hasWormholeGen, warpConduits);
      });
    });

    if (nextIdx === -1) {
      return null;
    }

    const nextSecId = remaining.splice(nextIdx, 1)[0];
    sequence.push(nextSecId);
    currentControlled.add(nextSecId);
  }

  return sequence;
}

/**
 * Returns connected, player-controlled adjacent sectors eligible for retreat.
 * Descendants of Draco ignore Ancient ships (they are not opponents to Draco),
 * though non-Ancient enemy ships and GCDS still block retreat.
 */
export function getEligibleRetreatSectors(
  state: GameState,
  combatSector: SectorTile,
  playerId: string
): SectorTile[] {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return [];
  const peacefulAncients = coexistsPeacefullyWithNeutralAncients(player);
  const hasWormholeGen = playerHasWormholeGenerator(player);

  return state.sectors.filter((s) => {
    if (s.id === combatSector.id) return false;
    if (s.discOwner !== playerId) return false;
    if (s.hasGCDS || (!peacefulAncients && (s.ancientsCount || 0) > 0)) return false;
    const hasOpponentShips = s.ships.some(
      (sh) =>
        sh.ownerId !== playerId &&
        (!peacefulAncients || sh.ownerId !== 'ancient')
    );
    if (hasOpponentShips) return false;
    return areSectorsConnected(combatSector, s, hasWormholeGen, state.warpedUniverse?.conduits);
  });
}
