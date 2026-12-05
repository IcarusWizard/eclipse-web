import React, { useState, useMemo, useRef, useEffect, useLayoutEffect } from 'react';
import { ChatMessage } from '../../engine/types/state';
import { PlayerState } from '../../engine/types/player';
import {
  isBlackFaction,
  getFactionDisplayColor,
  getPlayerHumanName,
  getFactionShortName,
} from '../../engine/rules/gameReducer';
import { MessageSquare, Send, ChevronDown, ChevronUp, Maximize2, Minimize2, X } from 'lucide-react';
import { useLanguage } from '../../i18n/LanguageContext';
import { formatEntryFullDateTime, formatEntryTimestamp, spansMultipleDays } from '../../i18n/timeFormat';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' && typeof document !== 'undefined' ? useLayoutEffect : useEffect;

export function findLastUnreadMessageIndex(
  messages: Pick<ChatMessage, 'senderPlayerId'>[],
  lastReadCount: number,
  currentSenderId?: string
): number {
  if (messages.length === 0) return -1;
  const effectiveRead = Math.max(0, Math.min(lastReadCount, messages.length));
  if (effectiveRead < messages.length) {
    for (let i = messages.length - 1; i >= effectiveRead; i--) {
      const msg = messages[i]!;
      if (!currentSenderId || msg.senderPlayerId !== currentSenderId) {
        return i;
      }
    }
  }
  return messages.length - 1;
}

export const CHAT_INPUT_LINE_HEIGHT_PX = 18;
export const CHAT_INPUT_VERTICAL_PADDING_PX = 12; // py-1.5 (6px top + 6px bottom)
export const CHAT_INPUT_BORDER_PX = 2; // 1px top + 1px bottom
export const CHAT_INPUT_MAX_LINES = 5;
export const CHAT_INPUT_MIN_HEIGHT_PX =
  CHAT_INPUT_LINE_HEIGHT_PX + CHAT_INPUT_VERTICAL_PADDING_PX + CHAT_INPUT_BORDER_PX;
export const CHAT_INPUT_MAX_HEIGHT_PX =
  CHAT_INPUT_LINE_HEIGHT_PX * CHAT_INPUT_MAX_LINES +
  CHAT_INPUT_VERTICAL_PADDING_PX +
  CHAT_INPUT_BORDER_PX;

export function resolveChatComposerKeyAction(
  key: string,
  shiftKey: boolean,
  isComposing = false
): 'submit' | 'newline' | 'noop' {
  if (key !== 'Enter' || isComposing) return 'noop';
  return shiftKey ? 'newline' : 'submit';
}

export function computeChatTextareaMetrics(
  scrollHeight: number,
  borderVerticalPx = CHAT_INPUT_BORDER_PX
): { heightPx: number; isScrollable: boolean } {
  const desiredHeight = Math.ceil(scrollHeight + borderVerticalPx);
  const heightPx = Math.max(
    CHAT_INPUT_MIN_HEIGHT_PX,
    Math.min(desiredHeight, CHAT_INPUT_MAX_HEIGHT_PX)
  );
  return {
    heightPx,
    isScrollable: desiredHeight > CHAT_INPUT_MAX_HEIGHT_PX,
  };
}

interface GameChatDrawerProps {
  messages?: ChatMessage[];
  onSendMessage: (text: string) => void;
  currentSenderLabel: string;
  currentSenderFactionName?: string;
  currentSenderFactionColor?: string;
  currentSenderId?: string;
  tableId?: string;
  tableNumber?: number;
  players?: PlayerState[];
  members?: any[];
  initialOpen?: boolean;
  embedded?: boolean;
  inline?: boolean;
}

const CHAT_READ_STORAGE_PREFIX = 'eclipse_chat_read_v1';

function getChatReadStorageKey(tableId?: string, tableNumber?: number, viewerId?: string): string | null {
  const tableKey = tableId || (tableNumber !== undefined ? `table_${tableNumber}` : null);
  if (!tableKey) return null;
  return `${CHAT_READ_STORAGE_PREFIX}:${tableKey}:${viewerId || 'spectator'}`;
}

function loadPersistedReadCount(storageKey: string | null): number {
  if (!storageKey) return 0;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(storageKey);
      if (raw !== null) {
        const parsed = parseInt(raw, 10);
        if (!Number.isNaN(parsed) && parsed >= 0) return parsed;
      }
    }
  } catch {}
  return 0;
}

function savePersistedReadCount(storageKey: string | null, count: number): void {
  if (!storageKey) return;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(storageKey, String(Math.max(0, count)));
    }
  } catch {}
}

