import { createHash, randomBytes } from 'node:crypto';
import type { AdminUserSummary, UserAccountRecord, UserRole } from '../src/types';
import {
  applySyncPayload,
  buildAdminUserSummary,
  cloneAccount,
  normalizeCode,
  resolveDateKey,
  sanitizeSkillLabStore,
} from '../src/accountCore';

interface ApiReq {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  on?(event: string, cb: (chunk: Buffer) => void): void;
}

interface ApiRes {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(chunk?: string | Buffer): void;
}

interface AccountRepoConfig {
  repo: string;
  branch: string;
  token: string;
  passcode: string;
}

interface GitHubDirItem {
  name: string;
  path: string;
  type: string;
}

class GitHubConflictError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const DEFAULT_ACCOUNTS_REPO = 'alchemist4real/skilllabpusher-accounts';
const DEFAULT_PASSCODE = 'jsr2026';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_SYNC_RETRIES = 3;
const ADMIN_BATCH_SIZE = 8;

function getConfig(): AccountRepoConfig {
  return {
    repo: process.env.GITHUB_ACCOUNTS_REPO?.trim() || DEFAULT_ACCOUNTS_REPO,
    branch: process.env.GITHUB_ACCOUNTS_BRANCH?.trim() || 'main',
    token: process.env.GITHUB_TOKEN?.trim() || '',
    passcode: process.env.ADD_CARD_PASSCODE?.trim() || DEFAULT_PASSCODE,
  };
}

function sendJson(res: ApiRes, status: number, data: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.end(JSON.stringify(data));
}

async function readJsonBody(req: ApiReq): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    const trimmed = req.body.trim();
    if (!trimmed) return {};
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Body must be a JSON object');
    }
    return parsed as Record<string, unknown>;
  }
  if (!req.on) return {};
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    req.on!('data', (c: Buffer) => chunks.push(c));
    req.on!('end', () => resolve());
    req.on!('error', (err: unknown) => reject(err));
  });
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function uidFromCode(normalizedCode: string): string {
  const digest = createHash('sha256').update(normalizedCode, 'utf8').digest('hex');
  return `u_${digest.slice(0, 16)}`;
}

function generateCredentialCode(): string {
  const bytes = randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i += 1) {
    chars += CODE_ALPHABET[bytes[i] & 31];
  }
  return `SLP-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

async function ghFetch(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'skilllabpusher-osce-studio',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (init.body) {
    headers['Content-Type'] = 'application/json';
  }
  return fetch(url, { ...init, cache: 'no-store', headers });
}

async function readAccountByPath(
  repo: string,
  branch: string,
  token: string,
  filePath: string,
): Promise<{ account: UserAccountRecord | null; sha: string | null }> {
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${filePath}?ref=${encodeURIComponent(branch)}`;
  const res = await ghFetch(apiUrl, token);
  if (res.status === 404) return { account: null, sha: null };
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub read failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as { content?: string; sha?: string };
  let decoded = '';
  if (data.content) {
    decoded = Buffer.from(data.content.replace(/\n/g, ''), 'base64')
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trim();
  } else if (data.sha) {
    const blobRes = await ghFetch(
      `https://api.github.com/repos/${repo}/git/blobs/${encodeURIComponent(data.sha)}`,
      token,
    );
    if (!blobRes.ok) throw new Error(`GitHub blob read failed (${blobRes.status})`);
    const blobData = (await blobRes.json()) as { content?: string };
    decoded = blobData.content
      ? Buffer.from(blobData.content.replace(/\n/g, ''), 'base64')
          .toString('utf8')
          .replace(/^\uFEFF/, '')
          .trim()
      : '';
  }

  if (!decoded) return { account: null, sha: data.sha ?? null };
  const parsed = JSON.parse(decoded) as UserAccountRecord;
  return { account: cloneAccount(parsed), sha: data.sha ?? null };
}

