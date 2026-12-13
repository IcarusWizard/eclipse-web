/**
 * Complete Serializable Game State
 */

import { SectorTile, DiscoveryTile, HexCoord } from './galaxy';
import { PlayerState } from './player';
import { Technology } from './tech';
import type { NeutralShipConfig, NeutralShipSelectionConfig } from '../rules/neutralShips';
import type { MinorSpeciesTile } from '../rules/minorSpecies';
import type { WarpedUniverseState } from '../rules/warpedUniverse';
import type { GalacticEventsState } from '../rules/galacticEvents';
import type { TableMember } from './user';

export type GamePhase =
  | 'DRAFT_PHASE'
  | 'ACTION_PHASE'
  | 'COMBAT_PHASE'
  | 'UPKEEP_PHASE'
  | 'CLEANUP_PHASE'
  | 'GAME_OVER';

export interface CombatRoll {
  shipId: string;
  shipOwner: string;
  shipType?: string;
  dieColor: 'yellow' | 'orange' | 'blue' | 'red' | 'purple';
  roll: number;
  modifiedRoll: number;
  isHit: boolean;
  damage: number;
  selfDamage?: number;
  symbol?: string;
  targetShipId?: string;
  isMissile?: boolean;
  splitAssignments?: {
    targetShipId: string;
    damage: number;
  }[];
}

export interface CombatDamageAssignment {
  rollIndex: number;
  targetShipId: string;
  splitAssignments?: {
    targetShipId: string;
    damage: number;
  }[];
}

export interface PendingDamageAssignment {
  attackerOwnerId: string;
  attackerShipType: string;
  attackerShipIds: string[];
  computerBonus: number;
  rolls: CombatRoll[];
  isMissile: boolean;
  hasAntimatterSplitter?: boolean;
}

export type ShiftPortMode = 'cannon' | 'computer' | 'hull';

export interface CombatState {
  sectorId: string;
  subsector?: 1 | 2 | 3;
  attackerOwnerId?: string;
  defenderOwnerId?: string;
  roundNumber: number;
  stage: 'missile' | 'regular' | 'bombardment' | 'resolved';
  initiativeOrder: {
    shipId: string;
    ownerId: string;
    initiative: number;
  }[];
  currentTurnIndex: number;
  roundActedGroupKeys?: string[];
  lastRolls: CombatRoll[];
  retreatDeclared: Record<string, string>; // shipId -> destinationSectorId
  retreatAttemptedPlayerIds?: string[];
  destroyedShips?: { shipId: string; type: string; ownerId: string; killerId?: string }[];
  participatingPlayerIds?: string[];
  missileFiredShipIds?: string[];
  pendingDamageAssignment?: PendingDamageAssignment | null;
  autoResolvePlayerIds?: string[];
  spiralShiftModes?: Record<string, Partial<Record<import('./galaxy').ShipType, ShiftPortMode>>>;
  spiralShiftConfiguredPlayerIds?: string[];
  /** Kurita Prefecture ("Honour your enemy with the first shot"): Round 1 delayed player IDs who shoot Missiles + Regular AFTER non-Kurita opponents. */
  kuritaDelayedPlayerIds?: string[];
  /** Children of Light (Divine Inspiration): Start-of-battle choice ('hit' = +1 to Hit, 'shield' = -1 Shield) on non-Ancient ships in battles featuring an Ancient. */
  divineInspirationChoice?: Partial<Record<string, 'hit' | 'shield'>>;
  /** Techno-Mages (Techno-Magic): Player IDs who have already completed start-of-combat temporary upgrades in this battle. */
  technoMagicConfiguredPlayerIds?: string[];
  /** Techno-Mages (Techno-Magic): Temporary upgrades installed for this combat (removed immediately after combat + bombardment). */
  technoMagicAppliedUpgrades?: Record<
    string,
    { shipType: import('./galaxy').ShipType; slotIndex: number; partId: string; previousPartId: string | null }[]
  >;
  /** The Sentinels (Favour of the Fates): Keys (`${playerId}:missile` or `${playerId}:regular:${roundNumber}`) marking the 1 free reroll per round already used. */
  sentinelRerollUsedKeys?: string[];
}

export interface PendingHolyCommunion {
  sectorId: string;
  playerId: string;
  ancientCount: number;
  prayerCount: number;
  subsector?: 1 | 2 | 3;
}

export interface PendingReputationDraw {
  playerId: string;
  drawnTiles: number[];
  sectorId: string;
  /** Whether this draw came from winning the battle (used for Kurita Prefecture Honour +1/-1 VP). */
  isBattleWin?: boolean;
}

