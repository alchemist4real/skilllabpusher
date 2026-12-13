import { createHash, randomBytes } from 'node:crypto';

type PolarityMode = 'light' | 'dark';
type ReadScaleMode = 'md' | 'lg' | 'xl';
type HomeViewMode = 'stack' | 'curtain';
type UserRole = 'user' | 'admin';

interface SkillLabProfile {
  name: string;
  username: string;
}

interface RoadmapConfig {
  preset: string;
  startDate: string;
  examDate: string;
  weekdays: number[];
  minutesPerDay: number;
  orderMode: string;
  includeMock: boolean;
  includeTapering: boolean;
  showRestDays: boolean;
}

interface AttemptRecord {
  slId: string;
  code: string;
  subLabel: string;
  earned: number;
  totalMax: number;
  pct: number;
  passed: boolean;
  date: string;
}

interface MissLogEntry {
  slId: string;
  code: string;
  subIdx: number;
  subId: string;
  subLabel: string;
  stepIdx: number;
  stepNo: string;
  title: string;
  addedAt: string;
}

interface SkillLabStore {
  polarity: PolarityMode;
  readScale: ReadScaleMode;
  homeView: HomeViewMode;
  profile: SkillLabProfile;
  roadmapConfig: RoadmapConfig;
  doneDays: string[];
  attempts: AttemptRecord[];
  bestScores: Record<string, number>;
  missLog: Record<string, MissLogEntry>;
  soundOn: boolean;
  equippedTitle: string | null;
  unlockedIds: string[];
  unlockedInit: boolean;
  perfectDrills: string[];
  mentalRuns: number;
  blindStations: string[];
  resolvedMissCount: number;
  circuitsDone: number;
  simsTried: string[];
  stepsSeen: string[];
  totalAttempts: number;
  totalPassed: number;
  totalPerfect: number;
}

interface DailyActivityRecord {
  studySeconds: number;
  attemptsCount: number;
  passedCount: number;
  stepsCount: number;
}

interface UserAccountRecord {
  uid: string;
  credentialCode: string;
  username: string;
  role: UserRole;
  createdAt: number;
  updatedAt: number;
  lastActiveAt: number;
  store: SkillLabStore;
  dailyActivity: Record<string, DailyActivityRecord>;
}

interface AdminUserSummary {
  uid: string;
  username: string;
  role: UserRole;
  createdAt: number;
  updatedAt: number;
  lastActiveAt: number;
  totalStudySeconds: number;
  todayStudySeconds: number;
  todayAttempts: number;
  totalAttempts: number;
  masteredCount: number;
  practicedCount: number;
  stepsSeenCount: number;
  missCount: number;
  doneDaysCount: number;
  bestScores: Record<string, number>;
  dailyActivity: Record<string, DailyActivityRecord>;
}

const STATION_IDS = new Set([
  'sl01', 'sl02', 'sl03', 'sl04', 'sl05',
  'sl06', 'sl07', 'sl08', 'sl09', 'sl10',
  'sl11', 'sl12', 'sl13', 'sl14', 'sl15',
]);

const DONE_KEY_RE = /^\d{4}-\d{2}-\d{2}(?:#s[1-9])?$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, '').toUpperCase();
}

function resolveDateKey(raw: unknown, fallbackTs = Date.now()): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  }
  return new Date(fallbackTs).toISOString().slice(0, 10);
}

function clampNonNegInt(raw: unknown, max: number): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(max, Math.round(num));
}

function isIsoDateStr(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const p = s.split('-').map(Number);
  const dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  return (
    dt.getUTCFullYear() === p[0] &&
    dt.getUTCMonth() + 1 === p[1] &&
    dt.getUTCDate() === p[2] &&
    p[0] >= 2020 &&
    p[0] <= 2040
  );
}

function sanitizeStrList(arr: unknown, maxLen: number): string[] {
  if (!Array.isArray(arr)) return [];
  return Array.from(
    new Set(arr.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 80)),
  ).slice(0, maxLen);
}