async function readAccountFile(
  repo: string,
  branch: string,
  token: string,
  uid: string,
): Promise<{ account: UserAccountRecord | null; sha: string | null }> {
  return readAccountByPath(repo, branch, token, `users/${uid}.json`);
}

async function putAccountFile(
  repo: string,
  branch: string,
  token: string,
  uid: string,
  account: UserAccountRecord,
  message: string,
  sha?: string | null,
): Promise<void> {
  const apiUrl = `https://api.github.com/repos/${repo}/contents/users/${uid}.json`;
  const payload: Record<string, unknown> = {
    message,
    content: Buffer.from(JSON.stringify(account, null, 2), 'utf8').toString('base64'),
    branch,
  };
  if (sha) payload.sha = sha;

  const res = await ghFetch(apiUrl, token, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  if (res.status === 409 || res.status === 422) {
    const errText = await res.text();
    throw new GitHubConflictError(res.status, `GitHub SHA conflict (${res.status}): ${errText.slice(0, 200)}`);
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub write failed (${res.status}): ${errText.slice(0, 200)}`);
  }
}

async function listUserFiles(repo: string, branch: string, token: string): Promise<GitHubDirItem[]> {
  const apiUrl = `https://api.github.com/repos/${repo}/contents/users?ref=${encodeURIComponent(branch)}`;
  const res = await ghFetch(apiUrl, token);
  if (res.status === 404) return [];
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub list failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const items = (await res.json()) as unknown;
  if (!Array.isArray(items)) return [];
  return items.filter((item): item is GitHubDirItem => {
    if (!item || typeof item !== 'object') return false;
    const candidate = item as GitHubDirItem;
    return (
      candidate.type === 'file' &&
      typeof candidate.name === 'string' &&
      candidate.name !== '.gitkeep' &&
      candidate.name.endsWith('.json') &&
      typeof candidate.path === 'string'
    );
  });
}

async function mutateAccountWithRetry(
  config: AccountRepoConfig,
  uid: string,
  normalizedCode: string,
  commitMessage: string,
  mutator: (current: UserAccountRecord) => UserAccountRecord,
): Promise<{ account: UserAccountRecord } | { errorStatus: number; errorMessage: string }> {
  for (let attempt = 0; attempt < MAX_SYNC_RETRIES; attempt += 1) {
    const { account, sha } = await readAccountFile(config.repo, config.branch, config.token, uid);
    if (!account || normalizeCode(account.credentialCode) !== normalizedCode) {
      return { errorStatus: 401, errorMessage: 'Kode kredensial tidak ditemukan atau tidak valid' };
    }
    const next = mutator(account);
    try {
      await putAccountFile(config.repo, config.branch, config.token, uid, next, commitMessage, sha);
      return { account: next };
    } catch (err) {
      if (err instanceof GitHubConflictError && attempt < MAX_SYNC_RETRIES - 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, 40 + attempt * 60));
        continue;
      }
      if (err instanceof GitHubConflictError) {
        return { errorStatus: 409, errorMessage: 'Konflik pembaruan serentak; silakan coba lagi' };
      }
      throw err;
    }
  }
  return { errorStatus: 409, errorMessage: 'Konflik pembaruan serentak; silakan coba lagi' };
}

