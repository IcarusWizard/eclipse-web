import React, { useState, useEffect } from 'react';
import { GameState } from '../../engine/types/state';
import { computeCurrentScores, computeSecretReputationScoreSummary, getPlayerShortName, getPlayerDisplayName } from '../../engine/rules/gameReducer';
import {
  getTableNumber,
  getTableDisplayCode,
  getTableUrlToken,
  isSeatTaken,
  canUserUseHotseat,
  listSavedTables,
  fetchSavedTablesFromServer,
  mergeTableSummaries,
  isPlayerTurnAtTable,
  SavedTableSummary,
} from '../../engine/rules/persistence';
import { getEffectiveDecisionSeat } from '../../engine/rules/turnCheckpoints';
import {
  getCurrentUser,
  subscribeToUserSession,
} from '../../engine/rules/userSession';
import { UserSession } from '../../engine/types/user';
import { UserLoginModal } from '../auth/UserLoginModal';
import { LanguageSwitcher } from '../common/LanguageSwitcher';
import { PlayerPresenceIcon, isPlayerSeatOnline } from '../common/PlayerPresenceIcon';
import { useLanguage } from '../../i18n/LanguageContext';
import { translateGamePhase } from '../../i18n/catalogTranslations';
import {
  Radio,
  Trophy,
  LayoutDashboard,
  Cpu,
  BookOpen,
  Bug,
  RefreshCw,
  Home,
  Share2,
  Check,
  User,
  X,
  SlidersHorizontal,
  ChevronRight,
  ListOrdered,
  Users,
  Shield,
  Sparkles,
  History,
  Zap,
  Swords,
  Lock,
  Flag,
} from 'lucide-react';