function defaultSkillLabStore(usernameHint = ''): SkillLabStore {
  return {
    polarity: 'light',
    readScale: 'md',
    homeView: 'stack',
    profile: {
      name: usernameHint.trim().slice(0, 48),
      username: '',
    },
    roadmapConfig: {
      preset: 'reguler',
      startDate: '2026-12-13',
      examDate: '2027-01-07',
      weekdays: [1, 2, 3, 4, 5, 6, 0],
      minutesPerDay: 75,
      orderMode: 'sequential',
      includeMock: true,
      includeTapering: true,
      showRestDays: false,
    },
    doneDays: [],
    attempts: [],
    bestScores: {},
    missLog: {},
    soundOn: true,
    equippedTitle: null,
    unlockedIds: [],
    unlockedInit: false,
    perfectDrills: [],
    mentalRuns: 0,
    blindStations: [],
    resolvedMissCount: 0,
    circuitsDone: 0,
    simsTried: [],
    stepsSeen: [],
    totalAttempts: 0,
    totalPassed: 0,
    totalPerfect: 0,
  };
}

function sanitizeRoadmapConfig(raw: unknown, fallback: RoadmapConfig): RoadmapConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
  const r = raw as Record<string, unknown>;
  const validWeekdays = Array.isArray(r.weekdays)
    ? Array.from(new Set(r.weekdays.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)))
    : fallback.weekdays.slice();
  const minRaw = Number(r.minutesPerDay);
  return {
    preset: typeof r.preset === 'string' && r.preset.length <= 32 ? r.preset : fallback.preset,
    startDate: isIsoDateStr(r.startDate) ? r.startDate : fallback.startDate,
    examDate: isIsoDateStr(r.examDate) ? r.examDate : fallback.examDate,
    weekdays: validWeekdays.length ? validWeekdays : fallback.weekdays.slice(),
    minutesPerDay: Number.isFinite(minRaw)
      ? Math.max(20, Math.min(480, Math.round(minRaw)))
      : fallback.minutesPerDay,
    orderMode:
      typeof r.orderMode === 'string' && r.orderMode.length <= 32 ? r.orderMode : fallback.orderMode,
    includeMock: r.includeMock !== false,
    includeTapering: r.includeTapering !== false,
    showRestDays: Boolean(r.showRestDays),
  };
}

