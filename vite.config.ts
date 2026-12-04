import { defineConfig, Plugin } from 'vite';
import nodemailer from 'nodemailer';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { formatBugReportLine } from './src/engine/rules/bugReport.ts';
import { generateSalt, hashPasswordSync } from './src/engine/rules/passwordUtils.ts';
import { compactReplaySteps, isReplayAvailable } from './src/engine/rules/replay.ts';
import { extractEntryScriptFromHtml } from './src/engine/rules/appVersion.ts';
import {
  extractClientIp,
  shouldRecordVisitorEvent,
  formatVisitorLogLine,
  resolveVisitorRangeSinceTimestamp,
  scanVisitorBytesReverse,
  VisitorEventType,
  VisitorLogEntry,
} from './src/engine/rules/visitorLog.ts';
import {
  updateTurnCheckpointsOnSave,
  getTurnCheckpointsSummary,
  revertToTurnCheckpoint,
  getEffectiveDecisionSeat,
  isIncomingStateStale,
  mergeCombatPlans,
  mergeCombatPlanDefaults,
  resolveUpdatedFinishedAt,
  shouldCleanupFinishedTurnBackup,
  TurnCheckpointEntry,
} from './src/engine/rules/turnCheckpoints.ts';
import {
  shouldTriggerGameOverEmails,
  buildGameOverStandings,
  collectGameOverEmailRecipients,
  buildGameOverEmailPayload,
} from './src/engine/rules/gameOverNotification.ts';

function bugReportPlugin(): Plugin {
  const handler = (req: any, res: any, next: any) => {
    const url = req.url?.split('?')[0];
    if (url === '/api/report-bug') {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk: any) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const data = JSON.parse(body || '{}');
            const line = formatBugReportLine({
              description: data.description || data.text,
              round: data.round,
              phase: data.phase,
              playerName: data.playerName,
              tableNumber: data.tableNumber,
              context: data.context,
            });

            const filePath = path.resolve(process.cwd(), 'bug_report.md');
            if (!fs.existsSync(filePath)) {
              fs.writeFileSync(filePath, '# Bug Reports\n\n', 'utf-8');
            }
            fs.appendFileSync(filePath, line + '\n', 'utf-8');

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: true, line }));
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          }
        });
        return;
      }

      if (req.method === 'GET') {
        const filePath = path.resolve(process.cwd(), 'bug_report.md');
        if (!fs.existsSync(filePath)) {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ reports: [] }));
          return;
        }
        const content = fs.readFileSync(filePath, 'utf-8');
        const lines = content
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.startsWith('- [ ] ') || l.startsWith('- [x] '));
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ reports: lines }));
        return;
      }
    }
    next();
  };

  return {
    name: 'bug-report-plugin',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

function appVersionPlugin(): Plugin {
  const bootVersion = crypto.createHash('sha256').update(String(Date.now())).digest('hex').slice(0, 12);

  const getBuildInfo = (isPreview: boolean) => {
    if (isPreview) {
      const distIndexPath = path.resolve(process.cwd(), 'dist', 'index.html');
      if (fs.existsSync(distIndexPath)) {
        try {
          const html = fs.readFileSync(distIndexPath, 'utf-8');
          const version = crypto.createHash('sha256').update(html).digest('hex').slice(0, 12);
          const entryScript = extractEntryScriptFromHtml(html);
          return { version, entryScript, mode: 'preview' as const };
        } catch {}
      }
      return { version: bootVersion, entryScript: null, mode: 'preview' as const };
    }
    return { version: bootVersion, entryScript: null, mode: 'dev' as const };
  };

  const makeHandler = (isPreview: boolean) => (req: any, res: any, next: any) => {
    const rawUrl = req.url || '';
    const urlPath = rawUrl.split('?')[0];

    if (urlPath === '/api/version' && req.method === 'GET') {
      const info = getBuildInfo(isPreview);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.end(JSON.stringify({ success: true, ...info }));
      return;
    }

    // Ensure index.html is never stale-cached by browsers across new builds/deployments
    if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }

    next();
  };

  return {
    name: 'app-version-plugin',
    configureServer(server) {
      server.middlewares.use(makeHandler(false));
    },
    configurePreviewServer(server) {
      server.middlewares.use(makeHandler(true));
    },
  };
}

