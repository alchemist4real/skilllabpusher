# SKILLLABPUSHER — OSCE Studio (SL 1.1 – SL 1.15)

Interactive Clinical Skills Lab & OSCE Studio covering stations **SL 1.1 – SL 1.15**, featuring a Botticelli (`#CDE3E8`) × Espresso (`#301B1B`) duotone editorial interface, 5 study modes (*Alur & Mental*, *Urutkan*, *Normal & Tabel*, *Alat & Simulasi*, *Borang OSCE Timer*), SkillLab Wrapped PNG exporter, and **cloud-only multi-device accounts backed by a private GitHub repository**.

## Cloud Account & Sync Architecture
- **Landing Gate First**: Unauthenticated sessions open directly on the Cloud Account Landing Page to generate a `SLP-XXXX-XXXX-XXXX` credential or sign in via code / QR scanner / instant `/?login=` URL.
- **Modular Private GitHub Storage (`alchemist4real/skilllabpusher-accounts`)**: Each user record lives at `users/u_<sha256>.json` with conflict-safe SHA retries (`MAX_SYNC_RETRIES = 3`), real-time delta polling (`?action=poll&since=...`), and active daily study telemetry (`studySeconds`, `attemptsCount`, `passedCount`, `stepsCount`).
- **WhatsApp-Web Style QR Login**: Rendered cleanly via `qrcode`, scannable via camera (`BarcodeDetector` + `jsqr`) or QR screenshot upload.
- **Admin Dashboard (`ADD_CARD_PASSCODE`)**: Hidden from regular users until elevated via the configured admin passcode env var; displays active users, `/15` OSCE mastery breakdown, study durations, and 7-day activity logs.

## Development & Build
```bash
npm install
npm run dev      # Dev server + local /api/account simulator (.local-accounts-sim)
npm run build    # TypeScript check + production Vite build
```

## Production Environment Variables (Vercel)
- `GITHUB_TOKEN`: GitHub PAT with access to the private accounts repo
- `GITHUB_ACCOUNTS_REPO`: `alchemist4real/skilllabpusher-accounts`
- `ADD_CARD_PASSCODE`: Admin elevation passcode (default configured in Vercel env)