async function executeAdminList(
  req: ApiReq,
  res: ApiRes,
  config: AccountRepoConfig,
  rawCodeParam: unknown,
  rawPassParam: unknown,
  rawDateKey: unknown,
): Promise<void> {
  const headerPass = typeof req.headers['x-card-passcode'] === 'string' ? req.headers['x-card-passcode'] : '';
  const bodyPass = typeof rawPassParam === 'string' ? rawPassParam : '';
  const hasPasscodeAuth = headerPass === config.passcode || bodyPass === config.passcode;
  const adminCode = normalizeCode(rawCodeParam);

  if (!hasPasscodeAuth && !adminCode) {
    sendJson(res, 403, { error: 'Otorisasi Admin diperlukan' });
    return;
  }
  if (!config.token) {
    sendJson(res, 500, { error: 'GITHUB_TOKEN belum dikonfigurasi di server.' });
    return;
  }

  if (!hasPasscodeAuth) {
    const adminUid = uidFromCode(adminCode);
    const { account } = await readAccountFile(config.repo, config.branch, config.token, adminUid);
    if (!account || normalizeCode(account.credentialCode) !== adminCode || account.role !== 'admin') {
      sendJson(res, 403, { error: 'Otorisasi Admin diperlukan' });
      return;
    }
  }

  const todayKey = resolveDateKey(rawDateKey);
  const files = await listUserFiles(config.repo, config.branch, config.token);
  const summaries: AdminUserSummary[] = [];

  for (let i = 0; i < files.length; i += ADMIN_BATCH_SIZE) {
    const batch = files.slice(i, i + ADMIN_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (item) => {
        try {
          const { account } = await readAccountByPath(config.repo, config.branch, config.token, item.path);
          return account ? buildAdminUserSummary(account, todayKey) : null;
        } catch {
          return null;
        }
      }),
    );
    for (const summary of results) {
      if (summary) summaries.push(summary);
    }
  }

  summaries.sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0));
  sendJson(res, 200, { ok: true, users: summaries });
}

