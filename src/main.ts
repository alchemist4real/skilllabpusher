import './styles/account.css';
import type { SkillLabStore, UserAccountRecord } from './types';
import {
  clearStoredAccount,
  consumeLoginUrlParam,
  createAccountApi,
  elevateAccountApi,
  fetchAdminUsersApi,
  flushSyncBeacon,
  getCachedAccount,
  getLocalDateKey,
  getStoredAccountCode,
  loginAccountApi,
  pollAccountUpdatesApi,
  setCachedAccount,
  syncAccountApi,
} from './accountClient';
import { defaultSkillLabStore, mergeSkillLabStores, sanitizeSkillLabStore } from './accountCore';
import {
  mountAuthLandingGate,
  openAccountModal,
  openAdminDashboardModal,
  renderDrawerCloudSection,
  type SyncVisualState,
} from './ui/accountUi';

interface SlBridge {
  preload?: () => void;
  getStore: () => SkillLabStore | null;
  defaultStore: () => SkillLabStore | null;
  sanitizeStore: (raw: unknown) => SkillLabStore;
  applySyncedStore: (nextStore: SkillLabStore, opts?: { skipSave?: boolean }) => void;
  enterStudioNow: (opts?: { instant?: boolean }) => Promise<void> | void;
  resetForLogout: () => void;
  showToast: (msg: string, duration?: number) => void;
  togglePolarityFromGate: () => 'light' | 'dark';
}

declare global {
  interface Window {
    __SL_BRIDGE__?: SlBridge;
    __SL_ACCOUNT__?: {
      notifyStoreSaved: (store: SkillLabStore, opts?: { replaceStore?: boolean }) => void;
      notifyAttemptDelta: (passed: boolean) => void;
      notifyStepsDelta: (count?: number) => void;
      mountDrawerCloud: () => void;
      openAccountModal: () => void;
      openAdminModal: () => void;
    };
  }
}

const SYNC_DEBOUNCE_ROUTINE_MS = 2500;
const SYNC_DEBOUNCE_CRITICAL_MS = 350;
const HEARTBEAT_TICK_MS = 15000;
const HEARTBEAT_FLUSH_SECONDS = 60;
const POLL_ACTIVE_MS = 45000;
const POLL_IDLE_MS = 120000;
const FOCUS_POLL_COOLDOWN_MS = 2000;

class SkillLabCloudController {
  private account: UserAccountRecord | null = null;
  private syncState: SyncVisualState = 'offline';
  private syncTimer: number | null = null;
  private syncInFlight = false;
  private syncRescheduled = false;
  private pendingReplaceStore = false;
  private pendingStoreDirty = false;
  private pendingDeltaSeconds = 0;
  private pendingAttemptsDelta = 0;
  private pendingPassedDelta = 0;
  private pendingStepsDelta = 0;
  private lastActivityTs = Date.now();
  private lastPollTs = 0;
  private lastSyncedStoreJson = '';
  private closeGateFn: (() => void) | null = null;
  private closeModalFn: (() => void) | null = null;
  private pollInFlight = false;
  private studioEntered = false;

  private bridge(): SlBridge {
    const b = window.__SL_BRIDGE__;
    if (!b) throw new Error('SKILLLABPUSHER Studio bridge is not ready.');
    return b;
  }

  public init(): void {
    // Strip legacy local-only storage key so progress lives exclusively in Cloud Accounts
    try {
      window.localStorage.removeItem('sl3_osce_v1');
    } catch {
      // Ignore storage errors
    }

    window.__SL_ACCOUNT__ = {
      notifyStoreSaved: (store, opts) => this.handleStoreSaved(store, opts),
      notifyAttemptDelta: (passed) => {
        this.lastActivityTs = Date.now();
        this.pendingAttemptsDelta += 1;
        if (passed) this.pendingPassedDelta += 1;
        this.scheduleSync(SYNC_DEBOUNCE_CRITICAL_MS);
      },
      notifyStepsDelta: (count = 1) => {
        this.lastActivityTs = Date.now();
        this.pendingStepsDelta += Math.max(1, count);
        this.scheduleSync(SYNC_DEBOUNCE_ROUTINE_MS);
      },
      mountDrawerCloud: () => this.refreshDrawerCloudSection(),
      openAccountModal: () => this.openAccountDialog(),
      openAdminModal: () => this.openAdminDialog(),
    };

    const touch = () => {
      this.lastActivityTs = Date.now();
    };
    window.addEventListener('pointerdown', touch, { passive: true });
    window.addEventListener('keydown', touch);
    window.addEventListener('focus', () => {
      if (Date.now() - this.lastPollTs >= FOCUS_POLL_COOLDOWN_MS) {
        void this.pollRemote();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        touch();
        if (Date.now() - this.lastPollTs >= FOCUS_POLL_COOLDOWN_MS) {
          void this.pollRemote();
        }
      } else {
        this.flushPendingWithBeacon();
      }
    });
    window.addEventListener('pagehide', () => {
      this.flushPendingWithBeacon();
    });

    // Wire Admin header button click cleanly
    document.getElementById('slAdminBtn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openAdminDialog();
    });

