/**
 * Game Actions for Eclipse: Second Dawn
 */

import { HexCoord, ShipType, PlanetResourceType } from './galaxy';
import { CombatDamageAssignment } from './state';
import type { MinorSpeciesId } from '../rules/minorSpecies';

export type ActionType =
  | 'START_EXPLORE'
  | 'EXPLORE'
  | 'FINISH_EXPLORE'
  | 'RESEARCH'
  | 'UPGRADE'
  | 'BUILD'
  | 'MOVE'
  | 'INFLUENCE'
  | 'COLONIZE'
  | 'TRADE'
  | 'PASS'
  | 'RESOLVE_COMBAT_STEP'
  | 'END_ROUND'
  | 'DISCOVERY_CHOICE'
  | 'EXPLORE_CONTROL'
  | 'COMBAT_CONQUEST'
  | 'ALLOCATE_ARTIFACT_REWARD'
  | 'ABANDON_SECTOR_BANKRUPTCY'
  | 'READY_FOR_UPKEEP'
  | 'CONFIRM_TURN_ACTION'
  | 'CLAIM_MINOR_SPECIES'
  | 'REVERT_TURN_ACTION'
  | 'PROPOSE_DIPLOMACY'
  | 'RESPOND_DIPLOMACY'
  | 'CONVERT_COLONY_SHIP'
  | 'PLACE_SHRINE'
  | 'REROLL_COMBAT_DIE'
  | 'REROLL_BOMBARDMENT_DIE'
  | 'CONFIRM_BOMBARDMENT'
  | 'SELECT_BOMBARDMENT_TARGETS'
  | 'CHOOSE_POPULATION_RETURN_TRACK'
  | 'ACTIVATE_PULSAR'
  | 'RETURN_BLACK_HOLE_SHIP'
  | 'DRAFT_FACTION'
  | 'SET_COMBAT_AUTO_RESOLVE'
  | 'RESOLVE_HOLY_COMMUNION'
  | 'SET_DIVINE_INSPIRATION'
  | 'CHOOSE_TECHNOMAGES_STARTING_TECH'
  | 'SET_TECHNO_MAGIC_UPGRADES'
  | 'SEND_CHAT';

export interface BaseAction {
  playerId: string;
  requireConfirmation?: boolean;
}

export interface StartExploreAction extends BaseAction {
  type: 'START_EXPLORE';
  fromCoord: HexCoord;
  targetCoord: HexCoord;
  isSecondActivation?: boolean;
  useMidasTouch?: boolean;
}

export interface ExploreAction extends BaseAction {
  type: 'EXPLORE';
  fromCoord: HexCoord;
  targetCoord: HexCoord;
  rotation: number; // 0 to 5
  discard?: boolean;
  claimInfluence?: boolean;
  chosenTileIndex?: number; // for Draco (0: top, 1: second from top)
  isSecondActivation?: boolean;
  useMidasTouch?: boolean;
}

export interface FinishExploreAction extends BaseAction {
  type: 'FINISH_EXPLORE';
}

export interface ResearchAction extends BaseAction {
  type: 'RESEARCH';
  techId?: string;
  targetTrack?: 'military' | 'grid' | 'nano';
  researches?: {
    techId: string;
    targetTrack?: 'military' | 'grid' | 'nano';
  }[];
  warpPortalSectorId?: string; // Target controlled sector when researching Warp Portal rare tech
  artifactRewardResources?: {
    money?: number;
    science?: number;
    materials?: number;
  };
  shrinePlacement?: {
    row: number; // 0..2
    col: number; // 0..2
    sectorId: string;
    planetId: string;
  };
  /** Atlantians Ancient Instinct: optional Upgrade 1 using a Ship Part unlocked by a tech researched in this action. */
  ancientInstinctUpgrade?: {
    shipType: ShipType;
    slotIndex: number;
    partId: string;
  };
  /** Vorlons Organic Tech: optional Upgrade 1 using a Ship Part unlocked by the tech researched in this action. */
  organicTechUpgrade?: {
    shipType: ShipType;
    slotIndex: number;
    partId: string;
  };
  useMidasTouch?: boolean;
}

export interface JotunnDreadnoughtBonus {
  /** Build 1 Dreadnought using the Dread Nought special activation */
  build?: {
    sectorId: string;
    itemType: 'dreadnought';
    createdShipId?: string;
  };
  /** Upgrade 1 slot on the Dreadnought blueprint using the Dread Nought special activation */
  upgrade?: {
    shipType: 'dreadnought';
    slotIndex: number;
    partId: string | null;
    isExternal?: boolean;
  };
  /** Execute 1 Move activation on Dreadnought(s) using the Dread Nought special activation */
  move?: MoveStep[];
}

