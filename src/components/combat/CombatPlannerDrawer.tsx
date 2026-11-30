import React, { useState } from 'react';
import { GameState } from '../../engine/types/state';
import { getUpcomingCombatQueue, getPlayerDisplayName } from '../../engine/rules/gameReducer';
import { useLanguage } from '../../i18n/LanguageContext';
import { Minimize2, Maximize2, X, ShieldAlert, Award, Bot, Lock, Eye, SlidersHorizontal } from 'lucide-react';
import { HoloCombatPlanIcon } from '../common/HoloCombatPlanIcon';

export interface CombatPlannerDrawerProps {
  state: GameState;
  viewerPlayerId?: string;
  currentSeat?: number | 'all' | 'spectator';
  readOnly?: boolean;
  onUpdateCombatPlan: (
    playerId: string,
    sectorId: string | undefined,
    updates: { autoResolve?: boolean; autoReputation?: boolean; isDefault?: boolean }
  ) => void;
  onHoverSector?: (sectorId: string | null) => void;
  onSelectSectorById?: (sectorId: string) => void;
  onClose: () => void;
}

const NPC_LABELS: Record<string, { en: string; zh: string }> = {
  ancient: { en: 'Ancient', zh: '远古舰' },
  guardian: { en: 'Guardian', zh: '守护者' },
  gcds: { en: 'GCDS', zh: '银河防御系统' },
};

/**
 * Non-blocking right-side floating Combat Planner panel listing end-of-round combat sectors
 * in resolution order, with map hover highlights and private per-player automation toggles.
 */
