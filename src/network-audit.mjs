import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SCOPE_EXPOSURE_RANK = {
  wildcard: 4,
  lan: 3,
  tailnet: 2,
  other: 1,
  loopback: 0,
};

/**
 * Pure parser for `tailscale serve status` output.
 * Handles both IPv4 and bracketed IPv6 targets (e.g., http://[::1]:18447).
 */
export function parseTailscaleServeStatus(output) {
  if (!output || typeof output !== 'string') return [];
  const entries = [];
  let current = null;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /no serve config/i.test(line)) continue;

    const headMatch = line.match(/^(https?):\/\/(\[[^\]]+\]|[^\s/:]+)(?::(\d+))?(?:\s+\(([^)]+)\))?/i);
    if (headMatch) {
      const scheme = headMatch[1].toLowerCase();
      const host = headMatch[2];
      const externalPort = headMatch[3] ? Number(headMatch[3]) : scheme === 'https' ? 443 : 80;
      const scopeRaw = (headMatch[4] || 'tailnet only').toLowerCase();
      const scope = scopeRaw.includes('funnel') ? 'funnel' : 'tailnet';
      current = { scheme, host, externalPort, scope };
      continue;
    }

    const ruleMatch = line.match(/^\|--\s+(\S+)\s+proxy\s+(https?):\/\/(\[[^\]]+\]|[^\s/:]+)(?::(\d+))?/i);
    if (ruleMatch && current) {
      const targetScheme = ruleMatch[2].toLowerCase();
      const targetPort = ruleMatch[4] ? Number(ruleMatch[4]) : targetScheme === 'https' ? 443 : 80;
      entries.push({
        id: `ts:${current.externalPort}:${ruleMatch[1]}`,
        scheme: current.scheme,
        host: current.host,
        externalPort: current.externalPort,
        scope: current.scope,
        mountPath: ruleMatch[1],
        targetHost: ruleMatch[3].replace(/^\[|\]$/g, ''),
        targetPort,
      });
    }
  }

  return entries;
}

export function classifyBindingScope(address) {
  const addr = String(address || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (addr === '127.0.0.1' || addr === '::1' || addr === 'localhost') return 'loopback';
  if (addr === '0.0.0.0' || addr === '::' || addr === '*') return 'wildcard';
  if (/^100\.(?:[6-9]\d|1[01]\d|12[0-7])\./.test(addr) || /^(?:fd7a|fc00|fd[0-9a-f]{2}):/.test(addr)) return 'tailnet';
  if (/^(?:192\.168|10\.|172\.(?:1[6-9]|2\d|3[01]))\./.test(addr) || addr.startsWith('fe80:')) return 'lan';
  return 'other';
}

/**
 * Pure exposure & dangling-proxy analyzer.
 * Keeps the broadest binding scope per port when dual-bound (e.g., 127.0.0.1 + 0.0.0.0 => wildcard)
 * so wildcard exposure is NEVER masked by loopback entries.
 */
export function auditNetworkExposure({ serveEntries = [], items = [], listeners = [] } = {}) {
  const portOwner = new Map();
  const activePorts = new Set();

  for (const l of listeners) {
    const port = Number(l.port);
    if (!Number.isInteger(port)) continue;
    activePorts.add(port);
    const scope = classifyBindingScope(l.address);
    const existing = portOwner.get(port);
    if (!existing) {
      portOwner.set(port, {
        port,
        address: l.address || '127.0.0.1',
        pid: l.pid || null,
        processName: l.processName || 'unknown',
        bindingScope: scope,
        allAddresses: [l.address || '127.0.0.1'],
        itemId: null,
        itemName: null,
        health: 'ok',
        category: null,
      });
    } else {
      const addr = l.address || '127.0.0.1';
      if (!existing.allAddresses.includes(addr)) existing.allAddresses.push(addr);
      if ((SCOPE_EXPOSURE_RANK[scope] ?? 0) > (SCOPE_EXPOSURE_RANK[existing.bindingScope] ?? 0)) {
        existing.bindingScope = scope;
        existing.address = addr;
      }
    }
  }

  for (const it of items) {
    for (const p of it.ports || []) {
      const port = Number(p);
      if (!Number.isInteger(port)) continue;
      activePorts.add(port);
      const addr = it.listenAddresses?.[port] || '127.0.0.1';
      const scope = classifyBindingScope(addr);
      const existing = portOwner.get(port);
      if (existing) {
        if (!existing.itemId) {
          existing.itemId = it.id;
          existing.itemName = it.displayName || it.name;
          existing.health = it.health || 'ok';
          existing.category = it.category || null;
        }
        if ((SCOPE_EXPOSURE_RANK[scope] ?? 0) > (SCOPE_EXPOSURE_RANK[existing.bindingScope] ?? 0)) {
          existing.bindingScope = scope;
          existing.address = addr;
        }
      } else {
        portOwner.set(port, {
          port,
          address: addr,
          pid: it.pids?.[0] || null,
          processName: it.rawName || it.name,
          bindingScope: scope,
          allAddresses: [addr],
          itemId: it.id,
          itemName: it.displayName || it.name,
          health: it.health || 'ok',
          category: it.category || null,
        });
      }
    }
  }

  const enrichedServe = serveEntries.map((entry) => {
    const targetScope = classifyBindingScope(entry.targetHost);
    const isLocalTarget = targetScope === 'loopback';
    const targetOwner = isLocalTarget ? portOwner.get(entry.targetPort) || null : null;
    const status = !isLocalTarget ? 'external' : activePorts.has(entry.targetPort) ? 'healthy' : 'dangling';
    return {
      ...entry,
      status,
      matchedItemId: targetOwner?.itemId || null,
      matchedItemName: targetOwner?.itemName || targetOwner?.processName || null,
    };
  });

  const listenerAudit = [...portOwner.values()].sort((a, b) => a.port - b.port);
  const wildcardListeners = listenerAudit.filter((l) => l.bindingScope === 'wildcard');
  const danglingProxies = enrichedServe.filter((e) => e.status === 'dangling');
  const funnelProxies = enrichedServe.filter((e) => e.scope === 'funnel');

  return {
    serveEntries: enrichedServe,
    listeners: listenerAudit,
    summary: {
      totalServe: enrichedServe.length,
      healthyServe: enrichedServe.filter((e) => e.status === 'healthy').length,
      danglingServe: danglingProxies.length,
      funnelServe: funnelProxies.length,
      totalListeners: listenerAudit.length,
      loopbackListeners: listenerAudit.filter((l) => l.bindingScope === 'loopback').length,
      wildcardListeners: wildcardListeners.length,
      tailnetListeners: listenerAudit.filter((l) => l.bindingScope === 'tailnet').length,
    },
  };
}

export async function probeTailscaleServe({ timeoutMs = 4000 } = {}) {
  try {
    const { stdout } = await execFileAsync('tailscale', ['serve', 'status'], {
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    return parseTailscaleServeStatus(stdout);
  } catch {
    return [];
  }
}
