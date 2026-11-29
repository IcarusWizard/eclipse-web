/**
 * Checks whether valid numeric timestamps span more than one local calendar day.
 */
export function spansMultipleDays(timestamps: Iterable<number | undefined>): boolean {
  let firstDayKey: string | null = null;
  for (const ts of timestamps) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) continue;
    const dayKey = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (firstDayKey === null) {
      firstDayKey = dayKey;
    } else if (dayKey !== firstDayKey) {
      return true;
    }
  }
  return false;
}

/**
 * Formats a unix ms timestamp as HH:MM, prepending the short calendar date when includeDate is true.
 */
export function formatEntryTimestamp(
  ts?: number,
  includeDate: boolean = false,
  language: 'en' | 'zh' = 'en'
): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const locale = language === 'zh' ? 'zh-CN' : 'en-US';
    const timeStr = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    if (!includeDate) return timeStr;
    const dateStr = d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
    return `${dateStr} ${timeStr}`;
  } catch {
    return '';
  }
}

/**
 * Formats full date + time in the active UI language for hover tooltips.
 */
export function formatEntryFullDateTime(ts?: number, language: 'en' | 'zh' = 'en'): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US');
  } catch {
    return '';
  }
}
