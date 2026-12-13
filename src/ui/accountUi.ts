import type { AdminUserSummary, DailyActivityRecord, UserAccountRecord } from '../types';
import {
  buildCredentialLoginUrl,
  decodeCredentialQr,
  encodeCredentialQr,
  formatStudyDuration,
  getLocalDateKey,
  sumDailyActivity,
} from '../accountClient';

export type SyncVisualState = 'offline' | 'syncing' | 'live';

export interface AuthGateCallbacks {
  initialPolarity: 'light' | 'dark';
  onTogglePolarity: () => 'light' | 'dark';
  onCreateAccount: (username: string, adminPasscode?: string) => Promise<UserAccountRecord>;
  onLoginWithCode: (code: string) => Promise<UserAccountRecord>;
  onEnterStudio: (account: UserAccountRecord) => void;
}

export interface AccountModalCallbacks {
  account: UserAccountRecord;
  syncState: SyncVisualState;
  onUpdateUsername: (username: string) => Promise<UserAccountRecord>;
  onElevateAdmin: (passcode: string) => Promise<UserAccountRecord>;
  onForceSync: () => Promise<UserAccountRecord | null>;
  onLogout: () => void;
  onClose: () => void;
}

export interface AdminDashboardCallbacks {
  loadUsers: () => Promise<AdminUserSummary[]>;
  currentUid: string;
  onClose: () => void;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue?: string }>>;
}

const ICONS = {
  user: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.5" r="3.6"/><path d="M5.2 19.2a6.8 6.8 0 0 1 13.6 0"/></svg>',
  shield: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z"/></svg>',
  qr: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v3M17 20h4v-3"/></svg>',
  camera: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h4l2-2h4l2 2h4v12H4z"/><circle cx="12" cy="13" r="3.2"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>',
  lock: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
  edit: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
};

const EMPTY_ACTIVITY: DailyActivityRecord = {
  studySeconds: 0,
  attemptsCount: 0,
  passedCount: 0,
  stepsCount: 0,
};

function esc(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getRecentSevenDays(todayKey: string): Array<{ key: string; shortDay: string; isToday: boolean }> {
  const weekdays = ['M', 'S', 'S', 'R', 'K', 'J', 'S'];
  const base = new Date();
  const days: Array<{ key: string; shortDay: string; isToday: boolean }> = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset);
    days.push({
      key: offset === 0 ? todayKey : toLocalDateKey(dt),
      shortDay: weekdays[dt.getDay()],
      isToday: offset === 0,
    });
  }
  return days;
}

async function renderQrCanvas(canvas: HTMLCanvasElement | null, text: string): Promise<void> {
  if (!canvas) return;
  try {
    const QRCode = await import('qrcode');
    await QRCode.toCanvas(canvas, text, {
      width: 172,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#301B1B', light: '#FDFAF5' },
    });
  } catch {
    // Canvas detached
  }
}

async function decodeQrFromImageFile(file: File): Promise<string | null> {
  const [{ default: jsQR }, bitmap] = await Promise.all([
    import('jsqr'),
    createImageBitmap(file),
  ]);
  const cvs = document.createElement('canvas');
  cvs.width = bitmap.width;
  cvs.height = bitmap.height;
  const ctx = cvs.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Canvas tidak tersedia');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const imgData = ctx.getImageData(0, 0, cvs.width, cvs.height);
  const decoded = jsQR(imgData.data, cvs.width, cvs.height);
  return decoded?.data ?? null;
}

function startQrCameraHelper(
  videoEl: HTMLVideoElement,
  statusEl: HTMLElement | null,
  onDetected: (raw: string) => void,
): { stop: () => void } {
  let active = true;
  let stream: MediaStream | null = null;
  let rafId: number | null = null;

  const stop = () => {
    active = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
  };

  if (!navigator.mediaDevices?.getUserMedia) {
    if (statusEl) statusEl.textContent = 'Kamera tidak tersedia. Unggah gambar QR atau tempel kode.';
    return { stop };
  }

  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (!active) {
        stop();
        return;
      }
      videoEl.srcObject = stream;
      await videoEl.play();
      if (statusEl) statusEl.textContent = 'Arahkan kamera ke QR akun SKILLLABPUSHER...';

      const [{ default: jsQR }] = await Promise.all([import('jsqr')]);
      const BD = (
        window as unknown as {
          BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
        }
      ).BarcodeDetector;
      const detector = BD ? new BD({ formats: ['qr_code'] }) : null;

      const workCanvas = document.createElement('canvas');
      const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
      let lastCheck = 0;

      const tick = async (ts: number) => {
        if (!active || !videoEl.isConnected) return;
        if (ts - lastCheck >= 140 && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && ctx) {
          lastCheck = ts;
          workCanvas.width = videoEl.videoWidth;
          workCanvas.height = videoEl.videoHeight;
          ctx.drawImage(videoEl, 0, 0, workCanvas.width, workCanvas.height);

          let found: string | null = null;
          if (detector) {
            try {
              const hits = await detector.detect(workCanvas);
              if (hits[0]?.rawValue) found = hits[0].rawValue;
            } catch {
              // Fallback to jsQR
            }
          }
          if (!found) {
            const imgData = ctx.getImageData(0, 0, workCanvas.width, workCanvas.height);
            const hit = jsQR(imgData.data, workCanvas.width, workCanvas.height);
            if (hit?.data) found = hit.data;
          }
          if (found) {
            onDetected(found);
            return;
          }
        }
        rafId = requestAnimationFrame((t) => void tick(t));
      };

      rafId = requestAnimationFrame((t) => void tick(t));
    } catch {
      if (statusEl) {
        statusEl.textContent = 'Akses kamera ditolak. Unggah screenshot QR atau tempel kode kredensial.';
      }
      stop();
    }
  })();

  return { stop };
}

