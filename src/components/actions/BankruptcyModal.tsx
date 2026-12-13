import React, { useState } from 'react';
import { PlayerState } from '../../engine/types/player';
import { SectorTile } from '../../engine/types/galaxy';
import {
  UPKEEP_TABLE,
  abandonSectorForUpkeep,
  getAllowedReturnTracksForPlanet,
  getFlexibleColonizedPlanets,
  getIncomeForTrack,
  getTradeRateForResource,
  getUpkeepForDiscs,
} from '../../engine/rules/economyEngine';
import {
  AlertTriangle,
  Disc,
  Skull,
  ArrowRight,
  ShieldAlert,
  Globe,
  MapPin,
  Minimize2,
  Maximize2,
  RotateCcw,
  Coins,
  CheckCircle2,
  Check,
  Undo2,
  FlaskConical,
  Hammer,
} from 'lucide-react';
import { useLanguage } from '../../i18n/LanguageContext';

interface BankruptcyModalProps {
  player: PlayerState;
  deficit: number;
  sectors: SectorTile[];
  onAbandonSector: (sectorId: string, returnTracks?: Record<string, 'money' | 'science' | 'material'>) => void;
  onEmergencyTrade?: (from: 'materials' | 'science') => void;
  onSelectSector?: (sector: SectorTile) => void;
  selectedSectorId?: string | null;
  stagedTrades?: { materials: number; science: number };
  stagedAbandonedSectorIds?: string[];
  abandonReturnTrack?: Record<string, 'money' | 'science' | 'material'>;
  onStageTrade?: (from: 'materials' | 'science', delta: 1 | -1) => void;
  onToggleAbandonSector?: (sectorId: string) => void;
  onChangeReturnTrack?: (planetKey: string, track: 'money' | 'science' | 'material') => void;
  onConfirmPlan?: (plan: {
    trades: { materials: number; science: number };
    abandonedSectorIds: string[];
    abandonReturnTrack?: Record<string, 'money' | 'science' | 'material'>;
  }) => void;
  onResetPlan?: () => void;
}

