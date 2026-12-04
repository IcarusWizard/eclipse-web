export interface GameOverEmailRecipient {
  seatIndex: number;
  toEmail: string;
  username: string;
  userId?: string;
  factionName: string;
  totalVp: number;
  rank: number;
}

export interface GameOverStandingsRow {
  seatIndex: number;
  playerId: string;
  playerName: string;
  factionName: string;
  totalVp: number;
  isWinner: boolean;
}

export interface ResolvedMemberContactInfo {
  targetEmail?: string;
  targetUserId?: string;
  targetUsername?: string;
  emailNotifications: boolean;
}

/**
 * Checks whether saving `incomingState` transitions the table into `GAME_OVER`
 * for the first time and hasn't already dispatched end-of-game emails.
 */
export function shouldTriggerGameOverEmails(
  existingState: any,
  incomingState: any,
  alreadyNotifiedTableIds?: Set<string>
): boolean {
  if (!existingState || !incomingState) return false;
  if (incomingState.isLocalGame) return false;
  if (existingState.phase === 'GAME_OVER' || incomingState.phase !== 'GAME_OVER') {
    return false;
  }
  if (existingState.gameOverEmailsSent || incomingState.gameOverEmailsSent) {
    return false;
  }
  const tableId = String(incomingState.id || existingState.id || '');
  if (tableId && alreadyNotifiedTableIds?.has(tableId)) {
    return false;
  }
  return Array.isArray(incomingState.players) && incomingState.players.length > 0;
}

/**
 * Computes descending standings rows from `finalScores` (winner first on tie).
 */
export function buildGameOverStandings(state: any): GameOverStandingsRow[] {
  const players: any[] = Array.isArray(state?.players) ? state.players : [];
  const scores: Record<string, { total?: number }> = state?.finalScores || {};
  const winnerId: string | undefined = state?.winnerId;

  const rows: GameOverStandingsRow[] = players.map((p, idx) => ({
    seatIndex: idx,
    playerId: String(p?.id || `player_${idx + 1}`),
    playerName: String(p?.name || `Commander ${idx + 1}`),
    factionName: String(p?.faction?.name || p?.name || `Commander ${idx + 1}`),
    totalVp: Number(scores[p?.id]?.total ?? 0),
    isWinner: Boolean(winnerId && p?.id === winnerId),
  }));

  rows.sort((a, b) => {
    if (b.totalVp !== a.totalVp) return b.totalVp - a.totalVp;
    if (a.isWinner && !b.isWinner) return -1;
    if (b.isWinner && !a.isWinner) return 1;
    return a.seatIndex - b.seatIndex;
  });

  return rows;
}

/**
 * Collects unique seated email recipients who have opted into email notifications.
 */