function sanitizeSkillLabStore(raw: unknown, usernameHint = ''): SkillLabStore {
  const def = defaultSkillLabStore(usernameHint);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return def;
  const p = raw as Record<string, unknown>;

  const doneSet = new Set<string>();
  if (Array.isArray(p.doneDays)) {
    for (const item of p.doneDays) {
      if (typeof item === 'string' && DONE_KEY_RE.test(item)) {
        doneSet.add(item);
      }
      if (doneSet.size >= 365) break;
    }
  }

  const attempts: AttemptRecord[] = Array.isArray(p.attempts)
    ? p.attempts
        .filter(
          (a): a is Record<string, unknown> =>
            Boolean(
              a &&
                typeof a === 'object' &&
                !Array.isArray(a) &&
                typeof (a as Record<string, unknown>).slId === 'string' &&
                STATION_IDS.has(String((a as Record<string, unknown>).slId)),
            ),
        )
        .slice(0, 120)
        .map((a) => {
          const pct = Math.max(0, Math.min(100, Math.round(Number(a.pct) || 0)));
          const earned = clampNonNegInt(a.earned, 500);
          const totalMax = Math.max(earned, clampNonNegInt(a.totalMax, 500));
          return {
            slId: String(a.slId),
            code: String(a.code || a.slId).slice(0, 20),
            subLabel: String(a.subLabel || 'Utama').slice(0, 60),
            earned,
            totalMax,
            pct,
            passed: pct >= 80,
            date:
              typeof a.date === 'string' && !Number.isNaN(Date.parse(a.date))
                ? a.date
                : new Date().toISOString(),
          };
        })
    : [];

  const bestScores: Record<string, number> = {};
  if (p.bestScores && typeof p.bestScores === 'object' && !Array.isArray(p.bestScores)) {
    for (const [k, rawV] of Object.entries(p.bestScores as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k) || !STATION_IDS.has(k)) continue;
      const v = Number(rawV);
      if (Number.isFinite(v) && v >= 0 && v <= 100) bestScores[k] = Math.round(v);
    }
  }

  const missLog: Record<string, MissLogEntry> = {};
  if (p.missLog && typeof p.missLog === 'object' && !Array.isArray(p.missLog)) {
    let mc = 0;
    for (const [k, rawM] of Object.entries(p.missLog as Record<string, unknown>)) {
      if (mc >= 700 || FORBIDDEN_KEYS.has(k) || !rawM || typeof rawM !== 'object' || Array.isArray(rawM)) {
        continue;
      }
      const m = rawM as Record<string, unknown>;
      if (!STATION_IDS.has(String(m.slId || ''))) continue;
      missLog[k] = {
        slId: String(m.slId),
        code: String(m.code || m.slId).slice(0, 20),
        subIdx: clampNonNegInt(m.subIdx, 10),
        subId: String(m.subId || 'main').slice(0, 24),
        subLabel: String(m.subLabel || 'Utama').slice(0, 60),
        stepIdx: clampNonNegInt(m.stepIdx, 200),
        stepNo: String(m.stepNo || '1').slice(0, 16),
        title: String(m.title || '').slice(0, 200),
        addedAt: typeof m.addedAt === 'string' ? m.addedAt : new Date().toISOString(),
      };
      mc += 1;
    }
  }

  const rawProf =
    p.profile && typeof p.profile === 'object' && !Array.isArray(p.profile)
      ? (p.profile as Record<string, unknown>)
      : {};
  const profName =
    typeof rawProf.name === 'string'
      ? rawProf.name.replace(/\s+/g, ' ').trim().slice(0, 48)
      : def.profile.name;
  const profUser =
    typeof rawProf.username === 'string'
      ? rawProf.username.trim().replace(/^@+/, '').replace(/[^a-zA-Z0-9._]/g, '').slice(0, 24)
      : '';

  const arrPassed = attempts.filter((a) => a.pct >= 80).length;
  const arrPerfect = attempts.filter((a) => a.pct >= 100).length;

  return {
    polarity: p.polarity === 'dark' ? 'dark' : 'light',
    readScale: p.readScale === 'lg' || p.readScale === 'xl' ? p.readScale : 'md',
    homeView: p.homeView === 'curtain' ? 'curtain' : 'stack',
    profile: { name: profName, username: profUser },
    roadmapConfig: sanitizeRoadmapConfig(p.roadmapConfig, def.roadmapConfig),
    doneDays: Array.from(doneSet).sort(),
    attempts,
    bestScores,
    missLog,
    soundOn: p.soundOn !== false,
    equippedTitle: typeof p.equippedTitle === 'string' && p.equippedTitle.length <= 64 ? p.equippedTitle : null,
    unlockedIds: sanitizeStrList(p.unlockedIds, 100),
    unlockedInit: Boolean(p.unlockedInit),
    perfectDrills: sanitizeStrList(p.perfectDrills, 20).filter((id) => STATION_IDS.has(id)),
    mentalRuns: clampNonNegInt(p.mentalRuns, 5000),
    blindStations: sanitizeStrList(p.blindStations, 20).filter((id) => STATION_IDS.has(id)),
    resolvedMissCount: clampNonNegInt(p.resolvedMissCount, 5000),
    circuitsDone: clampNonNegInt(p.circuitsDone, 5000),
    simsTried: sanitizeStrList(p.simsTried, 20).filter((id) => STATION_IDS.has(id)),
    stepsSeen: sanitizeStrList(p.stepsSeen, 750),
    totalAttempts: Math.max(attempts.length, clampNonNegInt(p.totalAttempts, 10000)),
    totalPassed: Math.max(arrPassed, clampNonNegInt(p.totalPassed, 10000)),
    totalPerfect: Math.max(arrPerfect, clampNonNegInt(p.totalPerfect, 10000)),
  };
}