function tableStoragePlugin(): Plugin {
  const TABLES_DIR = path.resolve(process.cwd(), 'server_data', 'tables');
  const TURN_BACKUPS_DIR = path.resolve(process.cwd(), 'server_data', 'turn_backups');
  const USERS_DIR = path.resolve(process.cwd(), 'server_data', 'users');
  const ADMIN_FILE = path.resolve(process.cwd(), 'server_data', 'admin.json');
  const VISITOR_LOG_FILE = path.resolve(process.cwd(), 'server_data', 'visitor_history.jsonl');

  const userPresence = new Map<string, number>(); // userId -> timestamp
  const userTablePresence = new Map<string, number>(); // `${userId}:${tableId}` -> timestamp
  const visitorDedupeMap = new Map<string, number>(); // deduped page/session pings -> timestamp

  const resolveStoredUserProfile = (userId?: string): { username?: string; displayName?: string } => {
    if (!userId || userId.startsWith('guest_')) return {};
    if (userId === 'admin_sys') return { username: 'admin', displayName: 'Administrator' };
    try {
      if (!fs.existsSync(USERS_DIR)) return {};
      const files = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
      for (const f of files) {
        try {
          const u = JSON.parse(fs.readFileSync(path.join(USERS_DIR, f), 'utf-8'));
          if (u.id === userId) {
            return {
              username: u.username,
              displayName: u.name || u.username,
            };
          }
        } catch {}
      }
    } catch {}
    return {};
  };

  const recordVisitorEvent = (
    req: any,
    opts: {
      event: VisitorEventType;
      userId?: string;
      username?: string;
      displayName?: string;
      path?: string;
      tableId?: string;
      tableNumber?: number;
    }
  ) => {
    try {
      const now = Date.now();
      const ip = extractClientIp(req?.headers, req?.socket?.remoteAddress);
      const cleanUserId = opts.userId ? String(opts.userId) : undefined;
      const resolved =
        cleanUserId && (!opts.username || !opts.displayName)
          ? resolveStoredUserProfile(cleanUserId)
          : {};
      const username = opts.username || resolved.username;
      const displayName = opts.displayName || resolved.displayName;
      const shouldRecord = shouldRecordVisitorEvent(
        visitorDedupeMap,
        {
          ip,
          event: opts.event,
          userId: cleanUserId,
          path: opts.path,
          tableId: opts.tableId,
        },
        now
      );
      if (!shouldRecord) return;

      const rawUa = req?.headers?.['user-agent'];
      const userAgent =
        typeof rawUa === 'string' && rawUa.trim()
          ? rawUa.trim().slice(0, 200)
          : undefined;

      const entry: VisitorLogEntry = {
        timestamp: now,
        isoTime: new Date(now).toISOString(),
        ip,
        event: opts.event,
        ...(cleanUserId ? { userId: cleanUserId } : {}),
        ...(username ? { username } : {}),
        ...(displayName ? { displayName } : {}),
        ...(opts.path ? { path: opts.path } : {}),
        ...(opts.tableId ? { tableId: opts.tableId } : {}),
        ...(typeof opts.tableNumber === 'number' ? { tableNumber: opts.tableNumber } : {}),
        ...(userAgent ? { userAgent } : {}),
      };

      const dir = path.dirname(VISITOR_LOG_FILE);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.appendFileSync(VISITOR_LOG_FILE, formatVisitorLogLine(entry) + '\n', 'utf-8');
    } catch {
      // Ignore visitor logging failures so game requests never break
    }
  };
  const recentReminders: any[] = [];
  const lastTurnReminderSent = new Map<string, number>(); // `${tableId}:${seat}:${round}:${phase}` -> timestamp
  const gameOverNotifiedTables = new Set<string>();

  function getEnvConfig(): Record<string, string> {
    const envFile = path.resolve(process.cwd(), '.env');
    const env: Record<string, string> = {};
    if (fs.existsSync(envFile)) {
      try {
        const lines = fs.readFileSync(envFile, 'utf-8').split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            const k = trimmed.substring(0, eqIdx).trim();
            let v = trimmed.substring(eqIdx + 1).trim();
            if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
              v = v.slice(1, -1);
            }
            env[k] = v;
          }
        }
      } catch {}
    }
    // OS / Cloud container environment variables take precedence over .env file
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string' && v.trim() !== '') {
        env[k] = v.trim();
      }
    }
    return env;
  }

  function isUserOnline(userId?: string | null, tableId?: string | null): boolean {
    if (!userId) return false;
    const now = Date.now();
    const lastGlobal = userPresence.get(userId) || 0;
    if (now - lastGlobal < 45000) return true;
    if (tableId) {
      const lastTable = userTablePresence.get(`${userId}:${tableId}`) || 0;
      if (now - lastTable < 45000) return true;
    }
    return false;
  }

  function buildOnlineByUserId(tableId?: string | null): Record<string, boolean> {
    const result: Record<string, boolean> = {};
    if (!tableId) return result;
    const found = findTableByParam(tableId);
    const resolvedTableId = found?.tableData?.id || tableId;
    const members = Array.isArray(found?.tableData?.members) ? found.tableData.members : [];
    for (const m of members) {
      if (m && m.userId) {
        result[m.userId] = isUserOnline(m.userId, resolvedTableId);
      }
    }
    return result;
  }

  function getMailTransportContext() {
    const env = getEnvConfig();
    const host = env.SMTP_HOST || 'smtp-relay.brevo.com';
    const port = parseInt(env.SMTP_PORT || '587', 10);
    const secure = env.SMTP_SECURE === 'true' || port === 465;
    const user = env.SMTP_USER;
    const pass = env.SMTP_PASS;
    const from = env.SMTP_FROM || `"Eclipse High Command" <${user}>`;
    const appUrl = env.APP_URL || 'http://localhost:3000';
    const transporter = user && pass ? nodemailer.createTransport({ host, port, secure, auth: { user, pass } }) : null;
    return { transporter, from, appUrl };
  }

  async function sendTurnReminderEmail({
    toEmail,
    username,
    tableNumber,
    tableId,
    seatIndex,
    factionName,
    round,
    phase,
    diplomacyFromName,
  }: {
    toEmail: string;
    username: string;
    tableNumber: number | string;
    tableId: string;
    seatIndex: number;
    factionName?: string;
    round?: number;
    phase?: string;
    diplomacyFromName?: string;
  }) {
    const { transporter, from, appUrl } = getMailTransportContext();
    const directLink = `${appUrl}/?table=${tableId || tableNumber}&seat=${seatIndex}`;

    if (!transporter) {
      console.log(`[Turn Reminder] (Mock Mode - No SMTP credentials) To: ${toEmail} | Link: ${directLink}`);
      return { success: true, mock: true };
    }

    const isDiplomacyReminder = Boolean(diplomacyFromName);
    const mailOptions = {
      from,
      to: toEmail,
      subject: isDiplomacyReminder
        ? `[Eclipse: Second Dawn] Commander ${username}, Ambassador Proposal on Table #${tableNumber}!`
        : `[Eclipse: Second Dawn] Commander ${username}, it's your turn on Table #${tableNumber}!`,
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #020617; color: #f8fafc; padding: 24px; margin: 0; }
            .card { max-width: 580px; margin: 0 auto; background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; overflow: hidden; box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5); }
            .header { background: linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%); border-bottom: 1px solid #334155; padding: 24px; text-align: center; }
            .title { margin: 0; font-size: 20px; font-weight: 800; letter-spacing: 2px; color: #38bdf8; text-transform: uppercase; }
            .subtitle { margin: 6px 0 0; font-size: 11px; color: #94a3b8; font-family: monospace; letter-spacing: 1px; }
            .content { padding: 28px 24px; }
            .alert-box { background: rgba(56, 189, 248, 0.08); border-left: 4px solid #38bdf8; padding: 14px 18px; border-radius: 6px; margin-bottom: 22px; }
            .info-table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
            .info-table td { padding: 9px 0; border-bottom: 1px solid #1e293b; font-size: 14px; }
            .info-label { color: #94a3b8; width: 130px; font-weight: 600; }
            .info-val { color: #f1f5f9; font-weight: 700; }
            .btn-container { text-align: center; margin: 28px 0 16px; }
            .btn { background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%); color: #ffffff !important; text-decoration: none; padding: 14px 32px; font-size: 15px; font-weight: 700; border-radius: 8px; display: inline-block; letter-spacing: 0.5px; box-shadow: 0 4px 14px 0 rgba(2, 132, 199, 0.39); }
            .url-box { background: #020617; border: 1px dashed #334155; border-radius: 6px; padding: 12px; margin-top: 20px; font-size: 12px; color: #94a3b8; word-break: break-all; font-family: monospace; }
            .footer { text-align: center; padding: 16px; font-size: 11px; color: #64748b; border-top: 1px solid #1e293b; background: #0b1120; }
          </style>
        </head>
        <body>
          <div class="card">
            <div class="header">
              <h1 class="title">🌌 ECLIPSE: SECOND DAWN</h1>
              <p class="subtitle">TACTICAL ASTROGATION DISPATCH</p>
            </div>
            <div class="content">
              <div class="alert-box">
                <strong style="color: #38bdf8; font-size: 15px;">${
                  isDiplomacyReminder
                    ? `Commander ${username}, a Diplomatic Proposal awaits your response!`
                    : `Commander ${username}, the galaxy awaits your orders!`
                }</strong>
                <p style="margin: 6px 0 0; color: #cbd5e1; font-size: 13px;">${
                  isDiplomacyReminder
                    ? `<b>${diplomacyFromName}</b> has proposed an Ambassador Exchange with <b>${factionName || 'your empire'}</b> on Table #${tableNumber}. Accept or decline to resume the turn.`
                    : `It is now your turn to command the <b>${factionName || 'Fleet'}</b> on Table #${tableNumber}.`
                }</p>
              </div>

              <table class="info-table">
                <tr>
                  <td class="info-label">Table:</td>
                  <td class="info-val">Table #${tableNumber}</td>
                </tr>
                <tr>
                  <td class="info-label">Your Faction:</td>
                  <td class="info-val" style="color: #38bdf8;">${factionName || 'Commander'}</td>
                </tr>
                ${round ? `<tr><td class="info-label">Round:</td><td class="info-val">Round ${round} / 8</td></tr>` : ''}
                ${phase ? `<tr><td class="info-label">Phase:</td><td class="info-val" style="color: #34d399;">${phase.replace(/_/g, ' ')}</td></tr>` : ''}
              </table>

              <div class="btn-container">
                <a href="${directLink}" class="btn">▶ TAKE YOUR TURN</a>
              </div>

              <div class="url-box">
                <div style="color: #cbd5e1; margin-bottom: 4px; font-weight: bold;">Direct Cockpit Link:</div>
                <a href="${directLink}" style="color: #38bdf8; text-decoration: none;">${directLink}</a>
                <div style="color: #64748b; font-size: 10px; margin-top: 6px;">(Or copy and paste this link into your browser)</div>
              </div>
            </div>
            <div class="footer">
              Eclipse: Second Dawn for the Galaxy — Asynchronous Turn Reminder Service
            </div>
          </div>
        </body>
        </html>
      `,
    };

    try {
      const info = await transporter.sendMail(mailOptions);
      console.log(`[Turn Reminder] ✉️ Dispatched email to ${toEmail} for Table #${tableNumber} (Seat ${seatIndex + 1}): ${info.messageId}`);
      return { success: true, messageId: info.messageId };
    } catch (err: any) {
      console.error(`[Turn Reminder] ❌ Error sending email to ${toEmail}:`, err?.message || err);
      return { success: false, error: err?.message || 'Email delivery failed' };
    }
  }

  async function sendGameOverSummaryEmail(opts: {
    recipient: ReturnType<typeof collectGameOverEmailRecipients>[number];
    tableNumber: number | string;
    tableId: string;
    standings: ReturnType<typeof buildGameOverStandings>;
    round?: number;
    maxRounds?: number;
  }) {
    const { transporter, from, appUrl } = getMailTransportContext();
    const { subject, html, directLink } = buildGameOverEmailPayload({
      ...opts,
      appUrl,
    });

    if (!transporter) {
      console.log(`[Game Over Mail] (Mock Mode - No SMTP credentials) To: ${opts.recipient.toEmail} | Link: ${directLink}`);
      return { success: true, mock: true };
    }

    try {
      const info = await transporter.sendMail({
        from,
        to: opts.recipient.toEmail,
        subject,
        html,
      });
      console.log(`[Game Over Mail] ✉️ Dispatched summary to ${opts.recipient.toEmail} for Table #${opts.tableNumber} (Seat ${opts.recipient.seatIndex + 1}): ${info.messageId}`);
      return { success: true, messageId: info.messageId };
    } catch (err: any) {
      console.error(`[Game Over Mail] ❌ Error sending email to ${opts.recipient.toEmail}:`, err?.message || err);
      return { success: false, error: err?.message || 'Email delivery failed' };
    }
  }

  function mergeChatMessageLists(existingMsgs: any[], incomingMsgs: any[]): any[] {
    const map = new Map<string, any>();
    for (const list of [existingMsgs, incomingMsgs]) {
      if (!Array.isArray(list)) continue;
      for (const msg of list) {
        if (!msg || !msg.text) continue;
        const key = msg.id || `${msg.senderPlayerId || 'sys'}:${msg.timestamp}:${msg.text}`;
        if (!map.has(key)) {
          map.set(key, msg);
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  }

  function ensureServerDir(dirPath: string) {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true, mode: 0o755 });
    }
  }

  function ensureDir() {
    ensureServerDir(TABLES_DIR);
  }

  function ensureTurnBackupsDir() {
    ensureServerDir(TURN_BACKUPS_DIR);
  }

  function getTurnCheckpointsFilePath(tableId: string): string {
    const safeId = String(tableId || '').replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(TURN_BACKUPS_DIR, `${safeId}.json`);
  }

  function readTurnCheckpoints(tableId: string): TurnCheckpointEntry[] {
    ensureTurnBackupsDir();
    const fp = getTurnCheckpointsFilePath(tableId);
    if (!fs.existsSync(fp)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(fp, 'utf-8'));
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function writeTurnCheckpoints(tableId: string, checkpoints: TurnCheckpointEntry[]) {
    ensureTurnBackupsDir();
    const fp = getTurnCheckpointsFilePath(tableId);
    fs.writeFileSync(fp, JSON.stringify(checkpoints), { encoding: 'utf-8', mode: 0o644 });
  }

  let turnBackupCleanupIntervalStarted = false;
  function cleanupExpiredTurnBackups(nowTs: number = Date.now()) {
    try {
      if (!fs.existsSync(TURN_BACKUPS_DIR)) return;
      const files = fs.readdirSync(TURN_BACKUPS_DIR).filter((f) => f.endsWith('.json'));
      if (files.length === 0) return;
      for (const f of files) {
        try {
          const baseId = f.slice(0, -5);
          const found = findTableByParam(baseId);
          if (found && shouldCleanupFinishedTurnBackup(found.tableData, nowTs)) {
            fs.unlinkSync(path.join(TURN_BACKUPS_DIR, f));
            console.log(`[TurnBackups] Cleaned expired backup for finished table ${found.tableData.id || baseId}`);
          }
        } catch {}
      }
    } catch {}
  }

  function startTurnBackupCleanupSchedule() {
    cleanupExpiredTurnBackups();
    if (turnBackupCleanupIntervalStarted) return;
    turnBackupCleanupIntervalStarted = true;
    const timer = setInterval(() => {
      cleanupExpiredTurnBackups();
    }, 6 * 60 * 60 * 1000);
    if (typeof (timer as any).unref === 'function') {
      (timer as any).unref();
    }
  }

  function ensureUsersDir() {
    ensureServerDir(USERS_DIR);
  }

  function isAdminUserId(adminUserId?: string): boolean {
    if (!adminUserId) return false;
    if (adminUserId === 'admin_root' && getAdminHash() !== null) {
      return true;
    }
    ensureUsersDir();
    const adminFiles = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
    for (const f of adminFiles) {
      try {
        const u = JSON.parse(fs.readFileSync(path.join(USERS_DIR, f), 'utf-8'));
        if (u.id === adminUserId && u.role === 'admin') {
          return true;
        }
      } catch {}
    }
    return false;
  }

  function findTableByParam(targetParam: string): { filePath: string; tableData: any } | null {
    ensureDir();
    const directFile = path.join(TABLES_DIR, `${targetParam}.json`);
    if (fs.existsSync(directFile)) {
      try {
        return { filePath: directFile, tableData: JSON.parse(fs.readFileSync(directFile, 'utf-8')) };
      } catch {}
    }
    const galaxyFile = path.join(TABLES_DIR, `galaxy-${targetParam}.json`);
    if (fs.existsSync(galaxyFile)) {
      try {
        return { filePath: galaxyFile, tableData: JSON.parse(fs.readFileSync(galaxyFile, 'utf-8')) };
      } catch {}
    }
    const num = parseInt(targetParam, 10);
    const files = fs.readdirSync(TABLES_DIR).filter((f) => f.endsWith('.json'));
    for (const f of files) {
      try {
        const fp = path.join(TABLES_DIR, f);
        const c = JSON.parse(fs.readFileSync(fp, 'utf-8'));
        if (c.id === targetParam || (!isNaN(num) && c.tableNumber === num)) {
          return { filePath: fp, tableData: c };
        }
      } catch {}
    }
    return null;
  }

  function resolveMemberContact(targetMember: any, fallbackUsername: string) {
    let targetEmail = targetMember?.email;
    const targetUserId = targetMember?.userId;
    let targetUsername = targetMember?.username || fallbackUsername;
    let emailNotifications = targetMember?.emailNotifications !== false;

    if (targetUserId) {
      try {
        ensureUsersDir();
        const files = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
        for (const f of files) {
          const u = JSON.parse(fs.readFileSync(path.join(USERS_DIR, f), 'utf-8'));
          if (u.id === targetUserId) {
            if (!targetEmail) targetEmail = u.email;
            if (typeof u.emailNotifications === 'boolean') emailNotifications = u.emailNotifications;
            if (u.username) targetUsername = u.username;
            break;
          }
        }
      } catch {}
    }
    return { targetEmail, targetUserId, targetUsername, emailNotifications };
  }

  function saveTableFile(filePath: string, tableData: any) {
    if (Array.isArray(tableData.replaySteps) && tableData.replaySteps.length > 0) {
      tableData.replaySteps = compactReplaySteps(tableData.replaySteps);
      tableData.hasReplay = isReplayAvailable(tableData);
      tableData.replayStepsCount = tableData.replaySteps.length;
    }
    if (Array.isArray(tableData.members)) {
      tableData.members = tableData.members.filter((m: any) => m && m.seat !== 'spectator');
    }
    fs.writeFileSync(filePath, JSON.stringify(tableData), { encoding: 'utf-8', mode: 0o644 });
  }

  function getAdminHash(): { salt: string; passwordHash: string } | null {
    if (fs.existsSync(ADMIN_FILE)) {
      try {
        const data = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf-8'));
        if (data && data.salt && data.passwordHash) {
          return data;
        }
      } catch {}
    }
    const envPass = process.env.ADMIN_PASSWORD || process.env.ADMIN_INITIAL_PASSWORD;
    if (envPass) {
      const salt = generateSalt();
      const passwordHash = hashPasswordSync(envPass, salt);
      const adminData = { salt, passwordHash, updatedAt: Date.now() };
      try {
        const dir = path.dirname(ADMIN_FILE);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(ADMIN_FILE, JSON.stringify(adminData, null, 2), 'utf-8');
      } catch {}
      return adminData;
    }
    return null;
  }

  const handler = (req: any, res: any, next: any) => {
    const rawUrl = req.url || '';
    const urlPath = rawUrl.split('?')[0];

    // Capture raw HTML page visits with visitor IP and timestamp
    if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
      recordVisitorEvent(req, {
        event: 'page_visit',
        path: rawUrl || '/',
      });
    }

    // Client-reported visit beacon (captures IP + signed-in/guest user context + route/table)
    if (urlPath === '/api/visit' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          recordVisitorEvent(req, {
            event: 'session_visit',
            userId: typeof payload.userId === 'string' ? payload.userId : undefined,
            username: typeof payload.username === 'string' ? payload.username : undefined,
            displayName: typeof payload.displayName === 'string' ? payload.displayName : undefined,
            path: typeof payload.path === 'string' ? payload.path : '/',
            tableId: typeof payload.tableId === 'string' ? payload.tableId : undefined,
            tableNumber: typeof payload.tableNumber === 'number' ? payload.tableNumber : undefined,
          });
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true }));
        } catch (err: any) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Invalid JSON' }));
        }
      });
      return;
    }

    // Presence 1: Heartbeat Ping
    if (urlPath === '/api/presence' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const { userId, tableId } = JSON.parse(body || '{}');
          if (userId) {
            userPresence.set(userId, Date.now());
            if (tableId) {
              userTablePresence.set(`${userId}:${tableId}`, Date.now());
            }
            recordVisitorEvent(req, {
              event: 'session_visit',
              userId: String(userId),
              ...(tableId ? { tableId: String(tableId) } : {}),
            });
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              success: true,
              isOnline: true,
              onlineByUserId: buildOnlineByUserId(tableId),
            })
          );
        } catch {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true }));
        }
      });
      return;
    }

    // Presence 2: Check status
    if (urlPath === '/api/presence/status' && req.method === 'GET') {
      const qIndex = rawUrl.indexOf('?');
      const params = new URLSearchParams(qIndex >= 0 ? rawUrl.substring(qIndex) : '');
      const userId = params.get('userId');
      const tableId = params.get('tableId');
      const online = isUserOnline(userId, tableId);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, isOnline: online, lastSeen: userId ? userPresence.get(userId) || null : null }));
      return;
    }

    // Presence 3: Batch table member online status
    if (urlPath === '/api/presence/table' && req.method === 'GET') {
      const qIndex = rawUrl.indexOf('?');
      const params = new URLSearchParams(qIndex >= 0 ? rawUrl.substring(qIndex) : '');
      const tableId = params.get('tableId');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ success: true, onlineByUserId: buildOnlineByUserId(tableId) }));
      return;
    }

    // Notifications: List recent sent reminders
    if (urlPath === '/api/notifications/recent' && req.method === 'GET') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, notifications: recentReminders.slice(-20) }));
      return;
    }

    // Auth 0: Check whether administrator password has been configured
    if (urlPath === '/api/auth/admin/status' && req.method === 'GET') {
      const adminData = getAdminHash();
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ isConfigured: adminData !== null }));
      return;
    }

    // Auth 0b: Setup initial administrator password (only allowed if not yet configured)
    if (urlPath === '/api/auth/admin/setup' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const currentAdmin = getAdminHash();
          if (currentAdmin !== null) {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Administrator account has already been initialized.' }));
            return;
          }

          const { newPassword } = JSON.parse(body || '{}');
          const cleanPass = String(newPassword || '').trim();
          if (!cleanPass || cleanPass.length < 3) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Administrator password must be at least 3 characters.' }));
            return;
          }

          const salt = generateSalt();
          const passwordHash = hashPasswordSync(cleanPass, salt);
          const adminData = { salt, passwordHash, updatedAt: Date.now() };
          const dir = path.dirname(ADMIN_FILE);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(ADMIN_FILE, JSON.stringify(adminData, null, 2), 'utf-8');

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true, message: 'Administrator initialized successfully.' }));
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
        }
      });
      return;
    }

    // Auth 1: Verify Administrator Password (Encrypted hash comparison only)
    if (urlPath === '/api/auth/verify-admin' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const data = JSON.parse(body || '{}');
          const cleanPass = String(data.password || '');
          const adminData = getAdminHash();

          if (!adminData) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                success: false,
                error: 'Administrator has not been initialized yet. Please set up the administrator password.',
              })
            );
            return;
          }

          const inputHash = hashPasswordSync(cleanPass, adminData.salt);
          if (inputHash === adminData.passwordHash) {
            recordVisitorEvent(req, {
              event: 'admin_login',
              userId: 'admin_sys',
              username: 'admin',
              displayName: 'Administrator',
            });
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: true }));
          } else {
            res.statusCode = 401;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Incorrect administrator password.' }));
          }
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
        }
      });
      return;
    }

    // Auth 2: User Registration with Encrypted Password
    if (urlPath === '/api/auth/register' && req.method === 'POST') {
      ensureUsersDir();
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const { username, name, password, email, emailNotifications } = JSON.parse(body || '{}');
          const cleanUsername = String(username || '').trim();
          const cleanName = String(name || '').trim() || cleanUsername;
          const cleanPassword = String(password || '');
          const cleanEmail = typeof email === 'string' && email.trim() ? email.trim() : undefined;
          const notificationsEnabled = emailNotifications !== false;

          if (!cleanUsername || cleanUsername.length < 2) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Username must be at least 2 characters.' }));
            return;
          }
          if (!cleanPassword || cleanPassword.length < 3) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Password must be at least 3 characters.' }));
            return;
          }

          // Case-insensitive duplicate username check
          const files = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
          for (const f of files) {
            try {
              const existing = JSON.parse(fs.readFileSync(path.join(USERS_DIR, f), 'utf-8'));
              if (existing.username && existing.username.toLowerCase() === cleanUsername.toLowerCase()) {
                res.statusCode = 409;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ success: false, error: `Commander username "${cleanUsername}" is already registered.` }));
                return;
              }
            } catch {}
          }

          const salt = generateSalt();
          const passwordHash = hashPasswordSync(cleanPassword, salt);
          const userId = `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
          const userAccount = {
            id: userId,
            username: cleanUsername,
            name: cleanName,
            role: 'user',
            email: cleanEmail,
            emailNotifications: notificationsEnabled,
            salt,
            passwordHash,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };

          const safeFilename = cleanUsername.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
          fs.writeFileSync(path.join(USERS_DIR, `${safeFilename}.json`), JSON.stringify(userAccount, null, 2), 'utf-8');
          recordVisitorEvent(req, {
            event: 'register',
            userId: userAccount.id,
            username: userAccount.username,
            displayName: userAccount.name,
          });

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              success: true,
              user: {
                id: userAccount.id,
                username: userAccount.username,
                name: userAccount.name,
                role: userAccount.role,
                email: userAccount.email,
                emailNotifications: userAccount.emailNotifications,
                createdAt: userAccount.createdAt,
                lastActiveAt: Date.now(),
              },
            })
          );
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
        }
      });
      return;
    }

    // Auth 2b: Update User Profile (email, notification preference, display name)
    if (urlPath === '/api/auth/update-profile' && req.method === 'POST') {
      ensureUsersDir();
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const { userId, email, emailNotifications, name } = JSON.parse(body || '{}');
          if (!userId) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Missing userId' }));
            return;
          }

          const files = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
          let foundUser: any = null;
          let foundPath = '';
          for (const f of files) {
            try {
              const u = JSON.parse(fs.readFileSync(path.join(USERS_DIR, f), 'utf-8'));
              if (u.id === userId) {
                foundUser = u;
                foundPath = path.join(USERS_DIR, f);
                break;
              }
            } catch {}
          }

          if (!foundUser) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'User account not found' }));
            return;
          }

          if (typeof name === 'string') foundUser.name = name.trim() || foundUser.username;
          if (typeof email === 'string') foundUser.email = email.trim();
          if (typeof emailNotifications === 'boolean') foundUser.emailNotifications = emailNotifications;
          foundUser.updatedAt = Date.now();

          fs.writeFileSync(foundPath, JSON.stringify(foundUser, null, 2), 'utf-8');

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              success: true,
              user: {
                id: foundUser.id,
                username: foundUser.username,
                name: foundUser.name,
                role: foundUser.role,
                email: foundUser.email,
                emailNotifications: foundUser.emailNotifications !== false,
                createdAt: foundUser.createdAt,
                lastActiveAt: Date.now(),
              },
            })
          );
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
        }
      });
      return;
    }

    // Auth 3: User Login with Password Verification
    if (urlPath === '/api/auth/login' && req.method === 'POST') {
      ensureUsersDir();
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const { username, password } = JSON.parse(body || '{}');
          const cleanUsername = String(username || '').trim().toLowerCase();
          const cleanPassword = String(password || '');

          if (!cleanUsername || !cleanPassword) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Please enter both username and password.' }));
            return;
          }

          const files = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
          let foundUser: any = null;
          let foundPath = '';
          for (const f of files) {
            try {
              const u = JSON.parse(fs.readFileSync(path.join(USERS_DIR, f), 'utf-8'));
              if (u.username && u.username.toLowerCase() === cleanUsername) {
                foundUser = u;
                foundPath = path.join(USERS_DIR, f);
                break;
              }
            } catch {}
          }

          if (!foundUser) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: `No commander found with username "${username}". Please register first.` }));
            return;
          }

          const inputHash = hashPasswordSync(cleanPassword, foundUser.salt);
          if (inputHash !== foundUser.passwordHash) {
            res.statusCode = 401;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Incorrect password.' }));
            return;
          }

          foundUser.updatedAt = Date.now();
          fs.writeFileSync(foundPath, JSON.stringify(foundUser, null, 2), 'utf-8');
          recordVisitorEvent(req, {
            event: 'login',
            userId: foundUser.id,
            username: foundUser.username,
            displayName: foundUser.name,
          });

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              success: true,
              user: {
                id: foundUser.id,
                username: foundUser.username,
                name: foundUser.name,
                role: foundUser.role,
                email: foundUser.email,
                emailNotifications: foundUser.emailNotifications !== false,
                createdAt: foundUser.createdAt,
                lastActiveAt: Date.now(),
              },
            })
          );
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
        }
      });
      return;
    }

    // Auth 4: Admin List Registered Users (excluding password hashes)
    if (urlPath === '/api/auth/admin/users' && req.method === 'GET') {
      ensureUsersDir();
      try {
        const files = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
        const userList: any[] = [];
        for (const f of files) {
          try {
            const u = JSON.parse(fs.readFileSync(path.join(USERS_DIR, f), 'utf-8'));
            userList.push({
              id: u.id,
              username: u.username,
              name: u.name,
              role: u.role || 'user',
              createdAt: u.createdAt || Date.now(),
              updatedAt: u.updatedAt || Date.now(),
            });
          } catch {}
        }
        userList.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: true, users: userList }));
      } catch (err: any) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
      }
      return;
    }

    // Auth 4b: Admin List Visitor History
    if (urlPath === '/api/auth/admin/visitors' && req.method === 'GET') {
      try {
        const parsedUrl = new URL(rawUrl, 'http://localhost');
        const limitRaw = parseInt(parsedUrl.searchParams.get('limit') || '200', 10);
        const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 1000) : 200;
        const search = parsedUrl.searchParams.get('search') || '';
        const range = parsedUrl.searchParams.get('range') || 'all';
        const sinceTimestamp = resolveVisitorRangeSinceTimestamp(range);

        let entries: VisitorLogEntry[] = [];
        if (fs.existsSync(VISITOR_LOG_FILE)) {
          const stats = fs.statSync(VISITOR_LOG_FILE);
          if (stats.size > 0) {
            const fd = fs.openSync(VISITOR_LOG_FILE, 'r');
            try {
              entries = scanVisitorBytesReverse(
                stats.size,
                (start, length) => {
                  const buf = Buffer.allocUnsafe(length);
                  const bytesRead = fs.readSync(fd, buf, 0, length, start);
                  return buf.subarray(0, bytesRead);
                },
                { limit, search, sinceTimestamp }
              );
            } finally {
              fs.closeSync(fd);
            }
          }
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: true, entries }));
      } catch (err: any) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
      }
      return;
    }

    // Auth 5: Admin Change Password for Any User
    if (urlPath === '/api/auth/admin/change-password' && req.method === 'POST') {
      ensureUsersDir();
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const { targetUserId, targetUsername, newPassword } = JSON.parse(body || '{}');
          const cleanNewPass = String(newPassword || '');
          if (!cleanNewPass || cleanNewPass.length < 3) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'New password must be at least 3 characters.' }));
            return;
          }

          const files = fs.readdirSync(USERS_DIR).filter((f) => f.endsWith('.json'));
          let targetUser: any = null;
          let targetFilePath = '';
          for (const f of files) {
            try {
              const u = JSON.parse(fs.readFileSync(path.join(USERS_DIR, f), 'utf-8'));
              if (
                (targetUserId && u.id === targetUserId) ||
                (targetUsername && u.username && u.username.toLowerCase() === String(targetUsername).toLowerCase())
              ) {
                targetUser = u;
                targetFilePath = path.join(USERS_DIR, f);
                break;
              }
            } catch {}
          }

          if (!targetUser) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Target commander account not found.' }));
            return;
          }

          const newSalt = generateSalt();
          const newPasswordHash = hashPasswordSync(cleanNewPass, newSalt);
          targetUser.salt = newSalt;
          targetUser.passwordHash = newPasswordHash;
          targetUser.updatedAt = Date.now();

          fs.writeFileSync(targetFilePath, JSON.stringify(targetUser, null, 2), 'utf-8');

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              success: true,
              message: `Password for commander "${targetUser.username}" has been successfully updated.`,
            })
          );
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
        }
      });
      return;
    }

    // Auth 6: Admin Change Administrator Password
    if (urlPath === '/api/auth/admin/change-admin-password' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk: any) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const { currentPassword, newPassword } = JSON.parse(body || '{}');
          const cleanNewPass = String(newPassword || '');
          if (!cleanNewPass || cleanNewPass.length < 3) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'New administrator password must be at least 3 characters.' }));
            return;
          }

          const adminData = getAdminHash();
          if (!adminData) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Administrator has not been initialized yet.' }));
            return;
          }

          const curHash = hashPasswordSync(String(currentPassword || ''), adminData.salt);
          if (curHash !== adminData.passwordHash) {
            res.statusCode = 401;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Current administrator password is incorrect.' }));
            return;
          }

          const newSalt = generateSalt();
          const newPasswordHash = hashPasswordSync(cleanNewPass, newSalt);
          const updatedAdmin = { salt: newSalt, passwordHash: newPasswordHash, updatedAt: Date.now() };
          fs.writeFileSync(ADMIN_FILE, JSON.stringify(updatedAdmin, null, 2), 'utf-8');

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true, message: 'Administrator password updated successfully.' }));
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
        }
      });
      return;
    }

    const isGuestTableServer = (data: any): boolean => {
      if (!data || data.isLocalGame) return false;
      if (data.creatorRole === 'guest') return true;
      if (typeof data.creatorUserId === 'string' && data.creatorUserId.startsWith('guest_')) return true;
      const members = Array.isArray(data.members) ? data.members : [];
      return members.some(
        (m: any) =>
          m &&
          m.seat !== 'spectator' &&
          (m.role === 'guest' || (typeof m.userId === 'string' && m.userId.startsWith('guest_')))
      );
    };

    if (urlPath === '/api/tables' || urlPath.startsWith('/api/tables/')) {
      ensureDir();
      const parts = urlPath.split('/').filter(Boolean); // ['api', 'tables', optionalId, optionalAction]
      const targetParam = parts[2] ? decodeURIComponent(parts[2]) : null;

      // 0a. POST /api/tables/:id/admin/reassign-seat -> administrator reassigns seat to a registered user
      if (req.method === 'POST' && targetParam && parts[3] === 'admin' && parts[4] === 'reassign-seat') {
        let body = '';
        req.on('data', (chunk: any) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const { adminUserId, seat, targetUser } = JSON.parse(body || '{}');
            if (typeof seat !== 'number' || !targetUser || !targetUser.id || !targetUser.username) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Missing required reassign parameters.' }));
              return;
            }

            // Verify admin permissions
            if (!isAdminUserId(adminUserId)) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Only administrators can reassign player seats.' }));
              return;
            }

            const foundTable = findTableByParam(targetParam);
            if (!foundTable) {
              res.statusCode = 404;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Table not found.' }));
              return;
            }
            const tableData = foundTable.tableData;

            if (!tableData.players || seat < 0 || seat >= tableData.players.length) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: `Invalid seat index ${seat}.` }));
              return;
            }

            // Remove any member previously occupying this seat, and detach targetUser if already seated elsewhere
            tableData.members = (tableData.members || []).filter(
              (m: any) => m && m.seat !== seat && m.userId !== targetUser.id && m.seat !== 'spectator'
            );

            // Add the target user to the seat
            tableData.members.push({
              userId: targetUser.id,
              username: targetUser.username,
              name: targetUser.name || targetUser.username,
              role: targetUser.role || 'user',
              email: targetUser.email,
              emailNotifications: targetUser.emailNotifications !== false,
              seat,
              joinedAt: Date.now(),
            });

            // Update in-game player display name
            if (tableData.players[seat]) {
              tableData.players[seat].name = targetUser.username || targetUser.name;
            }

            tableData.savedAt = Date.now();
            const targetPath = foundTable.filePath || path.join(TABLES_DIR, `${tableData.id}.json`);
            saveTableFile(targetPath, tableData);

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: true, members: tableData.members, players: tableData.players }));
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          }
        });
        return;
      }

      // 0a-2. POST /api/tables/:id/admin/send-reminder -> administrator manually sends a turn reminder email to a player seat
      if (req.method === 'POST' && targetParam && parts[3] === 'admin' && parts[4] === 'send-reminder') {
        let body = '';
        req.on('data', (chunk: any) => {
          body += chunk;
        });
        req.on('end', async () => {
          try {
            const { adminUserId, seat } = JSON.parse(body || '{}');
            if (typeof seat !== 'number') {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Missing required seat index.' }));
              return;
            }
            if (!isAdminUserId(adminUserId)) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Only administrators can send manual turn reminders.' }));
              return;
            }

            const foundTable = findTableByParam(targetParam);
            if (!foundTable) {
              res.statusCode = 404;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Table not found.' }));
              return;
            }
            const tableData = foundTable.tableData;
            if (!tableData.players || seat < 0 || seat >= tableData.players.length) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: `Invalid seat index ${seat}.` }));
              return;
            }

            const targetPlayer = tableData.players[seat];
            const targetMember = tableData.members?.find((m: any) => m && m.seat === seat);
            if (!targetMember) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: `No player is currently assigned to Seat ${seat + 1}.` }));
              return;
            }

            const { targetEmail, targetUsername } = resolveMemberContact(
              targetMember,
              targetPlayer?.name || `Commander ${seat + 1}`
            );
            if (!targetEmail) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: `User ${targetUsername} has no registered email address.` }));
              return;
            }

            const resolvedTableId = tableData.id || targetParam;
            const diplomacyFromName =
              tableData.pendingDiplomacyProposal?.targetId === targetPlayer?.id &&
              tableData.pendingDiplomacyProposal?.initiatorId
                ? tableData.players.find((p: any) => p.id === tableData.pendingDiplomacyProposal.initiatorId)?.name || 'Another Commander'
                : undefined;

            const mailRes = await sendTurnReminderEmail({
              toEmail: targetEmail,
              username: targetUsername,
              tableNumber: tableData.tableNumber || resolvedTableId,
              tableId: resolvedTableId,
              seatIndex: seat,
              factionName: targetPlayer?.faction?.name || targetPlayer?.name,
              round: tableData.round,
              phase: tableData.phase,
              diplomacyFromName,
            });

            recentReminders.push({
              id: `rem_${Date.now()}`,
              to: targetEmail,
              username: targetUsername,
              tableNumber: tableData.tableNumber || resolvedTableId,
              seat,
              round: tableData.round,
              phase: tableData.phase,
              sentAt: Date.now(),
              manual: true,
              success: mailRes.success,
            });

            res.statusCode = mailRes.success ? 200 : 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                success: mailRes.success,
                mock: Boolean((mailRes as any).mock),
                email: targetEmail,
                username: targetUsername,
                messageId: (mailRes as any).messageId,
                error: (mailRes as any).error,
              })
            );
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          }
        });
        return;
      }

      // 0a-3. GET /api/tables/:id/admin/turn-checkpoints -> list available start-of-turn rollback points
      if (req.method === 'GET' && targetParam && parts[3] === 'admin' && parts[4] === 'turn-checkpoints') {
        try {
          const qIndex = rawUrl.indexOf('?');
          const queryParams = new URLSearchParams(qIndex >= 0 ? rawUrl.substring(qIndex) : '');
          const adminUserId = queryParams.get('adminUserId') || undefined;
          if (!isAdminUserId(adminUserId)) {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Only administrators can inspect turn checkpoints.' }));
            return;
          }
          const foundTable = findTableByParam(targetParam);
          if (!foundTable) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: 'Table not found.' }));
            return;
          }
          const resolvedId = foundTable.tableData.id || targetParam;
          const checkpoints = readTurnCheckpoints(resolvedId);
          const summary = getTurnCheckpointsSummary(checkpoints);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true, ...summary }));
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
        }
        return;
      }

      // 0a-4. POST /api/tables/:id/admin/revert-turn -> administrator restores table to start of current or previous player's turn
      if (req.method === 'POST' && targetParam && parts[3] === 'admin' && parts[4] === 'revert-turn') {
        let body = '';
        req.on('data', (chunk: any) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const { adminUserId, target } = JSON.parse(body || '{}');
            if (target !== 'current' && target !== 'previous') {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Invalid revert target. Expected "current" or "previous".' }));
              return;
            }
            if (!isAdminUserId(adminUserId)) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Only administrators can revert player turns.' }));
              return;
            }

            const foundTable = findTableByParam(targetParam);
            if (!foundTable) {
              res.statusCode = 404;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Table not found.' }));
              return;
            }
            const resolvedId = foundTable.tableData.id || targetParam;
            const checkpoints = readTurnCheckpoints(resolvedId);
            const revertRes = revertToTurnCheckpoint(checkpoints, foundTable.tableData, target, Date.now());
            if (!revertRes.success || !revertRes.restoredState) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: revertRes.error || 'No checkpoint available.' }));
              return;
            }

            saveTableFile(foundTable.filePath, revertRes.restoredState);
            if (revertRes.updatedCheckpoints) {
              writeTurnCheckpoints(resolvedId, revertRes.updatedCheckpoints);
            }

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                success: true,
                table: revertRes.restoredState,
                currentTurn: revertRes.summary?.currentTurn || null,
                previousTurn: revertRes.summary?.previousTurn || null,
              })
            );
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          }
        });
        return;
      }

      // 0. POST /api/tables/:id/join -> register user as table member
      if (req.method === 'POST' && targetParam && parts[3] === 'join') {
        let body = '';
        req.on('data', (chunk: any) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const { member } = JSON.parse(body || '{}');
            if (!member || !member.userId) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Missing member data' }));
              return;
            }
            const filePath = path.join(TABLES_DIR, `${targetParam}.json`);
            let tableData: any = null;
            if (fs.existsSync(filePath)) {
              tableData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
            }
            if (!tableData) {
              const num = parseInt(targetParam, 10);
              const files = fs.readdirSync(TABLES_DIR).filter((f) => f.endsWith('.json'));
              for (const file of files) {
                const c = JSON.parse(fs.readFileSync(path.join(TABLES_DIR, file), 'utf-8'));
                if (c.id === targetParam || (!isNaN(num) && c.tableNumber === num)) {
                  tableData = c;
                  break;
                }
              }
            }
            if (!tableData) {
              res.statusCode = 404;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Table not found' }));
              return;
            }
            tableData.members = (tableData.members || []).filter((m: any) => m && m.seat !== 'spectator');

            const isGuestMember =
              member.role === 'guest' ||
              (typeof member.userId === 'string' && member.userId.startsWith('guest_'));
            if (!tableData.isLocalGame && isGuestMember && member.seat !== 'spectator') {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({
                success: false,
                error: 'Guest players can only join online multiplayer games as a spectator.',
              }));
              return;
            }

            const isGameRunning =
              tableData.isGameStarted === true ||
              tableData.round > 1 ||
              (tableData.replaySteps && tableData.replaySteps.length > 1);

            // Lock seats once an online game has started
            if (isGameRunning && !tableData.isLocalGame && member.role !== 'admin') {
              const curMembers = tableData.members || [];
              const existing = curMembers.find((m: any) => m.userId === member.userId);
              if (member.seat === 'spectator') {
                if (existing && typeof existing.seat === 'number') {
                  const isEliminated = Boolean(tableData.players?.[existing.seat]?.isEliminated);
                  if (!isEliminated) {
                    res.statusCode = 403;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ success: false, error: 'Seats are locked once the game has started.' }));
                    return;
                  }
                }
              } else if (typeof member.seat === 'number') {
                if (!existing || existing.seat !== member.seat) {
                  res.statusCode = 403;
                  res.setHeader('Content-Type', 'application/json');
                  res.end(JSON.stringify({ success: false, error: 'Seats are locked once the game has started.' }));
                  return;
                }
              }
            }

            // Spectators are temporary and not stored.
            // If the user previously occupied a player seat, vacate it; otherwise, do not store them.
            if (member.seat === 'spectator') {
              const existingIdx = tableData.members.findIndex((m: any) => m.userId === member.userId);
              if (existingIdx >= 0) {
                const leaving = tableData.members[existingIdx];
                if (typeof leaving.seat === 'number' && tableData.players?.[leaving.seat]) {
                  const p = tableData.players[leaving.seat];
                  p.name = p.faction?.name || `Player ${leaving.seat + 1}`;
                }
                tableData.members.splice(existingIdx, 1);
                tableData.savedAt = Date.now();
                const targetPath = path.join(TABLES_DIR, `${tableData.id}.json`);
                saveTableFile(targetPath, tableData);
              }
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: true, members: tableData.members }));
              return;
            }

            if (typeof member.seat === 'number') {
              const seatOccupant = tableData.members.find(
                (m: any) => m.seat === member.seat && m.userId !== member.userId
              );
              if (seatOccupant && member.role !== 'admin') {
                res.statusCode = 409;
                res.setHeader('Content-Type', 'application/json');
                const occName = seatOccupant.username || seatOccupant.name || 'another player';
                res.end(
                  JSON.stringify({
                    success: false,
                    error: `Seat ${member.seat + 1} is already occupied by ${occName}.`,
                  })
                );
                return;
              }
              if (seatOccupant && member.role === 'admin') {
                // Administrator takeover: detach previous occupant from this seat
                tableData.members = tableData.members.filter(
                  (m: any) => m && m.seat !== member.seat
                );
                if (tableData.players?.[member.seat]) {
                  tableData.players[member.seat].name = member.username || member.name;
                }
              }
            }
            const existingIdx = tableData.members.findIndex((m: any) => m.userId === member.userId);
            if (existingIdx >= 0) {
              const prev = tableData.members[existingIdx];
              if (prev.seat === member.seat && prev.role === member.role && prev.username === member.username) {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ success: true, members: tableData.members }));
                return;
              }
              tableData.members[existingIdx] = {
                ...tableData.members[existingIdx],
                ...member,
                joinedAt: Date.now(),
              };
            } else {
              tableData.members.push({
                ...member,
                joinedAt: Date.now(),
              });
            }
            tableData.members = tableData.members.filter((m: any) => m && m.seat !== 'spectator');
            tableData.savedAt = Date.now();
            const targetPath = path.join(TABLES_DIR, `${tableData.id}.json`);
            saveTableFile(targetPath, tableData);
            recordVisitorEvent(req, {
              event: 'table_join',
              userId: member.userId,
              username: member.username,
              displayName: member.name,
              tableId: tableData.id,
              tableNumber: tableData.tableNumber,
            });
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: true, members: tableData.members }));
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          }
        });
        return;
      }

      // 0b. POST /api/tables/:id/leave -> vacate seat and remove user from table members
      if (req.method === 'POST' && targetParam && parts[3] === 'leave') {
        let body = '';
        req.on('data', (chunk: any) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const { userId } = JSON.parse(body || '{}');
            if (!userId) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Missing userId' }));
              return;
            }
            const filePath = path.join(TABLES_DIR, `${targetParam}.json`);
            let tableData: any = null;
            if (fs.existsSync(filePath)) {
              tableData = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
            }
            if (!tableData) {
              const num = parseInt(targetParam, 10);
              const files = fs.readdirSync(TABLES_DIR).filter((f) => f.endsWith('.json'));
              for (const file of files) {
                const c = JSON.parse(fs.readFileSync(path.join(TABLES_DIR, file), 'utf-8'));
                if (c.id === targetParam || (!isNaN(num) && c.tableNumber === num)) {
                  tableData = c;
                  break;
                }
              }
            }
            if (!tableData) {
              res.statusCode = 404;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Table not found' }));
              return;
            }

            const isGameRunning =
              tableData.isGameStarted === true ||
              tableData.round > 1 ||
              (tableData.replaySteps && tableData.replaySteps.length > 1);

            if (isGameRunning && !tableData.isLocalGame) {
              const leavingMember = (tableData.members || []).find((m: any) => m.userId === userId);
              const isEliminated =
                leavingMember &&
                typeof leavingMember.seat === 'number' &&
                Boolean(tableData.players?.[leavingMember.seat]?.isEliminated);
              if (!isEliminated) {
                res.statusCode = 403;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ success: false, error: 'Seats are locked once the game has started.' }));
                return;
              }
            }

            const leavingMember = (tableData.members || []).find((m: any) => m.userId === userId);
            if (leavingMember && typeof leavingMember.seat === 'number' && tableData.players?.[leavingMember.seat]) {
              const p = tableData.players[leavingMember.seat];
              p.name = p.faction?.name || `Player ${leavingMember.seat + 1}`;
            }

            tableData.members = (tableData.members || []).filter((m: any) => m.userId !== userId);
            tableData.savedAt = Date.now();

            const targetPath = path.join(TABLES_DIR, `${tableData.id}.json`);
            saveTableFile(targetPath, tableData);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: true, members: tableData.members }));
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          }
        });
        return;
      }

      // 1. GET /api/tables -> list all table summaries
      if (req.method === 'GET' && !targetParam) {
        try {
          const files = fs.readdirSync(TABLES_DIR).filter((f) => f.endsWith('.json'));
          const list: any[] = [];
          for (const file of files) {
            try {
              const content = fs.readFileSync(path.join(TABLES_DIR, file), 'utf-8');
              const data = JSON.parse(content);
              if (data.isLocalGame) continue;
              if (isGuestTableServer(data)) continue;
              const effectiveActiveSeat = Math.max(0, getEffectiveDecisionSeat(data));
              const activePlayer = data.players?.[effectiveActiveSeat] || data.players?.[data.activePlayerIndex];
              const isGameStarted =
                typeof data.isGameStarted === 'boolean'
                  ? data.isGameStarted
                  : (data.round > 1 || (data.replaySteps && data.replaySteps.length > 1));
              list.push({
                id: data.id,
                tableNumber: data.tableNumber,
                savedAt: data.savedAt || fs.statSync(path.join(TABLES_DIR, file)).mtimeMs,
                round: data.round,
                maxRounds: data.maxRounds,
                phase: data.phase,
                playerCount: data.players?.length || 0,
                playerNames: data.players?.map((p: any) => `${p.name} (${p.faction?.name || ''})`) || [],
                activePlayerName: activePlayer ? activePlayer.name : 'Unknown',
                activePlayerIndex: effectiveActiveSeat,
                isGameStarted,
                members: (data.members || []).filter((m: any) => m && m.seat !== 'spectator'),
                hasReplay: Boolean(
                  data.replaySteps &&
                  data.replaySteps.length > 0 &&
                  !(data.round > 1 && (data.replaySteps[0]?.round > 1 || (data.replaySteps[0]?.actionType !== 'GAME_SETUP' && data.replaySteps[0]?.actionType !== 'DRAFT_INITIALIZED')))
                ),
                replayStepsCount: data.replaySteps?.length || 0,
                expansions: data.expansions || [],
              });
            } catch {}
          }
          list.sort((a, b) => b.savedAt - a.savedAt);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true, tables: list }));
          return;
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          return;
        }
      }

      // 2. GET /api/tables/:id (lookup by ID or 3-digit tableNumber)
      if (req.method === 'GET' && targetParam) {
        try {
          const qIndex = rawUrl.indexOf('?');
          const queryParams = new URLSearchParams(qIndex >= 0 ? rawUrl.substring(qIndex) : '');
          const includeReplay = queryParams.get('includeReplay') !== 'false';

          const sanitizeTable = (t: any) => {
            if (!t) return t;
            if (Array.isArray(t.members)) {
              t.members = t.members.filter((m: any) => m && m.seat !== 'spectator');
            }
            if (!includeReplay && t.replaySteps) {
              const { replaySteps, ...rest } = t;
              const isSetup =
                replaySteps[0]?.actionType === 'GAME_SETUP' ||
                replaySteps[0]?.actionType === 'DRAFT_INITIALIZED';
              const hasValidReplay = Boolean(
                replaySteps &&
                replaySteps.length > 0 &&
                !(t.round > 1 && (replaySteps[0]?.round > 1 || !isSetup))
              );
              return {
                ...rest,
                hasReplay: hasValidReplay,
                replayStepsCount: Array.isArray(replaySteps) ? replaySteps.length : 0,
              };
            }
            return t;
          };

          const sendTableResponse = (rawTable: any, sourceFile?: string) => {
            const savedAt = String(
              rawTable.savedAt ||
              (sourceFile && fs.existsSync(sourceFile) ? fs.statSync(sourceFile).mtimeMs : Date.now())
            );
            const ifNoneMatch = req.headers['if-none-match'];

            // If client already has this exact version and isn't asking for full replay history, return 304 Not Modified (0 bytes transferred)
            if (ifNoneMatch && ifNoneMatch === savedAt && !includeReplay) {
              res.statusCode = 304;
              res.setHeader('ETag', savedAt);
              res.setHeader('Cache-Control', 'no-cache');
              res.end();
              return;
            }

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('ETag', savedAt);
            res.setHeader('Cache-Control', 'no-cache');
            res.end(JSON.stringify({ success: true, table: sanitizeTable(rawTable) }));
          };

          const num = parseInt(targetParam, 10);
          const directFile = path.join(TABLES_DIR, `${targetParam}.json`);
          if (fs.existsSync(directFile)) {
            const content = fs.readFileSync(directFile, 'utf-8');
            sendTableResponse(JSON.parse(content), directFile);
            return;
          }

          const galaxyFile = path.join(TABLES_DIR, `galaxy-${targetParam}.json`);
          if (fs.existsSync(galaxyFile)) {
            const content = fs.readFileSync(galaxyFile, 'utf-8');
            sendTableResponse(JSON.parse(content), galaxyFile);
            return;
          }

          // Search by id or tableNumber inside JSON files
          const files = fs.readdirSync(TABLES_DIR).filter((f) => f.endsWith('.json'));
          const candidates: any[] = [];
          for (const file of files) {
            try {
              const content = fs.readFileSync(path.join(TABLES_DIR, file), 'utf-8');
              const data = JSON.parse(content);
              if (data.isLocalGame) continue;
              if (isGuestTableServer(data)) continue;
              if (data.id === targetParam || (!isNaN(num) && data.tableNumber === num)) {
                candidates.push(data);
              }
            } catch {}
          }

          if (candidates.length > 0) {
            candidates.sort((a, b) => {
              if (a.id === targetParam) return -1;
              if (b.id === targetParam) return 1;
              if (a.id === `galaxy-${targetParam}`) return -1;
              if (b.id === `galaxy-${targetParam}`) return 1;
              return (b.savedAt || 0) - (a.savedAt || 0);
            });
            sendTableResponse(candidates[0]);
            return;
          }

          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: `Table ${targetParam} not found` }));
          return;
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          return;
        }
      }

      // 3. POST /api/tables/:id or POST /api/tables
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk: any) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const data = JSON.parse(body || '{}');
            if (data.isLocalGame) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Local games cannot be hosted on the server' }));
              return;
            }
            if (isGuestTableServer(data)) {
              res.statusCode = 403;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Guest players cannot create or host online multiplayer games' }));
              return;
            }
            const tableId = targetParam || data.id;
            if (!tableId) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ success: false, error: 'Missing table ID' }));
              return;
            }

            let resolvedTableId = targetParam || data.id;
            let filePath = path.join(TABLES_DIR, `${resolvedTableId}.json`);
            if (!fs.existsSync(filePath)) {
              const galaxyPath = path.join(TABLES_DIR, `galaxy-${resolvedTableId}.json`);
              if (fs.existsSync(galaxyPath)) {
                filePath = galaxyPath;
                resolvedTableId = `galaxy-${resolvedTableId}`;
              }
            }
            data.savedAt = Date.now();
            let existing: any = null;
            if (fs.existsSync(filePath)) {
              try {
                existing = JSON.parse(fs.readFileSync(filePath, 'utf-8'));

                // Lightweight chat-only sync (preserves existing confirmed board state when sender is previewing an unconfirmed action)
                if (data.chatOnly) {
                  existing.chatMessages = mergeChatMessageLists(existing.chatMessages, data.chatMessages);
                  if (existing.phase === 'GAME_OVER' && !existing.finishedAt) {
                    existing.finishedAt = existing.savedAt || data.savedAt;
                  }
                  existing.savedAt = data.savedAt;
                  saveTableFile(filePath, existing);
                  res.statusCode = 200;
                  res.setHeader('Content-Type', 'application/json');
                  res.end(JSON.stringify({ success: true, tableId: existing.id || resolvedTableId, tableNumber: existing.tableNumber }));
                  return;
                }

                // Server-side Anti-Regression Guard: never allow a stale client/sleeping tab to overwrite
                // newer game progress (round, phase, replay steps, confirmed actions) unless admin-reverted.
                if (isIncomingStateStale(existing, data)) {
                  console.warn(
                    `[Table Guard] Rejected stale overwrite for ${resolvedTableId} (incoming R${data.round} ${data.phase} vs existing R${existing.round} ${existing.phase})`
                  );
                  res.statusCode = 409;
                  res.setHeader('Content-Type', 'application/json');
                  res.end(
                    JSON.stringify({
                      success: false,
                      stale: true,
                      error: 'Incoming client state is older than the authoritative server state.',
                      table: existing,
                    })
                  );
                  return;
                }

                // Always merge chatMessages monotonically so concurrent turn saves never erase recent chat messages
                data.chatMessages = mergeChatMessageLists(existing.chatMessages, data.chatMessages);
                if ((Number(existing.round) || 1) === (Number(data.round) || 1) && data.phase !== 'CLEANUP_PHASE') {
                  data.combatPlans = mergeCombatPlans(existing.combatPlans, data.combatPlans);
                }
                data.combatPlanDefaults = mergeCombatPlanDefaults(existing.combatPlanDefaults, data.combatPlanDefaults);

                if (Array.isArray(data.members)) {
                  data.members = [...data.members];
                } else if (existing?.members && Array.isArray(existing.members)) {
                  data.members = [...existing.members];
                }
                // Preserve & merge historical replaySteps so live sync never wipes out history
                if (existing.replaySteps && Array.isArray(existing.replaySteps) && existing.replaySteps.length > 0) {
                  if (!data.replaySteps || !Array.isArray(data.replaySteps) || data.replaySteps.length === 0) {
                    data.replaySteps = existing.replaySteps;
                  } else {
                    const existingHasSetup =
                      existing.replaySteps[0]?.actionType === 'GAME_SETUP' ||
                      existing.replaySteps[0]?.actionType === 'DRAFT_INITIALIZED';
                    const dataHasSetup =
                      data.replaySteps[0]?.actionType === 'GAME_SETUP' ||
                      data.replaySteps[0]?.actionType === 'DRAFT_INITIALIZED';

                    const base = existingHasSetup
                      ? [...existing.replaySteps]
                      : dataHasSetup
                      ? [...data.replaySteps]
                      : [...existing.replaySteps];

                    for (const step of data.replaySteps) {
                      const already = base.some(
                        (s: any) =>
                          (s.timestamp === step.timestamp && s.actionType === step.actionType) ||
                          (s.stepIndex === step.stepIndex && s.actionType === step.actionType && s.round === step.round)
                      );
                      if (!already && step.actionType !== 'GAME_SETUP' && step.actionType !== 'DRAFT_INITIALIZED') {
                        base.push({ ...step, stepIndex: base.length });
                      }
                    }
                    data.replaySteps = base;
                  }
                  const isSetup =
                    data.replaySteps[0]?.actionType === 'GAME_SETUP' ||
                    data.replaySteps[0]?.actionType === 'DRAFT_INITIALIZED';
                  data.hasReplay = !(data.round > 1 && (data.replaySteps[0]?.round > 1 || !isSetup));
                  data.replayStepsCount = data.replaySteps.length;
                } else if (data.replaySteps && Array.isArray(data.replaySteps) && data.replaySteps.length > 0) {
                  const isSetup =
                    data.replaySteps[0]?.actionType === 'GAME_SETUP' ||
                    data.replaySteps[0]?.actionType === 'DRAFT_INITIALIZED';
                  data.hasReplay = !(data.round > 1 && (data.replaySteps[0]?.round > 1 || !isSetup));
                  data.replayStepsCount = data.replaySteps.length;
                }
              } catch {}
            }
            const canonicalTableId = data.id || resolvedTableId || tableId;
            const resolvedFinishedAt = resolveUpdatedFinishedAt(existing, data, data.savedAt);
            if (resolvedFinishedAt !== undefined) {
              data.finishedAt = resolvedFinishedAt;
            } else {
              delete data.finishedAt;
            }
            const triggerGameOverMail = shouldTriggerGameOverEmails(existing, data, gameOverNotifiedTables);
            if (triggerGameOverMail) {
              data.gameOverEmailsSent = true;
              gameOverNotifiedTables.add(canonicalTableId);
            }
            saveTableFile(filePath, data);
            try {
              const checkpointTableId = data.id || resolvedTableId;
              const curCheckpoints = readTurnCheckpoints(checkpointTableId);
              const updatedCheckpoints = updateTurnCheckpointsOnSave(curCheckpoints, existing, data, 3);
              if (updatedCheckpoints !== curCheckpoints) {
                writeTurnCheckpoints(checkpointTableId, updatedCheckpoints);
              }
            } catch {}

            if (triggerGameOverMail) {
              const standings = buildGameOverStandings(data);
              const recipients = collectGameOverEmailRecipients(data, resolveMemberContact);
              const tblNum = data.tableNumber || tableId;
              for (const recipient of recipients) {
                sendGameOverSummaryEmail({
                  recipient,
                  tableNumber: tblNum,
                  tableId: canonicalTableId,
                  standings,
                  round: data.round,
                  maxRounds: data.maxRounds,
                }).then((res) => {
                  recentReminders.push({
                    id: `gameover_${Date.now()}_${recipient.seatIndex}`,
                    to: recipient.toEmail,
                    username: recipient.username,
                    tableNumber: tblNum,
                    seat: recipient.seatIndex,
                    round: data.round,
                    phase: 'GAME_OVER',
                    sentAt: Date.now(),
                    success: res.success,
                  });
                });
              }
            }

            // BGA-style Turn Reminder Trigger
            if (
              existing &&
              data &&
              data.phase !== 'GAME_OVER' &&
              Array.isArray(data.players) &&
              data.players.length > 0
            ) {
              const targetSeat = getEffectiveDecisionSeat(data);
              const oldSeat = getEffectiveDecisionSeat(existing);

              const isNewProposalForSameOrOther =
                Boolean(data.pendingDiplomacyProposal?.targetId) &&
                (existing.pendingDiplomacyProposal?.initiatorId !== data.pendingDiplomacyProposal.initiatorId ||
                  existing.pendingDiplomacyProposal?.targetId !== data.pendingDiplomacyProposal.targetId);
              const isTurnTransition =
                oldSeat !== targetSeat ||
                (existing.phase !== data.phase && (data.phase === 'ACTION_PHASE' || data.phase === 'COMBAT_PHASE')) ||
                (Boolean(data.activeCombat?.sectorId) && existing.activeCombat?.sectorId !== data.activeCombat?.sectorId) ||
                isNewProposalForSameOrOther;
              if (isTurnTransition && targetSeat >= 0 && targetSeat < data.players.length) {
                const targetPlayer = data.players[targetSeat];
                const targetMember = data.members?.find((m: any) => m.seat === targetSeat);
                const diplomacyFromName = data.pendingDiplomacyProposal?.initiatorId
                  ? data.players.find((p: any) => p.id === data.pendingDiplomacyProposal.initiatorId)?.name || 'Another Commander'
                  : undefined;

                const { targetEmail, targetUserId, targetUsername, emailNotifications } = resolveMemberContact(
                  targetMember,
                  targetPlayer?.name || `Commander ${targetSeat + 1}`
                );

                if (targetEmail && emailNotifications) {
                  const online = isUserOnline(targetUserId, tableId);
                  if (!online) {
                    const diploTag = data.pendingDiplomacyProposal?.targetId
                      ? `diplo:${data.pendingDiplomacyProposal.initiatorId}:${data.pendingDiplomacyProposal.targetId}`
                      : existing.pendingDiplomacyProposal?.targetId
                      ? 'diplo_resolved'
                      : 'turn';
                    const combatTag =
                      data.phase === 'COMBAT_PHASE' && data.activeCombat?.sectorId
                        ? `:${data.activeCombat.sectorId}`
                        : '';
                    const reminderKey = `${tableId}:${targetSeat}:${data.round}:${data.phase}:${diploTag}${combatTag}`;
                    const now = Date.now();
                    const lastSent = lastTurnReminderSent.get(reminderKey) || 0;
                    // Deduplicate within 5 minutes for the exact same turn
                    if (now - lastSent > 300_000) {
                      lastTurnReminderSent.set(reminderKey, now);
                      sendTurnReminderEmail({
                        toEmail: targetEmail,
                        username: targetUsername,
                        tableNumber: data.tableNumber || tableId,
                        tableId,
                        seatIndex: targetSeat,
                        factionName: targetPlayer?.faction?.name || targetPlayer?.name,
                        round: data.round,
                        phase: data.phase,
                        diplomacyFromName,
                      }).then((res) => {
                        recentReminders.push({
                          id: `rem_${Date.now()}`,
                          to: targetEmail,
                          username: targetUsername,
                          tableNumber: data.tableNumber || tableId,
                          seat: targetSeat,
                          round: data.round,
                          phase: data.phase,
                          sentAt: Date.now(),
                          success: res.success,
                        });
                      });
                    }
                  }
                }
              }
            }

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: true, tableId, tableNumber: data.tableNumber }));
          } catch (err: any) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          }
        });
        return;
      }

      // 4. DELETE /api/tables/:id
      if (req.method === 'DELETE' && targetParam) {
        try {
          const directFile = path.join(TABLES_DIR, `${targetParam}.json`);
          if (fs.existsSync(directFile)) {
            fs.unlinkSync(directFile);
          }
          const backupFile = getTurnCheckpointsFilePath(targetParam);
          if (fs.existsSync(backupFile)) {
            fs.unlinkSync(backupFile);
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: true }));
          return;
        } catch (err: any) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ success: false, error: err?.message || 'Server error' }));
          return;
        }
      }
    }
    next();
  };

  return {
    name: 'table-storage-plugin',
    configureServer(server) {
      startTurnBackupCleanupSchedule();
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      startTurnBackupCleanupSchedule();
      server.middlewares.use(handler);
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), appVersionPlugin(), bugReportPlugin(), tableStoragePlugin()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 3000,
    host: true,
    allowedHosts: true,
    watch: {
      ignored: ['**/bug_report.md', '**/BackLog.md', '**/.git/**', '**/server_data/**'],
    },
  },
  preview: {
    port: parseInt(process.env.PORT || '3000', 10),
    host: true,
    allowedHosts: true,
  },
});

