import React, { useState } from 'react';
import { PlayerState } from '../../engine/types/player';
import { calculatePlayerRoundSummary, UPKEEP_TABLE, POPULATION_TRACK_SPACES } from '../../engine/rules/economyEngine';
import { SHIP_PARTS } from '../../engine/rules/partData';
import { SectorTile } from '../../engine/types/galaxy';
import { countPlayerShips, SHIP_LIMITS } from '../../engine/rules/shipValidation';
import {
  Coins,
  FlaskConical,
  Hammer,
  CircleDot,
  Rocket,
  Layers,
  Cpu,
  Shield,
  ArrowRightLeft,
  Settings,
  LayoutDashboard,
  Trophy,
  ChevronDown,
  ChevronUp,
  Handshake,
  Swords,
  BookOpen,
  ScrollText,
} from 'lucide-react';
import { canExchangeAmbassadors, getPlayerDisplayName, getTraitorTilePenalty } from '../../engine/rules/gameReducer';
import { getPlayerReputationTrackSlots, getPlayerReputationVP } from '../../engine/rules/setup';
import { ALL_MINOR_SPECIES_TILES, MinorSpeciesTile } from '../../engine/rules/minorSpecies';
import { useLanguage } from '../../i18n/LanguageContext';
import { ShipTypeIcon } from '../common/ShipTypeIcon';
import { PlayerPresenceIcon, isPlayerSeatOnline } from '../common/PlayerPresenceIcon';
import { HoloCombatPlanIcon } from '../common/HoloCombatPlanIcon';
import {
  translateDiplomacyReason,
  translateDiscoveryName,
  translateFactionName,
  translateMinorSpeciesAbility,
  translateMinorSpeciesName,
  translateMinorSpeciesVpDesc,
  translateShipType,
  translateTechCategory,
  translateTechDesc,
  translateTechName,
} from '../../i18n/catalogTranslations';

interface PlayerBoardProps {
  player: PlayerState;
  isActive: boolean;
  sectors?: SectorTile[];
  onOpenBlueprints: () => void;
  onOpenTechMarket: () => void;
  onOpenTrade: () => void;
  onOpenPhysicalBoard?: () => void;
  onOpenCombatPlanner?: () => void;
  upcomingCombatCount?: number;
  onConvertColonyShip?: (resource: 'money' | 'science' | 'materials') => void;
  onOpenCombatSimulator?: () => void;
  onOpenFactionSheet?: () => void;
  onOpenGallery?: () => void;
  hideOpponentReputation?: boolean;
  allPlayers?: PlayerState[];
  traitorPlayerId?: string | null;
  gamePhase?: string;
  warpedUniverse?: { conduits: any } | null;
  onInitiateDiplomacy?: (targetPlayerId: string) => void;
  onBetrayAlliance?: (targetPlayerId: string) => void;
  delayedBlackHoleShips?: import('../../engine/rules/galacticEvents').BlackHoleDelayedShip[];
  onOpenMinorSpecies?: () => void;
  minorSpeciesSupply?: any[];
  hasMinorSpeciesExpansion?: boolean;
  isLocalGame?: boolean;
  members?: any[];
  currentUserId?: string;
  onlineByUserId?: Record<string, boolean>;
}