function mergeSkillLabStores(base: SkillLabStore, inc: SkillLabStore): SkillLabStore {
  const bestScores: Record<string, number> = { ...base.bestScores };
  for (const [k, v] of Object.entries(inc.bestScores)) {
    bestScores[k] = Math.max(bestScores[k] ?? 0, v);
  }

  const attemptMap = new Map<string, AttemptRecord>();
  for (const a of [...base.attempts, ...inc.attempts]) {
    const sig = `${a.slId}|${a.date}|${a.earned}|${a.pct}`;
    if (!attemptMap.has(sig)) attemptMap.set(sig, a);
  }
  const mergedAttempts = Array.from(attemptMap.values())
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, 120);

  return {
    ...inc,
    profile: {
      name: inc.profile.name || base.profile.name,
      username: inc.profile.username || base.profile.username,
    },
    doneDays: Array.from(new Set([...base.doneDays, ...inc.doneDays])).sort(),
    attempts: mergedAttempts,
    bestScores,
    missLog: { ...base.missLog, ...inc.missLog },
    unlockedIds: Array.from(new Set([...base.unlockedIds, ...inc.unlockedIds])).slice(0, 100),
    perfectDrills: Array.from(new Set([...base.perfectDrills, ...inc.perfectDrills])).slice(0, 20),
    mentalRuns: Math.max(base.mentalRuns, inc.mentalRuns),
    blindStations: Array.from(new Set([...base.blindStations, ...inc.blindStations])).slice(0, 20),
    resolvedMissCount: Math.max(base.resolvedMissCount, inc.resolvedMissCount),
    circuitsDone: Math.max(base.circuitsDone, inc.circuitsDone),
    simsTried: Array.from(new Set([...base.simsTried, ...inc.simsTried])).slice(0, 20),
    stepsSeen: Array.from(new Set([...base.stepsSeen, ...inc.stepsSeen])).slice(0, 750),
    totalAttempts: Math.max(mergedAttempts.length, base.totalAttempts, inc.totalAttempts),
    totalPassed: Math.max(base.totalPassed, inc.totalPassed),
    totalPerfect: Math.max(base.totalPerfect, inc.totalPerfect),
  };
}

function sanitizeDailyActivityMap(raw: unknown): Record<string, DailyActivityRecord> {
  const result: Record<string, DailyActivityRecord> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [dateKey, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    result[dateKey] = {
      studySeconds: clampNonNegInt(obj.studySeconds, 86400 * 365),
      attemptsCount: clampNonNegInt(obj.attemptsCount, 100000),
      passedCount: clampNonNegInt(obj.passedCount, 100000),
      stepsCount: clampNonNegInt(obj.stepsCount, 100000),
    };
  }
  return result;
}

function cloneAccount(account: UserAccountRecord): UserAccountRecord {
  return {
    ...account,
    store: sanitizeSkillLabStore(account.store, account.username),
    dailyActivity: sanitizeDailyActivityMap(account.dailyActivity),
  };
}

function applySyncPayload(
  source: UserAccountRecord,
  body: Record<string, unknown>,
  now: number,
): UserAccountRecord {
  const next = cloneAccount(source);

  const deltaSeconds = clampNonNegInt(body.deltaSeconds, 3600);
  const attemptsDelta = clampNonNegInt(body.attemptsDelta, 5000);
  const passedDelta = clampNonNegInt(body.passedDelta, 5000);
  const stepsDelta = clampNonNegInt(body.stepsDelta, 5000);
  const hasExplicitDateKey =
    typeof body.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.dateKey.trim());

  if (
    hasExplicitDateKey ||
    deltaSeconds > 0 ||
    attemptsDelta > 0 ||
    passedDelta > 0 ||
    stepsDelta > 0
  ) {
    const key = resolveDateKey(body.dateKey, now);
    const prev = next.dailyActivity[key] ?? {
      studySeconds: 0,
      attemptsCount: 0,
      passedCount: 0,
      stepsCount: 0,
    };
    next.dailyActivity[key] = {
      studySeconds: prev.studySeconds + deltaSeconds,
      attemptsCount: prev.attemptsCount + attemptsDelta,
      passedCount: prev.passedCount + passedDelta,
      stepsCount: prev.stepsCount + stepsDelta,
    };
  }

  if (body.store && typeof body.store === 'object' && !Array.isArray(body.store)) {
    const incomingStore = sanitizeSkillLabStore(body.store, next.username);
    next.store =
      body.replaceStore === true ? incomingStore : mergeSkillLabStores(next.store, incomingStore);
  }

  if (typeof body.username === 'string') {
    const trimmed = body.username.trim();
    if (trimmed.length >= 1 && trimmed.length <= 40) {
      next.username = trimmed;
      if (!next.store.profile.name) {
        next.store.profile.name = trimmed;
      }
    }
  } else if (next.store.profile.name && next.store.profile.name !== next.username) {
    next.username = next.store.profile.name.slice(0, 40);
  }

  next.updatedAt = now;
  next.lastActiveAt = now;
  return next;
}

