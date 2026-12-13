/**
 * Player and Faction Types
 */

import { ShipBlueprint } from './blueprints';
import { PlayerTechTrack } from './tech';
import { DiscoveryTile } from './galaxy';

export type FactionId =
  | 'terran_federation'
  | 'terran_directorate'
  | 'terran_republic'
  | 'terran_conglomerate'
  | 'terran_union'
  | 'terran_alliance'
  | 'planta'
  | 'mechanema'
  | 'orion_hegemony'
  | 'descendants_of_draco'
  | 'hydran_progress'
  | 'eridani_empire'
  | 'wardens_of_magellan'
  | 'enlightened_of_lyra'
  | 'the_exiles'
  | 'rho_indi_syndicate'
  | 'atlantians'
  | 'mega_war_inc'
  | 'remnants_of_ra'
  | 'the_horde'
  | 'the_spiral'
  | 'legion_of_midas'
  | 'heralds_of_ragnarok'
  | 'jotunn'
  | 'kurita_prefecture'
  | 'children_of_light'
  | 'techno_mages'
  | 'vorlons'
  | 'the_sentinels';

export interface FactionInfo {
  readonly id: FactionId;
  readonly name: string;
  readonly isHuman: boolean;
  readonly defaultColor: string;
  readonly startingSectorNumber: number;
  readonly startingResources: {
    money: number;
    science: number;
    materials: number;
  };
  readonly startingDiscs: number; // usually 13 to 16
  readonly startingColonyShips: number; // usually 4
  readonly startingTechIds: string[];
  readonly traitDescription: string;
  readonly tradeRatio: number; // e.g. 2 means 2:1 trade for money
  readonly exploreActivations?: number; // Base explore activations per Explore action disc (standard 1)
  readonly researchActivations?: number; // Base research activations per Research action disc (standard 1)
  readonly upgradeActivations?: number; // Base upgrade activations per Upgrade action disc (Humans 2, Mechanema 3)
  readonly buildActivations?: number; // Base build activations per Build action disc (standard 2)
  readonly moveActivations?: number; // Base move activations per Move action disc (Humans 3, Aliens 2)
  readonly influenceActivations?: number; // Base influence activations per Influence action disc (standard 2)
  readonly influenceColonyShipRefreshes?: number; // Colony ships flipped face-up during Influence action (standard 2, Magellan 1)
  readonly reputationSlots?: number; // Capacity of reputation track (4 for Eridani, Planta, Mechanema, Hydran, Draco; 5 for Orion and Terrans)
  readonly ambassadorSlots?: number; // Number of ambassador-eligible slots on reputation track (5 for Terrans, 4 for Orion/Hydran/Eridani/Planta/Draco/Mechanema, 3 for Exiles, 2 for Rho Indi)
  readonly reputationSlotTypes?: ReputationSlotType[];
  readonly shortName?: string;
  readonly portraitUrl?: string;
  readonly historyEn?: string;
  readonly historyZh?: string;
  readonly expansionTag?: string;
}

export type ReputationSlotType = 'rep_only' | 'amb_only' | 'both';

export interface PlayerResources {
  money: number;
  science: number;
  materials: number;
}

export interface PopulationTrack {
  // Number of cubes currently on the player board (unplaced).
  // Total cubes per track is typically 12. As cubes are placed on planets,
  // the remaining cubes on the board uncover higher income values.
  cubesOnBoard: number;
}

export interface ShrineSlot {
  readonly row: number;
  readonly col: number;
  readonly costResource: 'science' | 'money' | 'materials';
  readonly costAmount: number;
  built: boolean;
  sectorId?: string;
  planetId?: string;
}

export interface ShrineBoardState {
  slots: ShrineSlot[][]; // 3 rows of 3 shrines (9 shrines total)
  rowBonusesClaimed: [boolean, boolean, boolean];
}

export interface PlayerScoreBreakdown {
  sectors: number;
  monoliths: number;
  reputation: number;
  techs: number;
  ambassadors: number;
  discoveries: number;
  speciesBonus: number;
  traitor?: number;
  total: number;
}

export interface PlayerState {
  readonly id: string;
  readonly name: string;
  readonly faction: FactionInfo;
  readonly color: string;
  resources: PlayerResources;
  blueprints: Record<string, ShipBlueprint>; // keyed by ship type: interceptor, cruiser, dreadnought, starbase
  techTrack: PlayerTechTrack;
  influenceTrack: {
    totalDiscs: number;
    discsOnTrack: number; // Uncovered upkeep = table lookup based on remaining discs
  };
  colonyShips: {
    total: number;
    ready: number;
  };
  population: {
    money: PopulationTrack;
    science: PopulationTrack;
    material: PopulationTrack;
  };
  reputationTiles: number[]; // Array of victory points drawn from bag (e.g. 1, 2, 3, 4)
  /** Kurita Prefecture Honour: tracks whether each kept Reputation Tile came from winning ('win', +1 VP) or losing ('loss', -1 VP) a battle. */
  reputationBattleOutcomes?: ('win' | 'loss')[];
  ambassadorTiles: string[]; // Player IDs of alliances
  ambassadorCubes?: Record<string, 'money' | 'science' | 'material'>; // Population cube assigned to each alliance
  keptDiscoveryTiles: DiscoveryTile[]; // 2 VP each at game end
  unlockedAncientParts: string[]; // Ancient ship parts unlocked from discoveries
  hasArtifactCodex?: boolean; // Remnants of Worlds Afar: +1 VP per controlled artifact at game end
  hasAncientMight?: boolean; // Remnants of Worlds Afar: +1 VP per 3 VP in reputation tiles at game end
  // Seekers Expansion
  magellanDiscoveryTile?: DiscoveryTile | null; // Facedown Discovery Tile on top Tech Track
  magellanDiscoveryResolved?: boolean;
  discoveryTilesUsedAsShipPartsCount?: number; // Magellan: +1 VP per Discovery Tile used as a Ship Part
  /** Atlantians: tracks whether starting Ancient Labs discovery has been triggered */
  startingAncientLabsResolved?: boolean;
  /** Vorlons (Tech Masters): number of times a Tech was placed onto a different Tech Tray (+2 base, +1 each subsequent time). */
  vorlonTechTrackSwitchCount?: number;
  shrineBoard?: ShrineBoardState; // Lyra: 3x3 Shrine Board
  hasWormholeGeneratorAbility?: boolean; // Lyra: Row 1 bonus
  lyraExtraDiscClaimed?: boolean; // Lyra: Row 3 bonus (+1 disc)
  hasPassed: boolean;
  autoPassReactions?: boolean;
  forceAutoPassReactions?: boolean;
  passInAdvance?: boolean;
  autoAssignDamage?: boolean;
  isFirstPasser: boolean;
  actionsTakenThisRound: number;
  graveyardShips: { type: string; count: number }[];
  graveyardCubes?: {
    money: number;
    science: number;
    material: number;
  };
  isEliminated?: boolean;
  /** Official rule: eliminated players immediately count and freeze their VP upon collapse (rep tiles are kept & revealed, not returned to bag). */
  eliminatedScoreBreakdown?: PlayerScoreBreakdown;
  isBot?: boolean;
  botDifficulty?: BotDifficulty;
}

export type BotDifficulty = 'easy' | 'normal' | 'hard';