function formatLastActive(ts: number): string {
  if (!ts) return 'Belum pernah';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Baru saja';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m lalu`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}j lalu`;
  const days = Math.floor(hrs / 24);
  return `${days}h lalu`;
}

/* ==========================================================================
   1. LANDING PAGE ACCOUNT GATE (Required before entering Studio)
   ========================================================================== */
export function mountAuthLandingGate(callbacks: AuthGateCallbacks): () => void {
  const existing = document.getElementById('sl-auth-gate');
  if (existing) existing.remove();

  const root = document.createElement('section');
  root.id = 'sl-auth-gate';
  root.className = 'sl-auth-gate';
  root.setAttribute('aria-label', 'Akun Cloud SKILLLABPUSHER OSCE Studio');
  document.body.appendChild(root);

  let activeTab: 'create' | 'login' = 'create';
  let useAdminPass = false;
  let draftName = '';
  let draftAdminPass = '';
  let draftLoginCode = '';
  let errorMsg = '';
  let busy = false;
  let createdAccount: UserAccountRecord | null = null;
  let showScanner = false;
  let camStop: (() => void) | null = null;
  let polarity = callbacks.initialPolarity;

  const stopCam = () => {
    camStop?.();
    camStop = null;
  };

  const renderCreatedStage = (acc: UserAccountRecord) => `
    <div class="sl-cred-ready">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div>
          <span class="sl-sync-chip is-live"><span class="sl-sync-dot"></span><span>Akun Cloud Siap</span></span>
          <h2 style="font-size:20px;font-weight:800;margin-top:8px;letter-spacing:-0.02em;">Selamat datang, ${esc(acc.username)}</h2>
        </div>
        ${acc.role === 'admin' ? `<span class="tag tag--solid">Admin</span>` : ''}
      </div>

      <p style="font-size:12.5px;color:var(--ink-muted);line-height:1.5;">
        Simpan kode kredensial atau QR ini untuk masuk instan dari HP/laptop lain kapan saja. Progres 15 stasiun OSCE kamu tersimpan aman di cloud repo privat.
      </p>

      <div class="sl-code-row">
        <code class="sl-code-chip" id="sl-gate-cred-code">${esc(acc.credentialCode)}</code>
        <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-gate-copy-code">Salin Kode</button>
      </div>

      <div class="sl-qr-box">
        <div class="sl-qr-canvas-wrap">
          <canvas id="sl-gate-qr-canvas"></canvas>
        </div>
        <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-gate-copy-link" style="width:100%;">
          ${ICONS.qr}<span>Salin Link Login Instan</span>
        </button>
      </div>

      <button type="button" class="sl-btn-solid" id="sl-gate-enter-studio" style="width:100%;">
        <span>Masuk ke OSCE Studio →</span>
      </button>
    </div>
  `;

  const renderForms = () => `
    <div class="sl-auth-tabs" role="tablist">
      <button type="button" class="sl-auth-tab ${activeTab === 'create' ? 'is-active' : ''}" id="sl-gate-tab-create">Buat Akun Cloud</button>
      <button type="button" class="sl-auth-tab ${activeTab === 'login' ? 'is-active' : ''}" id="sl-gate-tab-login">Login · Kode / QR</button>
    </div>

    ${errorMsg ? `<div class="sl-error-box" role="alert">${esc(errorMsg)}</div>` : ''}

    ${
      activeTab === 'create'
        ? `<form id="sl-gate-create-form" class="sl-form-stack">
            <div class="sl-field">
              <label for="sl-gate-username">Nama Lengkap / Panggilan</label>
              <input class="sl-input" id="sl-gate-username" type="text" value="${esc(draftName)}" placeholder="Mis. dr. Nadia Putri" maxlength="40" autocomplete="name" />
            </div>

            <label class="sl-check-row">
              <input type="checkbox" id="sl-gate-admin-toggle" ${useAdminPass ? 'checked' : ''} />
              <span>Saya punya Admin Passcode</span>
            </label>

            ${
              useAdminPass
                ? `<div class="sl-field">
                    <label for="sl-gate-admin-pass">Admin Passcode</label>
                    <input class="sl-input" id="sl-gate-admin-pass" type="password" value="${esc(draftAdminPass)}" placeholder="Masukkan passcode admin..." autocomplete="current-password" />
                  </div>`
                : ''
            }

            <div class="sl-info-note">
              Membuat akun modular pribadi di cloud repo privat & menghasilkan kode <code>SLP-XXXX-XXXX-XXXX</code> + QR login lintas perangkat secara real-time.
            </div>

            <button type="submit" class="sl-btn-solid" id="sl-gate-create-btn" ${busy ? 'disabled' : ''}>
              ${busy ? 'Membuat Akun Cloud...' : 'Generate Akun & Mulai Studio'}
            </button>
          </form>`
        : `<div class="sl-form-stack">
            <form id="sl-gate-login-form" class="sl-form-stack">
              <div class="sl-field">
                <label for="sl-gate-login-code">Kode Kredensial atau Link Login</label>
                <div class="sl-inline-row">
                  <input class="sl-input" id="sl-gate-login-code" type="text" value="${esc(draftLoginCode)}" placeholder="SLP-XXXX-XXXX-XXXX atau URL QR" autocomplete="off" />
                  <button type="submit" class="sl-btn-solid" id="sl-gate-login-btn" ${busy ? 'disabled' : ''}>
                    ${busy ? 'Masuk...' : 'Masuk'}
                  </button>
                </div>
              </div>
            </form>

            <div class="sl-qr-box">
              ${
                showScanner
                  ? `<div class="sl-scanner-box">
                      <video id="sl-gate-qr-video" playsinline muted></video>
                      <div class="sl-scanner-reticle"></div>
                    </div>`
                  : ''
              }
              <div id="sl-gate-scan-status" style="font-size:12px;font-weight:600;color:var(--ink-muted);text-align:center;">
                ${showScanner ? 'Menyiapkan kamera...' : 'Scan QR dari perangkat yang sudah login atau unggah screenshot QR.'}
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
                <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-gate-scan-btn" ${busy ? 'disabled' : ''}>
                  ${ICONS.camera}<span>${showScanner ? 'Scan Ulang' : 'Scan QR Kamera'}</span>
                </button>
                <label class="sl-btn-outline sl-btn-sm" style="cursor:pointer;">
                  <span>Unggah Gambar QR</span>
                  <input type="file" id="sl-gate-qr-file" accept="image/*" hidden />
                </label>
              </div>
            </div>
          </div>`
    }
  `;

  const render = () => {
    root.innerHTML = `
      <header class="sl-auth-topbar">
        <div class="sl-auth-brand">
          <span class="sl-auth-mark">SL</span>
          <div class="sl-auth-brand-text">
            <strong>SKILLLABPUSHER</strong>
            <span>OSCE Studio · SL 1.1 – SL 1.15</span>
          </div>
        </div>
        <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-gate-theme-btn">
          <span>${polarity === 'dark' ? 'Mode Terang' : 'Mode Gelap'}</span>
        </button>
      </header>

      <div class="sl-auth-shell">
        <div class="sl-auth-hero">
          <span class="sl-auth-kicker">Cloud Account · Multi-Device Sync</span>
          <h1 class="sl-auth-title">Kuasai 15 Stasiun OSCE dalam Satu Studio Cloud.</h1>
          <p class="sl-auth-lead">
            Latihan terstruktur dari Anamnesis hingga Antropometri Anak: Alur Mental, Drill Urutan, Nilai Normal, Simulator Alat, Borang OSCE Timer, dan SkillLab Wrapped — tersinkron real-time ke akun pribadimu.
          </p>

          <div class="sl-auth-stats">
            <div class="sl-auth-stat">
              <strong class="num">15</strong>
              <span>Stasiun SL 1.1–1.15</span>
            </div>
            <div class="sl-auth-stat">
              <strong class="num">5 Mode</strong>
              <span>Alur · Urut · Alat · Borang</span>
            </div>
            <div class="sl-auth-stat">
              <strong class="num">Real-Time</strong>
              <span>Cloud Repo Sync &amp; QR</span>
            </div>
          </div>

          <div class="sl-auth-pillars">
            <div class="sl-auth-pillar"><span class="sl-auth-pillar-dot">1</span><span>Tanpa simpan lokal pasif — seluruh progres, skor borang, miss log &amp; roadmap aman di cloud.</span></div>
            <div class="sl-auth-pillar"><span class="sl-auth-pillar-dot">2</span><span>Pindah HP ↔ Laptop dalam hitungan detik pakai kode kredensial atau scan QR ala WhatsApp Web.</span></div>
          </div>
        </div>

        <div class="sl-auth-card">
          ${createdAccount ? renderCreatedStage(createdAccount) : renderForms()}
        </div>
      </div>
    `;

    root.querySelector('#sl-gate-theme-btn')?.addEventListener('click', () => {
      polarity = callbacks.onTogglePolarity();
      render();
    });

    if (createdAccount) {
      const acc = createdAccount;
      void renderQrCanvas(root.querySelector('#sl-gate-qr-canvas'), encodeCredentialQr(acc.credentialCode));
      root.querySelector('#sl-gate-copy-code')?.addEventListener('click', async (ev) => {
        await navigator.clipboard.writeText(acc.credentialCode).catch(() => {});
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.textContent = 'Tersalin!';
        window.setTimeout(() => {
          btn.textContent = 'Salin Kode';
        }, 1400);
      });
      root.querySelector('#sl-gate-copy-link')?.addEventListener('click', async (ev) => {
        await navigator.clipboard.writeText(buildCredentialLoginUrl(acc.credentialCode)).catch(() => {});
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.innerHTML = `${ICONS.qr}<span>Link Tersalin!</span>`;
      });
      root.querySelector('#sl-gate-enter-studio')?.addEventListener('click', () => {
        stopCam();
        callbacks.onEnterStudio(acc);
      });
      return;
    }

    const userInp = root.querySelector<HTMLInputElement>('#sl-gate-username');
    const passInp = root.querySelector<HTMLInputElement>('#sl-gate-admin-pass');
    const loginInp = root.querySelector<HTMLInputElement>('#sl-gate-login-code');

    userInp?.addEventListener('input', () => {
      draftName = userInp.value;
    });
    passInp?.addEventListener('input', () => {
      draftAdminPass = passInp.value;
    });
    loginInp?.addEventListener('input', () => {
      draftLoginCode = loginInp.value;
    });

    root.querySelector('#sl-gate-tab-create')?.addEventListener('click', () => {
      stopCam();
      showScanner = false;
      errorMsg = '';
      activeTab = 'create';
      render();
    });

    root.querySelector('#sl-gate-tab-login')?.addEventListener('click', () => {
      errorMsg = '';
      activeTab = 'login';
      render();
    });

    root.querySelector<HTMLInputElement>('#sl-gate-admin-toggle')?.addEventListener('change', (ev) => {
      useAdminPass = (ev.target as HTMLInputElement).checked;
      render();
    });

    root.querySelector<HTMLFormElement>('#sl-gate-create-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (busy) return;
      const username = (userInp?.value ?? draftName).trim();
      const adminPass = useAdminPass ? (passInp?.value ?? draftAdminPass).trim() : undefined;
      if (username.length < 2) {
        errorMsg = 'Nama minimal 2 karakter.';
        render();
        return;
      }
      if (useAdminPass && !adminPass) {
        errorMsg = 'Masukkan Admin Passcode atau matikan opsi admin.';
        render();
        return;
      }
      busy = true;
      errorMsg = '';
      render();
      try {
        const acc = await callbacks.onCreateAccount(username, adminPass);
        createdAccount = acc;
        busy = false;
        render();
      } catch (err) {
        busy = false;
        errorMsg = err instanceof Error ? err.message : 'Gagal membuat akun.';
        render();
      }
    });

    const handleLogin = async (rawCode: string) => {
      if (busy) return;
      const clean = decodeCredentialQr(rawCode) || rawCode.trim().toUpperCase();
      if (!clean) {
        errorMsg = 'Masukkan kode kredensial terlebih dahulu.';
        render();
        return;
      }
      busy = true;
      errorMsg = '';
      render();
      try {
        const acc = await callbacks.onLoginWithCode(clean);
        stopCam();
        busy = false;
        callbacks.onEnterStudio(acc);
      } catch (err) {
        busy = false;
        errorMsg = err instanceof Error ? err.message : 'Kode kredensial tidak ditemukan atau server offline.';
        render();
      }
    };

    root.querySelector<HTMLFormElement>('#sl-gate-login-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void handleLogin(loginInp?.value ?? draftLoginCode);
    });

    root.querySelector('#sl-gate-scan-btn')?.addEventListener('click', () => {
      stopCam();
      showScanner = true;
      render();
      const video = root.querySelector<HTMLVideoElement>('#sl-gate-qr-video');
      const st = root.querySelector<HTMLElement>('#sl-gate-scan-status');
      if (video) {
        const ctrl = startQrCameraHelper(video, st, (raw) => {
          stopCam();
          draftLoginCode = decodeCredentialQr(raw) ?? raw;
          void handleLogin(raw);
        });
        camStop = ctrl.stop;
      }
    });

    root.querySelector<HTMLInputElement>('#sl-gate-qr-file')?.addEventListener('change', async (ev) => {
      const file = (ev.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const st = root.querySelector<HTMLElement>('#sl-gate-scan-status');
      try {
        const decoded = await decodeQrFromImageFile(file);
        if (!decoded) {
          if (st) st.textContent = 'QR tidak terbaca dari gambar tersebut.';
          return;
        }
        draftLoginCode = decodeCredentialQr(decoded) ?? decoded;
        await handleLogin(decoded);
      } catch (err) {
        if (st) st.textContent = err instanceof Error ? err.message : 'Gagal membaca file QR.';
      }
    });
  };

  render();

  return () => {
    stopCam();
    root.remove();
  };
}

