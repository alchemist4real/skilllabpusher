import type {
  AdminUserSummary,
  DailyActivityRecord,
  SkillLabStore,
  UserAccountRecord,
} from './types';

export const CRED_PREFIX = 'SLCRED1:';
export const ACCOUNT_CODE_STORAGE_KEY = 'sl_acct_code_v1';
export const ACCOUNT_CACHE_STORAGE_KEY = 'sl_acct_cache_v1';

const ACCOUNT_API_PATH = '/api/account';
const ACCOUNT_FETCH_TIMEOUT_MS = 15000;

export interface AccountSyncPayload {
  credentialCode: string;
  username?: string;
  store?: SkillLabStore;
  replaceStore?: boolean;
  dateKey?: string;
  deltaSeconds?: number;
  attemptsDelta?: number;
  passedDelta?: number;
  stepsDelta?: number;
}

export interface CreateAccountOptions {
  adminPasscode?: string;
  store?: SkillLabStore;
}

export interface PollAccountResult {
  changed: boolean;
  account: UserAccountRecord | null;
  serverTime?: number;
}

function normalizeCredentialCandidate(raw: string): string | null {
  let token = raw.trim();
  if (!token) return null;

  if (token.toUpperCase().startsWith(CRED_PREFIX)) {
    token = token.slice(CRED_PREFIX.length).trim();
  }

  if (!token || /\s/.test(token) || token.length < 4 || token.length > 96) {
    return null;
  }

  if (/^slp-[a-z0-9-]+$/i.test(token)) {
    return token.toUpperCase();
  }

  return /^[a-zA-Z0-9._-]+$/.test(token) ? token : null;
}

export function encodeCredentialQr(code: string): string {
  const clean = normalizeCredentialCandidate(code) ?? code.trim();
  return `${CRED_PREFIX}${clean}`;
}

export function buildCredentialLoginUrl(code: string, origin?: string): string {
  const base =
    origin ||
    (typeof window !== 'undefined'
      ? window.location.origin
      : 'https://skilllabpusher.vercel.app');
  const clean = normalizeCredentialCandidate(code) ?? code.trim();
  return `${base.replace(/\/+$/, '')}/?login=${encodeURIComponent(clean)}`;
}

export function decodeCredentialQr(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.toUpperCase().startsWith(CRED_PREFIX)) {
    return normalizeCredentialCandidate(trimmed.slice(CRED_PREFIX.length));
  }

  if (
    /^https?:\/\//i.test(trimmed) ||
    trimmed.includes('?login=') ||
    trimmed.includes('&login=') ||
    trimmed.startsWith('login=')
  ) {
    try {
      const loginParam = trimmed.startsWith('login=')
        ? new URLSearchParams(trimmed).get('login')
        : new URL(trimmed, 'https://localhost').searchParams.get('login');
      if (loginParam) {
        return normalizeCredentialCandidate(loginParam);
      }
    } catch {
      return null;
    }
  }

  return normalizeCredentialCandidate(trimmed);
}

export function consumeLoginUrlParam(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const rawLogin = url.searchParams.get('login');
    if (!rawLogin) return null;

    const code = decodeCredentialQr(rawLogin);
    url.searchParams.delete('login');
    const cleanSearch = url.searchParams.toString();
    const cleanUrl = `${url.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${url.hash}`;
    window.history.replaceState(null, '', cleanUrl);
    return code;
  } catch {
    return null;
  }
}

export function getStoredAccountCode(): string | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_CODE_STORAGE_KEY);
    return raw ? normalizeCredentialCandidate(raw) : null;
  } catch {
    return null;
  }
}

export function setStoredAccountCode(code: string | null): void {
  try {
    if (!code) {
      localStorage.removeItem(ACCOUNT_CODE_STORAGE_KEY);
      return;
    }
    const clean = normalizeCredentialCandidate(code) ?? code.trim();
    localStorage.setItem(ACCOUNT_CODE_STORAGE_KEY, clean);
  } catch {
    // Ignore private-mode restrictions
  }
}

export function getCachedAccount(): UserAccountRecord | null {
  try {
    const raw = localStorage.getItem(ACCOUNT_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserAccountRecord>;
    if (!parsed || typeof parsed.uid !== 'string' || typeof parsed.credentialCode !== 'string') {
      return null;
    }
    return parsed as UserAccountRecord;
  } catch {
    return null;
  }
}

export function setCachedAccount(account: UserAccountRecord | null): void {
  try {
    if (!account) {
      localStorage.removeItem(ACCOUNT_CACHE_STORAGE_KEY);
      return;
    }
    localStorage.setItem(ACCOUNT_CACHE_STORAGE_KEY, JSON.stringify(account));
  } catch {
    // Ignore storage limits
  }
}

export function clearStoredAccount(): void {
  setStoredAccountCode(null);
  setCachedAccount(null);
}

async function fetchAccountJson<T>(
  url: string,
  init: RequestInit = {},
): Promise<{ status: number; data: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error('Koneksi ke server akun timeout'));
  }, ACCOUNT_FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      cache: 'no-store',
      ...init,
      signal: controller.signal,
    });

    if (res.status === 304) {
      return { status: 304, data: {} as T };
    }

    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      throw new Error(data.error || `Gagal menghubungi layanan akun (${res.status})`);
    }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function postAccountAction<T>(payload: Record<string, unknown>): Promise<T> {
  return fetchAccountJson<T>(ACCOUNT_API_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).then((r) => r.data);
}

function unwrapAccount(
  data: { account?: UserAccountRecord } & Partial<UserAccountRecord>,
): UserAccountRecord {
  const acct =
    data.account ?? (data.uid && data.credentialCode ? (data as UserAccountRecord) : null);
  if (!acct) {
    throw new Error('Respons server akun tidak valid.');
  }
  setStoredAccountCode(acct.credentialCode);
  setCachedAccount(acct);
  return acct;
}

