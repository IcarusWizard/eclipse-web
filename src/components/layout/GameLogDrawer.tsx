import React, { useState, useMemo } from 'react';
import { GameLogEntry } from '../../engine/types/state';
import { PlayerState } from '../../engine/types/player';
import { ScrollText, ChevronDown, ChevronUp, Maximize2, Minimize2, Swords, Coins, FlaskConical, Hammer, Sparkles, Activity } from 'lucide-react';
import { useLanguage } from '../../i18n/LanguageContext';
import { translateChronicleMessage, maskHiddenReputationVpInChronicle } from '../../i18n/chronicleTranslator';
import { formatEntryFullDateTime, formatEntryTimestamp, spansMultipleDays } from '../../i18n/timeFormat';

interface GameLogDrawerProps {
  logs: GameLogEntry[];
  players?: PlayerState[];
  initialOpen?: boolean;
  initialLastCheckedCount?: number;
  viewerPlayerId?: string;
  gamePhase?: string;
  hiddenReputationPlayerIds?: string[];
  embedded?: boolean;
}

type FilterType = 'all' | 'action' | 'combat' | 'economy' | 'system';

export function formatChronicleTime(
  ts?: number,
  includeDate: boolean = false,
  language: 'en' | 'zh' = 'en'
): string {
  return formatEntryTimestamp(ts, includeDate, language);
}