export function collectGameOverEmailRecipients(
  state: any,
  resolveContact: (member: any, fallbackUsername: string) => ResolvedMemberContactInfo
): GameOverEmailRecipient[] {
  const players: any[] = Array.isArray(state?.players) ? state.players : [];
  const members: any[] = Array.isArray(state?.members) ? state.members : [];
  const standings = buildGameOverStandings(state);
  const rankByPlayerId = new Map<string, number>();
  const scoreByPlayerId = new Map<string, number>();
  standings.forEach((row, idx) => {
    rankByPlayerId.set(row.playerId, idx + 1);
    scoreByPlayerId.set(row.playerId, row.totalVp);
  });

  const recipients: GameOverEmailRecipient[] = [];
  const seenEmails = new Set<string>();

  for (let seatIdx = 0; seatIdx < players.length; seatIdx++) {
    const player = players[seatIdx];
    if (!player) continue;
    const member = members.find((m) => m && m.seat === seatIdx);
    if (!member) continue;

    const fallbackName = String(member.username || player.name || `Commander ${seatIdx + 1}`);
    const contact = resolveContact(member, fallbackName);
    const cleanEmail = typeof contact.targetEmail === 'string' ? contact.targetEmail.trim() : '';
    if (!cleanEmail || !contact.emailNotifications) {
      continue;
    }

    const emailKey = cleanEmail.toLowerCase();
    if (seenEmails.has(emailKey)) {
      continue;
    }
    seenEmails.add(emailKey);

    recipients.push({
      seatIndex: seatIdx,
      toEmail: cleanEmail,
      username: contact.targetUsername || fallbackName,
      userId: contact.targetUserId,
      factionName: String(player.faction?.name || player.name || fallbackName),
      totalVp: scoreByPlayerId.get(player.id) ?? 0,
      rank: rankByPlayerId.get(player.id) ?? seatIdx + 1,
    });
  }

  return recipients;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Formats subject and HTML body for a final end-of-game summary email.
 */
export function buildGameOverEmailPayload(opts: {
  recipient: GameOverEmailRecipient;
  tableNumber: number | string;
  tableId: string;
  appUrl: string;
  standings: GameOverStandingsRow[];
  round?: number;
  maxRounds?: number;
}): { subject: string; html: string; directLink: string } {
  const { recipient, tableNumber, tableId, appUrl, standings, round, maxRounds } = opts;
  const winnerRow = standings.find((r) => r.isWinner) || standings[0];
  const directLink = `${appUrl}/?table=${tableId || tableNumber}&seat=${recipient.seatIndex}`;
  const winnerSummary = winnerRow
    ? `${winnerRow.playerName} Victorious (${winnerRow.totalVp} VP)`
    : 'Final Standings';

  const subject = `[Eclipse: Second Dawn] Game Over on Table #${tableNumber} — ${winnerSummary}!`;

  const rowsHtml = standings
    .map((row, idx) => {
      const isMe = row.seatIndex === recipient.seatIndex;
      const badge = row.isWinner ? '🏆 ' : `#${idx + 1} `;
      const rowBg = row.isWinner
        ? 'background: rgba(245, 158, 11, 0.14); font-weight: 700;'
        : isMe
          ? 'background: rgba(56, 189, 248, 0.08);'
          : '';
      return `<tr style="${rowBg}">
        <td style="padding: 8px 10px; border-bottom: 1px solid #1e293b; color: #f8fafc;">${badge}${escapeHtml(row.playerName)}${isMe ? ' <span style="color:#38bdf8;font-size:11px;">(You)</span>' : ''}</td>
        <td style="padding: 8px 10px; border-bottom: 1px solid #1e293b; color: #94a3b8;">${escapeHtml(row.factionName)}</td>
        <td style="padding: 8px 10px; border-bottom: 1px solid #1e293b; text-align: right; color: #fbbf24; font-weight: 700;">${row.totalVp} VP</td>
      </tr>`;
    })
    .join('');

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #020617; color: #f8fafc; padding: 24px; margin: 0; }
        .card { max-width: 600px; margin: 0 auto; background: #0f172a; border: 1px solid #334155; border-radius: 12px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5); }
        .header { background: linear-gradient(135deg, #0f172a 0%, #451a03 100%); border-bottom: 1px solid #92400e; padding: 24px; text-align: center; }
        .title { margin: 0; font-size: 20px; font-weight: 800; letter-spacing: 2px; color: #fbbf24; text-transform: uppercase; }
        .subtitle { margin: 6px 0 0; font-size: 11px; color: #fde68a; font-family: monospace; letter-spacing: 1px; }
        .content { padding: 28px 24px; }
        .banner { background: rgba(245, 158, 11, 0.10); border-left: 4px solid #f59e0b; padding: 14px 18px; border-radius: 6px; margin-bottom: 20px; }
        .standings { width: 100%; border-collapse: collapse; margin: 16px 0 24px; font-size: 13px; background: #020617; border: 1px solid #1e293b; border-radius: 8px; overflow: hidden; }
        .btn-container { text-align: center; margin: 24px 0 14px; }
        .btn { background: linear-gradient(135deg, #d97706 0%, #b45309 100%); color: #ffffff !important; text-decoration: none; padding: 13px 28px; font-size: 14px; font-weight: 700; border-radius: 8px; display: inline-block; letter-spacing: 0.5px; }
        .footer { text-align: center; padding: 16px; font-size: 11px; color: #64748b; border-top: 1px solid #1e293b; background: #0b1120; }
      </style>
    </head>
    <body>
      <div class="card">
        <div class="header">
          <h1 class="title">🏆 ECLIPSE: SECOND DAWN</h1>
          <p class="subtitle">GALACTIC SUPREMACY CONCLUDED • TABLE #${escapeHtml(String(tableNumber))}</p>
        </div>
        <div class="content">
          <div class="banner">
            <strong style="color: #fbbf24; font-size: 15px;">Commander ${escapeHtml(recipient.username)}, your game on Table #${escapeHtml(String(tableNumber))} has finished!</strong>
            <p style="margin: 6px 0 0; color: #e2e8f0; font-size: 13px;">
              ${winnerRow ? `<b>${escapeHtml(winnerRow.playerName)}</b> (${escapeHtml(winnerRow.factionName)}) won with <b>${winnerRow.totalVp} VP</b>.` : 'Final scores have been tallied.'}
              You placed <b>#${recipient.rank}</b> as <b>${escapeHtml(recipient.factionName)}</b> with <b>${recipient.totalVp} VP</b>.${round && maxRounds ? ` (Round ${round}/${maxRounds})` : ''}
            </p>
          </div>

          <table class="standings">
            <thead>
              <tr style="background: #1e293b; color: #94a3b8; font-size: 11px; text-transform: uppercase;">
                <th style="padding: 8px 10px; text-align: left;">Commander</th>
                <th style="padding: 8px 10px; text-align: left;">Faction</th>
                <th style="padding: 8px 10px; text-align: right;">Score</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>

          <div class="btn-container">
            <a href="${directLink}" class="btn">📊 VIEW FINAL BOARD &amp; REPLAY</a>
          </div>
        </div>
        <div class="footer">
          Eclipse: Second Dawn for the Galaxy — End-of-Game Summary Dispatch
        </div>
      </div>
    </body>
    </html>
  `;

  return { subject, html, directLink };
}