export const GameChatDrawer: React.FC<GameChatDrawerProps> = ({
  messages = [],
  onSendMessage,
  currentSenderLabel,
  currentSenderFactionName,
  currentSenderFactionColor,
  currentSenderId,
  tableId,
  tableNumber,
  players,
  members,
  initialOpen = false,
  embedded = false,
  inline = false,
}) => {
  const { language, l } = useLanguage();
  const [isOpen, setIsOpen] = useState<boolean>(initialOpen || inline);
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [inputText, setInputText] = useState<string>('');
  const storageKey = useMemo(
    () => getChatReadStorageKey(tableId, tableNumber, currentSenderId),
    [tableId, tableNumber, currentSenderId]
  );
  const [lastReadCount, setLastReadCount] = useState<number>(() =>
    initialOpen ? messages.length : loadPersistedReadCount(getChatReadStorageKey(tableId, tableNumber, currentSenderId))
  );

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messageRowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wasOpenRef = useRef<boolean>(false);
  const justSentRef = useRef<boolean>(false);
  const pendingOpenScrollIdxRef = useRef<number | null>(
    initialOpen
      ? findLastUnreadMessageIndex(
          messages,
          loadPersistedReadCount(getChatReadStorageKey(tableId, tableNumber, currentSenderId)),
          currentSenderId
        )
      : null
  );

  // Sync read cursor when switching tables or seats
  useEffect(() => {
    const persisted = loadPersistedReadCount(storageKey);
    if (isOpen) {
      pendingOpenScrollIdxRef.current = findLastUnreadMessageIndex(messages, persisted, currentSenderId);
      setLastReadCount(messages.length);
      savePersistedReadCount(storageKey, messages.length);
    } else {
      setLastReadCount(persisted);
    }
  }, [storageKey]);

  const unreadCount = useMemo(() => {
    if (isOpen) return 0;
    const effectiveRead = Math.min(lastReadCount, messages.length);
    const diff = Math.max(0, messages.length - effectiveRead);
    if (diff <= 0) return 0;
    if (!currentSenderId) return diff;
    return messages.slice(messages.length - diff).filter((m) => m.senderPlayerId !== currentSenderId).length;
  }, [messages, lastReadCount, isOpen, currentSenderId]);

  const markAllRead = (count: number) => {
    setLastReadCount(count);
    savePersistedReadCount(storageKey, count);
  };

  const scrollDirectlyToTargetIndex = (targetIdx: number) => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const targetEl = targetIdx >= 0 ? messageRowRefs.current[targetIdx] : null;
    if (targetEl && targetIdx < messages.length - 1) {
      container.scrollTop = Math.max(
        0,
        targetEl.offsetTop + targetEl.offsetHeight - container.clientHeight
      );
    } else {
      container.scrollTop = container.scrollHeight;
    }
  };

  const handleToggle = () => {
    if (!isOpen) {
      pendingOpenScrollIdxRef.current = findLastUnreadMessageIndex(messages, lastReadCount, currentSenderId);
      markAllRead(messages.length);
      setIsOpen(true);
      setTimeout(() => {
        inputRef.current?.focus({ preventScroll: true });
      }, 0);
    } else {
      markAllRead(messages.length);
      setIsOpen(false);
    }
  };

  // Position scroll synchronously before browser paint when opening (no top-to-bottom smooth scroll animation)
  useIsomorphicLayoutEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }

    const justOpened = !wasOpenRef.current || pendingOpenScrollIdxRef.current !== null;
    wasOpenRef.current = true;

    if (justOpened) {
      const targetIdx =
        pendingOpenScrollIdxRef.current !== null
          ? pendingOpenScrollIdxRef.current
          : messages.length - 1;
      pendingOpenScrollIdxRef.current = null;
      scrollDirectlyToTargetIndex(targetIdx);
      markAllRead(messages.length);
    }
  }, [isOpen, storageKey, messages.length]);

  // Keep read cursor updated and stay pinned when already near bottom or sending while open
  useEffect(() => {
    if (!isOpen) return;
    markAllRead(messages.length);
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (justSentRef.current || distanceFromBottom < 120) {
      justSentRef.current = false;
      container.scrollTop = container.scrollHeight;
    }
  }, [messages.length, isOpen]);

  // Auto-grow the multi-line chat composer up to 5 lines, then enable vertical scrolling
  useIsomorphicLayoutEffect(() => {
    const el = inputRef.current;
    if (!isOpen || !el) return;
    const borderPx = Math.max(0, el.offsetHeight - el.clientHeight) || CHAT_INPUT_BORDER_PX;
    el.style.height = 'auto';
    const { heightPx, isScrollable } = computeChatTextareaMetrics(el.scrollHeight, borderPx);
    el.style.height = `${heightPx}px`;
    el.style.overflowY = isScrollable ? 'auto' : 'hidden';
  }, [inputText, isOpen, isExpanded]);

  const submitMessage = () => {
    const trimmed = inputText.trim();
    if (!trimmed) return;
    justSentRef.current = true;
    onSendMessage(trimmed);
    setInputText('');
    setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
      if (messagesContainerRef.current) {
        messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
      }
    }, 0);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitMessage();
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const action = resolveChatComposerKeyAction(
      e.key,
      e.shiftKey,
      Boolean(e.nativeEvent.isComposing) || e.keyCode === 229
    );
    if (action === 'submit') {
      e.preventDefault();
      submitMessage();
    }
  };

  const showDates = useMemo(() => spansMultipleDays(messages.map((m) => m.timestamp)), [messages]);

  return (
    <div
      className={
        inline
          ? 'w-full flex flex-col pointer-events-auto'
          : embedded
          ? 'relative flex flex-col items-end pointer-events-auto'
          : 'fixed bottom-24 md:bottom-4 right-[8.8rem] sm:right-[9.8rem] md:right-[10.5rem] z-20 md:z-30 flex flex-col items-end'
      }
    >
      {/* Chat Drawer Box */}
      {(isOpen || inline) && (
        <div
          data-testid="chat-drawer-box"
          className={`${
            inline
              ? 'w-full'
              : embedded
              ? 'fixed bottom-[9.25rem] right-3.5 sm:absolute sm:bottom-full sm:mb-2 sm:right-0'
              : 'mb-2'
          } ${
            inline
              ? isExpanded
                ? 'h-[34rem]'
                : 'h-64 sm:h-72 lg:h-[30rem]'
              : isExpanded
              ? 'w-[calc(100vw-28px)] sm:w-[28rem] h-[34rem]'
              : 'w-[calc(100vw-28px)] sm:w-80 md:w-96 h-80 sm:h-96'
          } bg-slate-950/95 border border-slate-800 rounded-xl shadow-2xl p-3 flex flex-col backdrop-blur-md transition-all`}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-800 pb-2 mb-2">
            <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5 uppercase font-display">
              <MessageSquare className="w-4 h-4 text-cyan-400" />
              <span>{l('Table Chat', '牌桌聊天')}</span>
              {tableNumber && (
                <span className="text-[10px] px-1.5 py-0.2 rounded bg-cyan-950 text-cyan-300 border border-cyan-800 font-mono font-semibold">
                  #{tableNumber}
                </span>
              )}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIsExpanded(!isExpanded)}
                className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition cursor-pointer"
                title={isExpanded ? l('Compress Chat', '收起聊天') : l('Expand Chat', '展开聊天')}
              >
                {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              </button>
              {!inline && (
                <button
                  type="button"
                  onClick={() => {
                    markAllRead(messages.length);
                    setIsOpen(false);
                  }}
                  className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition cursor-pointer"
                  title={l('Close Chat', '关闭聊天')}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Messages Container */}
          <div
            ref={messagesContainerRef}
            data-testid="chat-messages-container"
            className="flex-1 min-h-0 overflow-y-auto space-y-1.5 p-2 rounded-lg bg-slate-900/40 border border-slate-900/80 scrollbar-thin"
          >
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-4 text-slate-500 text-xs italic">
                <MessageSquare className="w-6 h-6 mb-2 opacity-30 text-cyan-400" />
                <p>{l('No messages in table chat yet.', '当前牌桌暂无聊天消息。')}</p>
                <p className="text-[11px] text-slate-600 mt-1">
                  {l('Type a message below and hit Enter to chat!', '在下方输入内容并按回车键发送！')}
                </p>
              </div>
            ) : (
              messages.map((msg, idx) => {
                const isBlack = isBlackFaction(msg.senderFactionName, msg.senderFactionColor);
                const displayColor = getFactionDisplayColor(msg.senderFactionColor, msg.senderFactionName);

                // Defensive check against messages where senderName was saved as faction name
                const displaySenderName = (() => {
                  const sName = msg.senderName?.trim();
                  const fName = msg.senderFactionName?.trim();
                  const shortF = fName ? getFactionShortName(fName).trim() : '';
                  const isDuplicateFaction = Boolean(
                    fName && sName && (
                      sName.toLowerCase() === fName.toLowerCase() ||
                      (shortF && sName.toLowerCase() === shortF.toLowerCase()) ||
                      sName.toLowerCase() === 'commander'
                    )
                  );
                  if (isDuplicateFaction) {
                    if (players && msg.senderPlayerId) {
                      const pIdx = players.findIndex((p) => p.id === msg.senderPlayerId);
                      if (pIdx >= 0) {
                        return getPlayerHumanName(players[pIdx], pIdx, members, null);
                      }
                    }
                    return l('Player', '玩家');
                  }
                  return sName || l('Commander', '指挥官');
                })();

                return (
                  <div
                    key={msg.id}
                    ref={(el) => {
                      messageRowRefs.current[idx] = el;
                    }}
                    data-testid="chat-message-row"
                    className="text-xs leading-relaxed break-words hover:bg-slate-800/40 p-1 rounded-md transition-colors"
                  >
                    <div className="flex items-baseline justify-between gap-1.5">
                      <div className="break-words flex-1">
                        {/* BGG Format: Faction (player name): <message> */}
                        {isBlack ? (
                          <span
                            data-testid="chat-black-faction-badge"
                            className="font-bold px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-500 text-zinc-100 shadow-sm inline-block mr-1 text-[11px]"
                          >
                            {msg.senderFactionName || l('Commander', '指挥官')}
                          </span>
                        ) : (
                          <span
                            className="font-bold"
                            style={{ color: displayColor }}
                          >
                            {msg.senderFactionName || l('Commander', '指挥官')}
                          </span>
                        )}{' '}
                        <span className="font-semibold text-slate-300">
                          {`(${displaySenderName}):`}
                        </span>{' '}
                        <span className="text-slate-100 font-normal selection:bg-cyan-500/30 whitespace-pre-wrap">
                          {msg.text}
                        </span>
                      </div>
                      {msg.timestamp && (
                        <span
                          data-testid="chat-message-time"
                          className="text-[10px] text-slate-500 font-mono shrink-0 select-none ml-1"
                          title={formatEntryFullDateTime(msg.timestamp, language)}
                        >
                          {formatEntryTimestamp(msg.timestamp, showDates, language)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Text Input Area */}
          <form
            onSubmit={handleSubmit}
            className="mt-2 pt-2 border-t border-slate-800 flex items-end gap-1.5"
          >
            <textarea
              ref={inputRef}
              data-testid="chat-input-textarea"
              rows={1}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              placeholder={l('Type message (Shift+Enter for new line)...', '输入消息（Shift+Enter 换行）...')}
              maxLength={2000}
              style={{
                minHeight: `${CHAT_INPUT_MIN_HEIGHT_PX}px`,
                maxHeight: `${CHAT_INPUT_MAX_HEIGHT_PX}px`,
              }}
              className="flex-1 bg-slate-900 border border-slate-700/80 rounded-xl px-3 py-1.5 text-xs leading-[18px] text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500 transition-colors resize-none overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words scrollbar-thin"
            />
            <button
              type="submit"
              disabled={!inputText.trim()}
              className="p-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 disabled:opacity-30 disabled:cursor-not-allowed text-slate-950 font-bold transition-all cursor-pointer shrink-0 shadow-md"
              title={l('Send message (Enter)', '发送消息 (回车)')}
            >
              <Send className="w-3.5 h-3.5 stroke-[2.5]" />
            </button>
          </form>

          {/* Chatting As Hint */}
          <div className="text-[10px] text-slate-500 mt-1 px-1 flex items-center justify-between gap-2 font-mono">
            <span className="truncate">
              {l('Chatting as:', '发言身份：')}{' '}
              {isBlackFaction(currentSenderFactionName, currentSenderFactionColor) ? (
                <strong
                  data-testid="chat-black-sender-hint"
                  className="font-bold px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-500 text-zinc-100 shadow-sm inline-block"
                >
                  {currentSenderLabel}
                </strong>
              ) : (
                <strong
                  className="font-bold"
                  style={{
                    color: getFactionDisplayColor(currentSenderFactionColor, currentSenderFactionName),
                  }}
                >
                  {currentSenderLabel}
                </strong>
              )}
            </span>
            <span className="shrink-0 text-slate-600">
              {l('Enter send • Shift+Enter newline', '回车发送 • Shift+Enter 换行')}
            </span>
          </div>
        </div>
      )}

      {/* Toggle Button */}
      {!inline && (
        <button
          type="button"
          data-testid="chat-toggle-button"
          onClick={handleToggle}
          className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-800 text-slate-300 text-xs font-bold shadow-lg transition-all cursor-pointer relative whitespace-nowrap shrink-0"
          title={l('Table Chat', '牌桌聊天')}
        >
          <MessageSquare className="w-4 h-4 text-cyan-400" />
          <span>{l(`Chat (${messages.length})`, `聊天 (${messages.length})`)}</span>
          {unreadCount > 0 && !isOpen && (
            <span
              data-testid="chat-unread-badge"
              className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-cyan-500 text-slate-950 text-[10px] font-black tracking-wide shadow-md shadow-cyan-500/50 animate-pulse"
              title={l(`${unreadCount} new messages`, `${unreadCount} 条新消息`)}
            >
              <span>!</span>
              <span>{unreadCount}</span>
            </span>
          )}
          {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
        </button>
      )}
    </div>
  );
};