    window.setInterval(() => this.onHeartbeatTick(), HEARTBEAT_TICK_MS);
    window.setInterval(() => {
      const idleMs = Date.now() - this.lastActivityTs;
      const elapsedPoll = Date.now() - this.lastPollTs;
      const targetInterval = idleMs > 120_000 ? POLL_IDLE_MS : POLL_ACTIVE_MS;
      if (elapsedPoll >= targetInterval) {
        void this.pollRemote();
      }
    }, 15_000);

    void this.bootstrapSession();
  }

  private async bootstrapSession(): Promise<void> {
    const urlLoginCode = consumeLoginUrlParam();
    if (urlLoginCode) {
      try {
        const acct = await loginAccountApi(urlLoginCode);
        await this.activateAccountSession(acct);
        this.bridge().showToast(`Masuk sebagai ${acct.username}`);
        return;
      } catch (err) {
        this.showLandingGate();
        this.bridge().showToast(err instanceof Error ? err.message : 'Login link tidak valid.');
        return;
      }
    }

    const storedCode = getStoredAccountCode();
    if (!storedCode) {
      this.showLandingGate();
      return;
    }

    // Optimistically apply cached account snapshot for instant startup, then verify live against cloud
    const cached = getCachedAccount();
    if (cached && cached.credentialCode === storedCode) {
      await this.activateAccountSession(cached, { syncState: 'syncing', instant: true });
    }

    try {
      const res = await pollAccountUpdatesApi(storedCode, 0);
      this.lastPollTs = Date.now();
      if (res.account) {
        if (this.account && this.account.credentialCode === res.account.credentialCode) {
          this.mergeRemoteIntoActiveSession(res.account);
          this.setSyncVisualState('live');
        } else {
          await this.activateAccountSession(res.account, { syncState: 'live', instant: true });
        }
      } else if (!this.account) {
        clearStoredAccount();
        this.showLandingGate();
      } else {
        this.setSyncVisualState('live');
      }
    } catch {
      if (!this.account) {
        clearStoredAccount();
        this.showLandingGate();
      } else {
        this.setSyncVisualState('offline');
      }
    }
  }

  private showLandingGate(): void {
    this.closeModalFn?.();
    this.closeModalFn = null;
    this.updateHeaderIndicators();

    if (this.closeGateFn) return;
    const pol = document.documentElement.getAttribute('data-polarity') === 'dark' ? 'dark' : 'light';
    this.closeGateFn = mountAuthLandingGate({
      initialPolarity: pol,
      onTogglePolarity: () => this.bridge().togglePolarityFromGate(),
      onCreateAccount: async (username, adminPasscode) => {
        const initStore = this.bridge().defaultStore() ?? defaultSkillLabStore(username);
        const gatePol = document.documentElement.getAttribute('data-polarity') === 'dark' ? 'dark' : 'light';
        initStore.polarity = gatePol;
        initStore.profile.name = username.trim().slice(0, 48);
        return createAccountApi(username, {
          adminPasscode,
          store: initStore,
        });
      },
      onLoginWithCode: async (code) => loginAccountApi(code),
      onEnterStudio: (acc) => {
        void this.activateAccountSession(acc, { syncState: 'live', instant: false });
      },
    });
    // Gently pre-warm studio dataset after landing UI renders smoothly
    window.setTimeout(() => this.bridge().preload?.(), 180);
  }

  private async activateAccountSession(
    acct: UserAccountRecord,
    opts?: { syncState?: SyncVisualState; instant?: boolean },
  ): Promise<void> {
    this.closeGateFn?.();
    this.closeGateFn = null;

    this.account = acct;
    this.syncState = opts?.syncState ?? 'live';
    this.pendingDeltaSeconds = 0;
    this.pendingAttemptsDelta = 0;
    this.pendingPassedDelta = 0;
    this.pendingStepsDelta = 0;
    this.pendingStoreDirty = false;
    this.pendingReplaceStore = false;

    const hydratedStore = sanitizeSkillLabStore(acct.store, acct.username);
    if (!hydratedStore.profile.name) {
      hydratedStore.profile.name = acct.username;
    }
    this.lastSyncedStoreJson = JSON.stringify(hydratedStore);

    this.bridge().applySyncedStore(hydratedStore, { skipSave: true });
    if (!this.studioEntered) {
      this.studioEntered = true;
      await this.bridge().enterStudioNow({ instant: Boolean(opts?.instant) });
    }
    this.updateHeaderIndicators();
    this.refreshDrawerCloudSection();
  }

  private handleStoreSaved(store: SkillLabStore, opts?: { replaceStore?: boolean }): void {
    if (!this.account) return;
    const sanitized = sanitizeSkillLabStore(store, this.account.username);
    const nextJson = JSON.stringify(sanitized);
    if (!opts?.replaceStore && nextJson === this.lastSyncedStoreJson) {
      return;
    }

    this.pendingStoreDirty = true;
    if (opts?.replaceStore) this.pendingReplaceStore = true;

    const prevPol = this.account.store?.polarity;
    const prevScale = this.account.store?.readScale;
    const prevHome = this.account.store?.homeView;
    const prefChanged =
      sanitized.polarity !== prevPol ||
      sanitized.readScale !== prevScale ||
      sanitized.homeView !== prevHome;

    // Keep cloud username synced if edited inside Profil & Progres form
    if (sanitized.profile.name && sanitized.profile.name !== this.account.username) {
      this.account.username = sanitized.profile.name.slice(0, 40);
    }
    this.account.store = sanitized;
    setCachedAccount(this.account);
    this.scheduleSync(opts?.replaceStore || prefChanged ? SYNC_DEBOUNCE_CRITICAL_MS : SYNC_DEBOUNCE_ROUTINE_MS);
  }

  private scheduleSync(delayMs = SYNC_DEBOUNCE_ROUTINE_MS): void {
    if (!this.account) return;
    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
    }
    this.setSyncVisualState('syncing');
    this.syncTimer = window.setTimeout(() => {
      this.syncTimer = null;
      void this.flushSync();
    }, delayMs);
  }

  private onHeartbeatTick(): void {
    if (!this.account || this.closeGateFn) return;
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - this.lastActivityTs > 90_000) return;

    this.pendingDeltaSeconds += Math.round(HEARTBEAT_TICK_MS / 1000);
    if (this.pendingDeltaSeconds >= HEARTBEAT_FLUSH_SECONDS) {
      void this.flushSync();
    }
  }

  private flushPendingWithBeacon(): void {
    if (!this.account || this.closeGateFn) return;
    const hasWork =
      this.pendingStoreDirty ||
      this.pendingReplaceStore ||
      this.pendingDeltaSeconds > 0 ||
      this.pendingAttemptsDelta > 0 ||
      this.pendingPassedDelta > 0 ||
      this.pendingStepsDelta > 0;
    if (!hasWork) return;

    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    const storeRaw = this.pendingStoreDirty || this.pendingReplaceStore ? this.bridge().getStore() : null;
    const sentStore = storeRaw ? sanitizeSkillLabStore(storeRaw, this.account.username) : undefined;
    const sentReplace = this.pendingReplaceStore;
    const sentSec = this.pendingDeltaSeconds;
    const sentAtt = this.pendingAttemptsDelta;
    const sentPass = this.pendingPassedDelta;
    const sentSteps = this.pendingStepsDelta;

    this.pendingStoreDirty = false;
    this.pendingReplaceStore = false;
    this.pendingDeltaSeconds = 0;
    this.pendingAttemptsDelta = 0;
    this.pendingPassedDelta = 0;
    this.pendingStepsDelta = 0;

    if (sentStore) {
      this.lastSyncedStoreJson = JSON.stringify(sentStore);
    }

    flushSyncBeacon({
      credentialCode: this.account.credentialCode,
      username: this.account.username,
      dateKey: getLocalDateKey(),
      ...(sentStore ? { store: sentStore } : {}),
      ...(sentReplace ? { replaceStore: true } : {}),
      ...(sentSec > 0 ? { deltaSeconds: sentSec } : {}),
      ...(sentAtt > 0 ? { attemptsDelta: sentAtt } : {}),
      ...(sentPass > 0 ? { passedDelta: sentPass } : {}),
      ...(sentSteps > 0 ? { stepsDelta: sentSteps } : {}),
    });
  }

  private async flushSync(): Promise<UserAccountRecord | null> {
    if (!this.account) return null;
    if (this.syncInFlight) {
      this.syncRescheduled = true;
      return this.account;
    }

    const hasWork =
      this.pendingStoreDirty ||
      this.pendingReplaceStore ||
      this.pendingDeltaSeconds > 0 ||
      this.pendingAttemptsDelta > 0 ||
      this.pendingPassedDelta > 0 ||
      this.pendingStepsDelta > 0;
    if (!hasWork) {
      this.setSyncVisualState('live');
      return this.account;
    }

    const sentStoreDirty = this.pendingStoreDirty;
    const sentReplace = this.pendingReplaceStore;
    const sentSec = this.pendingDeltaSeconds;
    const sentAtt = this.pendingAttemptsDelta;
    const sentPass = this.pendingPassedDelta;
    const sentSteps = this.pendingStepsDelta;

    this.pendingStoreDirty = false;
    this.pendingReplaceStore = false;
    this.pendingDeltaSeconds = 0;
    this.pendingAttemptsDelta = 0;
    this.pendingPassedDelta = 0;
    this.pendingStepsDelta = 0;

    this.syncInFlight = true;
    this.setSyncVisualState('syncing');
    try {
      const storeRaw = sentStoreDirty || sentReplace ? this.bridge().getStore() : null;
      const storeSnapshot = storeRaw ? sanitizeSkillLabStore(storeRaw, this.account.username) : undefined;
      const storeJson = storeSnapshot ? JSON.stringify(storeSnapshot) : '';
      const includeStore = Boolean(storeSnapshot && (sentReplace || storeJson !== this.lastSyncedStoreJson));
      const updated = await syncAccountApi({
        credentialCode: this.account.credentialCode,
        username: this.account.username,
        dateKey: getLocalDateKey(),
        ...(includeStore && storeSnapshot ? { store: storeSnapshot } : {}),
        ...(sentReplace ? { replaceStore: true } : {}),
        ...(sentSec > 0 ? { deltaSeconds: sentSec } : {}),
        ...(sentAtt > 0 ? { attemptsDelta: sentAtt } : {}),
        ...(sentPass > 0 ? { passedDelta: sentPass } : {}),
        ...(sentSteps > 0 ? { stepsDelta: sentSteps } : {}),
      });
      if (storeJson) this.lastSyncedStoreJson = storeJson;
      this.account = updated;
      this.setSyncVisualState('live');
      return updated;
    } catch {
      if (sentStoreDirty) this.pendingStoreDirty = true;
      if (sentReplace) this.pendingReplaceStore = true;
      this.pendingDeltaSeconds += sentSec;
      this.pendingAttemptsDelta += sentAtt;
      this.pendingPassedDelta += sentPass;
      this.pendingStepsDelta += sentSteps;
      this.setSyncVisualState('offline');
      return null;
    } finally {
      this.syncInFlight = false;
      if (this.syncRescheduled) {
        this.syncRescheduled = false;
        this.scheduleSync(SYNC_DEBOUNCE_CRITICAL_MS);
      }
    }
  }

  private mergeRemoteIntoActiveSession(remoteAcct: UserAccountRecord): void {
    if (!this.account) return;
    const localStore = this.bridge().getStore() ?? defaultSkillLabStore(remoteAcct.username);
    const remoteStore = sanitizeSkillLabStore(remoteAcct.store, remoteAcct.username);
    const merged = mergeSkillLabStores(localStore, remoteStore);
    if (!merged.profile.name && remoteAcct.username) {
      merged.profile.name = remoteAcct.username;
    }
    this.account = remoteAcct;
    this.lastSyncedStoreJson = JSON.stringify(merged);
    this.bridge().applySyncedStore(merged, { skipSave: true });
    this.updateHeaderIndicators();
    this.refreshDrawerCloudSection();
  }

  private async pollRemote(): Promise<void> {
    if (!this.account || this.pollInFlight || this.syncInFlight || this.closeGateFn) return;
    if (this.pendingStoreDirty || this.pendingReplaceStore) return;
    if (document.visibilityState !== 'visible') return;

    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

    this.pollInFlight = true;
    this.lastPollTs = Date.now();
    try {
      const res = await pollAccountUpdatesApi(this.account.credentialCode, this.account.updatedAt);
      // Do not clobber local state if user interacted/toggled while network poll was in flight
      if (!this.account || this.syncInFlight || this.pendingStoreDirty || this.pendingReplaceStore || this.closeGateFn) {
        return;
      }
      if (res.changed && res.account) {
        this.mergeRemoteIntoActiveSession(res.account);
      }
      this.setSyncVisualState('live');
    } catch {
      this.setSyncVisualState('offline');
    } finally {
      this.pollInFlight = false;
    }
  }

  private setSyncVisualState(next: SyncVisualState): void {
    this.syncState = next;
    this.updateHeaderIndicators();
    if (document.getElementById('drawerSheet')?.classList.contains('is-open')) {
      this.refreshDrawerCloudSection();
    }
  }

  private updateHeaderIndicators(): void {
    const profBtn = document.getElementById('profileBtn');
    const adminBtn = document.getElementById('slAdminBtn');
    if (profBtn) {
      profBtn.setAttribute('data-sync', this.account ? this.syncState : 'offline');
    }
    if (adminBtn) {
      adminBtn.classList.toggle('sl-hidden', !this.account || this.account.role !== 'admin');
    }
  }

  private refreshDrawerCloudSection(): void {
    const mount = document.getElementById('slCloudMount');
    if (!mount || !this.account) return;
    renderDrawerCloudSection(mount, this.account, this.syncState, {
      onOpenAccountModal: () => this.openAccountDialog(),
      onOpenAdminModal: () => this.openAdminDialog(),
    });
  }

  private openAccountDialog(): void {
    if (!this.account) {
      this.showLandingGate();
      return;
    }
    this.closeModalFn?.();
    this.closeModalFn = openAccountModal({
      account: this.account,
      syncState: this.syncState,
      onUpdateUsername: async (nextName) => {
        if (!this.account) throw new Error('Belum login.');
        const curStore = sanitizeSkillLabStore(
          this.bridge().getStore() ?? this.account.store,
          nextName,
        );
        curStore.profile.name = nextName.slice(0, 48);
        const updated = await syncAccountApi({
          credentialCode: this.account.credentialCode,
          username: nextName,
          store: curStore,
        });
        this.account = updated;
        const syncedStore = sanitizeSkillLabStore(updated.store, updated.username);
        this.lastSyncedStoreJson = JSON.stringify(syncedStore);
        this.bridge().applySyncedStore(syncedStore, {
          skipSave: true,
        });
        this.updateHeaderIndicators();
        this.refreshDrawerCloudSection();
        this.bridge().showToast(`Nama diperbarui ke ${updated.username}`);
        return updated;
      },
      onElevateAdmin: async (passcode) => {
        if (!this.account) throw new Error('Belum login.');
        const elevated = await elevateAccountApi(this.account.credentialCode, passcode);
        this.account = elevated;
        this.updateHeaderIndicators();
        this.refreshDrawerCloudSection();
        this.bridge().showToast('Berhasil naik tingkat ke Admin!');
        return elevated;
      },
      onForceSync: async () => {
        this.pendingStoreDirty = true;
        return this.flushSync();
      },
      onLogout: () => {
        clearStoredAccount();
        this.account = null;
        this.studioEntered = false;
        this.pendingStoreDirty = false;
        this.pendingReplaceStore = false;
        this.pendingDeltaSeconds = 0;
        this.pendingAttemptsDelta = 0;
        this.pendingPassedDelta = 0;
        this.pendingStepsDelta = 0;
        this.bridge().resetForLogout();
        this.showLandingGate();
      },
      onClose: () => {
        this.closeModalFn = null;
      },
    });
  }

  private openAdminDialog(): void {
    if (!this.account || this.account.role !== 'admin') {
      this.bridge().showToast('Aktifkan mode Admin terlebih dahulu di Akun.');
      return;
    }
    const adminCred = this.account.credentialCode;
    const currentUid = this.account.uid;
    this.closeModalFn?.();
    this.closeModalFn = openAdminDashboardModal({
      loadUsers: () => fetchAdminUsersApi(adminCred, undefined, getLocalDateKey()),
      currentUid,
      onClose: () => {
        this.closeModalFn = null;
      },
    });
  }
}

const ctrl = new SkillLabCloudController();
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => ctrl.init(), { once: true });
} else {
  ctrl.init();
}
