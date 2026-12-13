export type PolarityMode = 'light' | 'dark';
export type ReadScaleMode = 'md' | 'lg' | 'xl';
export type HomeViewMode = 'stack' | 'curtain';
export type UserRole = 'user' | 'admin';

export interface SkillLabProfile {
  name: string;
  username: string;
}

export interface RoadmapConfig {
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

export interface AttemptRecord {
  slId: string;
  code: string;
  subLabel: string;
  earned: number;
  totalMax: number;
  pct: number;
  passed: boolean;
  date: string;
}

export interface MissLogEntry {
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

export interface SkillLabStore {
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

export interface DailyActivityRecord {
  studySeconds: number;
  attemptsCount: number;
  passedCount: number;
  stepsCount: number;
}

export interface UserAccountRecord {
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

export interface AdminUserSummary {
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