export interface GameLogEntry {
  id: string;
  timestamp: number;
  round: number;
  phase: GamePhase;
  playerId?: string;
  message: string;
  type: 'action' | 'combat' | 'economy' | 'system';
}

export interface PendingExplore {
  tile: SectorTile;
  tiles?: SectorTile[]; // For Descendants of Draco (2 drawn tiles: [top, second])
  targetCoord: HexCoord;
  fromCoord: HexCoord;
  playerId: string;
  isSecondActivation?: boolean;
  useMidasTouch?: boolean;
}

export interface PendingDiscovery {
  sectorId: string;
  discovery: DiscoveryTile;
  discoveryOptions?: DiscoveryTile[]; // When multiple tiles are drawn (e.g. Atlantians Ancient Spirit: pick 1 to resolve)
  playerId: string;
  fromExplore?: boolean;
  isSetupDiscovery?: boolean;
}

export interface PendingExploreControl {
  sectorId: string;
  playerId: string;
  discoverySnapshot?: string;
}

export interface BombardmentRoll {
  shipId?: string;
  shipType: string;
  diceColor: string;
  roll: number;
  computerBonus?: number;
  symbol?: string;
  selfDamage?: number;
  isHit: boolean;
  damage: number;
}

export interface BombardmentSummary {
  attackerName: string;
  defenderName: string;
  totalDamage: number;
  rolls: BombardmentRoll[];
  cubesDestroyed: { resource: string; planetIndex: number }[];
  cubesRemaining: number;
  hasNeutronBombs?: boolean;
  plantaWeaknessActive?: boolean;
  neutronAbsorberActive?: boolean;
  isPendingConfirm?: boolean;
  isPendingTargetSelection?: boolean;
  attackerFleetWipedOut?: boolean;
}

export interface PendingPopulationReturnChoice {
  playerId: string;
  sectorId: string;
  sectorNumber: number;
  planetId?: string;
  planetIndex: number;
  isOrbital: boolean;
  previousResource?: 'money' | 'science' | 'material';
  allowedTracks: ('money' | 'science' | 'material')[];
}

export interface PendingCombatConquest {
  sectorId: string;
  winnerPlayerId: string;
  discoveryToClaim?: DiscoveryTile;
  bombardmentSummary?: BombardmentSummary;
  canClaimInfluence?: boolean;
}

export interface PendingArtifactReward {
  playerId: string;
  totalResources: number;
  artifactsCount: number;
}

export interface PendingBankruptcy {
  playerId: string;
  deficit: number;
}

export interface ConfirmedActionHighlight {
  playerId: string;
  playerName: string;
  actionType: string;
  summary: string;
  sectorIds?: string[]; // Sector IDs to visually highlight on galaxy map
  timestamp: number;
}

export interface DiplomacyProposal {
  initiatorId: string;
  targetId: string;
  initiatorCube: 'money' | 'science' | 'material';
}

export interface FactionDraftState {
  draftOrder: string[];
  currentDraftIndex: number;
  availableFactionIds: string[];
  assignedPositions: Record<string, number>;
  firstPlayerId: string;
}

export interface PendingActionConfirmation {
  actionType: string;
  playerId: string;
  description: string;
  canRevert: boolean;
  snapshot?: string; // Serialized GameState snapshot before action execution
  exploreTargetCoord?: HexCoord;
  exploreFromCoord?: HexCoord;
  actionPayload?: any; // The original action payload for highlights upon confirmation
  influenceRefreshesRemaining?: number; // Remaining colony ship refreshes from Influence action that can be applied upon colonizing
  betrayalAllyIds?: string[]; // Allied player IDs whose alliances will break upon confirming a Move ending in their space
}

export interface CombatPlanSetting {
  autoResolve?: boolean;
  autoReputation?: boolean;
  updatedAt?: number;
}

export interface PendingAmbassadorCubeReturn {
  playerId: string;
  formerAllyId: string;
  formerAllyName: string;
  preferredTrack?: 'money' | 'science' | 'material';
  reason?: 'betrayal' | 'elimination';
}

export interface ChatMessage {
  id: string;
  senderPlayerId?: string;
  senderName: string;
  senderFactionName?: string;
  senderFactionColor?: string;
  text: string;
  timestamp: number;
}