function buildAdminUserSummary(account: UserAccountRecord, todayKey: string): AdminUserSummary {
  const dailyActivity = sanitizeDailyActivityMap(account.dailyActivity);
  const store = sanitizeSkillLabStore(account.store, account.username);
  let totalStudySeconds = 0;
  for (const day of Object.values(dailyActivity)) {
    totalStudySeconds += day.studySeconds;
  }
  const todayEntry = dailyActivity[todayKey];

  let masteredCount = 0;
  let practicedCount = 0;
  for (const id of STATION_IDS) {
    const pct = store.bestScores[id] ?? 0;
    if (pct >= 80) masteredCount += 1;
    else if (pct > 0) practicedCount += 1;
  }

  return {
    uid: account.uid,
    username: account.username,
    role: account.role === 'admin' ? 'admin' : 'user',
    createdAt: Number(account.createdAt) || 0,
    updatedAt: Number(account.updatedAt) || 0,
    lastActiveAt: Number(account.lastActiveAt) || 0,
    totalStudySeconds,
    todayStudySeconds: Number(todayEntry?.studySeconds) || 0,
    todayAttempts: Number(todayEntry?.attemptsCount) || 0,
    totalAttempts: Math.max(store.totalAttempts, store.attempts.length),
    masteredCount,
    practicedCount,
    stepsSeenCount: store.stepsSeen.length,
    missCount: Object.keys(store.missLog).length,
    doneDaysCount: store.doneDays.length,
    bestScores: store.bestScores,
    dailyActivity,
  };
}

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
const DEFAULT_PASSCODE = 'ROBOSCE26';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_SYNC_RETRIES = 3;
const ADMIN_BATCH_SIZE = 8;
const MAX_ETAG_CACHE_ENTRIES = 300;

interface CachedAccountEntry {
  etag: string;
  sha: string | null;
  account: UserAccountRecord;
}

const ACCOUNT_ETAG_CACHE = new Map<string, CachedAccountEntry>();

function setCachedAccount(cacheKey: string, entry: CachedAccountEntry): void {
  if (ACCOUNT_ETAG_CACHE.has(cacheKey)) {
    ACCOUNT_ETAG_CACHE.delete(cacheKey);
  } else if (ACCOUNT_ETAG_CACHE.size >= MAX_ETAG_CACHE_ENTRIES) {
    const oldestKey = ACCOUNT_ETAG_CACHE.keys().next().value;
    if (oldestKey) ACCOUNT_ETAG_CACHE.delete(oldestKey);
  }
  ACCOUNT_ETAG_CACHE.set(cacheKey, entry);
}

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

