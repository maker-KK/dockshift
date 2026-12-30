# DockShift v2.0

**Translucent Glassmorphic Real-Time System Observability & Background Service Control Deck for Hybrid Laptop & Home-Server Windows PCs**  
**집에서는 홈서버로, 밖에서는 랩탑으로 쓰는 하이브리드 Windows PC를 위한 실시간 시스템 관제 · 투명 글래스 백그라운드 서비스 대시보드**

[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-0f766e?style=flat-square)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0284c7?style=flat-square)](#architecture)
[![License: MIT](https://img.shields.io/badge/License-MIT-334155?style=flat-square)](./LICENSE)

---

## Preview

| Obsidian Smoked Glass (Dark) | Arctic Studio Glass (Light) |
| :---: | :---: |
| ![DockShift Dark Glass Preview](./docs/preview-dark.png) | ![DockShift Light Glass Preview](./docs/preview-light.png) |

---

## Why DockShift?

Modern high-memory laptops (ARM64 / Blackwell / Apple Silicon / RTX workstations) often live a double life:

- **Docked at home (AC Power)**: Running local LLM engines (`basalt`, `llama-server`, `ollama`), WSL2 Linux backends, remote bridges, dev proxies, and Keep-Awake utilities.
- **Unplugged on the road (Battery)**: Those exact same services silently burn 15–30 GB of RAM/VRAM, keep the GPU awake, and drain the battery in two hours.

**DockShift** automatically discovers every non-Microsoft Scheduled Task, Startup app, third-party Windows Service, WSL2 VM, and active local port listener on your Windows PC — with **zero config files** — and lets you shift modes or toggle individual services from a luminous, translucent control deck.

---

## Key Features (v2.0)

- **4-Tab Glassmorphic Observability Console**: Organized into **Overview & Telemetry**, **Service Control**, **AI · GPU · WSL**, and **Network · Watchdog** panels using native `hidden="until-found"` find-in-page support and `light-dark()` frosted glass themes.
- **3s Real-Time SSE Streaming & Instant SWR Cache**: Streams CPU, RAM, GPU util/VRAM/temp/power, NPU stats, and disk metrics every 3 seconds over Server-Sent Events (`/api/stream`) with zero-dependency SVG area sparklines. Full Windows inventory snapshots use a Stale-While-Revalidate cache for sub-20 ms responses (while throttling background `nvidia-smi` polls when no browser client is connected).
- **Proactive Anomaly Detection & Alert Center**: Automatically surfaces C: drive exhaustion (90%+ critical), RAM spikes, dangling Tailscale Serve proxies, failed scheduled tasks, degraded `/health` responses (e.g., `auth_valid=false`), and warning-level `0.0.0.0` listeners — with persistent dismiss/restore controls.
- **Zero-Config Windows Auto-Discovery & Recursive Correlation**: Single batched UTF-16LE `-EncodedCommand` PowerShell probe inspects Scheduled Tasks, Registry Run & Startup folders (`StartupApproved`), third-party Windows Services, WSL2 distros, dual-bound local TCP listeners, GPU/NPU telemetry (`nvidia-smi`), and `.vbs`/`.ps1`/`.py` launcher chains while ignoring generic host stems (`python`, `node`, `powershell`) to prevent false matches or collateral kills.
- **Multi-Basalt 1:1 VRAM Attribution & No-Wake AI Control**: Splits non-desktop VRAM proportionally across loaded inference servers (`basalt`, `llama-server`) while keeping unloaded engines at `0 MB`. Probes `/gateway/ping` **first** with `X-DockShift-No-Wake: 1` so on-demand voice/ASR gateways remain asleep until explicitly woken via **Sleep / Wake** or **VRAM Unload**.
- **Safe Redacted Live Log Tailer & Diagnostics Export**: Discovers service logs within strict allowlisted directories (`.log`, `.out`, `.err` only; blocks sensitive names, `.ssh`/credential dirs, and broad system roots), tails up to bounded line limits, redacts secrets/tokens/private IPs on the fly, and serves opaque `fileIndex` selectors. Includes a scrubbed `/api/export/diagnostics` JSON download.
- **Tailscale Serve & Port Exposure Audit**: Parses `tailscale serve status` (including bracketed IPv6 targets) to flag dangling reverse-proxy routes, external targets, and dual-bound wildcard exposure (`0.0.0.0` / `::` never masked by `127.0.0.1`).
- **Opt-In Auto-Heal Watchdog & Windowless Toast Alerts**: Restarts explicitly watched services on unexpected stop with `30s → 60s → 180s` backoff and a 3-restarts-per-15m circuit breaker, persists user-paused services across restarts, skips disabled tasks, and delivers windowless WinRT Desktop Toast notifications (UTF-8 Base64 XML) with per-alert cooldown.
- **Auto-Dock Server Mode (AC + HDMI Dummy + Idle Trigger)**: Lightweight Win32/WMI sensor monitors AC power, active HDMI display EDID (with 1-click HDMI dummy plug pinning), and keyboard/mouse inactivity (`GetLastInputInfo`) using explicit C# `namespace DockShiftNative` (`Add-Type -TypeDefinition`, zero event-log compiler warnings).
- **Transparent Mode Shifting & Rotating Audit Trail**: Previews exact stop/unload/sleep/start diffs and estimated RAM/VRAM savings before shifting between **Home Server**, **Focus Work**, **On-the-Go**, and **Custom Modes** (skipping already unloaded/sleeping AI items), records redacted actions to a rotating `~/.dockshift/audit.jsonl` (`0o600`), and offers one-click **Undo**.
- **Luminous Optical Glass UI (Light & Dark)**: True dual-theme frosted glass (`Arctic Studio Glass` / `Obsidian Smoked Glass`), interactive segmented memory bar, sliding glass mode pill, tactile squishy toggles, native `<dialog closedby="any">` inspector/log drawers that survive live SSE refreshes, Privacy Mask toggle, and full Korean / English switching.
- **Zero Runtime Dependencies**: Pure Node.js (`>= 20`) + Vanilla ES Modules + modern CSS (`@layer`, `@container`, `oklch()`, `light-dark()`).

---

## Quick Start

### 1. Run Live on Windows (Auto-Discovers Your PC)

```powershell
git clone https://github.com/maker-KK/dockshift.git
cd dockshift
npm start
```

Or use the included PowerShell launcher (opens your browser automatically):

```powershell
.\Start-DockShift.ps1
```

Open **`http://127.0.0.1:4747`** in your browser.

### 2. Try Demo Mode (macOS / Linux / Safe Sandbox Preview)

```bash
npm run demo
```

Demo mode loads a realistic 14-service hybrid workstation dataset so you can test mode switching, VRAM unload, custom presets, and Undo toasts without touching any host services.

### 3. CLI Options

```bash
node server.mjs --port 4747   # Custom loopback port (default: 4747)
node server.mjs --demo        # Run with synthetic hybrid-laptop dataset
```

User profiles, custom mode overrides, watchdog settings, and rotating audit logs are stored outside the repository at **`~/.dockshift/profiles.json`** and **`~/.dockshift/audit.jsonl`** (`0o700` dir / `0o600` files).

---

## Security Model (Localhost Hardened by Default)

Because DockShift controls local OS services, the server enforces strict browser-threat defenses out of the box:

| Layer | Protection |
| --- | --- |
| **Network Binding** | Binds exclusively to `127.0.0.1` (never exposed on LAN or `0.0.0.0`). |
| **DNS Rebinding Defense** | Strict `Host` header allowlist (`127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`). |
| **Cross-Site Blocking** | Rejects all `/api/*` (GET & mutations) with non-loopback `Origin` or cross-site `Sec-Fetch-Site`. |
| **Per-Session CSRF Token** | 256-bit CSPRNG `X-DockShift-Token` injected into `index.html` and verified with `crypto.timingSafeEqual`. |
| **Command & Toast Injection Immunity** | All PowerShell calls run windowless (`windowsHide: true`) via UTF-16LE Base64 `-EncodedCommand` with integer PID (`> 4`) guards, ASCII + Unicode smart-quote escaping, and Base64-encoded Toast XML. |
| **Secret & Log Protection** | Strict log-root allowlist (`.log`/`.out`/`.err` only), `realpathSync` containment, opaque `fileIndex` API selector, secret/token/IP redaction across API responses, logs, audit trail, and diagnostics export. |
| **Prototype & Bounds Hardening** | Rejects `__proto__`/`constructor`/`prototype` keys in profile overrides, caps custom modes and JSON/HTTP response buffers, and uses a serialized action mutex for state transitions. |
| **Security Headers** | Strict CSP (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`), `CORP: same-origin`, `COOP: same-origin`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`. |

---

## Testing & OPSEC Audit

```bash
npm test          # Unit + security + end-to-end API tests
npm run audit:opsec  # Verifies zero private IPs, user paths, or secrets in repo
```

---

## Architecture

```text
dockshift/
├── server.mjs               # CLI entry point (loopback-only HTTP server)
├── Start-DockShift.ps1      # One-click Windows PowerShell launcher
├── src/
│   ├── security.mjs         # Host/Origin/CSRF guards, CSP/CORP/COOP headers, bounded JSON parser
│   ├── classifier.mjs       # Auto-categorization, secret redaction, privacy sanitizer, protected allowlist
│   ├── profiles.mjs         # Built-in/custom modes, watchdog config, persisted user-paused IDs, diff planner
│   ├── telemetry.mjs        # 3s CPU/RAM/GPU/NPU collector, rolling history, SSE feed
│   ├── network-audit.mjs    # tailscale serve parser (IPv4/IPv6), dangling proxy & dual-bind exposure audit
│   ├── alerts.mjs           # Proactive anomaly evaluator (disk, RAM spike, proxy, degraded health)
│   ├── log-reader.mjs       # Allowlisted, redacted safe log tailer
│   ├── watchdog.mjs         # Opt-in auto-heal state machine (backoff/breaker) + windowless WinRT Toast
│   ├── autodock.mjs         # AC + HDMI EDID + idle Win32 sensor (windowless, zero Add-Type warnings)
│   ├── windows-probe.mjs    # Batched PowerShell probe, recursive script correlation, no-wake /gateway/ping
│   ├── windows-control.mjs  # Safe task/startup/WSL/unload/sleep/wake/restart executor + rotating audit.jsonl
│   ├── demo-data.mjs        # Generic hybrid workstation demo dataset & demo logs
│   └── http-server.mjs      # Zero-dep API router, SSE hub, action mutex & hardened static file server
├── public/
│   ├── index.html           # 4-tab semantic HTML5 + native <dialog closedby="any"> + favicon
│   ├── favicon.svg          # Vector DockShift icon
│   ├── css/                 # Layered modern CSS (tokens, base, components, layout)
│   └── js/                  # Modular ES frontend (app, sparklines, mode-switcher, resource-bar, toast, i18n)
└── tests/                   # Unit, probe correlation, security, watchdog, live-API tests + OPSEC scanner
```

---

## Design Credits & License

- Released under the [MIT License](./LICENSE).
- Interactive UI patterns adapted from [Lucian UX/UI Prompt](https://lucianlabs.dev/uxui-prompt/) (`#039` sliding pill tabs, `#433` squishy toggle switch, `#435` stacked toast notifications, `#472` interactive segmented memory meter), used under MIT License (c) 2026 Seokwoooo.

## Support

If this project saved you time or helped your workflow, consider buying me a coffee!

<a href="https://buymeacoffee.com/ssoka" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="45"></a>
