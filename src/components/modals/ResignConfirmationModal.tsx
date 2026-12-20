import React, { useEffect, useState } from 'react';
import { AlertTriangle, Flag, X } from 'lucide-react';
import { useLanguage } from '../../i18n/LanguageContext';

interface ResignConfirmationModalProps {
  isOpen: boolean;
  playerName: string;
  remainingActivePlayers: number;
  hasAllies: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export const ResignConfirmationModal: React.FC<ResignConfirmationModalProps> = ({
  isOpen,
  playerName,
  remainingActivePlayers,
  hasAllies,
  onConfirm,
  onClose,
}) => {
  const { l } = useLanguage();
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setAcknowledged(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const willEndGame = remainingActivePlayers <= 2;

  return (
    <div
      data-testid="resign-confirmation-modal"
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-rose-500/60 bg-slate-950 shadow-2xl shadow-rose-950/50 overflow-hidden text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-rose-900/60 bg-rose-950/40 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-rose-900/60 border border-rose-500/50 flex items-center justify-center text-rose-300 shrink-0">
              <Flag className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-rose-200 tracking-wide">
                {l('Resign from Game', '投降退出对局')}
              </h3>
              <p className="text-[11px] text-rose-300/80">
                {l(`Commander: ${playerName}`, `指挥官：${playerName}`)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/80 transition cursor-pointer"
            aria-label={l('Close', '关闭')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs leading-relaxed">
          <div className="p-3 rounded-xl bg-rose-950/30 border border-rose-800/60 flex items-start gap-2.5 text-rose-100">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>
              {l(
                'This action is permanent and cannot be undone. You will be marked as Eliminated for the rest of the match.',
                '此操作不可撤销。你在本局余下时间将被标记为「已淘汰」。'
              )}
            </span>
          </div>

          <ul className="space-y-1.5 list-disc list-inside text-slate-300 text-[11px]">
            <li>
              {l(
                'All of your ships, influence discs, population cubes, orbitals, monoliths, and shrines are immediately removed from the galaxy.',
                '你的所有飞船、影响力圆片、人口方块、轨道站、巨石柱与神庙将立即从星图中移除。'
              )}
            </li>
            <li>
              {l(
                'Your final VP (including hidden Reputation tiles) is scored and revealed immediately.',
                '你的最终分数（包括隐藏声望板块）将立即结算并公开。'
              )}
            </li>
            {hasAllies && (
              <li>
                {l(
                  'All active diplomatic pacts will dissolve immediately; allies holding your Ambassador tile will choose a population track to return their cube (no Traitor Tile).',
                  '所有外交盟约将立即解除；持有你使节板块的盟友需选择一条人口轨道放回方块（不触发叛徒标记）。'
                )}
              </li>
            )}
            {willEndGame && (
              <li className="text-amber-300 font-semibold">
                {l(
                  'Only 1 active civilization will remain, so the game will end immediately.',
                  '投降后将仅剩 1 个存活文明，对局将立即结束。'
                )}
              </li>
            )}
          </ul>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-900/80 border border-slate-700/80 cursor-pointer select-none hover:border-rose-500/60 transition">
            <input
              type="checkbox"
              data-testid="resign-confirm-checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 accent-rose-500 w-4 h-4 cursor-pointer shrink-0"
            />
            <span className="text-[11px] font-semibold text-slate-200">
              {l(
                'I understand this action cannot be undone and I want to permanently resign from this game.',
                '我已了解此操作不可撤销，并确认永久投降退出本局游戏。'
              )}
            </span>
          </label>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-800 bg-slate-900/70 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition cursor-pointer"
          >
            {l('Cancel', '取消')}
          </button>
          <button
            type="button"
            data-testid="confirm-resign-btn"
            disabled={!acknowledged}
            onClick={() => {
              if (!acknowledged) return;
              onConfirm();
            }}
            className={`px-4 py-2 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
              acknowledged
                ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-lg shadow-rose-950/60 cursor-pointer'
                : 'bg-rose-950/50 text-rose-400/50 border border-rose-900/50 cursor-not-allowed'
            }`}
          >
            <Flag className="w-3.5 h-3.5" />
            <span>{l('Confirm Resign', '确认投降')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