export interface UpgradeAction extends BaseAction {
  type: 'UPGRADE';
  upgrades: {
    shipType: ShipType;
    slotIndex: number;
    partId: string | null;
    isExternal?: boolean;
    /** Mega War Inc.: target modular color group when attaching/removing an external part (e.g. Muon Source). */
    modularGroupId?: 'int_cru_dre' | 'cru_dre' | 'dre_sb' | 'sb_only';
  }[];
  /** Jotunn Dread Nought: spend the special activation on a Dreadnought Build or Move instead of +1 Upgrade. */
  dreadnoughtBonus?: JotunnDreadnoughtBonus;
  pulsarSectorId?: string;
  useMidasTouch?: boolean;
}

export interface BuildAction extends BaseAction {
  type: 'BUILD';
  items: {
    sectorId: string;
    itemType: ShipType | 'orbital' | 'monolith';
    /** Mega War Inc.: upgrades an existing Interceptor->Cruiser or Cruiser->Dreadnought anywhere on map. */
    upgradeFromShipId?: string;
    createdShipId?: string;
  }[];
  /** Heralds of Ragnarök Regroup: optional 1 Move activation included with a normal Build action. */
  regroupMoves?: MoveStep[];
  /** Jotunn Dread Nought: spend the special activation on a Dreadnought Upgrade or Move instead of +1 Build. */
  dreadnoughtBonus?: JotunnDreadnoughtBonus;
  pulsarSectorId?: string;
  useMidasTouch?: boolean;
}

export interface MoveStep {
  shipId: string;
  fromSectorId: string;
  toSectorId: string;
  activationIndex?: number;
  blackHoleReturnSectorId?: string;
  targetSubsector?: 1 | 2 | 3;
}

export interface MoveAction extends BaseAction {
  type: 'MOVE';
  moves: MoveStep[];
  pulsarSectorId?: string;
  useMidasTouch?: boolean;
  raidBuild?: {
    sectorId: string;
    itemType: ShipType | 'orbital' | 'monolith';
    upgradeFromShipId?: string;
    createdShipId?: string;
  };
  /** Jotunn Dread Nought: spend the special activation on a Dreadnought Build or Upgrade instead of +1 Move. */
  dreadnoughtBonus?: JotunnDreadnoughtBonus;
}

export interface InfluenceAction extends BaseAction {
  type: 'INFLUENCE';
  refreshColonyShips?: boolean; // Flip 2 colony ships face-up
  claimSectors?: string[]; // Place disc from track on sector
  abandonSectors?: string[]; // Remove disc from sector back to track
  abandonReturnTrack?: Record<string, 'money' | 'science' | 'material'>; // Map of planetId to chosen track for returning orbital/wild population cubes (Bug 120)
  useMidasTouch?: boolean;
}

export interface ColonizeAction extends BaseAction {
  type: 'COLONIZE';
  sectorId: string;
  planetIndex: number;
  chosenResource?: 'money' | 'science' | 'material';
}

export interface TradeAction extends BaseAction {
  type: 'TRADE';
  fromResource: 'money' | 'science' | 'material';
  toResource?: 'money' | 'science' | 'material';
  amount: number; // Must be multiple of player's trade ratio
}

export interface PassAction extends BaseAction {
  type: 'PASS';
  enableAutoPass?: boolean;
  forceAutoPass?: boolean;
}

export interface ResignAction extends BaseAction {
  type: 'RESIGN';
}

export interface DiscoveryChoiceAction extends BaseAction {
  type: 'DISCOVERY_CHOICE';
  sectorId: string;
  keepForVictoryPoints: boolean; // Keep for 2 VP or take immediate reward/ship part
  chosenDiscoveryId?: string; // When resolving one of multiple drawn Discovery Tiles (Atlantians Ancient Spirit)
  equipShipType?: ShipType;
  equipSlotIndex?: number;
  chosenTechId?: string; // For Ancient Tech discovery when multiple lowest-cost regular techs available
  colonizeOrbitalResource?: 'money' | 'science'; // For Ancient Orbital discovery when colonizing with ready colony ship
  chosenResource?: 'money' | 'science' | 'material'; // For +3 Money +3 Resource discovery tile
  claimInfluence?: boolean; // For Explore action: decide whether to place an Influence Disc to control sector after seeing discovery tile (Bug 204)
}

export interface ExploreControlAction extends BaseAction {
  type: 'EXPLORE_CONTROL';
  sectorId: string;
  claimInfluence: boolean;
}

export interface DiplomacyExchangeAction extends BaseAction {
  type: 'DIPLOMACY_EXCHANGE';
  targetPlayerId: string;
  initiatorCube?: 'money' | 'science' | 'material';
  targetCube?: 'money' | 'science' | 'material';
}

export interface ProposeDiplomacyAction extends BaseAction {
  type: 'PROPOSE_DIPLOMACY';
  targetPlayerId: string;
  initiatorCube: 'money' | 'science' | 'material';
}