export const CombatPlannerDrawer: React.FC<CombatPlannerDrawerProps> = ({
  state,
  viewerPlayerId,
  currentSeat = 'all',
  readOnly = false,
  onUpdateCombatPlan,
  onHoverSector,
  onSelectSectorById,
  onClose,
}) => {
  const { language, l } = useLanguage();
  const [isMinimized, setIsMinimized] = useState(false);

  if (state.isLocalGame || currentSeat === 'all') {
    return null;
  }

  const isSpectator = currentSeat === 'spectator' || !viewerPlayerId;
  const upcomingCombats = getUpcomingCombatQueue(state);

  const viewerPlayer = !isSpectator
    ? state.players.find((p) => p.id === viewerPlayerId)
    : undefined;
  const canEditViewerPlan = Boolean(viewerPlayer && !viewerPlayer.isBot && !readOnly);
  const viewerDefaults = viewerPlayerId ? state.combatPlanDefaults?.[viewerPlayerId] : undefined;
  const defaultAutoResolveOn = Boolean(viewerDefaults?.autoResolve);
  const defaultAutoRepOn = Boolean(viewerDefaults?.autoReputation);

  const renderAutomationToggles = (
    autoResolveOn: boolean,
    autoRepOn: boolean,
    onToggleAutoResolve: () => void,
    onToggleAutoRep: () => void,
    resolveTestId: string,
    repTestId: string
  ) => (
    <div
      className="grid grid-cols-1 sm:grid-cols-2 gap-2"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        data-testid={resolveTestId}
        disabled={!canEditViewerPlan}
        onClick={onToggleAutoResolve}
        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          autoResolveOn
            ? 'bg-cyan-950/70 border-cyan-500/80 text-cyan-200'
            : 'bg-slate-900/90 border-slate-700/80 text-slate-300 hover:border-slate-500'
        }`}
        title={l(
          'Start combat with Auto-Resolve already enabled for your fleet',
          '战斗开始时默认启用自动战斗托管，无需等待手动点击'
        )}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Bot className={`w-3.5 h-3.5 shrink-0 ${autoResolveOn ? 'text-cyan-400' : 'text-slate-400'}`} />
          <span className="text-[11px] font-bold truncate">
            {l('Auto-Resolve', '自动战斗')}
          </span>
        </div>
        <span
          className={`text-[10px] font-mono font-black px-1.5 py-0.5 rounded shrink-0 ${
            autoResolveOn ? 'bg-cyan-500 text-slate-950' : 'bg-slate-800 text-slate-400'
          }`}
        >
          {autoResolveOn ? l('ON', '开') : l('OFF', '关')}
        </span>
      </button>

      <button
        type="button"
        data-testid={repTestId}
        disabled={!canEditViewerPlan}
        onClick={onToggleAutoRep}
        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
          autoRepOn
            ? 'bg-amber-950/70 border-amber-500/80 text-amber-200'
            : 'bg-slate-900/90 border-slate-700/80 text-slate-300 hover:border-slate-500'
        }`}
        title={l(
          'Automatically pick highest drawn Reputation Tile (takes if empty slot; replaces lowest only if higher)',
          '自动选择抽到的最高声望板块（有空位直接保留；无空位仅当高于手头最低板块时替换）'
        )}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Award className={`w-3.5 h-3.5 shrink-0 ${autoRepOn ? 'text-amber-400' : 'text-slate-400'}`} />
          <span className="text-[11px] font-bold truncate">
            {l('Auto Reputation', '自动选声望')}
          </span>
        </div>
        <span
          className={`text-[10px] font-mono font-black px-1.5 py-0.5 rounded shrink-0 ${
            autoRepOn ? 'bg-amber-400 text-slate-950' : 'bg-slate-800 text-slate-400'
          }`}
        >
          {autoRepOn ? l('ON', '开') : l('OFF', '关')}
        </span>
      </button>
    </div>
  );

  if (isMinimized) {
    return (
      <div className="fixed top-20 right-4 z-50 animate-in fade-in duration-200">
        <button
          type="button"
          onClick={() => setIsMinimized(false)}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900/95 border-2 border-rose-500/80 text-rose-300 font-bold shadow-2xl backdrop-blur-md hover:bg-slate-800 transition cursor-pointer"
        >
          <HoloCombatPlanIcon className="w-4 h-4 shrink-0 text-rose-400" hasConflict={upcomingCombats.length > 0} />
          <span className="text-sm">
            {l(`Combat Planner (${upcomingCombats.length})`, `战斗规划 (${upcomingCombats.length})`)}
          </span>
          <Maximize2 className="w-3.5 h-3.5 text-slate-400 ml-1" />
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="combat-planner-drawer"
      className="fixed top-18 right-2 sm:right-4 z-40 w-[calc(100vw-1rem)] sm:w-[440px] max-w-lg pointer-events-auto shadow-2xl animate-in slide-in-from-right duration-200"
      onMouseLeave={() => onHoverSector?.(null)}
    >
      <div className="relative w-full bg-slate-900/95 border-2 border-rose-500/70 rounded-2xl shadow-2xl backdrop-blur-md p-4 sm:p-5 flex flex-col overflow-y-auto overflow-x-hidden max-h-[calc(100vh-90px)]">
        {/* Glow accents */}
        <div className="absolute -top-20 -left-20 w-44 h-44 bg-rose-500/15 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-20 -right-20 w-44 h-44 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />

        {/* Header */}
        <div className="relative w-full flex items-center justify-between mb-3 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-rose-500 to-orange-700 flex items-center justify-center shadow-md shadow-rose-500/20 border border-rose-400/40">
              <HoloCombatPlanIcon className="w-5 h-5 text-white" hasConflict={upcomingCombats.length > 0} />
            </div>
            <div className="text-left">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-black text-white tracking-wide">
                  {l('Combat Planner', '战斗规划器')}
                </h2>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-rose-950/80 border border-rose-800/80 text-rose-300">
                  {l(`${upcomingCombats.length} Sector(s)`, `${upcomingCombats.length} 个星区`)}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                {l(
                  'Resolution order at round end (hover row to highlight map)',
                  '回合末结算顺序（悬停条目可高亮地图星区）'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onHoverSector?.(null);
                setIsMinimized(true);
              }}
              className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-400 hover:text-white transition cursor-pointer"
              title={l('Minimize window', '最小化窗口')}
            >
              <Minimize2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                onHoverSector?.(null);
                onClose();
              }}
              className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-rose-900/60 text-slate-400 hover:text-rose-200 transition cursor-pointer"
              title={l('Close Combat Planner', '关闭战斗规划器')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Private Scope Banner */}
        <div className="relative mb-3 px-3 py-2 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-2 text-slate-300">
            {isSpectator ? (
              <Eye className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            ) : (
              <Lock className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            )}
            <span>
              {isSpectator
                ? l(
                    'Spectator view: player combat plan toggles are private and hidden.',
                    '观战视角：各玩家私人战斗规划设置已保密隐藏。'
                  )
                : l(
                    `Private plans for ${getPlayerDisplayName(viewerPlayer!)} (hidden from opponents & spectators).`,
                    `仅 ${getPlayerDisplayName(viewerPlayer!)} 可见的私人设定（对手与观战者无法查看）。`
                  )}
            </span>
          </div>
        </div>

        {/* Default Settings for Newly Created Combats */}
        {!isSpectator && viewerPlayerId && (
          <div
            data-testid="combat-planner-defaults-box"
            className="relative mb-3 rounded-xl bg-slate-950/90 border border-cyan-800/60 p-3"
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-cyan-300">
                <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>{l('Default for New Combats', '新战斗默认设置')}</span>
              </div>
              <span className="text-[10px] text-slate-400">
                {l('Copied once when new combat appears', '新战斗出现时复制一次')}
              </span>
            </div>
            {renderAutomationToggles(
              defaultAutoResolveOn,
              defaultAutoRepOn,
              () =>
                onUpdateCombatPlan(viewerPlayerId, undefined, {
                  isDefault: true,
                  autoResolve: !defaultAutoResolveOn,
                }),
              () =>
                onUpdateCombatPlan(viewerPlayerId, undefined, {
                  isDefault: true,
                  autoReputation: !defaultAutoRepOn,
                }),
              'combat-plan-default-auto-resolve',
              'combat-plan-default-auto-rep'
            )}
          </div>
        )}

        {/* Combat Queue List */}
        {upcomingCombats.length === 0 ? (
          <div className="relative py-8 px-4 text-center rounded-xl bg-slate-950/60 border border-slate-800/80 text-slate-400 text-xs">
            <HoloCombatPlanIcon className="w-6 h-6 mx-auto mb-2 text-slate-600" hasConflict={false} />
            <p className="font-semibold text-slate-300">
              {l('No upcoming combats scheduled.', '当前暂无即将发生的战斗。')}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {l(
                'Sectors with opposing fleets or undefended enemy population will appear here in descending sector number order.',
                '当星区存在敌对舰队或待占领敌方人口时，将按星区编号降序在此显示。'
              )}
            </p>
          </div>
        ) : (
          <div className="relative flex flex-col gap-2.5">
            {upcomingCombats.map((item, idx) => {
              const isViewerParticipant =
                !isSpectator && Boolean(viewerPlayerId) && item.participantPlayerIds.includes(viewerPlayerId!);
              const ownPlan =
                isViewerParticipant && viewerPlayerId
                  ? state.combatPlans?.[viewerPlayerId]?.[item.sectorId]
                  : undefined;
              const autoResolveOn = Boolean(ownPlan?.autoResolve);
              const autoRepOn = Boolean(ownPlan?.autoReputation);

              return (
                <div
                  key={item.sectorId}
                  data-testid={`combat-planner-item-${item.sectorId}`}
                  onMouseEnter={() => onHoverSector?.(item.sectorId)}
                  onMouseLeave={() => onHoverSector?.(null)}
                  onClick={() => onSelectSectorById?.(item.sectorId)}
                  className={`rounded-xl border p-3 transition-all cursor-pointer ${
                    item.isActive
                      ? 'bg-rose-950/35 border-rose-500/70 hover:border-rose-400'
                      : isViewerParticipant
                      ? 'bg-slate-950/85 border-slate-700/80 hover:border-orange-400/70 hover:bg-slate-900/90'
                      : 'bg-slate-950/55 border-slate-800/80 hover:border-slate-600'
                  }`}
                >
                  {/* Row Header */}
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-6 h-6 rounded-lg bg-slate-800 border border-slate-700 text-amber-300 font-mono font-black text-xs flex items-center justify-center shrink-0">
                        #{idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-black text-sm text-white">
                            {l(`Sector ${item.sectorNumber}`, `星区 ${item.sectorNumber}`)}
                          </span>
                          {item.subsector && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-950/80 border border-emerald-700/70 text-emerald-300 font-mono font-bold">
                              {l(`Sub ${item.subsector}`, `子区 ${item.subsector}`)}
                            </span>
                          )}
                          {item.isActive && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-600 text-white font-black uppercase tracking-wider">
                              {l('Active', '进行中')}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">{item.sectorName}</div>
                      </div>
                    </div>

                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider shrink-0 border ${
                        item.kind === 'fleet'
                          ? 'bg-rose-950/60 border-rose-700/60 text-rose-300'
                          : 'bg-amber-950/60 border-amber-700/60 text-amber-300'
                      }`}
                    >
                      {item.kind === 'fleet'
                        ? l('Fleet Battle', '舰队交战')
                        : l('Bombardment', '轨道轰炸')}
                    </span>
                  </div>

                  {/* Combatants */}
                  <div className="flex flex-wrap items-center gap-1.5 mb-2">
                    {item.participantPlayerIds.map((pid) => {
                      const pl = state.players.find((p) => p.id === pid);
                      if (!pl) return null;
                      return (
                        <span
                          key={pid}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900 border border-slate-700/80 text-[11px] font-semibold text-slate-200"
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: pl.color }}
                          />
                          <span>{getPlayerDisplayName(pl)}</span>
                        </span>
                      );
                    })}
                    {item.npcOwners.map((npcId) => {
                      const lbl = NPC_LABELS[npcId];
                      return (
                        <span
                          key={npcId}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-950/50 border border-red-800/60 text-[11px] font-semibold text-red-200"
                        >
                          <ShieldAlert className="w-3 h-3 text-red-400" />
                          <span>{lbl ? (language === 'zh' ? lbl.zh : lbl.en) : npcId.toUpperCase()}</span>
                        </span>
                      );
                    })}
                    {item.kind === 'bombardment' && item.defenderPlayerId && (() => {
                      const defPl = state.players.find((p) => p.id === item.defenderPlayerId);
                      if (!defPl) return null;
                      return (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-900/70 border border-slate-700/60 text-[11px] text-slate-400">
                          {l('Target:', '目标:')} {getPlayerDisplayName(defPl)}
                        </span>
                      );
                    })()}
                  </div>

                  {/* Private Player Automation Controls */}
                  {isViewerParticipant && viewerPlayerId ? (
                    <div className="pt-2 border-t border-slate-800/80">
                      {renderAutomationToggles(
                        autoResolveOn,
                        autoRepOn,
                        () =>
                          onUpdateCombatPlan(viewerPlayerId, item.sectorId, { autoResolve: !autoResolveOn }),
                        () =>
                          onUpdateCombatPlan(viewerPlayerId, item.sectorId, { autoReputation: !autoRepOn }),
                        `combat-plan-auto-resolve-${item.sectorId}`,
                        `combat-plan-auto-rep-${item.sectorId}`
                      )}
                    </div>
                  ) : (
                    <div className="pt-1.5 border-t border-slate-800/60 text-[10px] text-slate-500 italic">
                      {isSpectator
                        ? l('Plan controls hidden in spectator view.', '观战模式下不显示玩家私人计划。')
                        : l('You are not a combatant in this sector.', '您未参与该星区的战斗。')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