async function ghFetch(
  url: string,
  token: string,
  init: RequestInit = {},
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'skilllabpusher-osce-studio',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extraHeaders,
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
  const cacheKey = `${repo}:${branch}:${filePath}`;
  const cached = ACCOUNT_ETAG_CACHE.get(cacheKey);
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${filePath}?ref=${encodeURIComponent(branch)}`;
  const conditionalHeaders: Record<string, string> = cached?.etag ? { 'If-None-Match': cached.etag } : {};
  const res = await ghFetch(apiUrl, token, {}, conditionalHeaders);

  if (res.status === 304 && cached) {
    return { account: cloneAccount(cached.account), sha: cached.sha };
  }
  if (res.status === 404) {
    ACCOUNT_ETAG_CACHE.delete(cacheKey);
    return { account: null, sha: null };
  }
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
  const parsed = cloneAccount(JSON.parse(decoded) as UserAccountRecord);
  const etag = res.headers?.get?.('etag')?.trim() || '';
  if (etag) {
    setCachedAccount(cacheKey, {
      etag,
      sha: data.sha ?? null,
      account: cloneAccount(parsed),
    });
  }
  return { account: parsed, sha: data.sha ?? null };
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
  const cacheKey = `${repo}:${branch}:users/${uid}.json`;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/users/${uid}.json`;
  const payload: Record<string, unknown> = {
    message,
    content: Buffer.from(JSON.stringify(account), 'utf8').toString('base64'),
    branch,
  };
  if (sha) payload.sha = sha;

  const res = await ghFetch(apiUrl, token, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  if (res.status === 409 || res.status === 422) {
    ACCOUNT_ETAG_CACHE.delete(cacheKey);
    const errText = await res.text();
    throw new GitHubConflictError(res.status, `GitHub SHA conflict (${res.status}): ${errText.slice(0, 200)}`);
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`GitHub write failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  ACCOUNT_ETAG_CACHE.delete(cacheKey);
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

interface GraphQLTreeEntry {
  name?: string;
  type?: string;
  object?: { text?: string | null } | null;
}

async function readAccountsViaGraphQL(
  repo: string,
  branch: string,
  token: string,
): Promise<{ accounts: UserAccountRecord[]; missingPaths: string[] } | null> {
  const parts = repo.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [owner, name] = parts;
  const query = `query($owner: String!, $name: String!, $expr: String!) {
    repository(owner: $owner, name: $name) {
      object(expression: $expr) {
        ... on Tree {
          entries {
            name
            type
            object {
              ... on Blob {
                text
              }
            }
          }
        }
      }
    }
  }`;
  try {
    const res = await ghFetch('https://api.github.com/graphql', token, {
      method: 'POST',
      body: JSON.stringify({
        query,
        variables: { owner, name, expr: `${branch}:users` },
      }),
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      errors?: unknown[];
      data?: { repository?: { object?: { entries?: GraphQLTreeEntry[] | null } | null } | null };
    };
    if (Array.isArray(payload.errors) && payload.errors.length > 0) return null;
    const treeObj = payload.data?.repository?.object;
    if (treeObj === null || treeObj === undefined) {
      return { accounts: [], missingPaths: [] };
    }
    if (!Array.isArray(treeObj.entries)) return null;
    const accounts: UserAccountRecord[] = [];
    const missingPaths: string[] = [];
    for (const entry of treeObj.entries) {
      if (entry.type !== 'blob' || !entry.name || entry.name === '.gitkeep' || !entry.name.endsWith('.json')) {
        continue;
      }
      const rawText = typeof entry.object?.text === 'string' ? entry.object.text.replace(/^\uFEFF/, '').trim() : '';
      if (!rawText) {
        missingPaths.push(`users/${entry.name}`);
        continue;
      }
      try {
        const parsed = JSON.parse(rawText) as UserAccountRecord;
        accounts.push(cloneAccount(parsed));
      } catch {
        missingPaths.push(`users/${entry.name}`);
      }
    }
    return { accounts, missingPaths };
  } catch {
    return null;
  }
}

async function collectAdminSummariesByPaths(
  config: AccountRepoConfig,
  filePaths: string[],
  todayKey: string,
  summaries: AdminUserSummary[],
): Promise<void> {
  for (let i = 0; i < filePaths.length; i += ADMIN_BATCH_SIZE) {
    const batch = filePaths.slice(i, i + ADMIN_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (filePath) => {
        try {
          const { account } = await readAccountByPath(config.repo, config.branch, config.token, filePath);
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
  const summaries: AdminUserSummary[] = [];
  const gqlResult = await readAccountsViaGraphQL(config.repo, config.branch, config.token);

  if (gqlResult) {
    for (const account of gqlResult.accounts) {
      summaries.push(buildAdminUserSummary(account, todayKey));
    }
    if (gqlResult.missingPaths.length > 0) {
      await collectAdminSummariesByPaths(config, gqlResult.missingPaths, todayKey, summaries);
    }
  } else {
    const files = await listUserFiles(config.repo, config.branch, config.token);
    await collectAdminSummariesByPaths(
      config,
      files.map((item) => item.path),
      todayKey,
      summaries,
    );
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
      const { account } = await readAccountFile(config.repo, config.branch, config.token, uid);
      if (!account || normalizeCode(account.credentialCode) !== normalizedCode) {
        sendJson(res, 401, { error: 'Kode kredensial tidak ditemukan atau tidak valid' });
        return;
      }
      sendJson(res, 200, { ok: true, account });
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