export interface ReplayStep {
  stepIndex: number;
  timestamp: number;
  round: number;
  phase: GamePhase;
  actionType: string;
  summary: string;
  actorPlayerId?: string;
  actorPlayerName?: string;
  isKeyframe?: boolean;
  snapshot?: string; // Clean JSON string of GameState at keyframes (or legacy steps)
  delta?: any; // State delta from preceding step
  actionData?: any; // Detailed action parameters (rolls, drawn tiles, action payload)
}

export interface GameState {

  id: string;
  tableNumber?: number;
  creatorUserId?: string;
  creatorUsername?: string;
  isGameStarted?: boolean;
  isLocalGame?: boolean;
  isDraftMode?: boolean;
  members?: TableMember[];
  expansions?: string[];
  neutralShipBlueprints?: NeutralShipConfig;
  neutralShipSelections?: NeutralShipSelectionConfig;
  round: number;
  maxRounds: number;
  phase: GamePhase;
  activePlayerIndex: number;
  firstPlayerIndex: number;
  turnOrder: string[]; // Player IDs in current round turn order
  passedPlayerIds: string[];
  consecutivePasses?: number;
  players: PlayerState[];
  sectors: SectorTile[];
  sectorDecks: {
    ring1: SectorTile[];
    ring2: SectorTile[];
    ring3: SectorTile[];
  };
  techSupply: Technology[];
  techBag: Technology[];
  reputationBag: number[];
  discoveryBag: DiscoveryTile[];
  minorSpeciesSupply?: MinorSpeciesTile[];
  warpedUniverse?: WarpedUniverseState;
  galacticEvents?: GalacticEventsState;
  activeCombat: CombatState | null;
  factionDraft?: FactionDraftState | null;
  pendingExplore: PendingExplore | null;
  pendingExploreActivations?: number; // for multi-activation explore (e.g. Planta)
  pendingDiscovery: PendingDiscovery | null;
  pendingDiscoveryQueue?: PendingDiscovery[];
  pendingExploreControl?: PendingExploreControl | null;
  pendingCombatConquest: PendingCombatConquest | null;
  pendingArtifactReward?: PendingArtifactReward | null;
  pendingBankruptcy?: PendingBankruptcy | null;
  upkeepReadyPlayers?: Record<string, boolean>;
  pendingActionConfirmation?: PendingActionConfirmation | null;
  pendingReputationDraw?: PendingReputationDraw | null;
  pendingReputationDrawQueue?: PendingReputationDraw[];
  pendingDiplomacyProposal?: DiplomacyProposal | null;
  pendingAmbassadorCubeReturns?: PendingAmbassadorCubeReturn[] | null;
  pendingPopulationReturnChoices?: PendingPopulationReturnChoice[] | null;
  pendingExilesOrbitalSetup?: { playerId: string; sectorId: string; planetId: string } | null;
  pendingRaArtifactSetup?: { playerId: string; sectorId: string; planetId: string } | null;
  pendingSpiralTechSetup?: { playerId: string } | null;
  pendingMidasStartingCubeSetup?: { playerId: string; sectorId: string; planetId: string } | null;
  pendingTechnoMagesTechSetup?: { playerId: string } | null;
  /** Techno-Mages (Techno-Magic): Active temporary blueprint parts awaiting removal after combat & planetary bombardment conclude. */
  activeTechnoMagicCleanups?: {
    playerId: string;
    sectorId: string;
    entries: { shipType: import('./galaxy').ShipType; slotIndex: number; partId: string; previousPartId: string | null }[];
  }[];
  pendingHolyCommunion?: PendingHolyCommunion | null;
  pendingHolyCommunionQueue?: PendingHolyCommunion[];
  lastConfirmedAction?: ConfirmedActionHighlight | null;
  combatPlans?: Record<string, Record<string, CombatPlanSetting>>; // playerId -> sectorId -> private combat plan
  combatPlanDefaults?: Record<string, CombatPlanSetting>; // playerId -> private default settings for new combats
  resolvedCombatSectorIds?: string[];
  sectorCombatRecords?: Record<string, {
    participatingPlayerIds: string[];
    retreatedPlayerIds: string[];
    destroyedShips: { type: string; killerId: string; ownerId: string }[];
  }>;
  traitorPlayerId?: string;
  log: GameLogEntry[];
  chatMessages?: ChatMessage[];
  adminRestoredAt?: number;
  winnerId?: string;
  replaySteps?: ReplayStep[];
  finalScores?: Record<string, {
    sectors: number;
    reputation: number;
    ambassadors: number;
    techs: number;
    monoliths: number;
    discoveries: number;
    speciesBonus: number;
    traitor?: number;
    total: number;
  }>;
}