export const PlayerBoard: React.FC<PlayerBoardProps> = ({
  player,
  isActive,
  sectors = [],
  onOpenBlueprints,
  onOpenTechMarket,
  onOpenTrade,
  onOpenPhysicalBoard,
  onOpenCombatPlanner,
  upcomingCombatCount = 0,
  onConvertColonyShip,
  onOpenCombatSimulator,
  onOpenFactionSheet,
  onOpenGallery,
  hideOpponentReputation = false,
  allPlayers = [],
  traitorPlayerId = null,
  gamePhase = 'ACTION_PHASE',
  warpedUniverse,
  onInitiateDiplomacy,
  onBetrayAlliance,
  delayedBlackHoleShips = [],
  onOpenMinorSpecies,
  minorSpeciesSupply = [],
  hasMinorSpeciesExpansion = false,
  isLocalGame = false,
  members = [],
  currentUserId,
  onlineByUserId,
}) => {
  const { language, l } = useLanguage();
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return window.innerWidth < 768;
    }
    return false;
  });
  const [showFleet, setShowFleet] = useState<boolean>(false);
  const [showTech, setShowTech] = useState<boolean>(false);

  const summary = calculatePlayerRoundSummary(player);
  const deployed = countPlayerShips(sectors, player.id);

  const reputationVP = getPlayerReputationVP(player);
  const trackSlots = getPlayerReputationTrackSlots(player, allPlayers);
  const occupiedSlotCount = trackSlots.filter((s) => Boolean(s.tile)).length;
  const totalShipsDeployed = deployed.interceptor + deployed.cruiser + deployed.dreadnought + deployed.starbase;
  const isDiplomacyEnabled = allPlayers.length >= 4;

  const traitorPlayer = traitorPlayerId
    ? allPlayers.find((p) => p.id === traitorPlayerId) || (traitorPlayerId === player.id ? player : null)
    : null;
  const isSelfTraitor = traitorPlayer?.id === player.id;
  const traitorVpPenalty = getTraitorTilePenalty(traitorPlayer);
  const traitorSelfBadgeText = l(`🗡️ Traitor (${traitorVpPenalty})`, `🗡️ 背叛者 (${traitorVpPenalty})`);
  const traitorSelfTooltip = l(
    `Traitor Tile: ${traitorVpPenalty} VP penalty. Diplomacy broken.`,
    `背叛者板块：${traitorVpPenalty} VP 惩罚。外交已破裂。`
  );
  const playerSeatIndex = allPlayers.findIndex((p) => p.id === player.id);
  const playerSeatOccupant = playerSeatIndex >= 0 ? (members || []).find((m: any) => m?.seat === playerSeatIndex) : null;
  const isBoardPlayerOnline = isPlayerSeatOnline({
    isLocalGame,
    isBot: player.isBot,
    seatOccupant: playerSeatOccupant,
    currentUserId,
    onlineByUserId,
  });

  const renderBoardHeader = (compact: boolean) => {
    const padClass = compact ? 'p-1' : 'p-1.5';
    const iconClass = compact ? 'w-3.5 h-3.5' : 'w-4 h-4';
    const badgeClass = compact
      ? 'absolute -top-1 -right-1 min-w-[13px] h-[13px] px-0.5 rounded-full bg-rose-500 text-white text-[8px] font-black flex items-center justify-center leading-none'
      : 'absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-rose-500 text-white text-[9px] font-black flex items-center justify-center leading-none';

    return (
      <div className={compact ? 'flex flex-col gap-1.5' : 'flex flex-col gap-2 border-b border-slate-800 pb-2.5 mb-2.5'}>
        {/* Row 1: Only Faction Color & Name (+ status chips), no flavor text */}
        <div data-testid="playerboard-header-row-1" className="flex items-center gap-2 min-w-0">
          <PlayerPresenceIcon
            color={player.color}
            isOnline={isBoardPlayerOnline}
            size={compact ? 12 : 14}
            title={isBoardPlayerOnline ? l('Online', '在线') : l('Offline (Eclipse)', '离线（蚀）')}
            testId={`board-presence-${player.id}`}
          />
          <div className={`font-bold ${compact ? 'text-xs' : 'text-xs sm:text-sm'} text-slate-100 flex items-center gap-1.5 font-display min-w-0 truncate`}>
            <span className="truncate" title={getPlayerDisplayName(player)}>
              {getPlayerDisplayName(player)}
            </span>
            {!compact && player.isBot && (() => {
              const diff = player.botDifficulty || 'normal';
              const diffLabel = diff === 'hard' ? l('Hard', '困难') : diff === 'easy' ? l('Easy', '简单') : l('Normal', '普通');
              const diffClass =
                diff === 'hard'
                  ? 'bg-rose-950 text-rose-300 border-rose-500/70'
                  : diff === 'easy'
                  ? 'bg-slate-800 text-slate-300 border-slate-500/70'
                  : 'bg-emerald-950 text-emerald-300 border-emerald-600/70';
              return (
                <span
                  className={`text-[9px] border px-1.5 py-0.2 rounded uppercase font-sans shrink-0 ${diffClass}`}
                  title={l(`Controlled by AI (${diffLabel})`, `由 AI 自动控制（${diffLabel}）`)}
                >
                  {`🤖 AI · ${diffLabel}`}
                </span>
              );
            })()}
            {player.isEliminated && (
              <span
                data-testid="playerboard-eliminated-badge"
                className="text-[9px] font-bold bg-rose-950/90 text-rose-300 border border-rose-600 px-1.5 py-0.2 rounded uppercase font-sans shrink-0"
                title={l('Civilization eliminated from the galaxy', '该文明已被淘汰出银河')}
              >
                {l('Eliminated', '已淘汰')}
              </span>
            )}
            {player.hasPassed && !player.isEliminated && (
              <span className="text-[9px] bg-slate-800 text-amber-400 px-1 py-0.2 rounded uppercase font-sans shrink-0">
                {compact ? l('Pass', '已过') : l('Passed', '已过')}
              </span>
            )}
            {player.isFirstPasser && (
              <span
                className="text-[9px] font-bold bg-amber-950/90 text-amber-300 border border-amber-500/70 px-1 py-0.2 rounded font-sans shrink-0"
                title={l('Passed first — Starting Player next round', '本轮首位跳过 — 下回合起始玩家')}
              >
                {compact ? l('👑 1st', '👑 首家') : l('👑 1st', '👑 下轮起始')}
              </span>
            )}
          </div>
        </div>

        {/* Row 2: All Clickable Module Icons + Expand/Minimize */}
        <div data-testid="playerboard-header-row-2" className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 flex-wrap">
            {onOpenPhysicalBoard && (
              <button
                data-testid="playerboard-physical-board-btn"
                onClick={onOpenPhysicalBoard}
                className={`${padClass} hover:bg-slate-800 rounded text-slate-400 hover:text-cyan-400 transition-colors cursor-pointer`}
                title={l('Full Physical Player Board (Key: P)', '完整实体玩家面板 (快捷键: P)')}
              >
                <LayoutDashboard className={iconClass} />
              </button>
            )}
            {onOpenCombatPlanner && (
              <button
                type="button"
                data-testid="playerboard-combat-planner-btn"
                onClick={onOpenCombatPlanner}
                className={`relative ${padClass} hover:bg-slate-800 rounded text-slate-400 hover:text-cyan-400 transition-colors cursor-pointer`}
                title={l('Combat Planner (upcoming round-end battles & automation)', '战斗规划器（本轮末战斗顺序及自动化设置）')}
              >
                <HoloCombatPlanIcon className={iconClass} hasConflict={upcomingCombatCount > 0} />
                {upcomingCombatCount > 0 && (
                  <span data-testid="playerboard-combat-planner-badge" className={badgeClass}>
                    {upcomingCombatCount}
                  </span>
                )}
              </button>
            )}
            <button
              onClick={onOpenTrade}
              className={`${padClass} hover:bg-slate-800 rounded text-slate-400 hover:text-amber-400 transition-colors cursor-pointer`}
              title={
                player.faction.id === 'the_spiral'
                  ? l('Trade (2:1 Sci • 3:1 Mat/Money)', '交易 (2:1 科研 • 3:1 材料/金钱)')
                  : l(`Trade (${player.faction.tradeRatio ?? 2}:1 for Credits)`, `交易 (${player.faction.tradeRatio ?? 2}:1 兑换信用点)`)
              }
            >
              <ArrowRightLeft className={iconClass} />
            </button>
            <button
              onClick={onOpenTechMarket}
              className={`${padClass} hover:bg-slate-800 rounded text-slate-400 hover:text-pink-400 transition-colors cursor-pointer`}
              title={l('Tech Research Display', '科技研究展板')}
            >
              <Cpu className={iconClass} />
            </button>
            <button
              onClick={onOpenBlueprints}
              className={`${padClass} hover:bg-slate-800 rounded text-slate-400 hover:text-cyan-400 transition-colors cursor-pointer`}
              title={l('Ship Blueprints Designer', '飞船蓝图设计器')}
            >
              <Settings className={iconClass} />
            </button>
            {onOpenCombatSimulator && (
              <button
                onClick={onOpenCombatSimulator}
                className={`${padClass} hover:bg-slate-800 rounded text-slate-400 hover:text-red-400 transition-colors cursor-pointer`}
                /* title="Combat Simulator" */
                title={l('Combat Simulator', '战斗模拟器')}
              >
                <Swords className={iconClass} />
              </button>
            )}
            {onOpenFactionSheet && (player.faction.id as string) !== 'drafting' && (
              <button
                type="button"
                data-testid="playerboard-faction-sheet-btn"
                onClick={onOpenFactionSheet}
                className={`${padClass} hover:bg-slate-800 rounded text-slate-400 hover:text-emerald-400 transition-colors cursor-pointer`}
                title={l(
                  `${player.faction.name} Faction Sheet (Special Abilities)`,
                  `${translateFactionName(player.faction.id, player.faction.name, language)} 种族面板（查看特殊能力）`
                )}
              >
                <ScrollText className={iconClass} />
              </button>
            )}
            {onOpenGallery && (
              <button
                type="button"
                data-testid="playerboard-gallery-btn"
                onClick={onOpenGallery}
                className={`${padClass} hover:bg-slate-800 rounded text-slate-400 hover:text-sky-400 transition-colors cursor-pointer`}
                title={l('Galactic Gallery (Compendium & Reference)', '星际图鉴（科技/配件/星区/规则百科）')}
              >
                <BookOpen className={iconClass} />
              </button>
            )}
          </div>

          <button
            onClick={() => setIsCollapsed(!compact)}
            className={`${padClass} ${compact ? 'bg-slate-800 hover:bg-slate-700 text-cyan-400' : 'hover:bg-slate-800 text-slate-400 hover:text-white'} rounded transition-colors shrink-0 cursor-pointer`}
            title={compact ? l('Expand Commander Dashboard', '展开指挥官面板') : l('Minimize Dashboard', '收起面板')}
          >
            {compact ? <ChevronDown className={iconClass} /> : <ChevronUp className={iconClass} />}
          </button>
        </div>
      </div>
    );
  };

  // Collapsed compact mini-HUD
  if (isCollapsed) {
    return (
      <div
        className={`border rounded-xl p-2.5 transition-all shadow-xl backdrop-blur-md ${
          isActive
            ? 'bg-slate-900/95 border-cyan-500/80 shadow-cyan-950/50'
            : 'bg-slate-900/80 border-slate-800'
        }`}
      >
        {renderBoardHeader(true)}

        {/* Compact Resource & Status Badges Strip */}
        <div className="flex items-center gap-1.5 mt-2 pt-2 border-t border-slate-800/80 text-[10px] font-mono overflow-x-auto">
          {/* Money */}
          <div
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-yellow-950/40 border border-yellow-800/50 text-yellow-300"
            title={l(
              `Money: ${player.resources.money} | Income: +${summary.income.money} | Upkeep: -${summary.upkeep}`,
              `信用点：${player.resources.money} | 收入：+${summary.income.money} | 维护费：-${summary.upkeep}`
            )}
          >
            <Coins className="w-3 h-3 text-yellow-400" />
            <span className="font-bold">{player.resources.money}</span>
            <span className="text-[9px] text-slate-400">
              ({summary.netMoneyDelta >= 0 ? `+${summary.netMoneyDelta}` : summary.netMoneyDelta})
            </span>
          </div>

          {/* Science */}
          <div
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-pink-950/40 border border-pink-800/50 text-pink-300"
            title={l(
              `Science: ${player.resources.science} | Income: +${summary.income.science}`,
              `科研：${player.resources.science} | 收入：+${summary.income.science}`
            )}
          >
            <FlaskConical className="w-3 h-3 text-pink-400" />
            <span className="font-bold">{player.resources.science}</span>
          </div>

          {/* Materials */}
          <div
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-950/40 border border-amber-800/50 text-amber-300"
            title={l(
              `Materials: ${player.resources.materials} | Income: +${summary.income.materials}`,
              `材料：${player.resources.materials} | 收入：+${summary.income.materials}`
            )}
          >
            <Hammer className="w-3 h-3 text-amber-500" />
            <span className="font-bold">{player.resources.materials}</span>
          </div>

          {/* Discs */}
          <div
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-300"
            title={l(
              `Influence Discs on Track: ${player.influenceTrack.discsOnTrack} / ${player.influenceTrack.totalDiscs}`,
              `影响力圆片轨道：${player.influenceTrack.discsOnTrack} / ${player.influenceTrack.totalDiscs}`
            )}
          >
            <CircleDot className="w-3 h-3 text-cyan-400" />
            <span>{player.influenceTrack.discsOnTrack}</span>
          </div>

          {/* Colony Ships */}
          <div
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-indigo-300"
            title={l(
              `Colony Ships: ${player.colonyShips.ready} Ready / ${player.colonyShips.total}`,
              `殖民船：${player.colonyShips.ready} 就绪 / ${player.colonyShips.total}`
            )}
          >
            <Rocket className="w-3 h-3 text-indigo-400" />
            <span>{player.colonyShips.ready}</span>
          </div>

          {/* Magellan Scavenge Colony Ship Quick Buttons (Collapsed) */}
          {player.faction.id === 'wardens_of_magellan' && onConvertColonyShip && (
            <div className="flex items-center gap-1 ml-1 pl-1 border-l border-slate-700 text-[9px]">
              <span className="text-purple-300 font-bold">{l('Conv:', '转化:')}</span>
              <button
                onClick={() => onConvertColonyShip('money')}
                disabled={player.colonyShips.ready <= 0 || !isActive}
                className="px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 disabled:opacity-40 cursor-pointer"
                title={l('Convert 1 ready Colony Ship to 1 Money', '将 1 艘就绪殖民船转化为 1 信用点')}
              >
                +1 🪙
              </button>
              <button
                onClick={() => onConvertColonyShip('science')}
                disabled={player.colonyShips.ready <= 0 || !isActive}
                className="px-1.5 py-0.5 rounded bg-pink-500/20 hover:bg-pink-500/30 text-pink-300 border border-pink-500/40 disabled:opacity-40 cursor-pointer"
                title={l('Convert 1 ready Colony Ship to 1 Science', '将 1 艘就绪殖民船转化为 1 科研')}
              >
                +1 🔬
              </button>
              <button
                onClick={() => onConvertColonyShip('materials')}
                disabled={player.colonyShips.ready <= 0 || !isActive}
                className="px-1.5 py-0.5 rounded bg-amber-700/20 hover:bg-amber-700/30 text-amber-200 border border-amber-700/40 disabled:opacity-40 cursor-pointer"
                title={l('Convert 1 ready Colony Ship to 1 Material', '将 1 艘就绪殖民船转化为 1 材料')}
              >
                +1 ⚙️
              </button>
            </div>
          )}

          {/* Ambassadors & Minor Species */}
          {(isDiplomacyEnabled || hasMinorSpeciesExpansion) && (
            <div
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] ${
                hasMinorSpeciesExpansion && onOpenMinorSpecies ? 'cursor-pointer hover:border-indigo-400' : ''
              } ${
                (player.ambassadorTiles?.length || 0) > 0
                  ? 'bg-indigo-950/40 border-indigo-700/60 text-indigo-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400'
              }`}
              onClick={hasMinorSpeciesExpansion ? onOpenMinorSpecies : undefined}
              title={l(
                `Ambassadors: ${player.ambassadorTiles?.length || 0} / ${player.faction.ambassadorSlots ?? 3}${hasMinorSpeciesExpansion ? ' • Click to view Minor Species' : ''}`,
                `大使：${player.ambassadorTiles?.length || 0} / ${player.faction.ambassadorSlots ?? 3}${hasMinorSpeciesExpansion ? ' • 点击查看次要物种' : ''}`
              )}
            >
              <Handshake className="w-3 h-3 text-indigo-400" />
              <span>{player.ambassadorTiles?.length || 0}/{player.faction.ambassadorSlots ?? 3}</span>
            </div>
          )}

          {/* Traitor Badge (shown on the traitor's own mini-HUD) */}
          {isSelfTraitor && (
            <div
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-950/80 border border-rose-600 text-rose-300 font-bold shrink-0 animate-pulse"
              title={traitorSelfTooltip}
            >
              <span>{traitorSelfBadgeText}</span>
            </div>
          )}

          {/* Reputation */}
          <div
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-950/50 border border-amber-600/50 text-amber-300 ml-auto"
            title={
              hideOpponentReputation
                ? l(
                    `Reputation Track: ? VP (${occupiedSlotCount}/${trackSlots.length} slots occupied, secret)`,
                    `声望轨：? VP（已占 ${occupiedSlotCount}/${trackSlots.length} 格，隐藏）`
                  )
                : l(
                    `Reputation Track: ${reputationVP} VP (${occupiedSlotCount}/${trackSlots.length} slots occupied)`,
                    `声望轨：${reputationVP} VP（已占 ${occupiedSlotCount}/${trackSlots.length} 格）`
                  )
            }
          >
            <Trophy className="w-3 h-3 text-amber-400" />
            <span className="font-bold">{hideOpponentReputation ? '? VP' : `${reputationVP} VP`}</span>
          </div>
        </div>
      </div>
    );
  }

  // Expanded HUD view
  return (
    <div
      className={`border rounded-xl p-3.5 transition-all shadow-2xl backdrop-blur-md ${
        isActive
          ? 'bg-slate-900/95 border-cyan-500/80 shadow-cyan-950/40'
          : 'bg-slate-900/80 border-slate-800 opacity-95'
      }`}
    >
      {/* Player Header */}
      {renderBoardHeader(false)}

      {/* Mini Influence Disc Track & Mini Income Track */}
      {(() => {
        const maxDiscs = Math.max(13, player.influenceTrack.totalDiscs || 13);
        const discSlots = Array.from({ length: maxDiscs }, (_, i) => maxDiscs - 1 - i);
        const discsOnTrack = player.influenceTrack.discsOnTrack;
        const currentUpkeep = summary.upkeep;

        const moneyThreshold = Math.max(0, Math.min(11, player.population.money.cubesOnBoard));
        const sciThreshold = Math.max(0, Math.min(11, player.population.science.cubesOnBoard));
        const matThreshold = Math.max(0, Math.min(11, player.population.material.cubesOnBoard));

        return (
          <div className="mb-2.5 space-y-1.5 bg-slate-950/60 border border-slate-800/80 rounded-lg p-1.5">
            {/* Row 1: Mini Influence Disc Track (Upkeep 0..30 left-to-right, discs cover from right to left) */}
            <div
              data-testid="playerboard-mini-disc-track"
              onClick={onOpenPhysicalBoard}
              className={`grid gap-[2px] items-start ${onOpenPhysicalBoard ? 'cursor-pointer' : ''}`}
              style={{ gridTemplateColumns: `repeat(${maxDiscs}, minmax(0, 1fr))` }}
              title={l(
                `Influence Disc Track (${discsOnTrack}/${player.influenceTrack.totalDiscs} left, Upkeep: -${currentUpkeep}). Click to open full board (P).`,
                `影响力圆片轨道（剩余 ${discsOnTrack}/${player.influenceTrack.totalDiscs}，当前维护费: -${currentUpkeep}）。点击打开完整面板 (P)。`
              )}
            >
              {discSlots.map((slotIndex) => {
                const isCovered = slotIndex < discsOnTrack;
                const upkeepAtSlot = UPKEEP_TABLE[slotIndex] ?? 0;
                const isCurrentUpkeepSlot = slotIndex === discsOnTrack;
                const stepFromDiscEdge = discsOnTrack - slotIndex; // 1, 2, 3 for next covered discs
                const isNextStepHint = isCovered && stepFromDiscEdge >= 1 && stepFromDiscEdge <= 3;
                const stepDelta = Math.max(0, upkeepAtSlot - currentUpkeep);
                const stepCostLabel = stepDelta > 0 ? `-${stepDelta}` : '0';

                return (
                  <div
                    key={`mini_disc_${slotIndex}`}
                    className="flex flex-col items-center min-w-0"
                    title={l(
                      `Upkeep ${upkeepAtSlot}${isCovered ? ` (${stepCostLabel} after ${stepFromDiscEdge} act)` : isCurrentUpkeepSlot ? ' (Current Upkeep)' : ''}`,
                      `维护费 ${upkeepAtSlot}${isCovered ? `（再行动 ${stepFromDiscEdge} 次后 ${stepCostLabel}）` : isCurrentUpkeepSlot ? '（当前维护费）' : ''}`
                    )}
                  >
                    <div
                      className={`w-[18px] h-[18px] rounded-full border flex items-center justify-center text-[8px] font-mono leading-none tabular-nums transition-all ${
                        isCurrentUpkeepSlot
                          ? 'border-amber-400 bg-amber-950/60 text-amber-300 font-black ring-1 ring-amber-400/60'
                          : isCovered
                          ? 'border-cyan-500/70 bg-cyan-900/65 text-cyan-100 font-bold shadow-inner'
                          : 'border-slate-700/80 bg-slate-950/70 text-slate-500'
                      }`}
                    >
                      {upkeepAtSlot}
                    </div>
                    <div className="h-2.5 flex items-center justify-center">
                      {isNextStepHint && (
                        <span
                          className={`text-[7.5px] font-mono leading-none font-bold ${
                            stepDelta > 0 ? 'text-rose-400' : 'text-slate-500'
                          }`}
                        >
                          {stepCostLabel}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Row 2: Shared Mini Income Track (2..28) with Money / Science / Materials position markers */}
            <div
              data-testid="playerboard-mini-income-track"
              onClick={onOpenPhysicalBoard}
              className={`grid grid-cols-12 gap-[2px] items-start ${onOpenPhysicalBoard ? 'cursor-pointer' : ''}`}
              title={l(
                `Population Income Track — Money: +${summary.income.money} | Science: +${summary.income.science} | Materials: +${summary.income.materials}`,
                `人口产出轨道 — 信用点: +${summary.income.money} | 科研: +${summary.income.science} | 材料: +${summary.income.materials}`
              )}
            >
              {POPULATION_TRACK_SPACES.map((space) => {
                const isMoneyActive = moneyThreshold === space.cubesOnBoardThreshold;
                const isSciActive = sciThreshold === space.cubesOnBoardThreshold;
                const isMatActive = matThreshold === space.cubesOnBoardThreshold;
                const activeCount = (isMoneyActive ? 1 : 0) + (isSciActive ? 1 : 0) + (isMatActive ? 1 : 0);
                const allCovered =
                  moneyThreshold > space.cubesOnBoardThreshold &&
                  sciThreshold > space.cubesOnBoardThreshold &&
                  matThreshold > space.cubesOnBoardThreshold;

                let cellClass = 'border-slate-700/80 bg-slate-900/90 text-slate-400';
                if (activeCount > 1) {
                  cellClass = 'border-slate-300 bg-slate-800 text-white font-black ring-1 ring-slate-300/40';
                } else if (isMoneyActive) {
                  cellClass = 'border-yellow-400/90 bg-yellow-950/60 text-yellow-200 font-black';
                } else if (isSciActive) {
                  cellClass = 'border-pink-400/90 bg-pink-950/60 text-pink-200 font-black';
                } else if (isMatActive) {
                  cellClass = 'border-orange-400/90 bg-orange-950/60 text-orange-200 font-black';
                } else if (!allCovered) {
                  cellClass = 'border-slate-800/70 bg-slate-950/40 text-slate-600';
                }

                return (
                  <div key={`mini_inc_${space.slotIndex}`} className="flex flex-col items-center min-w-0">
                    <div
                      className={`w-full h-[18px] rounded-[3px] border flex items-center justify-center text-[8px] font-mono leading-none tabular-nums transition-all ${cellClass}`}
                    >
                      {space.value}
                    </div>
                    <div className="h-2 flex items-center justify-center gap-[1.5px] mt-[1.5px]">
                      {isMoneyActive && (
                        <span
                          data-testid="mini-income-marker-money"
                          className="w-[5px] h-[5px] rounded-[1px] bg-yellow-400 shadow-[0_0_4px_rgba(250,204,21,0.75)]"
                          title={l(`Money Income: +${summary.income.money}`, `信用点收入: +${summary.income.money}`)}
                        />
                      )}
                      {isSciActive && (
                        <span
                          data-testid="mini-income-marker-science"
                          className="w-[5px] h-[5px] rounded-[1px] bg-pink-400 shadow-[0_0_4px_rgba(244,114,182,0.75)]"
                          title={l(`Science Income: +${summary.income.science}`, `科研收入: +${summary.income.science}`)}
                        />
                      )}
                      {isMatActive && (
                        <span
                          data-testid="mini-income-marker-material"
                          className="w-[5px] h-[5px] rounded-[1px] bg-orange-400 shadow-[0_0_4px_rgba(251,146,60,0.75)]"
                          title={l(`Materials Income: +${summary.income.materials}`, `材料收入: +${summary.income.materials}`)}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* 3 Primary Resources Cards */}
      <div className="grid grid-cols-3 gap-1.5 mb-2.5">
        {/* Money (Credits) */}
        <div
          data-testid="playerboard-econ-money"
          className="bg-slate-950/80 border border-yellow-950/70 rounded-lg px-1.5 py-1.5 flex flex-col min-w-0"
        >
          <div className="flex items-center text-[10px] text-yellow-400 font-semibold">
            <span className="flex items-center gap-1 truncate">
              <Coins className="w-3 h-3 text-yellow-400 shrink-0" /> {l('MONEY', '信用点')}
            </span>
          </div>
          <div className="flex items-baseline gap-0.5 mt-1 whitespace-nowrap font-mono leading-none tabular-nums">
            <span className="text-sm font-bold text-yellow-300 font-display">
              {player.resources.money}
            </span>
            <span className="text-[10px] font-semibold tracking-tight text-slate-400">
              (<span className="text-emerald-400">+{summary.income.money}</span>
              <span className="text-rose-400">-{summary.upkeep}</span>)
            </span>
          </div>
        </div>

        {/* Science */}
        <div
          data-testid="playerboard-econ-science"
          className="bg-slate-950/80 border border-pink-950/50 rounded-lg px-1.5 py-1.5 flex flex-col min-w-0"
        >
          <div className="flex items-center text-[10px] text-pink-400 font-semibold">
            <span className="flex items-center gap-1 truncate">
              <FlaskConical className="w-3 h-3 text-pink-400 shrink-0" /> {l('SCIENCE', '科研')}
            </span>
          </div>
          <div className="flex items-baseline gap-0.5 mt-1 whitespace-nowrap font-mono leading-none tabular-nums">
            <span className="text-sm font-bold text-pink-300 font-display">
              {player.resources.science}
            </span>
            <span className="text-[10px] font-semibold tracking-tight text-slate-400">
              (<span className="text-emerald-400">+{summary.income.science}</span>)
            </span>
          </div>
        </div>

        {/* Materials */}
        <div
          data-testid="playerboard-econ-materials"
          className="bg-slate-950/80 border border-amber-900/40 rounded-lg px-1.5 py-1.5 flex flex-col min-w-0"
        >
          <div className="flex items-center text-[10px] text-amber-500 font-semibold">
            <span className="flex items-center gap-1 truncate">
              <Hammer className="w-3 h-3 text-amber-500 shrink-0" /> {l('MATERIALS', '材料')}
            </span>
          </div>
          <div className="flex items-baseline gap-0.5 mt-1 whitespace-nowrap font-mono leading-none tabular-nums">
            <span className="text-sm font-bold text-amber-400 font-display">
              {player.resources.materials}
            </span>
            <span className="text-[10px] font-semibold tracking-tight text-slate-400">
              (<span className="text-emerald-400">+{summary.income.materials}</span>)
            </span>
          </div>
        </div>
      </div>

      {/* Discs, Colony Ships, and Reputation Bar */}
      <div className="grid grid-cols-3 gap-1.5 text-xs mb-2">
        {/* Discs */}
        <div className="bg-slate-950/70 rounded-lg border border-slate-800/90 p-1.5 flex flex-col justify-between">
          <div className="flex items-center gap-1 text-[10px] text-slate-400">
            <CircleDot className="w-3 h-3 text-cyan-400" />
            <span>{l('Discs', '圆片')}</span>
          </div>
          <span className="font-bold text-slate-200 font-mono text-xs mt-0.5">
            {player.influenceTrack.discsOnTrack} / {player.influenceTrack.totalDiscs}
          </span>
        </div>

        {/* Colony Ships */}
        <div className="bg-slate-950/70 rounded-lg border border-slate-800/90 p-1.5 flex flex-col justify-between">
          <div className="flex items-center gap-1 text-[10px] text-slate-400">
            <Rocket className="w-3 h-3 text-indigo-400" />
            <span>{l('Colony Ships', '殖民船')}</span>
          </div>
          <span className="font-bold text-slate-200 font-mono text-xs mt-0.5">
            {player.colonyShips.ready} / {player.colonyShips.total}
          </span>
        </div>

        {/* Reputation Tiles */}
        <div className="bg-slate-950/70 rounded-lg border border-amber-800/40 px-1 py-1.5 flex flex-col justify-between">
          <div className="flex items-center justify-between text-[10px] text-amber-400">
            <span className="flex items-center gap-1">
              <Trophy className="w-3 h-3 text-amber-400" /> {l('Rep', '声望')}
            </span>
            <span className="font-bold font-mono text-amber-300">
              {hideOpponentReputation ? '? VP' : `${reputationVP} VP`}
            </span>
          </div>
          <div className="flex items-center gap-0.5 mt-0.5 overflow-hidden">
            {trackSlots.map((slot) => {
              const isAmbassador = slot.tile?.type === 'ambassador';
              const repTileObj = slot.tile?.type === 'reputation' ? slot.tile : null;
              const isRep = Boolean(repTileObj);
              const repVal = repTileObj ? (repTileObj.effectiveVp ?? repTileObj.vp) : undefined;
              const repOutcome = player.faction.id === 'kurita_prefecture' ? repTileObj?.battleOutcome : undefined;

              if (isAmbassador) {
                const allyId = slot.tile?.allyId;
                const ally = allPlayers?.find((p) => p.id === allyId);
                const allyName = slot.tile?.allyName || ally?.name || allyId || l('Ally', '盟友');
                const allyColor = slot.tile?.allyColor || ally?.color || '#818cf8';
                return (
                  <span
                    key={`hud_rep_slot_${slot.slotIndex}`}
                    className="w-3.5 h-3.5 rounded-sm border text-[8px] font-bold flex items-center justify-center font-mono bg-indigo-950/80 text-indigo-200 shrink-0 cursor-help"
                    style={{ borderColor: allyColor }}
                    title={l(
                      `Ambassador (${allyName}): +1 VP (occupying Reputation Slot #${slot.slotIndex + 1})`,
                      `大使 (${allyName})：+1 VP（占用声望槽 #${slot.slotIndex + 1}）`
                    )}
                  >
                    🤝
                  </span>
                );
              }

              return (
                <span
                  key={`hud_rep_slot_${slot.slotIndex}`}
                  className={`w-3.5 h-3.5 rounded-sm border text-[8px] font-bold flex items-center justify-center font-mono shrink-0 relative ${
                    isRep
                      ? repOutcome === 'win'
                        ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                        : repOutcome === 'loss'
                        ? 'bg-rose-500/20 border-rose-400 text-rose-300'
                        : 'bg-amber-500/20 border-amber-400 text-amber-300'
                      : 'border-dashed border-slate-800 text-slate-700'
                  }`}
                  title={
                    isRep
                      ? hideOpponentReputation
                        ? l('Facedown Reputation Tile (Secret)', '暗置声望板块（保密）')
                        : l(
                            `Reputation Tile: +${repVal} VP (Slot #${slot.slotIndex + 1})${
                              repOutcome === 'win'
                                ? ' • Honour Win (+1 Dmg Cube)'
                                : repOutcome === 'loss'
                                ? ' • Honour Loss (-1)'
                                : ''
                            }`,
                            `声望板块：+${repVal} VP（槽位 #${slot.slotIndex + 1}）${
                              repOutcome === 'win'
                                ? ' • 荣耀胜战 (+1 伤害方块)'
                                : repOutcome === 'loss'
                                ? ' • 战败减分 (-1)'
                                : ''
                            }`
                          )
                      : l(
                          `Empty Slot #${slot.slotIndex + 1} (${
                            slot.slotType === 'amb_only'
                              ? 'Ambassador Only'
                              : slot.slotType === 'both'
                              ? 'Ambassador or Reputation'
                              : 'Reputation Only'
                          })`,
                          `空槽位 #${slot.slotIndex + 1}（${
                            slot.slotType === 'amb_only'
                              ? '仅限大使'
                              : slot.slotType === 'both'
                              ? '大使或声望'
                              : '仅限声望'
                          }）`
                        )
                  }
                >
                  {isRep ? (hideOpponentReputation ? '?' : repVal) : ''}
                </span>
              );
            })}
          </div>
        </div>
      </div>

      {/* Magellan Scavenge Colony Ship Ability */}
      {player.faction.id === 'wardens_of_magellan' && onConvertColonyShip && (
        <div
          data-testid="magellan-convert-colony-ship-panel"
          className="bg-purple-950/30 rounded-lg border border-purple-800/50 p-2 mb-2 flex items-center justify-between text-xs"
        >
          <div className="flex items-center gap-1 text-[11px] text-purple-300 font-bold">
            <Rocket className="w-3.5 h-3.5 text-purple-400" />
            <span>{l('Convert Colony Ship:', '转化殖民船:')}</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => onConvertColonyShip('money')}
              disabled={player.colonyShips.ready <= 0 || !isActive}
              className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 transition-colors disabled:opacity-40 cursor-pointer"
              title={l('Convert 1 ready Colony Ship to 1 Money', '将 1 艘就绪殖民船转化为 1 信用点')}
            >
              {l('+1 🪙 Money', '+1 🪙 信用点')}
            </button>
            <button
              onClick={() => onConvertColonyShip('science')}
              disabled={player.colonyShips.ready <= 0 || !isActive}
              className="px-2 py-0.5 rounded text-[10px] font-bold bg-pink-500/20 hover:bg-pink-500/30 text-pink-300 border border-pink-500/40 transition-colors disabled:opacity-40 cursor-pointer"
              title={l('Convert 1 ready Colony Ship to 1 Science', '将 1 艘就绪殖民船转化为 1 科研')}
            >
              {l('+1 🔬 Science', '+1 🔬 科研')}
            </button>
            <button
              onClick={() => onConvertColonyShip('materials')}
              disabled={player.colonyShips.ready <= 0 || !isActive}
              className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-700/20 hover:bg-amber-700/30 text-amber-200 border border-amber-700/40 transition-colors disabled:opacity-40 cursor-pointer"
              title={l('Convert 1 ready Colony Ship to 1 Material', '将 1 艘就绪殖民船转化为 1 材料')}
            >
              {l('+1 ⚙️ Material', '+1 ⚙️ 材料')}
            </button>
          </div>
        </div>
      )}

      {/* Ambassadors & Diplomatic Relations (including Minor Species) */}
      {(isDiplomacyEnabled || hasMinorSpeciesExpansion) && (() => {
        const renderResourceCubeIcon = (cubeType?: 'money' | 'science' | 'material', testIdPrefix?: string) => {
          if (cubeType === 'money') {
            return <Coins className="w-3 h-3 text-yellow-400 shrink-0" data-testid={testIdPrefix ? `${testIdPrefix}-money` : undefined} />;
          }
          if (cubeType === 'science') {
            return <FlaskConical className="w-3 h-3 text-pink-400 shrink-0" data-testid={testIdPrefix ? `${testIdPrefix}-science` : undefined} />;
          }
          if (cubeType === 'material') {
            return <Hammer className="w-3 h-3 text-amber-500 shrink-0" data-testid={testIdPrefix ? `${testIdPrefix}-material` : undefined} />;
          }
          return null;
        };
        return (
        <div className="bg-slate-950/60 rounded-lg border border-slate-800/80 p-2 mb-2">
          <div data-testid="ambassadors-header-row" className="flex items-center justify-between gap-1.5 text-[10px] font-semibold text-slate-400 mb-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="flex items-center gap-1 text-indigo-400 shrink-0">
                <Handshake className="w-3.5 h-3.5 text-indigo-400" /> {l('Ambassadors', '大使')}
              </span>
              {isSelfTraitor && (
                <span
                  data-testid="playerboard-ambassador-traitor-badge"
                  className="text-[9px] font-bold bg-rose-950/90 text-rose-300 border border-rose-600/80 px-1.5 py-0.2 rounded font-mono shrink-0"
                  title={traitorSelfTooltip}
                >
                  {traitorSelfBadgeText}
                </span>
              )}
            </div>
            <span className="font-mono text-[9px] text-slate-400 shrink-0">
              {player.ambassadorTiles?.length || 0} / {player.faction.ambassadorSlots ?? 3} {l('Slots', '槽位')}
            </span>
          </div>

          <div data-testid="playerboard-ambassadors-pills" className="flex flex-wrap gap-1">
            {/* 1. Claimed Minor Species Ambassador Tiles */}
            {hasMinorSpeciesExpansion &&
              (player.ambassadorTiles || [])
                .filter((id) => id.startsWith('minor_species_'))
                .map((id) => {
                  const ms = ALL_MINOR_SPECIES_TILES.find((t) => t.id === id);
                  if (!ms) return null;
                  const msName = translateMinorSpeciesName(ms.id, ms.name, language);
                  const msVpDesc = translateMinorSpeciesVpDesc(ms.id, ms.vpDescription, language);
                  const msAbility = translateMinorSpeciesAbility(ms.id, ms.abilityDescription, language);
                  const msCubeIconEl = renderResourceCubeIcon(player.ambassadorCubes?.[ms.id], `ambassador-cube-${ms.id}`);
                  return (
                    <div
                      key={ms.id}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-950/55 border border-emerald-700/60 text-[10px] transition-colors max-w-full"
                      title={l(
                        `Minor Species Ambassador: ${ms.name} (${msVpDesc}) • ${ms.abilityDescription} • +${ms.vp} VP`,
                        `次要物种大使：${msName}（${msVpDesc}）• ${msAbility} • +${ms.vp} VP`
                      )}
                    >
                      <span className="text-[10px]">🌿</span>
                      <span className="font-bold text-emerald-200 truncate max-w-[95px]">{msName}</span>
                      <span className="font-mono text-[9.5px] text-emerald-300 font-bold inline-flex items-center gap-0.5 shrink-0">
                        {msCubeIconEl}
                        <span>+{ms.vp}★</span>
                      </span>
                    </div>
                  );
                })}

            {/* 2. Player-to-Player Diplomatic Relations (Compact Option A Pills: Allies & Eligible first, Ineligible reason in tooltip) */}
            {isDiplomacyEnabled &&
              allPlayers
                .filter((other) => other.id !== player.id)
                .map((other) => {
                  const isAllied = Boolean(player.ambassadorTiles?.includes(other.id));
                  const check = canExchangeAmbassadors(
                    { phase: gamePhase, traitorPlayerId, players: allPlayers, sectors, warpedUniverse: warpedUniverse ?? undefined },
                    player.id,
                    other.id
                  );
                  const canControlDiplomacy = isActive && gamePhase === 'ACTION_PHASE' && Boolean(onInitiateDiplomacy);
                  const isEligible = check.canExchange && canControlDiplomacy;
                  const isReadonlyEligible = !canControlDiplomacy && check.canExchange;
                  const isOtherTraitor = other.id === traitorPlayerId;
                  const rank = isAllied ? 0 : isEligible ? 1 : isReadonlyEligible ? 2 : isOtherTraitor ? 3 : 4;
                  return { other, isAllied, check, isEligible, isReadonlyEligible, isOtherTraitor, rank };
                })
                .sort((a, b) => a.rank - b.rank)
                .map(({ other, isAllied, check, isEligible, isReadonlyEligible, isOtherTraitor }) => {
                  const cubeIconEl = renderResourceCubeIcon(player.ambassadorCubes?.[other.id], `ambassador-cube-${other.id}`) || <span>★</span>;
                  const otherFactionName = translateFactionName(other.faction.id, other.faction.name, language);
                  const isCustomName =
                    Boolean(other.name?.trim()) &&
                    other.name.trim().toLowerCase() !== other.faction.name.trim().toLowerCase() &&
                    other.name.trim().toLowerCase() !== getPlayerDisplayName(other, { short: true }).toLowerCase();
                  const pillLabel = isCustomName
                    ? getPlayerDisplayName(other, { short: true })
                    : language === 'zh'
                    ? otherFactionName
                    : getPlayerDisplayName(other, { short: true });
                  const fullIdentity = isCustomName ? `${other.name} (${otherFactionName})` : otherFactionName;

                  if (isAllied) {
                    return (
                      <div
                        key={other.id}
                        data-testid={`diplomacy-allied-pill-${other.id}`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-950/35 border border-emerald-700/60 text-emerald-100 text-[10px] transition-colors max-w-full cursor-help"
                        title={l(
                          `Allied with ${fullIdentity} (+1 VP). Only broken if you end Move in a sector with their ship or disc.`,
                          `已与 ${fullIdentity} 结盟 (+1 VP)。仅当你在其飞船或控制圆片所在星区结束移动时才会打破同盟。`
                        )}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: other.color }}
                        />
                        <span className="font-semibold text-slate-200 truncate max-w-[90px]">{pillLabel}</span>
                        <span className="font-mono text-[9.5px] text-emerald-300 font-bold inline-flex items-center gap-0.5 shrink-0">
                          {cubeIconEl}
                          <span>+1★</span>
                        </span>
                      </div>
                    );
                  }

                  if (isEligible) {
                    return (
                      <button
                        key={other.id}
                        type="button"
                        onClick={() => onInitiateDiplomacy?.(other.id)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-950/75 hover:bg-indigo-900 border border-indigo-500/80 text-indigo-100 hover:text-white text-[10px] font-semibold transition cursor-pointer shadow-sm shadow-indigo-950/50 group max-w-full"
                        title={l(
                          `Click to exchange Ambassadors with ${fullIdentity} • +1 VP each`,
                          `点击与 ${fullIdentity} 交换大使 • 双方各 +1 VP`
                        )}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: other.color }}
                        />
                        <span className="font-bold text-slate-100 truncate max-w-[90px]">{pillLabel}</span>
                        <span className="text-[9px] text-indigo-300 group-hover:text-white font-bold inline-flex items-center gap-0.5 shrink-0">
                          <Handshake className="w-2.5 h-2.5" /> {l('Exchange', '交换')}
                        </span>
                      </button>
                    );
                  }

                  if (isReadonlyEligible) {
                    return (
                      <div
                        key={other.id}
                        data-testid={`diplomacy-readonly-eligible-${other.id}`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-900/75 border border-slate-700/80 text-slate-300 text-[10px] cursor-default max-w-full"
                        title={l(
                          `Diplomatic connection available with ${fullIdentity} (switch to active player's turn to exchange)`,
                          `与 ${fullIdentity} 外交连通（需切换至当前行动玩家回合方可交换）`
                        )}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0 opacity-80"
                          style={{ backgroundColor: other.color }}
                        />
                        <span className="truncate max-w-[90px]">{pillLabel}</span>
                        <span className="text-[9px] text-slate-400 font-mono shrink-0">
                          · {l('Connected', '已连通')}
                        </span>
                      </div>
                    );
                  }

                  const otherTraitorPenalty = getTraitorTilePenalty(other);
                  const localizedReason = check.reason ? translateDiplomacyReason(check.reason, language) : '';
                  return (
                    <div
                      key={other.id}
                      data-testid={
                        isOtherTraitor
                          ? `diplomacy-traitor-pill-${other.id}`
                          : `diplomacy-ineligible-pill-${other.id}`
                      }
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] max-w-full ${
                        isOtherTraitor
                          ? 'bg-rose-950/45 border-rose-800/70 text-rose-200 cursor-not-allowed'
                          : 'bg-slate-950/50 border-slate-800/80 text-slate-500 opacity-70 cursor-help'
                      }`}
                      title={
                        localizedReason
                          ? `${fullIdentity}: ${localizedReason}`
                          : l(`${fullIdentity}: Not eligible for diplomacy`, `${fullIdentity}：暂不可外交`)
                      }
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${isOtherTraitor ? 'opacity-85' : 'opacity-40'}`}
                        style={{ backgroundColor: other.color }}
                      />
                      <span className="truncate max-w-[95px]">{pillLabel}</span>
                      {isOtherTraitor && (
                        <span className="text-[9px] font-bold text-rose-300 shrink-0 font-mono">
                          {l(`🗡️ Traitor (${otherTraitorPenalty})`, `🗡️ 背叛者 (${otherTraitorPenalty})`)}
                        </span>
                      )}
                    </div>
                  );
                })}
          </div>

          {/* 3. Minor Species Expansion Contacts Button / Status */}
          {hasMinorSpeciesExpansion && (
            <div
              className={`flex items-center justify-between text-[10px] ${
                isDiplomacyEnabled || (player.ambassadorTiles || []).some((id) => id.startsWith('minor_species_'))
                  ? 'pt-1.5 border-t border-slate-800/80 mt-1.5'
                  : ''
              }`}
            >
              <div className="flex items-center gap-1 text-slate-400">
                <span className="text-xs">🌿</span>
                <span>{l('Minor Species:', '次要物种:')}</span>
                <span className="text-emerald-300 font-bold font-mono">
                  {minorSpeciesSupply?.length ?? 0} {l('in Galaxy', '在银河中')}
                </span>
              </div>
              {onOpenMinorSpecies && (
                <button
                  type="button"
                  onClick={onOpenMinorSpecies}
                  className="px-2 py-0.5 rounded bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-600/60 text-emerald-300 hover:text-white text-[9.5px] font-bold transition flex items-center gap-1 cursor-pointer"
                  title={l('Open Minor Species window to view abilities or form diplomatic relations', '打开次要物种窗口查看能力或建立外交关系')}
                >
                  <span>{l('View & Ally', '查看与结盟')}</span>
                  <span className="text-[10px]">➔</span>
                </button>
              )}
            </div>
          )}
        </div>
        );
      })()}

      {!(isDiplomacyEnabled || hasMinorSpeciesExpansion) && isSelfTraitor && (
        <div
          data-testid="playerboard-ambassador-traitor-badge"
          className="inline-flex items-center px-2 py-0.5 mb-2 rounded bg-rose-950/90 text-rose-300 border border-rose-600/80 text-[9.5px] font-bold font-mono"
          title={traitorSelfTooltip}
        >
          {traitorSelfBadgeText}
        </div>
      )}

      {/* Collapsible Secondary Drawers: Fleet Supply & Researched Techs */}
      <div className="space-y-1.5">
        {/* Fleet Supply Toggle */}
        <div className="bg-slate-950/50 rounded-lg border border-slate-800/70 overflow-hidden">
          <button
            type="button"
            onClick={() => setShowFleet((prev) => !prev)}
            className="w-full px-2 py-1.5 flex items-center justify-between text-[10px] font-semibold text-slate-400 hover:text-slate-200 transition-colors"
          >
            <span className="flex items-center gap-1 text-cyan-400">
              {language === 'zh' ? (
                <>
                  <Rocket className="w-3 h-3" /> 现役舰队 ({totalShipsDeployed})
                </>
              ) : (
                <>
                  <Rocket className="w-3 h-3" /> Fleet In Service ({totalShipsDeployed})
                </>
              )}
            </span>
            <span className="flex items-center gap-1 font-mono text-[9px] text-slate-500">
              {showFleet ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </span>
          </button>
          {showFleet && (
            <div className={`p-2 pt-0 grid ${player.faction.id === 'the_exiles' ? 'grid-cols-5' : 'grid-cols-4'} gap-1 text-center font-mono`}>
              <div className="bg-slate-900/90 rounded py-0.5 px-1 border border-slate-800 flex flex-col items-center">
                <ShipTypeIcon shipType="interceptor" size={10} className="text-cyan-400 my-0.5" />
                <div className="text-[8px] text-slate-400 uppercase">{l('Int', '拦截')}</div>
                <div className="text-[10px] font-bold text-cyan-300">
                  {deployed.interceptor}/{SHIP_LIMITS.interceptor}
                </div>
              </div>
              {player.faction.id === 'children_of_light' ? (
                <div className="bg-slate-900/90 rounded py-0.5 px-1 border border-fuchsia-800/70 flex flex-col items-center">
                  <ShipTypeIcon shipType="ancient" factionId={player.faction.id} size={10} className="text-fuchsia-300 my-0.5" />
                  <div className="text-[8px] text-fuchsia-300 uppercase">{l('Anc', '远古')}</div>
                  <div className="text-[10px] font-bold text-fuchsia-200">
                    {deployed.ancient}
                  </div>
                </div>
              ) : (
                <div className="bg-slate-900/90 rounded py-0.5 px-1 border border-slate-800 flex flex-col items-center">
                  <ShipTypeIcon shipType="cruiser" size={10} className="text-cyan-400 my-0.5" />
                  <div className="text-[8px] text-slate-400 uppercase">{l('Cru', '巡洋')}</div>
                  <div className="text-[10px] font-bold text-cyan-300">
                    {deployed.cruiser}/{SHIP_LIMITS.cruiser}
                  </div>
                </div>
              )}
              <div className="bg-slate-900/90 rounded py-0.5 px-1 border border-slate-800 flex flex-col items-center">
                <ShipTypeIcon shipType="dreadnought" size={10} className="text-cyan-400 my-0.5" />
                <div className="text-[8px] text-slate-400 uppercase">{l('Dre', '无畏')}</div>
                <div className="text-[10px] font-bold text-cyan-300">
                  {deployed.dreadnought}/{SHIP_LIMITS.dreadnought}
                </div>
              </div>
              <div className="bg-slate-900/90 rounded py-0.5 px-1 border border-slate-800 flex flex-col items-center">
                <ShipTypeIcon shipType="starbase" size={10} className="text-cyan-400 my-0.5" />
                <div className="text-[8px] text-slate-400 uppercase">{l('Sta', '星基')}</div>
                <div className="text-[10px] font-bold text-cyan-300">
                  {deployed.starbase}/{SHIP_LIMITS.starbase}
                </div>
              </div>
              {player.faction.id === 'the_exiles' && (
                <div className="bg-slate-900/90 rounded py-0.5 px-1 border border-slate-800 flex flex-col items-center">
                  <ShipTypeIcon shipType="orbital" size={10} className="text-cyan-400 my-0.5" />
                  <div className="text-[8px] text-slate-400 uppercase">{l('Orb', '轨道')}</div>
                  <div className="text-[10px] font-bold text-cyan-300">
                    {deployed.orbital}/{SHIP_LIMITS.orbital}
                  </div>
                </div>
              )}

              {delayedBlackHoleShips && delayedBlackHoleShips.filter((s) => s.ownerId === player.id).length > 0 && (
                <div className={`${player.faction.id === 'the_exiles' ? 'col-span-5' : 'col-span-4'} mt-1 p-1 rounded bg-indigo-950/60 border border-indigo-700/50 text-[9px] text-indigo-200 text-left flex items-center justify-between`}>
                  <span className="flex items-center gap-1 font-sans font-semibold">
                    <span>🌀</span> {l('In Black Hole:', '黑洞滞留:')}
                  </span>
                  <span className="font-mono font-bold">
                    {delayedBlackHoleShips
                      .filter((s) => s.ownerId === player.id)
                      .map((s) => `${language === 'zh' ? translateShipType(s.shipType, language) : s.shipType.slice(0, 3).toUpperCase()} (R${s.returnRound})`)
                      .join(', ')}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Researched Technologies Toggle */}
        {player.techTrack.researched.length > 0 && (
          <div className="bg-slate-950/50 rounded-lg border border-slate-800/70 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowTech((prev) => !prev)}
              className="w-full px-2 py-1.5 flex items-center justify-between text-[10px] font-semibold text-slate-400 hover:text-slate-200 transition-colors"
            >
              <span className="flex items-center gap-1 text-pink-400">
                <Cpu className="w-3 h-3" /> {l('Researched Techs', '已研发科技')} ({player.techTrack.researched.length})
              </span>
              <span className="flex items-center gap-1 font-mono text-[9px] text-slate-500">
                {showTech ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </span>
            </button>
            {showTech && (
              <div className="p-2 pt-0 flex flex-wrap gap-1 max-h-32 overflow-y-auto">
                {player.techTrack.researched.map((tech) => {
                  const techName = translateTechName(tech.id, tech.name, language);
                  const techDesc = translateTechDesc(tech.id, tech.description, language);
                  const techCat = translateTechCategory(tech.category, language);
                  return (
                    <span
                      key={tech.id}
                      title={l(
                        `${tech.name} (${tech.category.toUpperCase()} Tech)\n\n${tech.description}\nBase Cost: ${tech.baseCost} Science${tech.victoryPoints ? ` • +${tech.victoryPoints} VP` : ''}`,
                        `${techName}（${techCat}科技）\n\n${techDesc}\n基础花费：${tech.baseCost} 科研${tech.victoryPoints ? ` • +${tech.victoryPoints} VP` : ''}`
                      )}
                      className={`text-[9px] font-semibold px-1.5 py-0.2 rounded border cursor-help transition-all hover:scale-105 ${
                        tech.category === 'military'
                          ? 'bg-rose-950/50 border-rose-800/60 text-rose-300 hover:border-rose-500'
                          : tech.category === 'grid'
                          ? 'bg-emerald-950/50 border-emerald-800/60 text-emerald-300 hover:border-emerald-500'
                          : tech.category === 'nano'
                          ? 'bg-sky-950/50 border-sky-800/60 text-sky-300 hover:border-sky-500'
                          : 'bg-purple-950/50 border-purple-800/60 text-purple-300 hover:border-purple-500'
                      }`}
                    >
                      {techName}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Kept Discoveries Badge */}
        {((player.keptDiscoveryTiles && player.keptDiscoveryTiles.length > 0) ||
          (player.unlockedAncientParts && player.unlockedAncientParts.length > 0)) && (
          <div
            className="px-2 py-1 bg-amber-950/30 border border-amber-800/40 rounded-lg flex flex-col gap-0.5 text-[9.5px]"
            title={player.keptDiscoveryTiles?.map((t) => `${translateDiscoveryName(t.id, t.name, language)} (+2 VP)`).join('\n')}
          >
            <div className="flex items-center justify-between">
              <span className="text-amber-400 font-semibold flex items-center gap-1">
                ★ {l('Kept Discoveries', '保留探索板块')} ({player.keptDiscoveryTiles?.length || 0})
              </span>
              <span className="text-amber-300 font-bold font-mono">
                +{((player.keptDiscoveryTiles?.length || 0) * 2)} VP
              </span>
            </div>
            {player.keptDiscoveryTiles && player.keptDiscoveryTiles.length > 0 && (
              <div className="text-[8.5px] text-amber-200/70 truncate">
                {player.keptDiscoveryTiles.map((t) => translateDiscoveryName(t.id, t.name, language)).join(', ')}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
