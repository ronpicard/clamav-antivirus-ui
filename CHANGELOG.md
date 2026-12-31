# Changelog

All notable user-visible and release-worthy changes to **ClamAV Control** are
recorded here.

The format is based on [Keep a Changelog](https://keepachangelog.com/) and the
project follows semantic versioning.

## [Unreleased]

## [2.3.0] - 2026-12-31

### New interface
- Rewritten from scratch, with six pages (Overview, Scan, Real-time,
  Quarantine, Schedule, Settings) instead of ten tabs, light and dark themes,
  a layout that works in small windows, and Cmd/Ctrl+1 to 6 to switch pages.
- **Overview** says in one sentence whether the computer is protected, what is
  wrong if it isn't, and offers the button that fixes it. It also shows 30 days
  of scans, and warns when definitions are more than 7 days old.
- **Scan** can check several files and folders at once, picked in a folder
  browser instead of typed. A scan keeps showing after the window reloads,
  threats are listed by name, and past scans can be opened or cleared.
- **Real-time** lets you choose the watched folders.
- **Quarantine** shows what each file was, where it came from and its SHA-256
  checksum. Files go back to their original folder instead of always to the
  Desktop. "Restore and trust" stops a false alarm from coming back, and
  several files can be handled at once.
- **Schedule** needs no cron syntax: pick what, how often and when. Schedules
  can be paused, moved, and show their next run.
- **Settings** has a guided ClamAV setup and the list of trusted files.

### Behavior changes to know about
- Scheduled scans now run `clamscan` and quarantine what they find. They used
  `clamdscan`, which needs the daemon, and only wrote to a log. Schedules that
  already exist are not changed.
- Only one scan runs at a time.

### Fixed in the rewrite
- With the quarantine behind a symbolic link, real-time protection kept
  quarantining its own quarantine.
- The ClamAV version is shown before a config file exists.

### Added
- The Overview says when no virus definitions are installed, offers to
  download them, and shows when they were last updated. Previously a fresh
  ClamAV install showed "You're protected" while every scan failed.
- Scan results show how many threats were really quarantined and how many
  files could not be read.
- Node helper tests (`make test`, CI) and a type check in the client build.
  CI now runs clippy instead of `cargo check`.

### Changed
- The 4,000-line `server/index.js` is split into `server/features/` and
  `server/shared/`.
- Real-time protection waits until a file stops changing, so a download is
  scanned once, when complete.
- Automatic starts (real-time, daemon, cron defaults) are attempted once per
  launch. A failure used to ask for the administrator password again on every
  status refresh, and turning real-time protection off could turn it back on.
- Cron presets use absolute paths, because cron's `PATH` does not include
  Homebrew. Adding the recommended schedules repairs presets added by older versions.
- The bundled Node.js is 22.24.0 (was 22.12.0). Building needs Rust 1.88+,
  which the locked dependencies already required, and Node.js 22+.

### Fixed
- Adding a scheduled job could erase the whole crontab when the existing one
  could not be read.
- An invalid cron schedule crashed the helper, as did any other unexpected
  error in a request.
- Removing a scheduled job could remove the wrong one if the crontab had
  changed since it was listed.
- Restoring from quarantine overwrote a file of the same name on the Desktop.
  Restored files are no longer quarantined again immediately.
- Quarantined files whose names start with a dot were hidden.
- Clean files with "found" in their name were reported as threats by real-time
  protection.
- One unreadable file made a whole scan fail.
- The scan view was never told that a scan had finished, so "Recent scans"
  stayed out of date; losing the connection left it on "running" forever.
- Full scans went through virtual file systems, and on macOS the data volume
  twice.
- The engine config page could save one file's text into the other after a
  failed load. Guided edits no longer move lines or drop repeated directives.
- Resetting config files used Debian paths on macOS and Windows.
- Turning firewalld off on Linux did nothing. Firewall changes are now
  verified, and password prompts no longer time out after a few seconds.
- DNS on Linux handles connection names containing a colon.
- The app could report a failed start on slow machines, because it waited on
  the full health check.
- Scans and file watchers kept running after the app quit or crashed.
- ClamAV was reported as not installed, with its controls disabled, when only
  `clamd.conf` was missing, as it is right after a Homebrew install.
- Failed scans show the scanner's error instead of its summary table.
- ClamAV installed while the app is open is found without a restart.

### Removed
- The old AI rulebook files for Claude, Cline, Cursor, OpenCode, Windsurf and
  GitHub Copilot.
- Unused API routes `/api/scan` (POST), `/api/actions/realtime` and
  `/api/actions/restart-clamd`, the `cors` package, and unused Rust crates.

### Security
- Administrator scripts on macOS are written to a private folder instead of a
  predictable name in `/tmp`, which another local user could have hijacked.
- Commands elevated on Windows are quoted correctly.
- Updated dependencies with known vulnerabilities, including vite, sharp,
  proxy-addr, body-parser, qs, cookie and serde_with.

## [2.2.0] - 2026-09-02

### Fixed
- **Stale UI after updating.** The axum server served `index.html` with no
  `Cache-Control` header (dropping the Node helper's `no-store` behavior
  during the strangler port), so macOS's WKWebView disk cache could keep
  showing an old page — and through it an old JS bundle — across app
  launches and even version bumps. HTML responses are now
  `no-cache, no-store, must-revalidate`; hashed assets stay cacheable.
- **`bump-version` now also updates `src-tauri/Cargo.lock`** (the crate's
  own entry). Previously the lockfile lagged behind `Cargo.toml` after a
  bump, which broke CI's `--locked` builds until `cargo check` regenerated
  it by hand.
- CI workflows run on **Node 22** (was 20): `node --test` with a quoted
  glob needs Node 21+, so the test step failed on all three OSes; Node 20
  is also deprecated on GitHub runners.
- Corrected stale `clamav-antivirus-control-gui` repo URLs in the README,
  RELEASE guide, and Makefile (the repo is `clamav-antivirus-ui`).
- RELEASE guide documents the `GITHUB_TOKEN` "Resource not accessible by
  integration" failure mode when CI creates the GitHub Release, and the
  `gh release create` + re-run workaround.

## [2.1.0] - 2026-09-02

### Added
- **Unit test suites** alongside the existing integration test, all run by
  the new **`make test`** target and on every CI push:
  - Rust `#[cfg(test)]` modules colocated with each ported feature
    (`src-tauri/src/features/`): DNS presets, config GET, scan history,
    quarantine listing, API error mapping, exec wrapper, ClamAV path
    resolution.
  - Node built-in test runner (`node --test`) suites for the build scripts
    (`scripts/*.test.mjs`): version bumping and resource staging, including
    a **regression test** for the 2.0.0 symlink resource-staging fix.
- `tempfile` as a Rust dev-dependency (test-only temp directories).

### Changed
- **Status no longer reports "Attention needed" when the clamd daemon is
  off.** Manual scans and real-time protection run standalone `clamscan`,
  so a stopped daemon never reduced protection; only scheduled (cron) scans
  use `clamdscan`. The daemon now appears as its own **Scanner engine**
  row on Status with an on/off switch and a note about what it is for, and
  the sidebar badge stays green.
- **UI redesign** ported from the `clamav-antivirus-gui` repo: the top
  emoji tab bar is replaced by a grouped sidebar (Protection / System /
  Support) with `lucide-react` icons, a brand block with version badge, a
  live protection-status strip, and per-page headers (section eyebrow,
  title, description). The nav collapses to a horizontal scroller on
  narrow windows. Two tabs were renamed to match: **Instructions → Help**
  and **Auto-install → Setup**. New SVG favicon (`clamav-control.svg`).
  On large / fullscreen windows the sidebar pins to the window edge and
  the content column centers in the remaining space (no more dead
  gutters), with a subtle ambient gradient behind the content. The
  content column is now fluid — it widens up to 1560px (previously
  capped at 1030px) with viewport-scaled side padding, so panels
  expand on big windows and shrink cleanly down to the narrow-window
  breakpoint.
- CI now runs the full `cargo test --locked` (unit + integration) and the
  Node script tests on all three OSes, instead of only the axum
  integration test.

### Fixed
- **False "service on, daemon not answering yet" on macOS.** The health
  check's `pgrep -fl clamd` fallback substring-matched the `clamdscan
  --ping` probe the same health check runs concurrently, so the service
  was reported as running when no `clamd` process existed. The fallback
  now matches only an executable named exactly `clamd`.
- **"Try again" after a connection error** silently refreshed without
  showing the loading state (the click event object was passed as the
  `silent` flag). It now performs a normal, visible refresh. The client
  now also passes `tsc --noEmit` cleanly (two latent type errors fixed).
- **README architecture description** was stale: it said the Tauri shell
  starts the Node helper on port `38471`. Corrected to the strangler
  layout that shipped in 2.0.0 — axum serves `127.0.0.1:38471` and
  forwards un-ported routes to the Node helper on internal port `38470`.
  `RELEASE.md` § 7 updated to match (its steps 1–2 are done).

## [2.0.0] — 2026-05-04

> **Breaking architectural release.** The desktop shell migrated from
> **Electron** to **Tauri 2 + Rust** (different bundle format, different
> per-user app-data path, different installer artifacts). The "Open at
> login" Settings toggle is temporarily gone and will return as a native
> Tauri command in a follow-up release.

### Added — Express → Rust strangler migration (Phase 1)
- **In-process axum HTTP server** in the Tauri Rust shell
  (`src-tauri/src/features/api/`). The webview now connects to axum on
  `127.0.0.1:38471`; axum serves the React static bundle and any natively
  ported `/api/*` route, and forwards everything else to the legacy Node
  helper (now bound to internal port `38470`).
- **Strangler proxy** (`features::api::proxy`) using `reqwest` + `axum`'s
  `OriginalUri` extractor so nested routes forward the un-stripped path.
  The proxy disappears once the last endpoint is native.
- **Native ports of the read-only "pure" endpoints** (no platform
  shell-outs, no shared in-memory state):
  - `GET /api/dns/presets`
  - `GET /api/scan/history`
  - `GET /api/quarantine`
  - `GET /api/config/:which` (clamd / freshclam)
- **Integration test** `src-tauri/tests/api_strangler.rs` exercises every
  ported route plus the proxy fall-through; runs on every CI push across
  Linux / macOS / Windows.
- New Rust dependencies (each current-LTS / actively maintained):
  `axum 0.8`, `tower-http 0.6`, `reqwest 0.12`, `regex 1`, `which 7`,
  `anyhow 1`, `thiserror 2`, `once_cell 1`, `futures-util 0.3`,
  `http-body-util 0.1`, `bytes 1`, `dirs 5`.

### Changed — desktop shell (Electron → Tauri)
- Replaced the Electron shell with a **Tauri 2 + Rust** shell. Installer
  size drops from hundreds of MB (Chromium + Node bundled) to a small
  native binary that uses the OS WebView and the existing Node helper.
- CI now ships `.dmg` / `.app.tar.gz` (macOS), `.msi` / NSIS `.exe`
  (Windows), and `.AppImage` / `.deb` (Linux) via
  **`tauri-apps/tauri-action`**.
- Per-user app-data path moves with the new bundle ID **`dev.clamav.gui`**:
  - macOS: `~/Library/Application Support/dev.clamav.gui/`
  - Windows: `%APPDATA%\dev.clamav.gui\`
  - Linux: `~/.config/dev.clamav.gui/`

### Added — build & release tooling
- **Top-level `Makefile`** as the canonical command-line interface
  (`make help`). Wraps the npm + cargo + Tauri tooling so contributors
  don't have to remember each: `make install`, `make dev`, `make build`,
  `make check`, `make lint`, `make icons`, `make clean`,
  `make bump-version VERSION=…`, `make release VERSION=…`.
- **Version badge** in the top-left header showing the running app
  version (sourced from the root `package.json` and injected into the
  Vite bundle as `__APP_VERSION__`).
- **`scripts/bump-version.mjs`** + `make bump-version VERSION=<semver>`
  (or `npm run bump-version <semver>`) updates the version in **all
  five** places (`package.json`, `client/package.json`,
  `server/package.json`, `src-tauri/tauri.conf.json`,
  `src-tauri/Cargo.toml`) atomically.
- **`RELEASE.md`** — per-OS build prerequisites, local build commands,
  CI release flow, version-bump steps, smoke-test checklist,
  troubleshooting, and the runtime-Node migration plan.
- **`.github/workflows/ci.yml`** runs `cargo check --locked`, the new
  axum integration test, and a Tauri build smoke test on Linux / macOS /
  Windows for every push and PR.
- New `src-tauri/` Rust shell laid out feature-first under
  `src-tauri/src/features/`: paths, server lifecycle, UI/window, api.
- **`scripts/sync-server-resources.mjs`** stages the production Node
  server and built UI under `src-tauri/resources/` for the Tauri bundler.

### Fixed
- **Resource staging on hoisted `node_modules`.**
  `scripts/sync-server-resources.mjs` previously walked the tree with a
  hand-rolled `Dirent.isFile()` / `isDirectory()` filter, silently
  dropping symlinked packages (e.g. the `destroy` Express transitive
  dep) and breaking the Tauri bundler with
  `resource path 'resources/server/node_modules/destroy' doesn't exist`.
  Replaced with `fs.cpSync({ recursive: true, dereference: true })`,
  which follows symlinks. Verified on the Linux + Windows + macOS CI
  matrix.

### Removed
- The **`electron/`** shell (`main.cjs`, `preload.cjs`) and the
  `clamavGUI` preload bridge.
- The **"Open at login"** toggle in Settings — regressed during the
  Electron → Tauri swap; will return as a native Tauri command.
- The old `electron-release.yml` workflow (replaced by `release.yml`
  using `tauri-apps/tauri-action` and the new `ci.yml`).
- Untracked `release/` directory (electron-builder leftovers).
- Untracked empty `scan/` dev-scratch directory and root `.DS_Store`.
- `build/icon.png` was consolidated into `assets/icon.png` so the icon
  has a single source of truth under `assets/`.

### Notes
- **Packaged builds still need Node.js 20+ on PATH at runtime** — the
  Tauri shell launches the strangler axum server which forwards
  un-ported routes to the same Express helper as before. Phases 2–6 of
  the migration (`REQUIREMENTS.md` § Planned) progressively move every
  route into Rust and remove the Node spawn entirely.