export default async function handler(req: ApiReq, res: ApiRes): Promise<void> {
  const config = getConfig();
  const method = (req.method || 'GET').toUpperCase();
  const reqUrl = new URL(req.url || '/api/account', 'http://localhost');

  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    if (method === 'GET') {
      const action = reqUrl.searchParams.get('action');
      if (action === 'admin_list' || action === 'admin_users') {
        await executeAdminList(
          req,
          res,
          config,
          reqUrl.searchParams.get('code') ?? reqUrl.searchParams.get('credentialCode'),
          undefined,
          reqUrl.searchParams.get('dateKey'),
        );
        return;
      }

      const normalizedCode = normalizeCode(
        reqUrl.searchParams.get('code') ?? reqUrl.searchParams.get('credentialCode'),
      );
      if (!normalizedCode) {
        sendJson(res, 400, { error: 'Parameter code diperlukan' });
        return;
      }
      if (!config.token) {
        sendJson(res, 500, { error: 'GITHUB_TOKEN belum dikonfigurasi di server.' });
        return;
      }

      const uid = uidFromCode(normalizedCode);
      const { account } = await readAccountFile(config.repo, config.branch, config.token, uid);
      if (!account || normalizeCode(account.credentialCode) !== normalizedCode) {
        sendJson(res, 401, { error: 'Akun tidak ditemukan' });
        return;
      }

      const sinceRaw = reqUrl.searchParams.get('since');
      const sinceNum = sinceRaw !== null && sinceRaw.trim() !== '' ? Number(sinceRaw) : NaN;
      if (Number.isFinite(sinceNum) && sinceNum >= 0 && account.updatedAt <= sinceNum) {
        sendJson(res, 200, { ok: true, unchanged: true, updatedAt: account.updatedAt, serverTime: Date.now() });
        return;
      }
      sendJson(res, 200, { ok: true, account, serverTime: Date.now() });
      return;
    }

    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { error: 'Payload JSON tidak valid' });
      return;
    }

    const action = typeof body.action === 'string' ? body.action.trim() : '';

    if (action === 'create') {
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      if (username.length < 1 || username.length > 40) {
        sendJson(res, 400, { error: 'Nama pengguna harus 1 sampai 40 karakter' });
        return;
      }
      const rawAdminPass = body.adminPasscode;
      let role: UserRole = 'user';
      if (rawAdminPass !== undefined && rawAdminPass !== null && rawAdminPass !== '') {
        if (rawAdminPass !== config.passcode) {
          sendJson(res, 403, { error: 'Passcode admin salah' });
          return;
        }
        role = 'admin';
      }
      if (!config.token) {
        sendJson(res, 500, { error: 'GITHUB_TOKEN belum dikonfigurasi di server.' });
        return;
      }

      const initialStore = sanitizeSkillLabStore(body.store, username);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const credentialCode = generateCredentialCode();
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
          store: initialStore,
          dailyActivity: {},
        };
        try {
          await putAccountFile(
            config.repo,
            config.branch,
            config.token,
            uid,
            account,
            `feat: create SkillLab account ${uid}`,
          );
          sendJson(res, 200, { ok: true, account });
          return;
        } catch (err) {
          if (err instanceof GitHubConflictError && attempt === 0) continue;
          throw err;
        }
      }
      return;
    }

    if (action === 'login') {
      const normalizedCode = normalizeCode(body.code ?? body.credentialCode);
      if (!normalizedCode) {
        sendJson(res, 401, { error: 'Kode kredensial tidak valid' });
        return;
      }
      if (!config.token) {
        sendJson(res, 500, { error: 'GITHUB_TOKEN belum dikonfigurasi di server.' });
        return;
      }
      const uid = uidFromCode(normalizedCode);
      const result = await mutateAccountWithRetry(
        config,
        uid,
        normalizedCode,
        `chore: login ${uid}`,
        (current) => ({
          ...cloneAccount(current),
          lastActiveAt: Date.now(),
        }),
      );
      if ('errorStatus' in result) {
        sendJson(res, result.errorStatus, { error: result.errorMessage });
        return;
      }
      sendJson(res, 200, { ok: true, account: result.account });
      return;
    }

    if (action === 'elevate') {
      const providedPass = body.adminPasscode ?? body.passcode;
      if (providedPass !== config.passcode) {
        sendJson(res, 403, { error: 'Passcode admin salah' });
        return;
      }
      const normalizedCode = normalizeCode(body.code ?? body.credentialCode);
      if (!normalizedCode) {
        sendJson(res, 400, { error: 'Kode kredensial diperlukan' });
        return;
      }
      if (!config.token) {
        sendJson(res, 500, { error: 'GITHUB_TOKEN belum dikonfigurasi di server.' });
        return;
      }
      const uid = uidFromCode(normalizedCode);
      const result = await mutateAccountWithRetry(
        config,
        uid,
        normalizedCode,
        `feat: elevate ${uid} to admin`,
        (current) => {
          const now = Date.now();
          return {
            ...cloneAccount(current),
            role: 'admin',
            updatedAt: now,
            lastActiveAt: now,
          };
        },
      );
      if ('errorStatus' in result) {
        sendJson(res, result.errorStatus, { error: result.errorMessage });
        return;
      }
      sendJson(res, 200, { ok: true, account: result.account });
      return;
    }

    if (action === 'sync') {
      const normalizedCode = normalizeCode(body.code ?? body.credentialCode);
      if (!normalizedCode) {
        sendJson(res, 400, { error: 'Kode kredensial diperlukan' });
        return;
      }
      if (!config.token) {
        sendJson(res, 500, { error: 'GITHUB_TOKEN belum dikonfigurasi di server.' });
        return;
      }
      const uid = uidFromCode(normalizedCode);
      const result = await mutateAccountWithRetry(
        config,
        uid,
        normalizedCode,
        `sync: update ${uid}`,
        (current) => applySyncPayload(current, body, Date.now()),
      );
      if ('errorStatus' in result) {
        sendJson(res, result.errorStatus, { error: result.errorMessage });
        return;
      }
      sendJson(res, 200, { ok: true, account: result.account });
      return;
    }

    if (action === 'admin_users' || action === 'admin_list') {
      await executeAdminList(
        req,
        res,
        config,
        body.code ?? body.credentialCode,
        body.adminPasscode ?? body.passcode,
        body.dateKey,
      );
      return;
    }

    sendJson(res, 400, { error: 'Aksi tidak dikenali' });
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : 'Account API error' });
  }
}