/* ==========================================================================
   2. EMBEDDED CLOUD SYNC CARD INSIDE PROFIL & PROGRES DRAWER
   ========================================================================== */
export function renderDrawerCloudSection(
  mountEl: HTMLElement,
  account: UserAccountRecord,
  syncState: SyncVisualState,
  opts: {
    onOpenAccountModal: () => void;
    onOpenAdminModal: () => void;
  },
): void {
  const todayKey = getLocalDateKey();
  const todayRec = account.dailyActivity[todayKey] ?? EMPTY_ACTIVITY;
  const syncLabel =
    syncState === 'live' ? 'Synced Live' : syncState === 'syncing' ? 'Menyinkronkan...' : 'Offline';

  mountEl.innerHTML = `
    <div class="sl-drawer-cloud-card" aria-label="Status Akun Cloud & Sinkronisasi">
      <div class="sl-drawer-cloud-top">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="sl-sync-chip is-${syncState}"><span class="sl-sync-dot"></span><span>${syncLabel}</span></span>
          <span class="tag">${account.role === 'admin' ? 'Admin' : 'Mahasiswa'}</span>
          <code class="sl-code-chip" style="font-size:11.5px;">${esc(account.credentialCode)}</code>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="pill pill--sm pill--solid" id="sl-drawer-acc-btn">${ICONS.qr}<span>Akun &amp; QR</span></button>
          ${account.role === 'admin' ? `<button type="button" class="pill pill--sm" id="sl-drawer-adm-btn">${ICONS.shield}<span>Admin Panel</span></button>` : ''}
        </div>
      </div>
      <div style="font-size:11.5px;color:var(--ink-muted);display:flex;gap:14px;flex-wrap:wrap;">
        <span>Belajar hari ini: <strong style="color:var(--ink);">${esc(formatStudyDuration(todayRec.studySeconds))}</strong></span>
        <span>Sesi hari ini: <strong style="color:var(--ink);">${todayRec.attemptsCount}x</strong></span>
        <span>Repo cloud: <strong style="color:var(--ink);">Private</strong></span>
      </div>
    </div>
  `;

  mountEl.querySelector('#sl-drawer-acc-btn')?.addEventListener('click', opts.onOpenAccountModal);
  mountEl.querySelector('#sl-drawer-adm-btn')?.addEventListener('click', opts.onOpenAdminModal);
}