export interface RespondDiplomacyAction extends BaseAction {
  type: 'RESPOND_DIPLOMACY';
  accept: boolean;
  targetCube?: 'money' | 'science' | 'material';
}

export interface BetrayAllianceAction extends BaseAction {
  type: 'BETRAY_ALLIANCE';
  targetPlayerId: string;
}

export interface ReturnAmbassadorCubeAction extends BaseAction {
  type: 'RETURN_AMBASSADOR_CUBE';
  formerAllyId: string;
  resource: 'money' | 'science' | 'material';
}

export interface ResolveCombatStepAction extends BaseAction {
  type: 'RESOLVE_COMBAT_STEP';
  sectorId: string;
  retreatShipIds?: string[];
  retreatDestinationSectorId?: string;
  concludeCombat?: boolean;
  rerollRollIndex?: number; // Lyra: flip colony ship to reroll die at this index in lastRolls
  autoAssign?: boolean; // When false, pause with pendingDamageAssignment for manual die targeting
  damageAssignments?: CombatDamageAssignment[]; // Target assignments for pending salvo
}

export interface CombatConquestAction extends BaseAction {
  type: 'COMBAT_CONQUEST';
  sectorId: string;
  claimInfluence: boolean;
  colonizePlanetIndices?: number[];
  planetResourceChoices?: Record<number, 'money' | 'science' | 'material'>;
}

export interface ClaimReputationTileAction extends BaseAction {
  type: 'CLAIM_REPUTATION_TILE';
  selectedTileIndex?: number; // index in drawnTiles to keep (-1 or undefined to discard all)
  replaceTrackIndex?: number; // index on player.reputationTiles to replace if full
}

export interface AllocateArtifactRewardAction extends BaseAction {
  type: 'ALLOCATE_ARTIFACT_REWARD';
  resources: {
    money: number;
    science: number;
    materials: number;
  };
}

export interface AbandonSectorBankruptcyAction extends BaseAction {
  type: 'ABANDON_SECTOR_BANKRUPTCY';
  sectorId?: string;
  sectorIds?: string[];
  abandonReturnTrack?: Record<string, 'money' | 'science' | 'material'>; // Map of planetId to chosen return track for returning orbital/wild population cubes (Bug 195)
}

export interface ReadyForUpkeepAction extends BaseAction {
  type: 'READY_FOR_UPKEEP';
}

export interface ConfirmTurnAction extends BaseAction {
  type: 'CONFIRM_TURN_ACTION';
}

export interface RevertTurnAction extends BaseAction {
  type: 'REVERT_TURN_ACTION';
}

export interface ConvertColonyShipAction extends BaseAction {
  type: 'CONVERT_COLONY_SHIP';
  resource: 'money' | 'science' | 'materials';
  count?: number; // Default 1
}

export interface PlaceShrineAction extends BaseAction {
  type: 'PLACE_SHRINE';
  row: number; // 0..2
  col: number; // 0..2
  sectorId: string;
  planetId: string;
}

export interface RerollCombatDieAction extends BaseAction {
  type: 'REROLL_COMBAT_DIE';
  rollIndex: number;
}

export interface RerollBombardmentDieAction extends BaseAction {
  type: 'REROLL_BOMBARDMENT_DIE';
  sectorId: string;
  rollIndex: number;
}

export interface ConfirmBombardmentAction extends BaseAction {
  type: 'CONFIRM_BOMBARDMENT';
  sectorId: string;
}

export interface SelectBombardmentTargetsAction extends BaseAction {
  type: 'SELECT_BOMBARDMENT_TARGETS';
  sectorId: string;
  targetPlanetIndices: number[];
}

export interface ChoosePopulationReturnTrackAction extends BaseAction {
  type: 'CHOOSE_POPULATION_RETURN_TRACK';
  sectorId: string;
  planetIndex: number;
  resource: 'money' | 'science' | 'material';
}

export interface ChooseExilesOrbitalCubeAction extends BaseAction {
  type: 'CHOOSE_EXILES_ORBITAL_CUBE';
  resource: 'money' | 'science';
}

export interface ChooseRaArtifactCubeAction extends BaseAction {
  type: 'CHOOSE_RA_ARTIFACT_CUBE';
  resource: 'money' | 'science' | 'material';
}

export interface ClaimMinorSpeciesAction extends BaseAction {
  type: 'CLAIM_MINOR_SPECIES';
  speciesId: MinorSpeciesId;
  populationTrack?: 'money' | 'science' | 'material';
}

export interface ActivatePulsarAction extends BaseAction {
  type: 'ACTIVATE_PULSAR';
  sectorId: string;
  targetSlot: 'move' | 'build' | 'upgrade';
  move?: MoveStep;
  build?: {
    itemType: ShipType | 'orbital' | 'monolith';
    sectorId: string;
  };
  upgrade?: {
    shipType: ShipType;
    slotIndex: number;
    partId: string | null;
  };
}