export async function createAccountApi(
  username: string,
  initial?: CreateAccountOptions,
): Promise<UserAccountRecord> {
  const cleanName = username.trim();
  if (!cleanName) {
    throw new Error('Nama pengguna wajib diisi.');
  }
  const data = await postAccountAction<{ account?: UserAccountRecord }>({
    action: 'create',
    username: cleanName,
    ...(initial ?? {}),
  });
  return unwrapAccount(data);
}

export async function loginAccountApi(credentialCode: string): Promise<UserAccountRecord> {
  const clean = decodeCredentialQr(credentialCode);
  if (!clean) {
    throw new Error('Format kode kredensial tidak valid.');
  }
  const data = await postAccountAction<{ account?: UserAccountRecord }>({
    action: 'login',
    credentialCode: clean,
  });
  return unwrapAccount(data);
}

export async function elevateAccountApi(
  credentialCode: string,
  adminPasscode: string,
): Promise<UserAccountRecord> {
  const cleanCode = decodeCredentialQr(credentialCode);
  if (!cleanCode) {
    throw new Error('Diperlukan akun yang aktif terlebih dahulu.');
  }
  const cleanPass = adminPasscode.trim();
  if (!cleanPass) {
    throw new Error('Passcode admin wajib diisi.');
  }
  const data = await postAccountAction<{ account?: UserAccountRecord }>({
    action: 'elevate',
    credentialCode: cleanCode,
    adminPasscode: cleanPass,
    passcode: cleanPass,
  });
  return unwrapAccount(data);
}

export async function syncAccountApi(payload: AccountSyncPayload): Promise<UserAccountRecord> {
  const cleanCode = decodeCredentialQr(payload.credentialCode);
  if (!cleanCode) {
    throw new Error('Kode kredensial tidak valid.');
  }
  const data = await postAccountAction<{ account?: UserAccountRecord }>({
    action: 'sync',
    ...payload,
    credentialCode: cleanCode,
  });
  return unwrapAccount(data);
}

export function flushSyncBeacon(payload: AccountSyncPayload): void {
  const cleanCode = decodeCredentialQr(payload.credentialCode);
  if (!cleanCode || typeof window === 'undefined') return;
  const bodyStr = JSON.stringify({
    action: 'sync',
    ...payload,
    credentialCode: cleanCode,
  });
  try {
    if (navigator.sendBeacon) {
      const ok = navigator.sendBeacon(
        ACCOUNT_API_PATH,
        new Blob([bodyStr], { type: 'application/json' }),
      );
      if (ok) return;
    }
    void fetch(ACCOUNT_API_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyStr,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Best-effort flush on tab hide/unload
  }
}

export async function pollAccountUpdatesApi(
  credentialCode: string,
  sinceUpdatedAt = 0,
): Promise<PollAccountResult> {
  const cleanCode = decodeCredentialQr(credentialCode);
  if (!cleanCode) {
    throw new Error('Kode kredensial tidak valid.');
  }

  const query = new URLSearchParams({
    action: 'poll',
    credentialCode: cleanCode,
    since: String(Math.max(0, Math.floor(sinceUpdatedAt))),
  });

  const { status, data } = await fetchAccountJson<{
    changed?: boolean;
    unchanged?: boolean;
    account?: UserAccountRecord | null;
    serverTime?: number;
  }>(`${ACCOUNT_API_PATH}?${query.toString()}`, { method: 'GET' });

  if (status === 304 || data.unchanged) {
    return { changed: false, account: null, serverTime: data.serverTime };
  }

  const account = data.account ?? null;
  if (account) {
    setStoredAccountCode(account.credentialCode);
    setCachedAccount(account);
  }

  const changed =
    typeof data.changed === 'boolean'
      ? data.changed
      : Boolean(account && account.updatedAt > sinceUpdatedAt);

  return {
    changed,
    account,
    serverTime: data.serverTime,
  };
}

export async function fetchAdminUsersApi(
  credentialCode: string,
  adminPasscode?: string,
  dateKey?: string,
): Promise<AdminUserSummary[]> {
  const cleanCode = decodeCredentialQr(credentialCode);
  if (!cleanCode) {
    throw new Error('Diperlukan akun Admin.');
  }
  const cleanPass = adminPasscode?.trim();
  const data = await postAccountAction<{ users?: AdminUserSummary[] }>({
    action: 'admin_users',
    credentialCode: cleanCode,
    ...(cleanPass ? { adminPasscode: cleanPass, passcode: cleanPass } : {}),
    ...(dateKey ? { dateKey } : {}),
  });
  return Array.isArray(data.users) ? data.users : [];
}

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatStudyDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  if (s < 60) return `${s}d`;
  const mins = Math.floor(s / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}j ${remMins}m` : `${hrs}j`;
}

export function sumDailyActivity(daily: Record<string, DailyActivityRecord> | undefined): {
  totalSeconds: number;
  totalAttempts: number;
  totalPassed: number;
  totalSteps: number;
} {
  let totalSeconds = 0;
  let totalAttempts = 0;
  let totalPassed = 0;
  let totalSteps = 0;
  if (!daily) return { totalSeconds, totalAttempts, totalPassed, totalSteps };
  for (const d of Object.values(daily)) {
    if (!d) continue;
    totalSeconds += Number(d.studySeconds) || 0;
    totalAttempts += Number(d.attemptsCount) || 0;
    totalPassed += Number(d.passedCount) || 0;
    totalSteps += Number(d.stepsCount) || 0;
  }
  return { totalSeconds, totalAttempts, totalPassed, totalSteps };
}