export const GameLogDrawer: React.FC<GameLogDrawerProps> = ({
  logs,
  players,
  initialOpen = false,
  initialLastCheckedCount,
  viewerPlayerId,
  gamePhase,
  hiddenReputationPlayerIds,
  embedded = false,
}) => {
  const { language, l } = useLanguage();
  const [isOpen, setIsOpen] = useState<boolean>(initialOpen);
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [activeFilter, setActiveFilter] = useState<FilterType>('all');
  const [lastCheckedCount, setLastCheckedCount] = useState<number>(() =>
    initialLastCheckedCount !== undefined ? initialLastCheckedCount : logs.length
  );
  const [highlightCount, setHighlightCount] = useState<number>(() => {
    if (!initialOpen || initialLastCheckedCount === undefined) return 0;
    return Math.max(0, logs.length - initialLastCheckedCount);
  });

  const unreadCount = useMemo(() => {
    const unreadDiff = Math.max(0, logs.length - lastCheckedCount);
    if (unreadDiff <= 0) return 0;
    if (!viewerPlayerId) return unreadDiff;
    return logs.slice(0, unreadDiff).filter((l) => l.playerId !== viewerPlayerId).length;
  }, [logs, lastCheckedCount, viewerPlayerId]);

  // Set of log IDs that are new since player's last check (state.log has newest entries unshifted to the start)
  // Bug 188: One's own moves shouldn't be highlighted in the chronicle
  const highlightedLogIds = useMemo(() => {
    if (highlightCount <= 0) return new Set<string>();
    return new Set(
      logs
        .slice(0, highlightCount)
        .filter((l) => !viewerPlayerId || l.playerId !== viewerPlayerId)
        .map((l) => l.id)
    );
  }, [logs, highlightCount, viewerPlayerId]);

  const handleToggle = () => {
    if (!isOpen) {
      const newItems = Math.max(0, logs.length - lastCheckedCount);
      setHighlightCount(newItems);
      setLastCheckedCount(logs.length);
      setIsOpen(true);
    } else {
      setHighlightCount(0);
      setLastCheckedCount(logs.length);
      setIsOpen(false);
    }
  };

  const filteredLogs = useMemo(() => {
    if (activeFilter === 'all') return logs;
    return logs.filter((l) => l.type === activeFilter);
  }, [logs, activeFilter]);

  const showDates = useMemo(() => spansMultipleDays(logs.map((log) => log.timestamp)), [logs]);

  const counts = useMemo(() => {
    const c = { all: logs.length, action: 0, combat: 0, economy: 0, system: 0 };
    for (const l of logs) {
      if (l.type in c) {
        c[l.type as keyof typeof c]++;
      }
    }
    return c;
  }, [logs]);

  return (
    <div
      className={
        embedded
          ? 'relative flex flex-col items-end pointer-events-auto'
          : 'fixed bottom-24 md:bottom-4 right-3.5 md:right-4 z-20 md:z-30 flex flex-col items-end'
      }
    >
      {/* Drawer Box */}
      {isOpen && (
        <div
          className={`${embedded ? 'absolute bottom-full mb-2 right-0' : 'mb-2'} ${
            isExpanded ? 'w-[calc(100vw-28px)] sm:w-[28rem] h-[34rem]' : 'w-[calc(100vw-28px)] sm:w-96 h-80'
          } bg-slate-950/95 border border-slate-800 rounded-xl shadow-2xl p-3 flex flex-col backdrop-blur-md transition-all`}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-2">
            <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5 uppercase font-display">
              <ScrollText className="w-4 h-4 text-cyan-400" /> {l('Galaxy Chronicle & Event Log', '银河编年史与行动日志')}
            </span>
            <div className="flex items-center gap-1.5">
              {highlightedLogIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setHighlightCount(0)}
                  className="px-1.5 py-0.5 rounded text-[10px] bg-red-950/60 hover:bg-red-900/70 border border-red-700/60 text-red-300 font-bold transition cursor-pointer"
                  title={l('Clear New Event Highlights', '清除新事件高亮')}
                >
                  {l('Clear !', '清除高亮')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsExpanded(!isExpanded)}
                className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition"
                title={isExpanded ? l('Compress Drawer', '收起面板') : l('Expand Drawer', '展开面板')}
              >
                {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setHighlightCount(0);
                  setLastCheckedCount(logs.length);
                  setIsOpen(false);
                }}
                className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition"
                title={l('Close Drawer', '关闭日志')}
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Filter Tabs */}
          <div className="flex items-center gap-1 mb-2 pb-1 overflow-x-auto text-[10px] font-bold uppercase tracking-wider">
            <button
              type="button"
              onClick={() => setActiveFilter('all')}
              className={`px-2 py-1 rounded transition whitespace-nowrap cursor-pointer ${
                activeFilter === 'all'
                  ? 'bg-cyan-950/80 text-cyan-300 border border-cyan-700/60 shadow-sm'
                  : 'bg-slate-900/60 text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              {l(`All (${counts.all})`, `全部 (${counts.all})`)}
            </button>
            <button
              type="button"
              onClick={() => setActiveFilter('action')}
              className={`px-2 py-1 rounded transition flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                activeFilter === 'action'
                  ? 'bg-blue-950/80 text-blue-300 border border-blue-700/60 shadow-sm'
                  : 'bg-slate-900/60 text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Activity className="w-3 h-3" /> {l(`Actions (${counts.action})`, `行动 (${counts.action})`)}
            </button>
            <button
              type="button"
              onClick={() => setActiveFilter('combat')}
              className={`px-2 py-1 rounded transition flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                activeFilter === 'combat'
                  ? 'bg-rose-950/80 text-rose-300 border border-rose-700/60 shadow-sm'
                  : 'bg-slate-900/60 text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Swords className="w-3 h-3" /> {l(`Combat (${counts.combat})`, `战斗 (${counts.combat})`)}
            </button>
            <button
              type="button"
              onClick={() => setActiveFilter('economy')}
              className={`px-2 py-1 rounded transition flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                activeFilter === 'economy'
                  ? 'bg-amber-950/80 text-amber-300 border border-amber-700/60 shadow-sm'
                  : 'bg-slate-900/60 text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Coins className="w-3 h-3" /> {l(`Economy (${counts.economy})`, `经济 (${counts.economy})`)}
            </button>
            <button
              type="button"
              onClick={() => setActiveFilter('system')}
              className={`px-2 py-1 rounded transition flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                activeFilter === 'system'
                  ? 'bg-indigo-950/80 text-indigo-300 border border-indigo-700/60 shadow-sm'
                  : 'bg-slate-900/60 text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Sparkles className="w-3 h-3" /> {l(`System (${counts.system})`, `系统 (${counts.system})`)}
            </button>
          </div>

          {/* Logs List */}
          <div className="flex-1 overflow-y-auto space-y-2 pr-1 text-xs">
            {filteredLogs.length === 0 ? (
              <div className="h-full flex items-center justify-center text-[11px] text-slate-500 italic">
                {l('No events recorded for this category yet.', '该分类下暂无事件记录。')}
              </div>
            ) : (
              filteredLogs.map((log) => {
                const isNew = highlightedLogIds.has(log.id);
                const formattedTime = formatChronicleTime(log.timestamp, showDates, language);
                return (
                  <div
                    key={log.id}
                    data-testid={isNew ? 'chronicle-log-new' : 'chronicle-log'}
                    className={`p-2.5 rounded-lg border text-[11px] leading-relaxed transition-all ${
                      isNew
                        ? 'ring-1 ring-red-500/70 border-red-500/80 bg-red-950/30 text-white shadow-sm shadow-red-500/20'
                        : log.type === 'combat'
                        ? 'bg-rose-950/20 border-rose-900/50 text-rose-100'
                        : log.type === 'economy'
                        ? 'bg-amber-950/20 border-amber-900/50 text-amber-100'
                        : log.type === 'system'
                        ? 'bg-indigo-950/20 border-indigo-900/50 text-indigo-100'
                        : 'bg-slate-900/80 border-slate-800 text-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[9px] text-slate-400 font-mono mb-1">
                      <div className="flex items-center gap-1.5">
                        <span className="bg-slate-800/80 px-1.5 py-0.5 rounded font-bold text-slate-300">
                          {l(`RND ${log.round}`, `第 ${log.round} 轮`)}
                        </span>
                        {formattedTime && (
                          <span
                            data-testid="chronicle-log-time"
                            className="text-slate-500 font-mono"
                            title={formatEntryFullDateTime(log.timestamp, language)}
                          >
                            {formattedTime}
                          </span>
                        )}
                        {isNew && (
                          <span
                            data-testid="chronicle-new-tag"
                            className="px-1.5 py-0.2 rounded bg-red-600 text-white font-bold text-[8px] uppercase tracking-wider animate-pulse flex items-center gap-0.5"
                          >
                            <span>!</span> {l('NEW', '新')}
                          </span>
                        )}
                      </div>
                      <span
                        className={`uppercase font-bold tracking-wider ${
                          isNew
                            ? 'text-red-400 font-extrabold'
                            : log.type === 'combat'
                            ? 'text-rose-400'
                            : log.type === 'economy'
                            ? 'text-amber-400'
                            : log.type === 'system'
                            ? 'text-indigo-400'
                            : 'text-cyan-400'
                        }`}
                      >
                        {log.type === 'combat'
                          ? l('combat', '战斗')
                          : log.type === 'economy'
                          ? l('economy', '经济')
                          : log.type === 'system'
                          ? l('system', '系统')
                          : log.type === 'action'
                          ? l('action', '行动')
                          : log.type}
                      </span>
                    </div>
                    <div className="break-words">
                      {(() => {
                        const shouldHideRepVp =
                          gamePhase !== 'GAME_OVER' &&
                          (!viewerPlayerId ||
                            log.playerId !== viewerPlayerId ||
                            Boolean(log.playerId && hiddenReputationPlayerIds?.includes(log.playerId)));
                        const rawWithFaction =
                          players && players.length > 0 && log.type === 'combat'
                            ? log.message.replace(
                                /\b(Winner:\s+|Victor:?\s+)(player_\d+|ancient|guardian|gcds)\b/gi,
                                (_, prefix: string, ownerId: string) => {
                                  const lower = ownerId.toLowerCase();
                                  const matched = players.find((p) => p.id.toLowerCase() === lower);
                                  const label = matched
                                    ? matched.faction?.name || matched.name
                                    : lower === 'ancient'
                                    ? 'Ancient'
                                    : lower === 'guardian'
                                    ? 'Guardian'
                                    : lower === 'gcds'
                                    ? 'GCDS'
                                    : ownerId;
                                  return `${prefix}${label}`;
                                }
                              )
                            : log.message;
                        const rawMsg = shouldHideRepVp
                          ? maskHiddenReputationVpInChronicle(rawWithFaction)
                          : rawWithFaction;
                        const translatedMsg = translateChronicleMessage(rawMsg, language);

                        if (translatedMsg.startsWith('🤝')) {
                          const renderCubeSvg = (token: string, keyIdx: number) => {
                            const lower = token.toLowerCase();
                            if (token === '💰' || lower === 'money' || token === '信用点') {
                              return (
                                <Coins
                                  key={`amb_icon_${keyIdx}`}
                                  className="w-3.5 h-3.5 text-yellow-400 inline align-[-2px] shrink-0"
                                  aria-label={l('Money', '信用点')}
                                />
                              );
                            }
                            if (token === '🔬' || lower === 'science' || token === '科研') {
                              return (
                                <FlaskConical
                                  key={`amb_icon_${keyIdx}`}
                                  className="w-3.5 h-3.5 text-pink-400 inline align-[-2px] shrink-0"
                                  aria-label={l('Science', '科研')}
                                />
                              );
                            }
                            if (token === '🔨' || lower === 'material' || token === '材料') {
                              return (
                                <Hammer
                                  key={`amb_icon_${keyIdx}`}
                                  className="w-3.5 h-3.5 text-amber-500 inline align-[-2px] shrink-0"
                                  aria-label={l('Material', '材料')}
                                />
                              );
                            }
                            return token;
                          };

                          const tokenRe =
                            /(?<=\()(?:💰|🔬|🔨|Money|Science|Material|信用点|科研|材料)(?=\s*\/|\))|(?<=offering a |提供 )(?:💰|🔬|🔨|Money|Science|Material|信用点|科研|材料)(?= cube| 人口方块)|(?<=\/\s)(?:💰|🔬|🔨|Money|Science|Material|信用点|科研|材料)(?=\))/g;
                          const parts: React.ReactNode[] = [];
                          let lastIndex = 0;
                          let match: RegExpExecArray | null;
                          let matchIdx = 0;
                          while ((match = tokenRe.exec(translatedMsg)) !== null) {
                            if (match.index > lastIndex) {
                              parts.push(translatedMsg.slice(lastIndex, match.index));
                            }
                            parts.push(renderCubeSvg(match[0], matchIdx++));
                            lastIndex = match.index + match[0].length;
                          }
                          if (parts.length > 0) {
                            if (lastIndex < translatedMsg.length) {
                              parts.push(translatedMsg.slice(lastIndex));
                            }
                            return <>{parts}</>;
                          }
                        }

                        return translatedMsg;
                      })()}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Toggle Button */}
      <button
        type="button"
        onClick={handleToggle}
        className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-slate-300 text-xs font-bold shadow-lg transition-all cursor-pointer relative whitespace-nowrap shrink-0"
      >
        <ScrollText className="w-4 h-4 text-cyan-400" />
        <span>{l(`Chronicle (${logs.length})`, `编年史 (${logs.length})`)}</span>
        {unreadCount > 0 && !isOpen && (
          <span
            data-testid="chronicle-unread-badge"
            className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-black tracking-wide shadow-md shadow-red-600/50 animate-pulse"
            title={l(`${unreadCount} new events since last check`, `自上次查看后新增 ${unreadCount} 条事件`)}
          >
            <span className="text-red-200">!</span>
            <span>{unreadCount}</span>
          </span>
        )}
        {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
};