/* ==========================================================================
   3. ACCOUNT & LIVE QR MODAL (In-Studio)
   ========================================================================== */
export function openAccountModal(opts: AccountModalCallbacks): () => void {
  const backdrop = document.createElement('div');
  backdrop.className = 'sl-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', 'Akun Cloud & Live Sync');

  const cardEl = document.createElement('div');
  cardEl.className = 'sl-modal-card';
  backdrop.appendChild(cardEl);
  document.body.appendChild(backdrop);

  let current = opts.account;
  let isRenaming = false;
  let draftName = current.username;
  let errorMsg = '';
  let busy = false;

  const render = () => {
    const todayKey = getLocalDateKey();
    const todayRec = current.dailyActivity[todayKey] ?? EMPTY_ACTIVITY;
    const recentDays = getRecentSevenDays(todayKey);
    const maxVal = Math.max(
      1,
      ...recentDays.map((d) => {
        const rec = current.dailyActivity[d.key] ?? EMPTY_ACTIVITY;
        return rec.studySeconds > 0 ? rec.studySeconds : rec.attemptsCount * 45;
      }),
    );

    const syncLabel =
      opts.syncState === 'live' ? 'Synced Live' : opts.syncState === 'syncing' ? 'Syncing...' : 'Offline';

    const masteredStations = Object.values(current.store.bestScores).filter((s) => s >= 80).length;

    cardEl.innerHTML = `
      <div class="sl-modal-head">
        <h2>${ICONS.user}<span>Akun Cloud &amp; Live Sync</span></h2>
        <button type="button" class="pill pill--sm" id="sl-acc-close">${ICONS.close}</button>
      </div>
      <div class="sl-modal-body">
        ${errorMsg ? `<div class="sl-error-box" role="alert">${esc(errorMsg)}</div>` : ''}

        <div class="sl-acc-banner">
          <div class="sl-acc-ident">
            <div class="sl-acc-avatar">${esc((current.username || 'U').slice(0, 1))}</div>
            <div style="min-width:0;flex:1;">
              ${
                isRenaming
                  ? `<form id="sl-acc-rename-form" class="sl-inline-row">
                      <input class="sl-input" id="sl-acc-rename-in" type="text" value="${esc(draftName)}" maxlength="40" />
                      <button type="submit" class="sl-btn-solid sl-btn-sm" ${busy ? 'disabled' : ''}>Simpan</button>
                      <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-acc-rename-cancel">Batal</button>
                    </form>`
                  : `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <strong id="sl-acc-name-disp" style="font-size:15.5px;">${esc(current.username)}</strong>
                      <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-acc-rename-btn">
                        ${ICONS.edit}<span>Ubah Nama</span>
                      </button>
                    </div>`
              }
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="tag ${current.role === 'admin' ? 'tag--solid' : ''}">${current.role === 'admin' ? 'Admin' : 'Mahasiswa'}</span>
            <span class="sl-sync-chip is-${opts.syncState}"><span class="sl-sync-dot"></span><span>${syncLabel}</span></span>
          </div>
        </div>

        <div class="sl-acc-grid">
          <div class="sl-panel-card">
            <div class="sl-panel-title">Hubungkan Perangkat Lain</div>
            <div class="sl-code-row">
              <code class="sl-code-chip" id="sl-acc-cred-code">${esc(current.credentialCode)}</code>
              <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-acc-copy-code">Salin</button>
            </div>
            <div class="sl-qr-box" style="padding:10px;">
              <div class="sl-qr-canvas-wrap">
                <canvas id="sl-acc-qr-canvas"></canvas>
              </div>
              <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-acc-copy-link" style="width:100%;">
                ${ICONS.qr}<span>Salin Link Login Instan</span>
              </button>
            </div>
          </div>

          <div class="sl-panel-card">
            <div class="sl-panel-title">Aktivitas Hari Ini &amp; 7 Hari</div>
            <div class="sl-stat-pair">
              <div class="sl-stat-mini">
                <strong class="num">${esc(formatStudyDuration(todayRec.studySeconds))}</strong>
                <span>Durasi Hari Ini</span>
              </div>
              <div class="sl-stat-mini">
                <strong class="num">${todayRec.attemptsCount}</strong>
                <span>Borang / Latihan Hari Ini</span>
              </div>
            </div>

            <div class="sl-bars-wrap" aria-label="Grafik belajar 7 hari">
              ${recentDays
                .map((d) => {
                  const rec = current.dailyActivity[d.key] ?? EMPTY_ACTIVITY;
                  const val = rec.studySeconds > 0 ? rec.studySeconds : rec.attemptsCount * 45;
                  const pct = val > 0 ? Math.max(12, Math.round((val / maxVal) * 100)) : 6;
                  const tip = `${d.key}: ${formatStudyDuration(rec.studySeconds)} · ${rec.attemptsCount} latihan`;
                  return `
                    <div class="sl-bar-col ${d.isToday ? 'is-today' : ''}" title="${esc(tip)}">
                      <div class="sl-bar-track"><div class="sl-bar-fill" style="height:${pct}%;"></div></div>
                      <span class="sl-bar-day">${d.shortDay}</span>
                    </div>
                  `;
                })
                .join('')}
            </div>

            <div style="font-size:11.5px;color:var(--ink-muted);display:flex;justify-content:space-between;gap:6px;">
              <span>Lulus OSCE: <strong class="num">${masteredStations}/15</strong></span>
              <span>Langkah dibuka: <strong class="num">${current.store.stepsSeen.length}</strong></span>
            </div>
          </div>
        </div>

        ${
          current.role !== 'admin'
            ? `<div class="sl-panel-card">
                <div class="sl-panel-title" style="display:inline-flex;align-items:center;gap:5px;">
                  ${ICONS.lock}<span>Naik Tingkat ke Admin</span>
                </div>
                <form id="sl-acc-elevate-form" class="sl-inline-row">
                  <input class="sl-input" id="sl-acc-elevate-pass" type="password" placeholder="Masukkan passcode admin..." autocomplete="current-password" />
                  <button type="submit" class="sl-btn-solid sl-btn-sm" id="sl-acc-elevate-btn" ${busy ? 'disabled' : ''}>
                    ${busy ? 'Memverifikasi...' : 'Aktifkan Admin'}
                  </button>
                </form>
              </div>`
            : ''
        }
      </div>
      <div class="sl-modal-foot">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-acc-sync-now" ${busy ? 'disabled' : ''}>${ICONS.refresh}<span>Sync Sekarang</span></button>
          <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-acc-logout">Logout</button>
        </div>
        <button type="button" class="sl-btn-solid sl-btn-sm" id="sl-acc-done">Selesai</button>
      </div>
    `;

    cardEl.querySelector('#sl-acc-close')?.addEventListener('click', close);
    cardEl.querySelector('#sl-acc-done')?.addEventListener('click', close);

    cardEl.querySelector('#sl-acc-rename-btn')?.addEventListener('click', () => {
      isRenaming = true;
      draftName = current.username;
      errorMsg = '';
      render();
      cardEl.querySelector<HTMLInputElement>('#sl-acc-rename-in')?.focus();
    });

    cardEl.querySelector('#sl-acc-rename-cancel')?.addEventListener('click', () => {
      isRenaming = false;
      render();
    });

    cardEl.querySelector<HTMLFormElement>('#sl-acc-rename-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (busy) return;
      const next = cardEl.querySelector<HTMLInputElement>('#sl-acc-rename-in')?.value.trim() ?? '';
      if (next.length < 2) {
        errorMsg = 'Nama minimal 2 karakter.';
        render();
        return;
      }
      busy = true;
      errorMsg = '';
      render();
      try {
        current = await opts.onUpdateUsername(next);
        isRenaming = false;
        busy = false;
        render();
      } catch (err) {
        busy = false;
        errorMsg = err instanceof Error ? err.message : 'Gagal mengubah nama.';
        render();
      }
    });

    cardEl.querySelector('#sl-acc-copy-code')?.addEventListener('click', async (ev) => {
      await navigator.clipboard.writeText(current.credentialCode).catch(() => {});
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.textContent = 'Disalin!';
      window.setTimeout(() => {
        btn.textContent = 'Salin';
      }, 1300);
    });

    cardEl.querySelector('#sl-acc-copy-link')?.addEventListener('click', async (ev) => {
      await navigator.clipboard.writeText(buildCredentialLoginUrl(current.credentialCode)).catch(() => {});
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.innerHTML = `${ICONS.qr}<span>Link Disalin!</span>`;
    });

    cardEl.querySelector<HTMLFormElement>('#sl-acc-elevate-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (busy) return;
      const pass = cardEl.querySelector<HTMLInputElement>('#sl-acc-elevate-pass')?.value.trim() ?? '';
      if (!pass) {
        errorMsg = 'Masukkan passcode admin.';
        render();
        return;
      }
      busy = true;
      errorMsg = '';
      render();
      try {
        current = await opts.onElevateAdmin(pass);
        busy = false;
        render();
      } catch (err) {
        busy = false;
        errorMsg = err instanceof Error ? err.message : 'Passcode admin salah.';
        render();
      }
    });

    cardEl.querySelector('#sl-acc-sync-now')?.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      render();
      try {
        const res = await opts.onForceSync();
        if (res) current = res;
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Sinkronisasi gagal.';
      } finally {
        busy = false;
        render();
      }
    });

    cardEl.querySelector('#sl-acc-logout')?.addEventListener('click', () => {
      close();
      opts.onLogout();
    });

    void renderQrCanvas(cardEl.querySelector('#sl-acc-qr-canvas'), encodeCredentialQr(current.credentialCode));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };

  const close = () => {
    window.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
    opts.onClose();
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  window.addEventListener('keydown', onKeyDown);

  render();
  return close;
}