export const BankruptcyModal: React.FC<BankruptcyModalProps> = ({
  player,
  deficit,
  sectors,
  onAbandonSector,
  onEmergencyTrade,
  onSelectSector,
  selectedSectorId,
  stagedTrades: propsStagedTrades,
  stagedAbandonedSectorIds: propsStagedAbandonedSectorIds,
  abandonReturnTrack: propsAbandonReturnTrack,
  onStageTrade,
  onToggleAbandonSector,
  onChangeReturnTrack,
  onConfirmPlan,
  onResetPlan,
}) => {
  const { l } = useLanguage();
  const [isMinimized, setIsMinimized] = useState<boolean>(false);
  const [showReturnWarning, setShowReturnWarning] = useState<boolean>(false);
  const [localTrades, setLocalTrades] = useState<{ materials: number; science: number }>({
    materials: 0,
    science: 0,
  });
  const [localAbandoned, setLocalAbandoned] = useState<string[]>([]);
  const [localReturnTrack, setLocalReturnTrack] = useState<Record<string, 'money' | 'science' | 'material'>>({});

  const stagedTrades = propsStagedTrades ?? localTrades;
  const stagedAbandonedSectorIds = propsStagedAbandonedSectorIds ?? localAbandoned;
  const abandonReturnTrack = propsAbandonReturnTrack ?? localReturnTrack;

  const handleSetReturnTrack = (planetKey: string, track: 'money' | 'science' | 'material') => {
    setShowReturnWarning(false);
    if (onChangeReturnTrack) {
      onChangeReturnTrack(planetKey, track);
    } else {
      setLocalReturnTrack((prev) => ({
        ...prev,
        [planetKey]: track,
      }));
    }
  };

  const controlledSectors = sectors.filter((s) => s.discOwner === player.id);
  const matTradeRatio = getTradeRateForResource(player, 'material').spend;
  const sciTradeRatio = getTradeRateForResource(player, 'science').spend;

  // Staged simulation using official upkeep and sector abandonment logic
  const simulation = React.useMemo(() => {
    let simPlayer: PlayerState = JSON.parse(JSON.stringify(player));
    let simSectors: SectorTile[] = JSON.parse(JSON.stringify(sectors));
    let totalSavedUpkeep = 0;

    // Apply staged trades
    const matTraded = stagedTrades.materials;
    const sciTraded = stagedTrades.science;
    simPlayer.resources.materials -= matTraded * matTradeRatio;
    simPlayer.resources.science -= sciTraded * sciTradeRatio;
    simPlayer.resources.money += matTraded + sciTraded;

    // Apply staged sector abandonments in sequence
    const simPlayersBeforeSector: Record<string, PlayerState> = {};
    const missingReturnChoices: Array<{
      sectorId: string;
      sectorNumber: number;
      planetKey: string;
      isOrbital: boolean;
    }> = [];

    for (const secId of stagedAbandonedSectorIds) {
      const sec = simSectors.find((s) => s.id === secId);
      if (sec && sec.discOwner === simPlayer.id) {
        simPlayersBeforeSector[sec.id] = JSON.parse(JSON.stringify(simPlayer));
        const flexPlanets = getFlexibleColonizedPlanets(sec, simPlayer.id);
        for (const fp of flexPlanets) {
          const { selectableTracks } = getAllowedReturnTracksForPlanet(simPlayer, fp.allowedTracks);
          const chosen = abandonReturnTrack[fp.planetKey];
          if (!chosen || !selectableTracks.includes(chosen)) {
            missingReturnChoices.push({
              sectorId: sec.id,
              sectorNumber: sec.sectorNumber,
              planetKey: fp.planetKey,
              isOrbital: fp.isOrbital,
            });
          }
        }
        const { updatedPlayer, savedUpkeep } = abandonSectorForUpkeep(simPlayer, sec, abandonReturnTrack);
        simPlayer = updatedPlayer;
        totalSavedUpkeep += savedUpkeep;
      }
    }

    const initialUpkeep = getUpkeepForDiscs(player.influenceTrack.discsOnTrack);
    const projectedUpkeep = getUpkeepForDiscs(simPlayer.influenceTrack.discsOnTrack);
    const upkeepReduction = Math.max(0, initialUpkeep - projectedUpkeep);
    const initialMoneyIncome = getIncomeForTrack(player.population.money.cubesOnBoard);
    const projectedMoneyIncome = getIncomeForTrack(simPlayer.population.money.cubesOnBoard);
    const lostMoneyIncome = Math.max(0, initialMoneyIncome - projectedMoneyIncome);
    const projectedMoney = simPlayer.resources.money;
    const projectedDeficit = projectedMoney < 0 ? Math.abs(projectedMoney) : 0;
    const projectedSurplus = projectedMoney > 0 ? projectedMoney : 0;
    const isSolvent = projectedMoney >= 0;

    return {
      simPlayer,
      simSectors,
      simPlayersBeforeSector,
      missingReturnChoices,
      totalSavedUpkeep,
      initialUpkeep,
      projectedUpkeep,
      upkeepReduction,
      initialMoneyIncome,
      projectedMoneyIncome,
      lostMoneyIncome,
      projectedMoney,
      projectedDeficit,
      projectedSurplus,
      isSolvent,
    };
  }, [player, sectors, stagedTrades, stagedAbandonedSectorIds, abandonReturnTrack, matTradeRatio, sciTradeRatio]);

  const canTradeMaterials = simulation.simPlayer.resources.materials >= matTradeRatio;
  const canTradeScience = simulation.simPlayer.resources.science >= sciTradeRatio;
  const hasStagedDecisions =
    stagedTrades.materials > 0 || stagedTrades.science > 0 || stagedAbandonedSectorIds.length > 0;

  const handleStageTrade = (from: 'materials' | 'science', delta: 1 | -1) => {
    if (onStageTrade) {
      onStageTrade(from, delta);
    } else {
      setLocalTrades((prev) => ({
        ...prev,
        [from]: Math.max(0, prev[from] + delta),
      }));
    }
  };

  const handleToggleAbandonSector = (sectorId: string) => {
    if (onToggleAbandonSector) {
      onToggleAbandonSector(sectorId);
    } else {
      setLocalAbandoned((prev) =>
        prev.includes(sectorId) ? prev.filter((id) => id !== sectorId) : [...prev, sectorId]
      );
    }
  };

  const handleResetDecisions = () => {
    setShowReturnWarning(false);
    setLocalTrades({ materials: 0, science: 0 });
    setLocalAbandoned([]);
    setLocalReturnTrack({});
    if (onResetPlan) onResetPlan();
  };

  const canConfirm =
    simulation.isSolvent ||
    (controlledSectors.length > 0 && stagedAbandonedSectorIds.length === controlledSectors.length) ||
    controlledSectors.length === 0;

  const missingReturnCount = simulation.missingReturnChoices.length;

  const handleConfirm = () => {
    if (!canConfirm) return;
    if (missingReturnCount > 0) {
      setShowReturnWarning(true);
      if (isMinimized) {
        setIsMinimized(false);
      }
      return;
    }
    if (onConfirmPlan) {
      onConfirmPlan({
        trades: stagedTrades,
        abandonedSectorIds: stagedAbandonedSectorIds,
        abandonReturnTrack,
      });
    } else {
      // Fallback
      for (let i = 0; i < stagedTrades.materials; i++) {
        onEmergencyTrade?.('materials');
      }
      for (let i = 0; i < stagedTrades.science; i++) {
        onEmergencyTrade?.('science');
      }
      for (const id of stagedAbandonedSectorIds) {
        onAbandonSector(id, abandonReturnTrack);
      }
    }
  };

  // Upkeep savings for abandoning 1 more sector from current simulation point
  const currentSimDiscs = simulation.simPlayer.influenceTrack.discsOnTrack;
  const currentSimUpkeep = UPKEEP_TABLE[currentSimDiscs] ?? 30;
  const nextSimUpkeep = UPKEEP_TABLE[Math.min(16, currentSimDiscs + 1)] ?? 0;
  const nextUpkeepSavings = Math.max(0, currentSimUpkeep - nextSimUpkeep);

  // Minimized Bottom HUD Bar allows full interaction with the Galaxy Map
  if (isMinimized) {
    return (
      <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 w-full max-w-4xl px-4 animate-in fade-in slide-in-from-bottom-4 duration-200">
        <div
          className={`bg-slate-950/95 border-2 ${
            simulation.isSolvent ? 'border-emerald-500' : 'border-rose-600'
          } rounded-2xl p-4 shadow-2xl backdrop-blur-md flex flex-wrap items-center justify-between gap-3 text-slate-100`}
        >
          <div className="flex items-center gap-3">
            <div
              className={`p-2 rounded-xl ${
                simulation.isSolvent
                  ? 'bg-emerald-600/20 text-emerald-400 border border-emerald-600/40'
                  : 'bg-rose-600/20 text-rose-400 border border-rose-600/40'
              } shrink-0`}
            >
              {simulation.isSolvent ? (
                <CheckCircle2 className="w-5 h-5" />
              ) : (
                <AlertTriangle className="w-5 h-5 animate-pulse" />
              )}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`font-display font-black text-sm ${
                    simulation.isSolvent ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {simulation.isSolvent
                    ? l('DEFICIT RESOLVED', '赤字已解决')
                    : l('TACTICAL BANKRUPTCY', '战术破产')}
                </span>
                <span
                  data-testid="bankruptcy-projected-balance"
                  className={`text-xs px-2 py-0.5 rounded-full font-mono font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                    simulation.isSolvent
                      ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300'
                      : 'bg-rose-500/20 border border-rose-500/40 text-rose-300'
                  }`}
                >
                  <span>{simulation.isSolvent ? l('Treasury:', '预计国库：') : l('Projected:', '预计赤字：')}</span>
                  <span>
                    {simulation.isSolvent
                      ? simulation.projectedSurplus > 0
                        ? `+${simulation.projectedSurplus} (${l('Solvent', '偿付恢复')})`
                        : l('0 (Solvent)', '0（偿付恢复）')
                      : `-${simulation.projectedDeficit}`}
                  </span>
                  <Coins className="w-3.5 h-3.5 text-yellow-400 shrink-0" />
                </span>
                <span
                  data-testid="bankruptcy-upkeep-summary"
                  className="text-xs px-2 py-0.5 rounded-full font-mono font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 bg-slate-900 border border-slate-700 text-cyan-300"
                >
                  <Disc className="w-3 h-3 text-cyan-400 shrink-0" />
                  <span>{l('Upkeep:', '维护费：')}</span>
                  {simulation.projectedUpkeep !== simulation.initialUpkeep ? (
                    <span>
                      {simulation.initialUpkeep} → <span className="text-emerald-300">{simulation.projectedUpkeep}</span>
                    </span>
                  ) : (
                    <span>{simulation.projectedUpkeep}</span>
                  )}
                </span>
                {simulation.lostMoneyIncome > 0 && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full font-mono font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 bg-amber-950/60 border border-amber-700/60 text-amber-300">
                    <span>{l('Income:', '金钱收益：')}</span>
                    <span>
                      {simulation.initialMoneyIncome} → {simulation.projectedMoneyIncome}
                    </span>
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-300">
                {missingReturnCount > 0 ? (
                  <span className="text-amber-300 font-semibold">
                    {l(
                      `Staged: ${stagedAbandonedSectorIds.length} sectors (${missingReturnCount} Wild/Orbital cube return track selection needed).`,
                      `已暂存：弃置 ${stagedAbandonedSectorIds.length} 个星区（尚有 ${missingReturnCount} 枚万能/轨道站人口方块需选择返回轨道）。`
                    )}
                  </span>
                ) : (
                  l(
                    `Staged: ${stagedAbandonedSectorIds.length} sectors, ${stagedTrades.materials + stagedTrades.science} trades. Reset decision or confirm when satisfied.`,
                    `已暂存：弃置 ${stagedAbandonedSectorIds.length} 个星区，紧急交易 ${stagedTrades.materials + stagedTrades.science} 次。可随时重置或确认方案。`
                  )
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasStagedDecisions}
              onClick={handleResetDecisions}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:pointer-events-none text-slate-300 hover:text-white text-xs font-bold flex items-center gap-1 transition border border-slate-700"
              title={l('Reset all staged trades and sector abandonment decisions', '重置所有已暂存的资源交易与星区弃置决定')}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{l('Reset', '重置')}</span>
            </button>

            <button
              type="button"
              disabled={!canConfirm}
              onClick={handleConfirm}
              className={`px-3 py-1.5 rounded-xl font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 shadow transition disabled:opacity-40 disabled:pointer-events-none cursor-pointer ${
                missingReturnCount > 0
                  ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                  : simulation.isSolvent
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  : 'bg-rose-600 hover:bg-rose-500 text-white'
              }`}
            >
              <Check className="w-3.5 h-3.5" />
              <span>
                {missingReturnCount > 0
                  ? l(`Choose Track (${missingReturnCount})`, `选择轨道 (${missingReturnCount})`)
                  : l('Confirm', '确认')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setIsMinimized(false)}
              className="px-3 py-1.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-slate-950 font-bold text-xs uppercase tracking-wider flex items-center gap-1.5 shadow transition ml-1"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span>{l(`Expand (${controlledSectors.length})`, `展开 (${controlledSectors.length})`)}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900/98 border-2 border-rose-600/90 rounded-2xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl shadow-rose-950 text-slate-100 flex flex-col gap-4 animate-in fade-in zoom-in-95 duration-200 max-h-[92vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-rose-900/50 pb-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-rose-600/20 border border-rose-600/40 rounded-xl text-rose-400">
              <AlertTriangle className="w-6 h-6 animate-pulse" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  className={`text-lg sm:text-xl font-display font-black tracking-wide ${
                    simulation.isSolvent ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {simulation.isSolvent
                    ? l('Deficit Resolved — Solvency Restored!', '赤字已解决 —— 偿付能力已恢复！')
                    : l('Tactical Bankruptcy Required', '需要执行战术破产')}
                </h2>
                <span
                  data-testid="bankruptcy-projected-balance"
                  className={`text-xs px-2 py-0.5 rounded-full font-mono font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                    simulation.isSolvent
                      ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300'
                      : 'bg-rose-500/20 border border-rose-500/40 text-rose-300'
                  }`}
                >
                  <span>{simulation.isSolvent ? l('Treasury:', '国库：') : l('Deficit:', '赤字：')}</span>
                  <span>
                    {simulation.isSolvent
                      ? simulation.projectedSurplus > 0
                        ? `+${simulation.projectedSurplus} (${l('Solvent', '偿付恢复')})`
                        : l('0 (Solvent)', '0（偿付恢复）')
                      : `-${simulation.projectedDeficit}`}
                  </span>
                  <Coins className="w-3.5 h-3.5 text-yellow-400 shrink-0" />
                </span>
                <span
                  data-testid="bankruptcy-upkeep-summary"
                  className="text-xs px-2 py-0.5 rounded-full font-mono font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 bg-slate-950 border border-slate-700 text-cyan-300"
                >
                  <Disc className="w-3 h-3 text-cyan-400 shrink-0" />
                  <span>{l('Upkeep:', '维护费：')}</span>
                  {simulation.projectedUpkeep !== simulation.initialUpkeep ? (
                    <span>
                      {simulation.initialUpkeep} → <span className="text-emerald-300">{simulation.projectedUpkeep}</span>
                    </span>
                  ) : (
                    <span>{simulation.projectedUpkeep}</span>
                  )}
                </span>
                {simulation.lostMoneyIncome > 0 && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full font-mono font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 bg-amber-950/60 border border-amber-700/60 text-amber-300">
                    <span>{l('Income:', '金钱收益：')}</span>
                    <span>
                      {simulation.initialMoneyIncome} → {simulation.projectedMoneyIncome}
                    </span>
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {l('Stage resource trades or sector abandonments. You can ', '暂存资源交易或弃置星区。在确认前，你可以随时')}
                <strong className="text-amber-300">{l('reset decisions', '重置决定')}</strong>
                {l(' at any time before confirming.', '。')}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setIsMinimized(true)}
            className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-bold transition border border-slate-700"
            title={l('Minimize to inspect the Galaxy Map', '最小化以查看星系地图')}
          >
            <Minimize2 className="w-3.5 h-3.5" />
            <span>{l('View Map', '查看地图')}</span>
          </button>
        </div>

        {/* Voluntary Resource Trading Section */}
        <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2 shrink-0">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-slate-300 flex items-center gap-1.5">
              <Coins className="w-4 h-4 text-yellow-400" />
              <span>{l(`Voluntary Emergency Resource Trade (${matTradeRatio}:1${sciTradeRatio !== matTradeRatio ? ` • ${sciTradeRatio}:1 Sci` : ''})`, `自愿紧急资源交易 (${matTradeRatio}:1${sciTradeRatio !== matTradeRatio ? ` • ${sciTradeRatio}:1 科研` : ''})`)}</span>
            </span>
            <span className="text-[11px] text-slate-400">
              {l('Decide how many resources to trade into money.', '决定将多少资源兑换为信用点（金钱）。')}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(
              [
                {
                  key: 'materials' as const,
                  ratio: matTradeRatio,
                  icon: <Hammer className="w-3.5 h-3.5 text-amber-500 shrink-0" />,
                  label: l('Mat', '材料'),
                  avail: simulation.simPlayer.resources.materials,
                  staged: stagedTrades.materials,
                  canTrade: canTradeMaterials,
                  cardClass: 'bg-orange-950/30 border-orange-700/50',
                  titleClass: 'text-orange-200',
                  subClass: 'text-orange-400/80',
                  undoClass: 'bg-orange-900/80 hover:bg-orange-800 text-orange-200',
                  addClass: 'bg-orange-600 hover:bg-orange-500',
                },
                {
                  key: 'science' as const,
                  ratio: sciTradeRatio,
                  icon: <FlaskConical className="w-3.5 h-3.5 text-pink-400 shrink-0" />,
                  label: l('Sci', '科研'),
                  avail: simulation.simPlayer.resources.science,
                  staged: stagedTrades.science,
                  canTrade: canTradeScience,
                  cardClass: 'bg-cyan-950/30 border-cyan-700/50',
                  titleClass: 'text-cyan-200',
                  subClass: 'text-cyan-400/80',
                  undoClass: 'bg-cyan-900/80 hover:bg-cyan-800 text-cyan-200',
                  addClass: 'bg-cyan-600 hover:bg-cyan-500',
                },
              ] as const
            ).map((card) => (
              <div
                key={card.key}
                className={`flex items-center justify-between p-2 rounded-lg border text-xs ${card.cardClass}`}
              >
                <div>
                  <div className={`${card.titleClass} font-bold font-mono flex items-center gap-1`}>
                    <span>{card.ratio}</span>
                    {card.icon}
                    <span>{card.label} → +1</span>
                    <Coins className="w-3.5 h-3.5 text-yellow-400 shrink-0" />
                  </div>
                  <div className={`text-[10px] ${card.subClass} font-mono flex items-center gap-1 flex-wrap`}>
                    <span>{l(`Avail: ${card.avail}`, `可用: ${card.avail}`)}</span>
                    <span className="inline-flex items-center gap-0.5">
                      ({l('Staged:', '已暂存:')} +{card.staged}
                      <Coins className="w-3 h-3 text-yellow-400 shrink-0" />)
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {card.staged > 0 && (
                    <button
                      type="button"
                      onClick={() => handleStageTrade(card.key, -1)}
                      className={`p-1 px-2 rounded ${card.undoClass} text-xs font-bold transition flex items-center gap-0.5`}
                      title={l('Undo 1 trade', '撤销 1 次交易')}
                    >
                      <Undo2 className="w-3 h-3" /> -1
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!card.canTrade}
                    onClick={() => handleStageTrade(card.key, 1)}
                    className={`px-2.5 py-1 rounded ${card.addClass} disabled:opacity-30 disabled:pointer-events-none text-white font-bold text-xs transition inline-flex items-center gap-1`}
                  >
                    <span>+1</span>
                    <Coins className="w-3.5 h-3.5 text-yellow-300 shrink-0" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Tactical Bankruptcy Sector Abandonment Info */}
        <div className="bg-rose-950/40 border border-rose-900/60 rounded-xl p-3 text-xs space-y-1 text-rose-200/90 leading-relaxed shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-rose-300 text-xs">
            <span className="flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4" />
              <span>{l('Select Sectors to Abandon', '选择要弃置的星区')}</span>
            </span>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
              <span className="text-cyan-300 inline-flex items-center gap-1 whitespace-nowrap">
                <span>{l('New Upkeep:', '新维护费：')}</span>
                <span className="font-bold">{simulation.projectedUpkeep}</span>
                {simulation.upkeepReduction > 0 && (
                  <span className="text-emerald-400">{`(-${simulation.upkeepReduction})`}</span>
                )}
              </span>
              <span className="text-emerald-400 inline-flex items-center gap-1 whitespace-nowrap">
                <span>{l('Next Disc Saves:', '下一个圆片可节省：')} +{nextUpkeepSavings}</span>
                <Coins className="w-3.5 h-3.5 text-yellow-400 shrink-0" />
                <span>{l('Upkeep', '维护费')}</span>
              </span>
            </div>
          </div>
          <p className="text-[11px] text-slate-300">
            {l(
              'Click a sector to mark it for abandonment. You can unmark or reset before confirming.',
              '点击星区将其标记为弃置。在确认之前，你可以随时取消标记或重置。'
            )}
          </p>
        </div>

        {/* Controlled Sectors List */}
        <div className="space-y-2 overflow-y-auto pr-1 flex-1 min-h-[160px]">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400 px-1 flex justify-between items-center">
            <span>{l(`Controlled Sectors (${controlledSectors.length})`, `已控制星区 (${controlledSectors.length})`)}</span>
            <span className="text-[10px] text-slate-500 font-mono">
              {l(`${stagedAbandonedSectorIds.length} marked for abandonment`, `已标记弃置 ${stagedAbandonedSectorIds.length} 个`)}
            </span>
          </div>

          {controlledSectors.length === 0 ? (
            <div className="p-6 bg-slate-950/60 border border-rose-900/50 rounded-xl text-center flex flex-col items-center gap-3">
              <Skull className="w-10 h-10 text-rose-500" />
              <div>
                <p className="font-bold text-rose-400 text-sm">{l('No Controlled Sectors Left', '已无控制星区')}</p>
                <p className="text-xs text-slate-400 mt-1">
                  {l(
                    'Your civilization has no further sectors or influence discs to sacrifice.',
                    '你的文明已没有更多星区或影响力圆片可供牺牲。'
                  )}
                </p>
              </div>
            </div>
          ) : (
            controlledSectors.map((sector) => {
              const totalPop = sector.planets.reduce((sum, p) => sum + (p.colonizedBy ? 1 : 0), 0);
              const isSelected = selectedSectorId === sector.id;
              const isMarkedToAbandon = stagedAbandonedSectorIds.includes(sector.id);

              return (
                <div
                  key={sector.id}
                  className={`flex flex-col p-3 rounded-xl border transition-all gap-2 ${
                    isMarkedToAbandon
                      ? 'bg-rose-950/60 border-rose-500 ring-1 ring-rose-500 shadow-md'
                      : isSelected
                      ? 'bg-slate-950/90 border-cyan-500 ring-1 ring-cyan-500'
                      : 'bg-slate-950/60 hover:bg-slate-950/90 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 w-full">
                    <div
                      className="flex items-center gap-3 cursor-pointer flex-1"
                      onClick={() => onSelectSector && onSelectSector(sector)}
                    >
                      <div
                        className={`w-10 h-10 rounded-lg border flex flex-col items-center justify-center shrink-0 ${
                          isMarkedToAbandon
                            ? 'bg-rose-950 border-rose-600 text-rose-300'
                            : 'bg-slate-800 border-slate-700 text-slate-200'
                        }`}
                      >
                        <Globe className="w-4 h-4 text-cyan-400" />
                        <span className="text-[10px] font-mono font-bold">
                          {sector.sectorNumber}
                        </span>
                      </div>
                      <div>
                        <div className="font-semibold text-slate-200 text-xs sm:text-sm flex items-center gap-2">
                          <span>{sector.name || l(`Sector ${sector.sectorNumber}`, `星区 ${sector.sectorNumber}`)}</span>
                          {isMarkedToAbandon && (
                            <span className="text-[9px] px-1.5 py-0.2 rounded bg-rose-600 text-white font-mono font-bold uppercase">
                              {l('To Abandon', '待弃置')}
                            </span>
                          )}
                          {sector.victoryPoints > 0 && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 font-mono font-bold border border-amber-500/40">
                              ★ {sector.victoryPoints} VP
                            </span>
                          )}
                          {sector.hasArtifact && (
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-sky-950 text-sky-300 font-mono border border-sky-700">
                              {l('Artifact', '远古遗物')}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5">
                          <span>{l(`Ring ${sector.ring}`, `第 ${sector.ring} 环`)}</span>
                          <span>•</span>
                          <span>{l(`${sector.planets.length} Habitats`, `${sector.planets.length} 个居住位`)}</span>
                          <span>•</span>
                          <span className="text-amber-300 font-semibold">{l(`${totalPop} Population`, `${totalPop} 人口`)}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      {onSelectSector && (
                        <button
                          type="button"
                          onClick={() => onSelectSector(sector)}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs transition"
                          title={l('Focus on Map', '在地图上定位')}
                        >
                          <MapPin className="w-4 h-4" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleToggleAbandonSector(sector.id)}
                        className={`py-1.5 px-3 rounded-lg font-display text-xs font-bold uppercase tracking-wider transition flex items-center gap-1.5 shadow-sm cursor-pointer ${
                          isMarkedToAbandon
                            ? 'bg-amber-600 hover:bg-amber-500 text-slate-950'
                            : 'bg-rose-600 hover:bg-rose-500 text-white'
                        }`}
                      >
                        {isMarkedToAbandon ? (
                          <>
                            <Undo2 className="w-3.5 h-3.5" />
                            <span>{l('Keep Sector', '保留星区')}</span>
                          </>
                        ) : (
                          <>
                            <Disc className="w-3.5 h-3.5" />
                            <span>{l('Select to Abandon', '选择弃置')}</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Bug 195: Choose return track for returning population on Orbitals (Money/Science) or Wild planets (Money/Science/Material) */}
                  {isMarkedToAbandon &&
                    getFlexibleColonizedPlanets(sector, player.id).length > 0 && (
                      <div className="mt-1 pt-2 border-t border-rose-900/60 w-full space-y-1.5">
                        {getFlexibleColonizedPlanets(sector, player.id).map((fp) => {
                            const { planet: p, planetKey, isOrbital: isOrb, allowedTracks } = fp;
                            const trackSourcePlayer = simulation.simPlayersBeforeSector[sector.id] || player;
                            const { selectableTracks, usedByTrack } = getAllowedReturnTracksForPlanet(
                              trackSourcePlayer,
                              allowedTracks
                            );
                            const rawChosen = abandonReturnTrack[planetKey];
                            const chosen =
                              rawChosen && selectableTracks.includes(rawChosen)
                                ? rawChosen
                                : undefined;

                            return (
                              <div
                                key={planetKey}
                                data-testid={`bankruptcy-orbital-track-choice-${sector.sectorNumber}`}
                                className={`flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] ${
                                  !chosen
                                    ? showReturnWarning
                                      ? 'bg-amber-950/60 border-amber-400 ring-1 ring-amber-400/70'
                                      : 'bg-amber-950/30 border-amber-600/70'
                                    : 'bg-slate-900/80 border-slate-800'
                                }`}
                              >
                                <span className={`font-medium flex items-center gap-1.5 ${!chosen ? 'text-amber-200' : 'text-slate-300'}`}>
                                  <span>
                                    {isOrb
                                      ? l('Orbital Pop Return Track:', '轨道站人口返回轨道：')
                                      : l('Wild Planet Pop Return Track:', '万能星人口返回轨道：')}
                                  </span>
                                  {!chosen && (
                                    <span className="px-1.5 py-0.2 rounded bg-amber-500/20 border border-amber-400/60 text-amber-300 text-[9.5px] font-bold">
                                      {l('Choose track', '请选择')}
                                    </span>
                                  )}
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    data-testid={`bankruptcy-return-money-${p.id || planetKey}`}
                                    disabled={!selectableTracks.includes('money')}
                                    onClick={() => handleSetReturnTrack(planetKey, 'money')}
                                    className={`px-2 py-0.5 rounded text-[10px] font-bold transition flex items-center gap-1 ${
                                      !selectableTracks.includes('money')
                                        ? 'bg-slate-900 text-slate-600 opacity-50 cursor-not-allowed'
                                        : chosen === 'money'
                                        ? 'bg-yellow-400 text-slate-950 font-black shadow ring-1 ring-yellow-300 cursor-pointer'
                                        : 'bg-slate-800 text-slate-300 hover:text-white border border-slate-700 hover:border-yellow-400/60 cursor-pointer'
                                    }`}
                                  >
                                    <Coins className={`w-3 h-3 ${chosen === 'money' ? 'text-slate-950' : 'text-yellow-400'}`} />
                                    <span>{l('Money', '信用点')}</span>
                                    {usedByTrack.money >= 11 ? <span>(11/11)</span> : null}
                                  </button>
                                  <button
                                    type="button"
                                    data-testid={`bankruptcy-return-science-${p.id || planetKey}`}
                                    disabled={!selectableTracks.includes('science')}
                                    onClick={() => handleSetReturnTrack(planetKey, 'science')}
                                    className={`px-2 py-0.5 rounded text-[10px] font-bold transition flex items-center gap-1 ${
                                      !selectableTracks.includes('science')
                                        ? 'bg-slate-900 text-slate-600 opacity-50 cursor-not-allowed'
                                        : chosen === 'science'
                                        ? 'bg-pink-500 text-white font-black shadow ring-1 ring-pink-300 cursor-pointer'
                                        : 'bg-slate-800 text-slate-300 hover:text-white border border-slate-700 hover:border-pink-400/60 cursor-pointer'
                                    }`}
                                  >
                                    <FlaskConical className={`w-3 h-3 ${chosen === 'science' ? 'text-white' : 'text-pink-400'}`} />
                                    <span>{l('Science', '科研')}</span>
                                    {usedByTrack.science >= 11 ? <span>(11/11)</span> : null}
                                  </button>
                                  {!isOrb && (
                                    <button
                                      type="button"
                                      data-testid={`bankruptcy-return-material-${p.id || planetKey}`}
                                      disabled={!selectableTracks.includes('material')}
                                      onClick={() => handleSetReturnTrack(planetKey, 'material')}
                                      className={`px-2 py-0.5 rounded text-[10px] font-bold transition flex items-center gap-1 ${
                                        !selectableTracks.includes('material')
                                          ? 'bg-slate-900 text-slate-600 opacity-50 cursor-not-allowed'
                                          : chosen === 'material'
                                          ? 'bg-orange-500 text-slate-950 font-black shadow ring-1 ring-orange-300 cursor-pointer'
                                          : 'bg-slate-800 text-slate-300 hover:text-white border border-slate-700 hover:border-orange-400/60 cursor-pointer'
                                      }`}
                                    >
                                      <Hammer className={`w-3 h-3 ${chosen === 'material' ? 'text-slate-950' : 'text-orange-400'}`} />
                                      <span>{l('Material', '材料')}</span>
                                      {usedByTrack.material >= 11 ? <span>(11/11)</span> : null}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                      </div>
                    )}
                </div>
              );
            })
          )}
        </div>

        {missingReturnCount > 0 && (
          <div
            data-testid="bankruptcy-missing-return-warning"
            className={`px-3 py-2 rounded-xl border text-xs flex items-center gap-2 shrink-0 ${
              showReturnWarning
                ? 'bg-amber-950/80 border-amber-400 text-amber-200 shadow'
                : 'bg-amber-950/40 border-amber-600/60 text-amber-200'
            }`}
          >
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>
              {l(
                `Choose where the Wild / Orbital population cube returns for ${missingReturnCount} planet slot(s) above before confirming.`,
                `请先在上方为待弃置星区中的 ${missingReturnCount} 枚万能星/轨道站人口方块选择返回轨道，然后再确认。`
              )}
            </span>
          </div>
        )}

        {/* Footer: Reset & Confirm Bar (Bug 67) */}
        <div className="pt-3 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span>{l('Staged Plan:', '暂存方案：')}</span>
            <span className="font-mono font-bold text-amber-300 inline-flex items-center gap-1">
              +{stagedTrades.materials + stagedTrades.science}
              <Coins className="w-3.5 h-3.5 text-yellow-400 shrink-0" />
              <span>{l('Trades', '交易')}</span>
            </span>
            <span>•</span>
            <span className="font-mono font-bold text-rose-300">
              {l(`${stagedAbandonedSectorIds.length} Sectors Abandoned`, `弃置 ${stagedAbandonedSectorIds.length} 个星区`)}
            </span>
          </div>

          <div className="flex items-center gap-2.5 w-full sm:w-auto">
            {/* Reset Decision Button */}
            <button
              type="button"
              disabled={!hasStagedDecisions}
              onClick={handleResetDecisions}
              className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:pointer-events-none text-slate-200 hover:text-white text-xs font-bold border border-slate-700 transition shadow"
              title={l('Reset all staged decisions', '重置所有暂存决定')}
            >
              <RotateCcw className="w-4 h-4" />
              <span>{l('Reset Decision', '重置决定')}</span>
            </button>

            {/* Confirm Plan Button */}
            <button
              type="button"
              disabled={!canConfirm}
              onClick={handleConfirm}
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider transition shadow-lg disabled:opacity-40 disabled:pointer-events-none cursor-pointer ${
                missingReturnCount > 0
                  ? 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-amber-950/60'
                  : simulation.isSolvent
                  ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-950/60'
                  : 'bg-rose-700 hover:bg-rose-600 text-white'
              }`}
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {missingReturnCount > 0 ? (
                  l(`Choose Return Track (${missingReturnCount})`, `选择返回轨道 (${missingReturnCount})`)
                ) : simulation.isSolvent ? (
                  simulation.projectedSurplus > 0 ? (
                    l(
                      `Confirm & Restore Solvency (+${simulation.projectedSurplus})`,
                      `确认并恢复偿付 (+${simulation.projectedSurplus})`
                    )
                  ) : (
                    l('Confirm & Restore Solvency', '确认并恢复偿付')
                  )
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <span>{l('Deficit Remaining', '仍有赤字')} (-{simulation.projectedDeficit}</span>
                    <Coins className="w-3.5 h-3.5 text-yellow-300 shrink-0" />)
                  </span>
                )}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
