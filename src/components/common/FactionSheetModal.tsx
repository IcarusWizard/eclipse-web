import React, { useEffect } from 'react';
import { ScrollText, X } from 'lucide-react';
import { FactionInfo } from '../../engine/types/player';
import { useLanguage } from '../../i18n/LanguageContext';
import { translateFactionName } from '../../i18n/catalogTranslations';
import { FactionSheetCard } from './FactionSheetCard';

interface FactionSheetModalProps {
  isOpen: boolean;
  faction: FactionInfo | null | undefined;
  onClose: () => void;
}

export const FactionSheetModal: React.FC<FactionSheetModalProps> = ({
  isOpen,
  faction,
  onClose,
}) => {
  const { language, l } = useLanguage();

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !faction || (faction.id as string) === 'drafting') return null;

  const factionName = translateFactionName(faction.id, faction.name, language);

  return (
    <div
      data-testid="faction-sheet-modal"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-6 overflow-y-auto"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl bg-slate-900 border border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="px-4 sm:px-5 py-3 border-b border-slate-800 bg-slate-950/90 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shrink-0">
              <ScrollText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white truncate font-display">
                {factionName} — {l('Faction Sheet & Special Abilities', '种族面板与特殊能力')}
              </h2>
              <p className="text-[11px] text-slate-400 truncate">
                {l(
                  'Species traits, starting setup, action activations & blueprint specifications',
                  '种族特性、开局配置、行动次数与初始蓝图规则参考'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="faction-sheet-modal-close"
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer shrink-0"
            title={l('Close (Esc)', '关闭 (Esc)')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 sm:p-5 overflow-y-auto scrollbar-thin">
          <FactionSheetCard faction={faction} />
        </div>
      </div>
    </div>
  );
};