interface HeaderProps {
  state: GameState;
  onSelectActiveViewPlayer: (index: number) => void;
  selectedViewIndex: number;
  onNewGame: () => void;
  onOpenTechTray?: () => void;
  onOpenPlayerBoard?: () => void;
  onOpenScoreboard?: () => void;
  onOpenTableSession?: () => void;
  onOpenGallery?: () => void;
  onReturnToLobby?: () => void;
  onOpenBugReport?: () => void;
  onOpenTurnOrder?: () => void;
  onOpenMinorSpecies?: () => void;
  onOpenReplay?: () => void;
  onOpenCombatSimulator?: () => void;
  onSwitchTable?: (tableId: string, seat: number | 'all' | 'spectator') => void;
  onOpenManageSeats?: () => void;
  currentUser?: UserSession;
  currentSeat?: number | 'all' | 'spectator';
  onChangeSeat?: (seat: number | 'all' | 'spectator') => void;
  initialDrawerOpen?: boolean;
  onlineByUserId?: Record<string, boolean>;
  showResignOption?: boolean;
  canResign?: boolean;
  resignDisabledReason?: string;
  onRequestResign?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  state,
  onSelectActiveViewPlayer,
  selectedViewIndex,
  onNewGame,
  onOpenTechTray,
  onOpenPlayerBoard,
  onOpenScoreboard,
  onOpenTableSession,
  onOpenGallery,
  onReturnToLobby,
  onOpenBugReport,
  onOpenTurnOrder,
  onOpenMinorSpecies,
  onOpenReplay,
  onOpenCombatSimulator,
  onSwitchTable,
  onOpenManageSeats,
  currentUser: propCurrentUser,
  currentSeat = 'all',
  onChangeSeat,
  initialDrawerOpen = false,
  onlineByUserId,
  showResignOption = false,
  canResign = false,
  resignDisabledReason,
  onRequestResign,
}) => {
  const { language, l } = useLanguage();
  const [isDrawerOpen, setIsDrawerOpen] = useState(initialDrawerOpen);
  const [copiedSeat, setCopiedSeat] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserSession>(() => propCurrentUser || getCurrentUser());
  const [showUserModal, setShowUserModal] = useState<boolean>(false);
  const [waitingTables, setWaitingTables] = useState<SavedTableSummary[]>([]);

  useEffect(() => {
    if (propCurrentUser) {
      setCurrentUser(propCurrentUser);
    }
  }, [propCurrentUser]);

  useEffect(() => {
    return subscribeToUserSession((u) => {
      if (!propCurrentUser) {
        setCurrentUser(u);
      }
    });
  }, [propCurrentUser]);

  const tableNum = getTableNumber(state);

  // Bug 207: Check other tables where it is currently the user's turn (BGA-style)
  useEffect(() => {
    let isMounted = true;
    const checkOtherTables = async () => {
      if (!currentUser) {
        if (isMounted) setWaitingTables([]);
        return;
      }
      try {
        const localTables = listSavedTables();
        const remoteTables = await fetchSavedTablesFromServer().catch(() => []);
        const allSummaries = mergeTableSummaries(localTables, remoteTables);

        const otherTurnTables = allSummaries.filter((t) => {
          if (t.id === state.id) return false;
          return isPlayerTurnAtTable(t, currentUser);
        });

        if (isMounted) {
          setWaitingTables(otherTurnTables);
        }
      } catch (err) {
        console.error('Failed to check other tables for turn:', err);
      }
    };

    checkOtherTables();
    const interval = setInterval(checkOtherTables, 6000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [currentUser, state.id, tableNum]);

  const { scores } = computeCurrentScores(state);

  const handleCopySeatLink = () => {
    if (typeof window === 'undefined') return;
    const origin = window.location.origin;
    const pathname = window.location.pathname;
    const tableParam = `table=${getTableUrlToken(state)}`;
    const seatParam =
      state.isLocalGame || currentSeat === 'all'
        ? ''
        : currentSeat === 'spectator'
        ? '&seat=spectator'
        : `&seat=${currentSeat}`;
    const url = `${origin}${pathname}?${tableParam}${seatParam}`;
    navigator.clipboard.writeText(url);
    setCopiedSeat(true);
    setTimeout(() => setCopiedSeat(false), 2000);
  };

  const effectiveSeat = getEffectiveDecisionSeat(state);
  const effectiveTurnIdx = effectiveSeat >= 0 ? effectiveSeat : state.activePlayerIndex;
  const activeDecisionPlayer = state.players[effectiveTurnIdx];
  const isMyTurnInCurrentTable =
    state.phase !== 'GAME_OVER' &&
    state.phase !== 'CLEANUP_PHASE' &&
    currentSeat !== 'spectator' &&
    Boolean(activeDecisionPlayer) &&
    !activeDecisionPlayer!.isEliminated &&
    !activeDecisionPlayer!.isBot &&
    (typeof currentSeat === 'number'
      ? effectiveTurnIdx === currentSeat
      : Boolean(state.isLocalGame || currentSeat === 'all'));

  return (
    <>
      <header className="h-16 bg-slate-950/95 border-b border-slate-800 px-4 md:px-6 flex items-center justify-between text-slate-100 z-30 select-none overflow-x-auto scrollbar-thin">
        {/* Title, Round and Phase */}
        <div className="flex items-center gap-3 sm:gap-5">
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 text-cyan-400 animate-pulse shrink-0" />
            <span className="text-sm sm:text-base font-extrabold tracking-wider text-cyan-400 font-display">
              ECLIPSE
            </span>
            <span className="hidden lg:inline text-[10px] text-slate-500 font-mono tracking-wider">
              SECOND DAWN
            </span>
          </div>

          <div className="h-5 w-[1px] bg-slate-800" />

          {/* Round Counter */}
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-slate-400 font-semibold text-[11px]">{l('ROUND', '回合')}</span>
            <span className="font-display font-bold text-cyan-300 text-sm">
              {state.round}/{state.maxRounds}
            </span>
          </div>

          {/* Phase Pill */}
          <div className="text-[10px] sm:text-xs px-2 sm:px-2.5 py-0.5 rounded-full font-bold uppercase tracking-wider bg-slate-900 border border-slate-700 text-slate-300">
            {translateGamePhase(state.phase, language)}
          </div>

          {/* Promoted Your Turn Badge */}
          {isMyTurnInCurrentTable && activeDecisionPlayer && (
            <div
              data-testid="header-your-turn-badge"
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/80 text-emerald-200 text-[10px] sm:text-xs font-black uppercase tracking-wider shadow-[0_0_16px_rgba(16,185,129,0.35)] animate-pulse shrink-0"
              title={l(
                `It is your turn (${getPlayerDisplayName(activeDecisionPlayer)})!`,
                `当前轮到你行动（${getPlayerDisplayName(activeDecisionPlayer)}）！`
              )}
            >
              <Zap className="w-3.5 h-3.5 text-emerald-300 fill-current shrink-0" />
              <span>{l('YOUR TURN', '你的回合')}</span>
              {currentSeat === 'all' && (
                <span className="hidden md:inline font-bold text-emerald-100">
                  · {getPlayerDisplayName(activeDecisionPlayer, { short: true })}
                </span>
              )}
            </div>
          )}

          {/* Main Page / Lobby Return Button (Bug 71, Bug 106) */}
          {onReturnToLobby && (
            <button
              onClick={onReturnToLobby}
              className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-lg border text-xs font-bold transition-all shadow cursor-pointer shrink-0 ${
                state.phase === 'GAME_OVER'
                  ? 'bg-cyan-600 hover:bg-cyan-500 border-cyan-400 text-slate-950 font-black shadow-cyan-950'
                  : 'bg-slate-900 hover:bg-slate-800 border-slate-700/80 hover:border-cyan-500/60 text-slate-300 hover:text-cyan-300'
              }`}
              title={l('Return to Main Page (Galaxy Lobby)', '返回大厅主页')}
            >
              <Home className={`w-3.5 h-3.5 ${state.phase === 'GAME_OVER' ? 'text-slate-950' : 'text-cyan-400'}`} />
              <span className={state.phase === 'GAME_OVER' ? 'inline' : 'hidden sm:inline'}>
                {state.phase === 'GAME_OVER' ? l('Exit to Lobby', '返回大厅') : l('Lobby', '大厅')}
              </span>
            </button>
          )}

          {/* Turn Order Track Button (Turn Order Variant) */}
          {onOpenTurnOrder && state.expansions?.includes('turn_order') && (
            <button
              onClick={onOpenTurnOrder}
              className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-lg bg-purple-950/70 hover:bg-purple-900 border border-purple-600/60 text-purple-200 text-xs font-bold transition-all shadow cursor-pointer shrink-0"
              title={l('Inspect Turn Order Track (Turn Order Variant)', '查看行动顺位轨')}
            >
              <ListOrdered className="w-3.5 h-3.5 text-purple-400" />
              <span className="hidden md:inline">{l('Turn Order', '行动顺位')}</span>
            </button>
          )}

          {/* BGA-style Switch to Next Table Button (Bug 207) */}
          {onSwitchTable && waitingTables.length > 0 && (
            <button
              onClick={() => {
                const nextT = waitingTables[0];
                const mem = nextT.members?.find((m) => m.userId === currentUser?.id);
                const seatToJoin = mem ? mem.seat : 'all';
                onSwitchTable(nextT.id, seatToJoin);
              }}
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-lg bg-gradient-to-r from-amber-500 via-amber-400 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 text-xs font-black shadow-lg shadow-amber-950/40 border border-amber-300 animate-pulse transition-all cursor-pointer shrink-0"
              title={l(
                `Switch to Table #${getTableDisplayCode(waitingTables[0])} where it is your turn!${waitingTables.length > 1 ? ` (${waitingTables.length} tables waiting)` : ''}`,
                `切换至 #${getTableDisplayCode(waitingTables[0])} 号牌桌（轮到你行动）${waitingTables.length > 1 ? `（共 ${waitingTables.length} 个牌桌等待中）` : ''}`
              )}
            >
              <Zap className="w-3.5 h-3.5 fill-current" />
              <span>
                {l(`Table #${getTableDisplayCode(waitingTables[0])} (Your Turn)`, `#${getTableDisplayCode(waitingTables[0])} 桌（你的回合）`)}
                {waitingTables.length > 1 ? ` +${waitingTables.length - 1}` : ''}
              </span>
              <ChevronRight className="w-3.5 h-3.5 stroke-[3]" />
            </button>
          )}
        </div>

        {/* Right Section: Player Switcher + Player Board + Slider Menu Toggle */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Hotseat View: Players Tab Switcher */}
          <div className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-lg border border-slate-800">
            {(() => {
              const orderedPlayers =
                state.turnOrder && state.turnOrder.length > 0
                  ? [
                      ...state.turnOrder
                        .map((id) => state.players.find((pl) => pl.id === id))
                        .filter((pl): pl is NonNullable<typeof pl> => Boolean(pl)),
                      ...state.players.filter((pl) => !state.turnOrder!.includes(pl.id)),
                    ]
                  : state.players;
              return orderedPlayers.map((p) => {
              const idx = state.players.findIndex((pl) => pl.id === p.id);
              const isTurn = effectiveTurnIdx === idx;
              const isViewed = selectedViewIndex === idx;
              const b = scores[p.id];
              const viewerPlayerId =
                typeof currentSeat === 'number'
                  ? state.players[currentSeat]?.id
                  : currentSeat === 'spectator'
                  ? '__spectator__'
                  : state.players[selectedViewIndex]?.id;
              const viewerPlayer =
                viewerPlayerId && viewerPlayerId !== '__spectator__'
                  ? state.players.find((pl) => pl.id === viewerPlayerId)
                  : null;
              const isSecretRep =
                state.phase !== 'GAME_OVER' &&
                !p.isEliminated &&
                Boolean(viewerPlayerId) &&
                p.id !== viewerPlayerId &&
                p.reputationTiles.length > 0;
              const repSummary = computeSecretReputationScoreSummary(p, b, viewerPlayer, state.players);
              const displayVP = isSecretRep ? `${repSummary.knownTotalVP} + ${repSummary.repTileCount}?★` : `${b?.total ?? 0}★`;
              const passIdx = state.passedPlayerIds?.indexOf(p.id) ?? -1;
              const nextTile = passIdx !== -1 ? passIdx + 1 : null;
              const seatOccupant = (state.members || []).find((m) => m.seat === idx);
              const occupantName = seatOccupant ? (seatOccupant.username || seatOccupant.name) : '';
              const occupantTag = seatOccupant
                ? l(` [Commander: ${occupantName}]`, ` [指挥官：${occupantName}]`)
                : '';
              const isSeatOnline = isPlayerSeatOnline({
                isLocalGame: state.isLocalGame,
                isBot: p.isBot,
                seatOccupant,
                currentUserId: currentUser?.id,
                onlineByUserId,
              });
              const presenceTag =
                state.isLocalGame || p.isBot
                  ? ''
                  : isSeatOnline
                  ? l(' • Online', ' • 在线')
                  : l(' • Offline', ' • 离线');
              const displayName = getPlayerDisplayName(p);
              const isPassed = Boolean(p.hasPassed || passIdx !== -1);
              const isNextStartPlayer = Boolean(
                p.isFirstPasser || (state as any).firstPlayerPassedThisRound === p.id || passIdx === 0
              );
              const isEliminatedPlayer = Boolean(p.isEliminated);
              const isTraitor = state.traitorPlayerId === p.id;
              const elimTag = isEliminatedPlayer ? l(' [ELIMINATED]', ' [已淘汰]') : '';
              const traitorTag = isTraitor ? l(' [TRAITOR]', ' [背叛者]') : '';
              const passedTag = isPassed
                ? isNextStartPlayer
                  ? l(' [PASSED 1st • NEXT START]', ' [首位跳过 • 下轮先手]')
                  : l(' [PASSED]', ' [已跳过]')
                : '';
              const titleText = isSecretRep
                ? l(
                    `${displayName}${occupantTag}${elimTag}${traitorTag}${passedTag}${presenceTag} (${repSummary.knownTotalVP} + ${repSummary.repTileCount}? VP • Range: ${repSummary.minTotalVP}–${repSummary.maxTotalVP} VP from ${repSummary.repTileCount} secret reputation ${repSummary.repTileCount === 1 ? 'tile' : 'tiles'})${nextTile ? ` [Next Round Tile #${nextTile}]` : ''}`,
                    `${displayName}${occupantTag}${elimTag}${traitorTag}${passedTag}${presenceTag}（${repSummary.knownTotalVP} + ${repSummary.repTileCount}? VP • 区间：${repSummary.minTotalVP}–${repSummary.maxTotalVP} VP，含 ${repSummary.repTileCount} 枚暗置声望板块）${nextTile ? ` [下轮顺位 #${nextTile}]` : ''}`
                  )
                : l(
                    `${displayName}${occupantTag}${elimTag}${traitorTag}${passedTag}${presenceTag} (${b?.total ?? 0} VP)${nextTile ? ` [Next Round Tile #${nextTile}]` : ''}`,
                    `${displayName}${occupantTag}${elimTag}${traitorTag}${passedTag}${presenceTag}（${b?.total ?? 0} VP）${nextTile ? ` [下轮顺位 #${nextTile}]` : ''}`
                  );

              return (
                <button
                  key={p.id}
                  onClick={() => onSelectActiveViewPlayer(idx)}
                  className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1 rounded text-xs font-bold transition-all ${
                    isEliminatedPlayer
                      ? 'bg-rose-950/20 text-slate-500 border border-rose-900/40 opacity-50'
                      : isTurn && state.phase !== 'GAME_OVER'
                      ? 'bg-emerald-950/60 text-emerald-100 shadow ring-1 ring-emerald-400/80'
                      : isViewed
                      ? 'bg-slate-800 text-white shadow ring-1 ring-slate-700'
                      : 'text-slate-400 hover:text-slate-200'
                  } ${!isEliminatedPlayer && isPassed ? 'opacity-45' : ''}`}
                  title={titleText}
                >
                  <PlayerPresenceIcon
                    color={p.color}
                    isOnline={isSeatOnline}
                    size={11}
                    title={isSeatOnline ? l('Online', '在线') : l('Offline (Eclipse)', '离线（蚀）')}
                    testId={`header-presence-${p.id}`}
                  />
                  <span className={`hidden sm:inline ${isEliminatedPlayer ? 'text-slate-500 line-through decoration-rose-500/70' : isPassed ? 'text-slate-500 line-through decoration-slate-500/70' : ''}`}>
                    {(p.faction?.id as string) === 'drafting' && (seatOccupant?.username || seatOccupant?.name)
                      ? (seatOccupant.username || seatOccupant.name)
                      : getPlayerDisplayName(p, { short: true })}
                  </span>
                  {isEliminatedPlayer && (
                    <span
                      data-testid={`header-eliminated-${p.id}`}
                      className="text-[9px] px-1 py-0.2 rounded bg-rose-950/90 border border-rose-700/70 text-rose-300 font-bold leading-none shrink-0"
                      title={l('Eliminated from the galaxy', '已被淘汰出局')}
                    >
                      {l('OUT', '出局')}
                    </span>
                  )}
                  {p.isBot && (() => {
                    const diff = p.botDifficulty || 'normal';
                    const diffLabel = diff === 'hard' ? l('Hard', '困难') : diff === 'easy' ? l('Easy', '简单') : l('Normal', '普通');
                    const diffClass =
                      diff === 'hard'
                        ? 'bg-rose-950/90 border-rose-500/70 text-rose-300'
                        : diff === 'easy'
                        ? 'bg-slate-800/90 border-slate-500/70 text-slate-300'
                        : 'bg-emerald-950/90 border-emerald-600/70 text-emerald-300';
                    return (
                      <span
                        className={`text-[9px] px-1 py-0.2 rounded border font-bold leading-none shrink-0 ${diffClass}`}
                        title={l(`AI Bot (${diffLabel})`, `AI 托管（${diffLabel}）`)}
                      >
                        🤖 AI · {diffLabel}
                      </span>
                    );
                  })()}
                  {isTraitor && (
                    <span
                      className="text-[10px] leading-none text-rose-300 shrink-0"
                      title={l('Holds Traitor Tile', '持有背叛者板块')}
                    >
                      🗡️
                    </span>
                  )}
                  <span className="text-[10px] text-amber-400 font-mono font-bold whitespace-nowrap">
                    {displayVP}
                  </span>
                  {state.expansions?.includes('turn_order') && nextTile ? (
                    <span
                      className={`text-[9px] px-1 py-0.2 rounded font-mono font-bold border ${
                        nextTile === 1
                          ? 'bg-amber-950/90 border-amber-500/70 text-amber-300'
                          : 'bg-purple-950 border-purple-500/60 text-purple-300'
                      }`}
                      title={
                        nextTile === 1
                          ? l('Passed first — Starting Player next round (Tile #1)', '本轮首位跳过 — 下回合起始玩家 (#1)')
                          : l(`Claimed Next Turn Order Tile #${nextTile}`, `已拿取下回合顺位牌 #${nextTile}`)
                      }
                    >
                      {nextTile === 1 ? '👑 #1' : `#${nextTile}`}
                    </span>
                  ) : isNextStartPlayer ? (
                    <span
                      className="text-[9px] px-1 py-0.2 rounded font-mono font-bold bg-amber-950/90 border border-amber-500/70 text-amber-300 shrink-0"
                      title={l(
                        'Passed first — Starting Player next round (+2 Credits)',
                        '本轮首位跳过 — 下回合起始玩家 (+2 信用点)'
                      )}
                    >
                      👑 1st
                    </span>
                  ) : null}
                  {isTurn && (
                    <span
                      data-testid={`header-turn-dot-${p.id}`}
                      className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-ping"
                    />
                  )}
                </button>
              );
            });
            })()}
          </div>

          {/* Language Switcher Pill */}
          <LanguageSwitcher compact className="hidden sm:inline-flex" />

          {/* User Profile Pill */}
          <button
            type="button"
            onClick={() => setShowUserModal(true)}
            className={`hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-bold transition shadow cursor-pointer ${
              currentUser.role === 'admin'
                ? 'bg-rose-950/70 border-rose-500/60 text-rose-300 hover:bg-rose-900/80'
                : currentUser.role === 'user'
                ? 'bg-cyan-950/70 border-cyan-500/60 text-cyan-300 hover:bg-cyan-900/80'
                : 'bg-amber-950/70 border-amber-500/60 text-amber-300 hover:bg-amber-900/80'
            }`}
            title={l('Switch User / Login', '切换账号 / 登录')}
          >
            {currentUser.role === 'admin' ? (
              <Shield className="w-3.5 h-3.5 text-rose-400" />
            ) : currentUser.role === 'user' ? (
              <User className="w-3.5 h-3.5 text-cyan-400" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span className="truncate max-w-[80px]">{currentUser.username}</span>
          </button>

          {/* Menu Drawer Toggle Button */}
          <button
            onClick={() => setIsDrawerOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 hover:border-cyan-500/60 text-slate-200 hover:text-cyan-300 text-xs font-bold transition-all shadow cursor-pointer"
            title={l('Open Galaxy Command Menu', '打开指挥菜单')}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
            <span>{l('Menu', '菜单')}</span>
          </button>
        </div>
      </header>

      {/* Right Slide-Over Drawer */}
      {isDrawerOpen && (
        <div className="fixed inset-0 z-50 overflow-hidden">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
            onClick={() => setIsDrawerOpen(false)}
          />

          {/* Slide-out Panel */}
          <div className="fixed inset-y-0 right-0 max-w-full flex pl-10 z-50">
            <div className="w-80 max-w-full bg-slate-950/98 border-l border-slate-800 shadow-2xl flex flex-col justify-between p-5 text-slate-100 animate-in slide-in-from-right duration-200">
              {/* Drawer Top / Header */}
              <div className="space-y-5 overflow-y-auto">
                <div className="flex items-center justify-between border-b border-slate-800 pb-4">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-cyan-950 border border-cyan-800 flex items-center justify-center text-cyan-400">
                      <Radio className="w-4 h-4 text-cyan-400" />
                    </div>
                    <div>
                      <h3 className="font-display font-bold text-sm tracking-wider text-slate-200 uppercase">
                        {l('COMMAND MENU', '指挥菜单')}
                      </h3>
                      <span className="text-[10px] font-mono text-slate-500">
                        {l('TABLE', '桌号')} #{tableNum}
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => setIsDrawerOpen(false)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                    title={l('Close Menu', '关闭菜单')}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Section: Table & Session */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                      {l('Session & Table', '对局与语言')}
                    </span>
                    <LanguageSwitcher compact />
                  </div>
                  <div className="bg-slate-900/80 rounded-xl border border-slate-800/80 p-3 space-y-2.5">
                    {/* User Identity */}
                    <div className="flex items-center justify-between text-xs pb-2 border-b border-slate-800/80">
                      <div className="flex items-center gap-1.5 text-slate-300 min-w-0">
                        {currentUser.role === 'admin' ? (
                          <Shield className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        ) : currentUser.role === 'user' ? (
                          <User className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        )}
                        <span className="font-bold text-white truncate max-w-[120px]">{currentUser.username}</span>
                        <span className={`px-1.5 py-0.2 rounded text-[9px] font-mono uppercase font-bold ${
                          currentUser.role === 'admin'
                            ? 'bg-rose-950 border border-rose-600 text-rose-300'
                            : currentUser.role === 'user'
                            ? 'bg-cyan-950 border border-cyan-600 text-cyan-300'
                            : 'bg-amber-950 border border-amber-600 text-amber-300'
                        }`}>
                          {currentUser.role}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setIsDrawerOpen(false);
                          setShowUserModal(true);
                        }}
                        className="text-[11px] font-bold text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
                      >
                        {l('Switch', '切换')}
                      </button>
                    </div>

                    {/* Seat Selection */}
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-1.5 text-slate-400">
                        <User className="w-3.5 h-3.5 text-cyan-400" />
                        <span>{l('Current Seat:', '当前席位：')}</span>
                      </div>
                      {(() => {
                        const isGameRunning = Boolean(
                          state.isGameStarted ||
                          state.round > 1 ||
                          (state.replaySteps && state.replaySteps.length > 1)
                        );
                        const isAdmin = currentUser.role === 'admin';
                        const isEliminated =
                          typeof currentSeat === 'number' && Boolean(state.players[currentSeat]?.isEliminated);
                        const isSeatLocked = isGameRunning && !state.isLocalGame && !isAdmin && !isEliminated;

                        if (state.isLocalGame) {
                          return (
                            <div className="flex items-center gap-1.5 font-bold text-cyan-300">
                              <Users className="w-3.5 h-3.5 text-cyan-400" />
                              {language === 'zh' ? (
                              <span className="px-2 py-0.5 rounded bg-cyan-950/80 border border-cyan-800 text-cyan-300 text-xs font-mono font-bold">
                                热座模式
                              </span>
                              ) : (
                              <span className="px-2 py-0.5 rounded bg-cyan-950/80 border border-cyan-800 text-cyan-300 text-xs font-mono font-bold">
                                Hotseat
                              </span>
                              )}
                            </div>
                          );
                        }

                        if (onChangeSeat && !isSeatLocked) {
                          return (
                            <select
                              value={currentSeat !== undefined ? currentSeat.toString() : 'all'}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === 'all') {
                                  if (!canUserUseHotseat(currentUser.role, state.isLocalGame)) {
                                    alert(l(
                                      'Only administrators are allowed to use the hotseat function in online games.',
                                      '联机对局中仅管理员可使用热座功能。'
                                    ));
                                    return;
                                  }
                                  onChangeSeat('all');
                                } else if (val === 'spectator') {
                                  onChangeSeat(val);
                                } else {
                                  if (!state.isLocalGame && currentUser.role === 'guest') {
                                    alert(l(
                                      'Guest players can only join online multiplayer games as a spectator. Please log in or register.',
                                      '游客仅能作为观战者加入联机对局，请先登录或注册账号。'
                                    ));
                                    return;
                                  }
                                  onChangeSeat(parseInt(val, 10));
                                }
                              }}
                              className="bg-slate-950 border border-slate-700 text-xs rounded px-2 py-1 text-cyan-300 font-bold focus:outline-none"
                            >
                              <option value="all" disabled={!canUserUseHotseat(currentUser.role, state.isLocalGame)}>
                                {l('Hotseat (All)', '热座（全部席位）')}
                                {!canUserUseHotseat(currentUser.role, state.isLocalGame) ? l(' (Admin Only)', '（仅管理员）') : ''}
                              </option>
                              {state.players.map((p, idx) => {
                                const seatCheck = isSeatTaken(state.members, idx, currentUser.id);
                                const isTaken = seatCheck.isTaken && !!seatCheck.occupant;
                                const isGuestBlocked = !state.isLocalGame && currentUser.role === 'guest';
                                const isDisabled = isGuestBlocked || (isTaken && currentUser.role !== 'admin');
                                return (
                                  <option key={p.id} value={idx.toString()} disabled={isDisabled}>
                                    {l(`Seat ${idx + 1}`, `席位 ${idx + 1}`)} ({getPlayerDisplayName(p, { short: true })})
                                    {isTaken
                                      ? currentUser.role === 'admin'
                                        ? ` [${l('Takeover', '接管')}: ${seatCheck.occupant?.username || seatCheck.occupant?.name}]`
                                        : ` [${l('Taken', '已占用')}: ${seatCheck.occupant?.username || seatCheck.occupant?.name}]`
                                      : isGuestBlocked
                                      ? l(' (Spectator Only)', '（仅可观战）')
                                      : ''}
                                  </option>
                                );
                              })}
                              <option value="spectator">{l('Spectator', '观战者')}</option>
                            </select>
                          );
                        }

                        return (
                          <div className="flex items-center gap-1.5 font-bold text-cyan-300">
                            {isSeatLocked && (
                              <span
                                className="text-slate-400 hover:text-slate-300 flex items-center gap-1 text-[11px] bg-slate-900 border border-slate-800 px-1.5 py-0.5 rounded"
                                title={l('Seats are locked during active matches', '对局进行中席位已锁定')}
                              >
                                <Lock className="w-3 h-3 text-amber-400" />
                                <span>{l('Locked', '已锁定')}</span>
                              </span>
                            )}
                            <span>
                              {currentSeat === 'all' || currentSeat === undefined
                                ? l('Hotseat', '热座模式')
                                : currentSeat === 'spectator'
                                ? l('Spectator', '观战者')
                                : `${l(`Seat ${Number(currentSeat) + 1}`, `席位 ${Number(currentSeat) + 1}`)} (${getPlayerDisplayName(state.players[currentSeat], { short: true })})`}
                            </span>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Copy Direct Seat URL */}
                    <button
                      onClick={handleCopySeatLink}
                      className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700/60 text-slate-300 hover:text-cyan-300 text-xs font-semibold transition"
                    >
                        {copiedSeat ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span className="text-emerald-400 font-bold">{l('Copied URL to Clipboard!', '已复制席位链接！')}</span>
                        </>
                      ) : (
                        <>
                          <Share2 className="w-3.5 h-3.5 text-cyan-400" />
                          <span>{l('Copy Seat Direct URL Link', '复制席位直达链接')}</span>
                        </>
                      )}
                    </button>

                    {/* Manage Seats (Admin Only) */}
                    {!state.isLocalGame && currentUser.role === 'admin' && onOpenManageSeats && (
                      <button
                        type="button"
                        data-testid="header-manage-seats-button"
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenManageSeats();
                        }}
                        className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-gradient-to-r from-rose-950 to-rose-900 hover:from-rose-900 hover:to-rose-800 border border-rose-500/60 text-rose-200 text-xs font-bold transition shadow cursor-pointer"
                        title={l('Manage and reassign player seats', '管理与重新分配玩家席位')}
                      >
                        <Shield className="w-3.5 h-3.5 text-rose-400" />
                        <span>{l('Manage Seats (Admin)', '管理席位 (管理员)')}</span>
                      </button>
                    )}

                    {/* Table Sessions Manager Button */}
                    {onOpenTableSession && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenTableSession();
                        }}
                        className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg bg-cyan-950/40 hover:bg-cyan-900/60 border border-cyan-800/60 text-cyan-300 text-xs font-semibold transition"
                      >
                        <div className="flex items-center gap-1.5 font-mono">
                          <Radio className="w-3.5 h-3.5 text-cyan-400" />
                          <span>{l('Table Sessions Manager', '对局与存档管理')}</span>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-cyan-400" />
                      </button>
                    )}

                    {/* Return to Lobby */}
                    {onReturnToLobby && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onReturnToLobby();
                        }}
                        className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700/60 text-slate-400 hover:text-slate-200 text-xs font-semibold transition"
                      >
                        <div className="flex items-center gap-1.5">
                          <Home className="w-3.5 h-3.5 text-cyan-400" />
                          <span>{l('Return to Galaxy Lobby', '返回星际大厅')}</span>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Section: Tactical Views & Game Panels */}
                <div className="space-y-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                    {l('Tactical Views', '战术视图')}
                  </span>
                  <div className="space-y-1.5">
                    {/* Live Scoreboard / Standings */}
                    {onOpenScoreboard && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenScoreboard();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 hover:border-amber-600/50 text-slate-200 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-amber-950/60 border border-amber-600/40 flex items-center justify-center text-amber-400">
                            <Trophy className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-amber-300">{l('Live Standings', '实时积分榜')}</div>
                            <div className="text-[10px] text-slate-400">{l('Score & Victory Points breakdown', '得分与胜利点数明细')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-amber-400 transition" />
                      </button>
                    )}

                    {/* Physical Tech Tray */}
                    {onOpenTechTray && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenTechTray();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 hover:border-pink-600/50 text-slate-200 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-pink-950/60 border border-pink-600/40 flex items-center justify-center text-pink-400">
                            <Cpu className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-pink-300 flex items-center gap-1.5">
                              <span>{l('Tech Tray Market', '科技市场')}</span>
                              <span className="text-[9px] font-mono px-1.5 py-0.2 rounded-full bg-pink-950 text-pink-300 border border-pink-700/60">
                                {state.techSupply.length}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-400">{l('Research & Tech tiles supply', '可研发科技板块供应区')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-pink-400 transition" />
                      </button>
                    )}

                    {/* Turn Order Track (Variant Expansion) */}
                    {onOpenTurnOrder && state.expansions?.includes('turn_order') && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenTurnOrder();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 hover:border-purple-600/50 text-slate-200 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-purple-950/60 border border-purple-600/40 flex items-center justify-center text-purple-400">
                            <ListOrdered className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-purple-300 flex items-center gap-1.5">
                              <span>{l('Turn Order Track', '行动顺位轨')}</span>
                              <span className="text-[9px] font-mono px-1.5 py-0.2 rounded-full bg-purple-950 text-purple-300 border border-purple-700/60">
                                {l('Variant', '变体')}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-400">{l('Round action order & pass sequence', '回合行动顺位与跳过次序')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-purple-400 transition" />
                      </button>
                    )}

                    {/* Minor Species Embassy (Expansion) */}
                    {onOpenMinorSpecies && state.expansions?.includes('minor_species') && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenMinorSpecies();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 hover:border-emerald-600/50 text-slate-200 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-emerald-950/60 border border-emerald-600/40 flex items-center justify-center text-emerald-400">
                            <Users className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                              <span>{l('Minor Species Embassy', '次要种族大使馆')}</span>
                              <span className="text-[9px] font-mono px-1.5 py-0.2 rounded-full bg-emerald-950 text-emerald-300 border border-emerald-700/60">
                                {l('Expansion', '扩展')}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-400">{l('Diplomatic Relations & Ambassador Tiles', '外交同盟与大使板块')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-emerald-400 transition" />
                      </button>
                    )}

                    {/* Galactic Gallery */}
                    {onOpenGallery && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenGallery();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 hover:border-cyan-600/50 text-slate-200 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-cyan-950/60 border border-cyan-600/40 flex items-center justify-center text-cyan-400">
                            <BookOpen className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-cyan-300">{l('Galactic Gallery', '星际图鉴')}</div>
                            <div className="text-[10px] text-slate-400">{l('Compendium & Discovery reference', '科技/配件/星区/NPC 蓝图百科')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-cyan-400 transition" />
                      </button>
                    )}

                    {/* Physical Player Board */}
                    {onOpenPlayerBoard && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenPlayerBoard();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 hover:border-cyan-600/50 text-slate-200 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-cyan-400">
                            <LayoutDashboard className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-slate-200">{l('Player Board', '玩家面板')}</div>
                            <div className="text-[10px] text-slate-400">{l('Tracks, Blueprints, Colony Ships (P)', '资源轨、舰船蓝图与殖民船 (P)')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-cyan-400 transition" />
                      </button>
                    )}

                    {/* Galactic Replay */}
                    {onOpenReplay && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenReplay();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 hover:border-indigo-600/50 text-slate-200 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-indigo-950/60 border border-indigo-600/40 flex items-center justify-center text-indigo-400">
                            <History className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-indigo-300">{l('Galactic Replay', '战局回放')}</div>
                            <div className="text-[10px] text-slate-400">{l('Review full action history & scrubber', '查看完整历史回合与步骤回放')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-indigo-400 transition" />
                      </button>
                    )}

                    {/* Combat Simulator */}
                    {onOpenCombatSimulator && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenCombatSimulator();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-800 border border-slate-800 hover:border-red-600/50 text-slate-200 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-red-950/60 border border-red-600/40 flex items-center justify-center text-red-400">
                            <Swords className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-red-300">{l('Combat Simulator', '战斗模拟器')}</div>
                            <div className="text-[10px] text-slate-400">{l('Monte Carlo battle simulator & fleet analysis', '蒙特卡洛胜率模拟与舰队分析')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-red-400 transition" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Section: Support & Operations */}
                <div className="space-y-2">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold">
                    {l('Operations', '操作与反馈')}
                  </span>
                  <div className="space-y-1.5">
                    {/* Report Bug */}
                    {onOpenBugReport && (
                      <button
                        onClick={() => {
                          setIsDrawerOpen(false);
                          onOpenBugReport();
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl bg-rose-950/20 hover:bg-rose-950/40 border border-rose-800/40 hover:border-rose-600/60 text-rose-300 transition group"
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-7 h-7 rounded-lg bg-rose-950/80 border border-rose-700/60 flex items-center justify-center text-rose-400">
                            <Bug className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className="text-xs font-bold text-rose-300">{l('Report Bug / Issue', '报告 Bug / 反馈建议')}</div>
                            <div className="text-[10px] text-rose-400/80">{l('Log bug directly to bug_report.md', '直接提交问题与当前对局状态')}</div>
                          </div>
                        </div>
                        <ChevronRight className="w-3.5 h-3.5 text-rose-400/60 group-hover:text-rose-400 transition" />
                      </button>
                    )}

                    {/* New Game */}
                    <button
                      onClick={() => {
                        setIsDrawerOpen(false);
                        onNewGame();
                      }}
                      className="w-full flex items-center justify-between p-2.5 rounded-xl bg-slate-900/50 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-300 transition group"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-400">
                          <RefreshCw className="w-3.5 h-3.5" />
                        </div>
                        <div className="text-left">
                          <div className="text-xs font-bold text-slate-200">{l('Start New Game', '开始新游戏')}</div>
                          <div className="text-[10px] text-slate-400">{l('Reset galaxy & choose factions', '重置星系并重新选择种族')}</div>
                        </div>
                      </div>
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-slate-300 transition" />
                    </button>

                    {/* Resign (Rare / Special Case — tucked inside Operations menu drawer, own turn only) */}
                    {showResignOption && onRequestResign && (
                      <button
                        type="button"
                        data-testid="header-resign-btn"
                        disabled={!canResign}
                        onClick={() => {
                          if (!canResign) return;
                          setIsDrawerOpen(false);
                          onRequestResign();
                        }}
                        className={`w-full flex items-center justify-between p-2.5 rounded-xl border transition group ${
                          canResign
                            ? 'bg-rose-950/25 hover:bg-rose-950/50 border-rose-800/50 hover:border-rose-500/70 text-rose-300 cursor-pointer'
                            : 'bg-slate-900/30 border-slate-800/80 text-slate-500 cursor-not-allowed opacity-70'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <div
                            className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                              canResign
                                ? 'bg-rose-950/80 border-rose-700/60 text-rose-400'
                                : 'bg-slate-900 border-slate-800 text-slate-600'
                            }`}
                          >
                            <Flag className="w-3.5 h-3.5" />
                          </div>
                          <div className="text-left">
                            <div className={`text-xs font-bold ${canResign ? 'text-rose-300' : 'text-slate-400'}`}>
                              {l('Resign from Game', '投降退出对局')}
                            </div>
                            <div className={`text-[10px] ${canResign ? 'text-rose-400/80' : 'text-slate-500'}`}>
                              {canResign
                                ? l('Eliminate empire & score immediately', '移除所有组件并立即计分')
                                : resignDisabledReason || l('Only available on your turn', '仅限轮到自己回合时可用')}
                            </div>
                          </div>
                        </div>
                        {canResign && (
                          <ChevronRight className="w-3.5 h-3.5 text-rose-400/60 group-hover:text-rose-400 transition shrink-0" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Drawer Footer */}
              <div className="border-t border-slate-800/80 pt-4 text-center">
                <p className="text-[10px] font-mono text-slate-500">
                  Eclipse: Second Dawn for the Galaxy
                </p>
                <p className="text-[9px] font-mono text-slate-600">
                  Web Command Edition
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {showUserModal && (
        <UserLoginModal
          currentUser={currentUser}
          onUserChanged={(u) => setCurrentUser(u)}
          onClose={() => setShowUserModal(false)}
        />
      )}
    </>
  );
};
