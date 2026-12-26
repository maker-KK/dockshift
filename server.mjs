#!/usr/bin/env node
import { createDockShiftServer } from './src/http-server.mjs';

function parseArgs(argv) {
  const opts = { port: 4747, demo: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--demo') {
      opts.demo = true;
    } else if (arg === '--port' && argv[i + 1]) {
      const p = Number(argv[++i]);
      if (Number.isInteger(p) && p >= 0 && p <= 65535) opts.port = p;
    } else if (arg === '--help' || arg === '-h') {
      console.log(`DockShift — Translucent Background Service Control Deck

Usage:
  node server.mjs [--port 4747] [--demo]

Options:
  --port <n>   Localhost port to bind on 127.0.0.1 (default: 4747)
  --demo       Run with interactive sample dataset (works on any OS)
  --help       Show this help message`);
      process.exit(0);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const app = createDockShiftServer({ port: opts.port, demo: opts.demo });

try {
  const info = await app.listen();
  const modeLabel = info.demo ? 'DEMO' : 'LIVE WINDOWS';
  console.log(`DockShift [${modeLabel}] listening on http://${info.host}:${info.port}`);
  console.log('Security: loopback-only (127.0.0.1), Host DNS-rebinding guard, Origin & CSPRNG session token active.');
} catch (err) {
  console.error(`Failed to start DockShift: ${err.message}`);
  process.exit(1);
}

process.on('SIGINT', async () => {
  await app.close();
  process.exit(0);
});