/* ==========================================================================
   4. ADMIN DASHBOARD MODAL (Exact parity with James Anatomy Admin Page)
   ========================================================================== */
export function openAdminDashboardModal(opts: AdminDashboardCallbacks): () => void {
  const backdrop = document.createElement('div');
  backdrop.className = 'sl-modal-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', 'Admin Dashboard SKILLLABPUSHER');

  const cardEl = document.createElement('div');
  cardEl.className = 'sl-modal-card is-wide';
  backdrop.appendChild(cardEl);
  document.body.appendChild(backdrop);

  let users: AdminUserSummary[] = [];
  let loading = true;
  let errorMsg = '';
  let searchQuery = '';
  let filterMode: 'all' | 'admins' | 'active_today' = 'all';
  const expandedUids = new Set<string>();

  const loadData = async () => {
    loading = true;
    errorMsg = '';
    render();
    try {
      users = await opts.loadUsers();
      loading = false;
      render();
    } catch (err) {
      loading = false;
      errorMsg = err instanceof Error ? err.message : 'Gagal memuat data pengguna.';
      render();
    }
  };

  const render = () => {
    const todayKey = getLocalDateKey();
    const totalUsers = users.length;
    const activeToday = users.filter((u) => {
      const td = u.dailyActivity[todayKey];
      return u.todayStudySeconds > 0 || u.todayAttempts > 0 || Boolean(td && (td.studySeconds > 0 || td.attemptsCount > 0));
    }).length;
    const totalStudySecondsAll = users.reduce((acc, u) => acc + u.totalStudySeconds, 0);
    const avgMastered =
      totalUsers > 0
        ? (users.reduce((acc, u) => acc + u.masteredCount, 0) / totalUsers).toFixed(1)
        : '0.0';

    const q = searchQuery.trim().toLowerCase();
    const filtered = users.filter((u) => {
      if (filterMode === 'admins' && u.role !== 'admin') return false;
      if (filterMode === 'active_today' && u.todayStudySeconds <= 0 && u.todayAttempts <= 0) {
        return false;
      }
      if (!q) return true;
      return u.username.toLowerCase().includes(q) || u.uid.toLowerCase().includes(q);
    });

    cardEl.innerHTML = `
      <div class="sl-modal-head">
        <h2>${ICONS.shield}<span>Admin Dashboard — SKILLLABPUSHER Cloud</span></h2>
        <button type="button" class="pill pill--sm" id="sl-adm-close">${ICONS.close}</button>
      </div>
      <div class="sl-modal-body">
        <div class="sl-adm-kpis">
          <div class="sl-adm-kpi">
            <div class="sl-adm-kpi-val num">${totalUsers}</div>
            <div class="sl-adm-kpi-lbl">Total Akun</div>
          </div>
          <div class="sl-adm-kpi">
            <div class="sl-adm-kpi-val num">${activeToday}</div>
            <div class="sl-adm-kpi-lbl">Aktif Hari Ini</div>
          </div>
          <div class="sl-adm-kpi">
            <div class="sl-adm-kpi-val num">${avgMastered} / 15</div>
            <div class="sl-adm-kpi-lbl">Rata-rata Lulus</div>
          </div>
          <div class="sl-adm-kpi">
            <div class="sl-adm-kpi-val num">${esc(formatStudyDuration(totalStudySecondsAll))}</div>
            <div class="sl-adm-kpi-lbl">Total Durasi Belajar</div>
          </div>
        </div>

        <div class="sl-adm-toolbar">
          <input class="sl-input sl-adm-search" id="sl-adm-search" type="search" value="${esc(searchQuery)}" placeholder="Cari nama atau UID..." />
          <div class="seg" role="group" aria-label="Filter pengguna">
            <button type="button" class="${filterMode === 'all' ? 'is-active' : ''}" data-adm-filter="all">Semua</button>
            <button type="button" class="${filterMode === 'admins' ? 'is-active' : ''}" data-adm-filter="admins">Admin</button>
            <button type="button" class="${filterMode === 'active_today' ? 'is-active' : ''}" data-adm-filter="active_today">Hari Ini</button>
          </div>
          <button type="button" class="sl-btn-outline sl-btn-sm" id="sl-adm-refresh" ${loading ? 'disabled' : ''}>
            ${ICONS.refresh}<span>${loading ? 'Memuat...' : 'Segarkan'}</span>
          </button>
        </div>

        ${errorMsg ? `<div class="sl-error-box">${esc(errorMsg)}</div>` : ''}

        ${
          loading && users.length === 0
            ? `<div class="sl-info-note" style="text-align:center;padding:24px;">Memuat akun dari repositori privat GitHub...</div>`
            : filtered.length === 0
              ? `<div class="sl-info-note" style="text-align:center;padding:24px;">Tidak ada akun yang cocok dengan filter.</div>`
              : `<div class="sl-adm-list">
                  ${filtered
                    .map((u) => {
                      const isExp = expandedUids.has(u.uid);
                      const isSelf = u.uid === opts.currentUid;
                      const mPct = Math.round((u.masteredCount / 15) * 100);
                      const pPct = Math.round((u.practicedCount / 15) * 100);
                      const dailyEntries = Object.entries(u.dailyActivity)
                        .sort((a, b) => b[0].localeCompare(a[0]))
                        .slice(0, 7);

                      return `
                        <div class="sl-adm-user-card ${isExp ? 'is-expanded' : ''}">
                          <button type="button" class="sl-adm-user-btn" data-adm-toggle="${esc(u.uid)}" aria-expanded="${isExp}">
                            <div class="sl-adm-user-top">
                              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                <strong style="font-size:14.5px;">${esc(u.username)}</strong>
                                <span class="tag ${u.role === 'admin' ? 'tag--solid' : ''}">${u.role === 'admin' ? 'Admin' : 'Mahasiswa'}</span>
                                ${isSelf ? `<span class="tag">Anda</span>` : ''}
                              </div>
                              <span class="num" style="font-size:11.5px;color:var(--ink-muted);">
                                ${esc(formatLastActive(u.lastActiveAt))} · <code>${esc(u.uid)}</code>
                              </span>
                            </div>

                            <div class="sl-adm-metrics">
                              <div class="sl-adm-metric">
                                <strong class="num">${esc(formatStudyDuration(u.todayStudySeconds))}</strong>
                                <span>Belajar Hari Ini</span>
                              </div>
                              <div class="sl-adm-metric">
                                <strong class="num">${esc(formatStudyDuration(u.totalStudySeconds))}</strong>
                                <span>Total Belajar</span>
                              </div>
                              <div class="sl-adm-metric">
                                <strong class="num">${u.totalAttempts}</strong>
                                <span>Total Percobaan</span>
                              </div>
                              <div class="sl-adm-metric">
                                <strong class="num">${u.stepsSeenCount} / ${u.missCount}</strong>
                                <span>Langkah / Miss</span>
                              </div>
                            </div>

                            <div style="display:flex;flex-direction:column;gap:4px;">
                              <div class="sl-adm-prog-bar">
                                <div style="width:${mPct}%;background:#22c55e;"></div>
                                <div style="width:${pPct}%;background:#f59e0b;"></div>
                              </div>
                              <div style="display:flex;justify-content:space-between;font-size:10.5px;font-weight:600;color:var(--ink-muted);">
                                <span>Lulus (&ge;80%): <strong style="color:var(--ink);">${u.masteredCount}/15</strong> · Berlatih: ${u.practicedCount}</span>
                                <span>Hari Roadmap: ${u.doneDaysCount} · ${isExp ? 'Tutup ▲' : 'Rincian 7-Hari ▼'}</span>
                              </div>
                            </div>
                          </button>

                          ${
                            isExp
                              ? `<div class="sl-adm-history">
                                  <div style="font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-muted);">Riwayat Aktivitas Harian</div>
                                  ${
                                    dailyEntries.length === 0
                                      ? `<div style="font-size:12px;color:var(--ink-muted);">Belum ada catatan sesi harian.</div>`
                                      : dailyEntries
                                          .map(([dKey, d]) => `
                                            <div class="sl-adm-hist-row">
                                              <strong class="num">${esc(dKey)}</strong>
                                              <span>${esc(formatStudyDuration(d.studySeconds))} · ${d.attemptsCount} borang/latihan</span>
                                              <span class="num" style="color:var(--ink-muted);">${d.passedCount} lulus · ${d.stepsCount} langkah</span>
                                            </div>
                                          `)
                                          .join('')
                                  }
                                </div>`
                              : ''
                          }
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
        }
      </div>
      <div class="sl-modal-foot">
        <span style="font-size:11.5px;color:var(--ink-muted);">Menampilkan ${filtered.length} dari ${totalUsers} akun cloud (alchemist4real/skilllabpusher-accounts)</span>
        <button type="button" class="sl-btn-solid sl-btn-sm" id="sl-adm-done">Selesai</button>
      </div>
    `;

    cardEl.querySelector('#sl-adm-close')?.addEventListener('click', close);
    cardEl.querySelector('#sl-adm-done')?.addEventListener('click', close);
    cardEl.querySelector('#sl-adm-refresh')?.addEventListener('click', () => void loadData());

    const searchInp = cardEl.querySelector<HTMLInputElement>('#sl-adm-search');
    searchInp?.addEventListener('input', () => {
      searchQuery = searchInp.value;
      const pos = searchInp.selectionStart ?? searchQuery.length;
      render();
      const nextInp = cardEl.querySelector<HTMLInputElement>('#sl-adm-search');
      if (nextInp) {
        nextInp.focus();
        nextInp.setSelectionRange(pos, pos);
      }
    });

    cardEl.querySelectorAll<HTMLButtonElement>('[data-adm-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterMode = (btn.dataset.admFilter as 'all' | 'admins' | 'active_today') || 'all';
        render();
      });
    });

    cardEl.querySelectorAll<HTMLButtonElement>('[data-adm-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const uid = btn.dataset.admToggle;
        if (!uid) return;
        if (expandedUids.has(uid)) expandedUids.delete(uid);
        else expandedUids.add(uid);
        render();
      });
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };

  const close = () => {
    window.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
    opts.onClose();
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  window.addEventListener('keydown', onKeyDown);

  void loadData();
  return close;
}