export interface ReturnBlackHoleShipAction extends BaseAction {
  type: 'RETURN_BLACK_HOLE_SHIP';
  shipId: string;
  targetSectorId: string;
}

export interface DraftFactionAction extends BaseAction {
  type: 'DRAFT_FACTION';
  factionId: string;
}

export interface SetAutoPassAction extends BaseAction {
  type: 'SET_AUTO_PASS';
  enabled: boolean;
  force?: boolean;
}

export interface SetPassInAdvanceAction extends BaseAction {
  type: 'SET_PASS_IN_ADVANCE';
  enabled: boolean;
}

export interface SetCombatAutoResolveAction extends BaseAction {
  type: 'SET_COMBAT_AUTO_RESOLVE';
  enabled: boolean;
  sectorId?: string;
}

export interface SetCombatAutoAssignAction extends BaseAction {
  type: 'SET_COMBAT_AUTO_ASSIGN';
  autoAssign: boolean;
}

export interface SetCombatPlanAction extends BaseAction {
  type: 'SET_COMBAT_PLAN';
  sectorId?: string;
  isDefault?: boolean;
  autoResolve?: boolean;
  autoReputation?: boolean;
}

export interface ChooseSpiralStartingTechAction extends BaseAction {
  type: 'CHOOSE_SPIRAL_STARTING_TECH';
  techId: string;
}

export interface ConfigureSpiralShiftPortAction extends BaseAction {
  type: 'CONFIGURE_SPIRAL_SHIFT_PORT';
  sectorId: string;
  choices: Partial<Record<ShipType, 'cannon' | 'computer' | 'hull'>>;
}

export interface ChooseMidasStartingCubeAction extends BaseAction {
  type: 'CHOOSE_MIDAS_STARTING_CUBE';
  resource: 'money' | 'science' | 'material';
}

export interface SetDivineInspirationAction extends BaseAction {
  type: 'SET_DIVINE_INSPIRATION';
  sectorId: string;
  choice: 'hit' | 'shield';
}

export interface ResolveHolyCommunionAction extends BaseAction {
  type: 'RESOLVE_HOLY_COMMUNION';
  sectorId: string;
  claim: boolean;
}

export interface ChooseTechnoMagesStartingTechAction extends BaseAction {
  type: 'CHOOSE_TECHNOMAGES_STARTING_TECH';
  techId: string | null;
  targetTrack?: 'military' | 'grid' | 'nano';
}

export interface SetTechnoMagicUpgradesAction extends BaseAction {
  type: 'SET_TECHNO_MAGIC_UPGRADES';
  sectorId: string;
  upgrades: { shipType: ShipType; slotIndex: number; partId: string }[];
}

export interface SendChatAction extends BaseAction {
  type: 'SEND_CHAT';
  message: string;
  senderName?: string;
  senderFactionName?: string;
  senderFactionColor?: string;
}

export type GameAction =
  | StartExploreAction
  | ExploreAction
  | FinishExploreAction
  | ResearchAction
  | UpgradeAction
  | BuildAction
  | MoveAction
  | InfluenceAction
  | ColonizeAction
  | TradeAction
  | PassAction
  | ResignAction
  | DiscoveryChoiceAction
  | ExploreControlAction
  | DiplomacyExchangeAction
  | ProposeDiplomacyAction
  | RespondDiplomacyAction
  | ResolveCombatStepAction
  | CombatConquestAction
  | ClaimReputationTileAction
  | AllocateArtifactRewardAction
  | AbandonSectorBankruptcyAction
  | ReadyForUpkeepAction
  | ConfirmTurnAction
  | RevertTurnAction
  | ConvertColonyShipAction
  | PlaceShrineAction
  | RerollCombatDieAction
  | RerollBombardmentDieAction
  | ConfirmBombardmentAction
  | SelectBombardmentTargetsAction
  | ChoosePopulationReturnTrackAction
  | ChooseExilesOrbitalCubeAction
  | ChooseRaArtifactCubeAction
  | ChooseSpiralStartingTechAction
  | ConfigureSpiralShiftPortAction
  | ChooseMidasStartingCubeAction
  | ClaimMinorSpeciesAction
  | ActivatePulsarAction
  | ReturnBlackHoleShipAction
  | DraftFactionAction
  | BetrayAllianceAction
  | ReturnAmbassadorCubeAction
  | SetAutoPassAction
  | SetPassInAdvanceAction
  | SetCombatAutoResolveAction
  | SetCombatAutoAssignAction
  | SetCombatPlanAction
  | SetDivineInspirationAction
  | ResolveHolyCommunionAction
  | ChooseTechnoMagesStartingTechAction
  | SetTechnoMagicUpgradesAction
  | SendChatAction;
