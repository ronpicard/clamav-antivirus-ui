# Requirements

Source of truth for product, runtime, and build requirements of
**ClamAV Control**. Append in place; merge near-duplicates.

## Functional

- The Overview MUST say whether the computer is protected and, for every
  problem it reports, offer the action that fixes it.
- The desktop app MUST run on macOS (10.15+), Windows 10+, and Linux
  (Debian/Ubuntu-class distros via `.deb` / `.AppImage`).
- The app MUST NOT replace ClamAV — it MUST only orchestrate the user's
  installed ClamAV tools and OS facilities.
- Real-time folder monitoring SHOULD be controllable from both the
  Overview and the Real-time page, and the watched folders MUST be the
  user's choice.
- Scans SHOULD show live progress and an ETA, and MUST report how many
  files were quarantined and how many could not be read.
- The app MUST NOT report the device as protected when no virus
  definitions are installed.
- The app MUST NOT overwrite user files when restoring from quarantine, and
  MUST NOT write a crontab or config file it failed to read or back up.
- Quarantined files MUST keep their threat name and original location, and
  SHOULD be restored there.
- Trusted files MUST be skipped by scans and real-time protection. The app
  MUST NOT let the whole home folder be trusted.
- DNS controls SHOULD support presets (OpenDNS / Google / Cloudflare /
  family-safe variants) plus custom and DHCP.
- Schedules MUST be creatable, movable and pausable without cron syntax on
  macOS / Linux, and scheduled scans MUST quarantine what they find.
- Settings MUST offer light, dark and system themes.
- Settings MUST allow optional auto-start of real-time monitoring,
  daemon, and default cron jobs on app open. Each is attempted once per
  launch.

## Non-functional

- Installer download size SHOULD be substantially smaller than the
  Electron-era builds (Tauri 2 shell, OS WebView, no Chromium).
- The app MUST NOT bind to anything other than `127.0.0.1`.
- Scans and file watchers MUST NOT outlive the desktop app.
- The app MUST NOT log secrets, credentials, or full payment data.

## Build / runtime

- Runtime: the Node helper runs on a **bundled Node.js sidecar**
  (`scripts/fetch-node-sidecar.mjs` stages it; `bundle.externalBin` ships
  it) — no system Node needed. PATH `node` is only a fallback. The helper
  itself is still being retired — see "Planned" below.
- Build: **Rust stable** (1.88+), **Node.js 22+**, and **GNU Make**.
  Linux builders need WebKitGTK and GTK dev headers (see
  `.github/workflows/ci.yml`).
- The canonical command-line interface is `make` (see `make help` or
  `RELEASE.md`). Direct npm / cargo invocations remain supported.
- Code signing is **not** configured; macOS users may need
  Right-click → Open and Windows users may see SmartScreen.

## Planned (in progress)

- **Drop the Node runtime requirement** — port the Express server
  (`server/`) to an in-process **axum** HTTP server inside the
  Tauri shell, feature-by-feature (strangler pattern).
  - **Phase 1 — DONE.** Axum is live on the public port; `/api/dns/presets`,
    `/api/scan/history`, `/api/quarantine`, and `/api/config/:which` (GET)
    are native; everything else proxies to the Node helper on the
    internal port; integration test in `src-tauri/tests/api_strangler.rs`.
  - **Phase 2 — Writes & shell-outs**: `/api/config/:which` (PUT),
    `/api/config/reset`, `/api/actions/{firewall, freshclam,
    clamd-service}`, `/api/quarantine/*`, `/api/cron/*`, `/api/dns/{status, apply}`.
  - **Phase 3 — SSE streams**: `/api/scan/stream`, `/api/scan/{start,
    cancel}`, `/api/actions/freshclam-stream`, `/api/realtime/stream`.
  - **Phase 4 — Install/uninstall flows**: `/api/install/{status, step,
    uninstall}` (multi-step + elevation).
  - **Phase 5 — Realtime watcher in Rust**: replace Node `fswatch` with
    the `notify` crate; port `/api/realtime/{status, start, stop, events}`.
  - **Phase 6 — Cutover**: delete `server/`, `prepare:server`, drop the
    Node sidecar (`fetch-node-sidecar` + `bundle.externalBin`), remove
    the proxy module and proxy port.
- ~~**Bundle Node.js as a Tauri sidecar**~~ — **DONE.**
  `scripts/fetch-node-sidecar.mjs` downloads the pinned official Node
  runtime (checksum-verified; universal binary on macOS), Tauri bundles it
  via `bundle.externalBin`, and the shell prefers it over PATH `node`.
- **"Open at login"** as a native Tauri command (regressed during the
  Electron → Tauri swap).
- **macOS Endpoint Security** ("block before open" preventative
  scanning) — see `native/macos-endpoint-security/` for the design notes
  and Swift sketch. Requires Apple's
  `com.apple.developer.endpoint-security.client` entitlement and a
  System Extension target.

## Conventions / known duplications

- The squircle-masked app icon is intentionally written to **two**
  locations by `scripts/render-app-icon.mjs`:
  - `assets/icon.png` — consumed by Tauri's bundler
    (`npx tauri icon ./assets/icon.png …`).
  - `client/public/icon.png` — Vite only ships static files from
    `public/`, so the React UI cannot symlink to `assets/`.
  Both are regenerated atomically by `make icons` from
  `assets/icon-source.png`.

## Cross-platform verification

- **CI on `main`** must build green on `macos-latest`, `ubuntu-latest`, and
  `windows-latest` (`.github/workflows/ci.yml`). This validates resource
  staging, `cargo clippy --locked`, the test suites (`make test`: script
  tests, client tests, Node helper tests, Rust unit and integration tests), and a real Tauri bundle
  on every OS.
- **macOS smoke** (manual): `make dev` → `/api/health`, DNS, firewall, daemon,
  real-time monitor endpoints all return `200` with populated payloads.
- **Windows / Linux smoke** beyond CI build is manual and gated on having
  ClamAV installed locally; CI only proves the shell + bundler works, not
  ClamAV control on those OSes.

## Out of scope

- Mobile (iOS / Android) targets.
