import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import {
  applySyncPayload,
  buildAdminUserSummary,
  cloneAccount,
  normalizeCode,
  resolveDateKey,
  sanitizeSkillLabStore,
} from './src/accountCore';
import type { AdminUserSummary, UserAccountRecord, UserRole } from './src/types';

function localAccountsPlugin(): Plugin {
  const simUsersDir = path.resolve('.local-accounts-sim', 'users');
  const PASSCODE = (process.env.ADD_CARD_PASSCODE || 'ROBOSCE26').trim();
  const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  const ensureSim = () => {
    fs.mkdirSync(simUsersDir, { recursive: true });
  };

  const sendJson = (res: ServerResponse, status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.end(JSON.stringify(data));
  };

  const uidFromCode = (normalizedCode: string) =>
    `u_${createHash('sha256').update(normalizedCode, 'utf8').digest('hex').slice(0, 16)}`;

  const generateCode = () => {
    const bytes = randomBytes(12);
    let chars = '';
    for (let i = 0; i < 12; i += 1) {
      chars += CODE_ALPHABET[bytes[i] & 31];
    }
    return `SLP-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  };

  const readUser = (uid: string): UserAccountRecord | null => {
    const fp = path.join(simUsersDir, `${uid}.json`);
    if (!fs.existsSync(fp)) return null;
    try {
      return cloneAccount(JSON.parse(fs.readFileSync(fp, 'utf8')) as UserAccountRecord);
    } catch {
      return null;
    }
  };

  const writeUser = (acc: UserAccountRecord) => {
    ensureSim();
    fs.writeFileSync(path.join(simUsersDir, `${acc.uid}.json`), JSON.stringify(acc, null, 2), 'utf8');
  };

  const listAllUsers = (): UserAccountRecord[] => {
    ensureSim();
    return fs
      .readdirSync(simUsersDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => readUser(f.replace(/\.json$/, '')))
      .filter((u): u is UserAccountRecord => u !== null);
  };

  const attach = (middlewares: {
    use: (
      route: string,
      fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void,
    ) => void;
  }) => {
    middlewares.use('/api/account', async (req, res) => {
      ensureSim();
      const method = (req.method || 'GET').toUpperCase();
      const reqUrl = new URL(req.url || '/api/account', 'http://localhost');

      if (method === 'GET') {
        const action = reqUrl.searchParams.get('action');
        if (action === 'admin_list' || action === 'admin_users') {
          const todayKey = resolveDateKey(reqUrl.searchParams.get('dateKey'));
          const code = normalizeCode(reqUrl.searchParams.get('code') ?? reqUrl.searchParams.get('credentialCode'));
          const caller = code ? readUser(uidFromCode(code)) : null;
          if (!caller || caller.role !== 'admin') {
            sendJson(res, 403, { error: 'Otorisasi Admin diperlukan' });
            return;
          }
          const users: AdminUserSummary[] = listAllUsers()
            .map((u) => buildAdminUserSummary(u, todayKey))
            .sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0));
          sendJson(res, 200, { ok: true, users });
          return;
        }

        const code = normalizeCode(reqUrl.searchParams.get('code') ?? reqUrl.searchParams.get('credentialCode'));
        if (!code) {
          sendJson(res, 400, { error: 'Parameter code diperlukan' });
          return;
        }
        const acc = readUser(uidFromCode(code));
        if (!acc || normalizeCode(acc.credentialCode) !== code) {
          sendJson(res, 401, { error: 'Akun tidak ditemukan' });
          return;
        }
        const sinceRaw = reqUrl.searchParams.get('since');
        const sinceNum = sinceRaw !== null && sinceRaw.trim() !== '' ? Number(sinceRaw) : NaN;
        if (Number.isFinite(sinceNum) && sinceNum >= 0 && acc.updatedAt <= sinceNum) {
          sendJson(res, 200, { ok: true, unchanged: true, updatedAt: acc.updatedAt, serverTime: Date.now() });
          return;
        }
        sendJson(res, 200, { ok: true, account: acc, serverTime: Date.now() });
        return;
      }

      if (method !== 'POST') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return;
      }

      const chunks: Buffer[] = [];
      await new Promise<void>((resolve) => {
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => resolve());
      });
      const bodyRaw = Buffer.concat(chunks).toString('utf8').trim();
      const body = bodyRaw ? (JSON.parse(bodyRaw) as Record<string, unknown>) : {};
      const action = typeof body.action === 'string' ? body.action.trim() : '';

      if (action === 'create') {
        const username = typeof body.username === 'string' ? body.username.trim() : '';
        if (!username || username.length > 40) {
          sendJson(res, 400, { error: 'Nama pengguna harus 1 sampai 40 karakter' });
          return;
        }
        const rawPass = body.adminPasscode;
        let role: UserRole = 'user';
        if (rawPass !== undefined && rawPass !== null && rawPass !== '') {
          if (rawPass !== PASSCODE) {
            sendJson(res, 403, { error: 'Passcode admin salah' });
            return;
          }
          role = 'admin';
        }
        const credentialCode = generateCode();
        const uid = uidFromCode(credentialCode);
        const now = Date.now();
        const account: UserAccountRecord = {
          uid,
          credentialCode,
          username,
          role,
          createdAt: now,
          updatedAt: now,
          lastActiveAt: now,
          store: sanitizeSkillLabStore(body.store, username),
          dailyActivity: {},
        };
        writeUser(account);
        sendJson(res, 200, { ok: true, account });
        return;
      }

      if (action === 'login') {
        const code = normalizeCode(body.code ?? body.credentialCode);
        const acc = code ? readUser(uidFromCode(code)) : null;
        if (!acc || normalizeCode(acc.credentialCode) !== code) {
          sendJson(res, 401, { error: 'Kode kredensial tidak ditemukan atau tidak valid' });
          return;
        }
        acc.lastActiveAt = Date.now();
        writeUser(acc);
        sendJson(res, 200, { ok: true, account: acc });
        return;
      }

      if (action === 'elevate') {
        const pass = body.adminPasscode ?? body.passcode;
        if (pass !== PASSCODE) {
          sendJson(res, 403, { error: 'Passcode admin salah' });
          return;
        }
        const code = normalizeCode(body.code ?? body.credentialCode);
        const acc = code ? readUser(uidFromCode(code)) : null;
        if (!acc || normalizeCode(acc.credentialCode) !== code) {
          sendJson(res, 401, { error: 'Akun tidak ditemukan' });
          return;
        }
        const now = Date.now();
        acc.role = 'admin';
        acc.updatedAt = now;
        acc.lastActiveAt = now;
        writeUser(acc);
        sendJson(res, 200, { ok: true, account: acc });
        return;
      }

      if (action === 'sync') {
        const code = normalizeCode(body.code ?? body.credentialCode);
        const acc = code ? readUser(uidFromCode(code)) : null;
        if (!acc || normalizeCode(acc.credentialCode) !== code) {
          sendJson(res, 401, { error: 'Akun tidak ditemukan' });
          return;
        }
        const updated = applySyncPayload(acc, body, Date.now());
        writeUser(updated);
        sendJson(res, 200, { ok: true, account: updated });
        return;
      }

      if (action === 'admin_users' || action === 'admin_list') {
        const pass = body.adminPasscode ?? body.passcode;
        const code = normalizeCode(body.code ?? body.credentialCode);
        const caller = code ? readUser(uidFromCode(code)) : null;
        const ok = pass === PASSCODE || (caller && caller.role === 'admin');
        if (!ok) {
          sendJson(res, 403, { error: 'Otorisasi Admin diperlukan' });
          return;
        }
        const todayKey = resolveDateKey(body.dateKey);
        const users: AdminUserSummary[] = listAllUsers()
          .map((u) => buildAdminUserSummary(u, todayKey))
          .sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0));
        sendJson(res, 200, { ok: true, users });
        return;
      }

      sendJson(res, 400, { error: 'Aksi tidak dikenali' });
    });
  };

  return {
    name: 'skilllabpusher-local-accounts',
    configureServer(server) {
      attach(server.middlewares);
    },
    configurePreviewServer(server) {
      attach(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [localAccountsPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
  },
});
