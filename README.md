# DockShift

**Translucent Glassmorphic Background Service Control Deck for Hybrid Laptop & Home-Server Windows PCs**  
**집에서는 홈서버로, 밖에서는 랩탑으로 쓰는 하이브리드 Windows PC를 위한 투명 글래스 백그라운드 서비스 대시보드**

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

## Key Features

- **Zero-Config Windows Auto-Discovery**: Single batched UTF-16LE `-EncodedCommand` PowerShell probe inspects Scheduled Tasks, Registry Run & Startup folders (`StartupApproved`), third-party Windows Services, WSL2 distros, local TCP listeners, GPU VRAM (`nvidia-smi`), and local LLM `/health` endpoints.
- **Auto-Dock Server Mode (AC + HDMI Dummy + Idle Trigger)**: Lightweight Win32/WMI sensor monitors AC power, active HDMI display EDID (with 1-click HDMI dummy plug pinning), and keyboard/mouse inactivity (`GetLastInputInfo`). When plugged into AC + HDMI dummy with no input or state changes for 5 minutes (configurable), DockShift automatically shifts into Home Server mode.
- **Operational Transparency (Diff Before Apply)**: Selecting **Home Server**, **Focus Work**, **On-the-Go**, or a **Custom Mode** previews the exact list of services to stop/unload/start, individual checkboxes, and estimated RAM/VRAM savings *before* executing anything — with one-click **Undo** in the stacked glass toast.
- **Live Local-LLM VRAM Unload**: Detects lazy/local inference servers (such as `basalt` endpoints exposing `/health` & `/v1/unload`) and frees GPU VRAM without requiring admin UAC prompts or killing the service wrapper.
- **Honest Permission Boundaries & Safety Lock**: Core connectivity and security services (e.g., Windows Defender, SSHd, private mesh VPN) are protected against accidental lockout; elevated Windows Services display an `Admin` badge with a copyable elevated PowerShell command instead of failing silently.
- **Luminous Optical Glass UI (Light & Dark)**: True dual-theme frosted glass (`Arctic Studio Glass` / `Obsidian Smoked Glass`), interactive segmented memory bar, sliding glass mode pill, tactile squishy toggles, native `<dialog closedby="any">` drawers, Privacy Mask toggle for clean screenshots, and full Korean / English switching.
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

User profiles and custom mode overrides are stored outside the repository at **`~/.dockshift/profiles.json`**.

---

## Security Model (Localhost Hardened by Default)

Because DockShift controls local OS services, the server enforces strict browser-threat defenses out of the box:

| Layer | Protection |
| --- | --- |
| **Network Binding** | Binds exclusively to `127.0.0.1` (never exposed on LAN or `0.0.0.0`). |
| **DNS Rebinding Defense** | Strict `Host` header allowlist (`127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`). |
| **Cross-Site Blocking** | Rejects mutating requests with non-loopback `Origin` or cross-site `Sec-Fetch-Site`. |
| **Per-Session CSRF Token** | 256-bit CSPRNG `X-DockShift-Token` injected into `index.html` and verified with `crypto.timingSafeEqual`. |
| **Command Injection Immunity** | All PowerShell calls use UTF-16LE Base64 `-EncodedCommand` with validated integer PIDs and single-quoted escaping. |
| **Security Headers** | Strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`. |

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
│   ├── security.mjs         # Host/Origin/CSRF guards, CSP headers, bounded JSON parser
│   ├── classifier.mjs       # Auto-categorization, mobility impact, protected allowlist
│   ├── profiles.mjs         # Built-in & custom modes + transparent diff planner
│   ├── windows-probe.mjs    # Batched PowerShell 5.1 probe + local /health correlation
│   ├── windows-control.mjs  # Safe task/startup/WSL/VRAM-unload executor + Audit Trail
│   ├── demo-data.mjs        # Generic hybrid workstation demo dataset
│   └── http-server.mjs      # Zero-dep API router & hardened static file server
├── public/
│   ├── index.html           # Semantic HTML5 + native <dialog closedby="any">
│   ├── css/                 # Layered modern CSS (tokens, base, components, layout)
│   └── js/                  # Modular ES frontend (app, mode-switcher, resource-bar, toast, i18n)
└── tests/                   # Security, profile, end-to-end API tests + OPSEC scanner
```

---

## Design Credits & License

- Released under the [MIT License](./LICENSE).
- Interactive UI patterns adapted from [Lucian UX/UI Prompt](https://lucianlabs.dev/uxui-prompt/) (`#039` sliding pill tabs, `#433` squishy toggle switch, `#435` stacked toast notifications, `#472` interactive segmented memory meter), used under MIT License (c) 2026 Seokwoooo.

## Support

If this project saved you time or helped your workflow, consider buying me a coffee!

<a href="https://buymeacoffee.com/ssoka" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="45"></a>
