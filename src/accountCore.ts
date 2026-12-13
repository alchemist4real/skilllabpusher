import type {
  AdminUserSummary,
  AttemptRecord,
  DailyActivityRecord,
  MissLogEntry,
  RoadmapConfig,
  SkillLabStore,
  UserAccountRecord,
} from './types';

export const STATION_IDS = new Set([
  'sl01', 'sl02', 'sl03', 'sl04', 'sl05',
  'sl06', 'sl07', 'sl08', 'sl09', 'sl10',
  'sl11', 'sl12', 'sl13', 'sl14', 'sl15',
]);

const DONE_KEY_RE = /^\d{4}-\d{2}-\d{2}(?:#s[1-9])?$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function normalizeCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, '').toUpperCase();
}

export function resolveDateKey(raw: unknown, fallbackTs = Date.now()): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  }
  return new Date(fallbackTs).toISOString().slice(0, 10);
}

export function clampNonNegInt(raw: unknown, max: number): number {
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

export function defaultSkillLabStore(usernameHint = ''): SkillLabStore {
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

export function sanitizeSkillLabStore(raw: unknown, usernameHint = ''): SkillLabStore {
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

export function mergeSkillLabStores(base: SkillLabStore, inc: SkillLabStore): SkillLabStore {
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

export function sanitizeDailyActivityMap(raw: unknown): Record<string, DailyActivityRecord> {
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

export function cloneAccount(account: UserAccountRecord): UserAccountRecord {
  return {
    ...account,
    store: sanitizeSkillLabStore(account.store, account.username),
    dailyActivity: sanitizeDailyActivityMap(account.dailyActivity),
  };
}

export function applySyncPayload(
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

export function buildAdminUserSummary(account: UserAccountRecord, todayKey: string): AdminUserSummary {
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
