/**
 * Generic auto-classification, deduplication, and safety rules
 * for Windows background tasks, startup apps, services, and port listeners.
 * Contains zero user-specific identifiers, paths, or IPs.
 */

export const CATEGORIES = [
  { id: 'ai-llm', labelKo: '로컬 AI · LLM', labelEn: 'Local AI & LLM' },
  { id: 'virtualization', labelKo: 'WSL · 가상화', labelEn: 'WSL & Containers' },
  { id: 'dev-bridge', labelKo: '개발 · 브릿지', labelEn: 'Dev & Bridges' },
  { id: 'desktop-tray', labelKo: '상시 앱 · 트레이', labelEn: 'Desktop & Tray' },
  { id: 'security-system', labelKo: '보안 · 시스템', labelEn: 'Security & System' },
];

const PROTECTED_PATTERNS = [
  /^windefend$/i,
  /^mdcoresvc$/i,
  /^wdnissvc$/i,
  /^tailscale$/i,
  /^tailscaled$/i,
  /^surfaceexperienceservice/i,
  /^nvcontainerlocalsystem$/i,
  /^sshd$/i,
];

const CATEGORY_RULES = [
  {
    id: 'ai-llm',
    match:
      /basalt|llama-server|llamacpp|ollama|vllm|lmstudio|comfyui|whisper|voice|tts|stt|embedding|qwen|mistral|vlm|inference|ai-model|local-llm|router-api|llm/i,
  },
  {
    id: 'virtualization',
    match: /wsl|vmmem|docker|vmms|hyper-v|colima|podman|qemu|virtualbox/i,
  },
  {
    id: 'dev-bridge',
    match:
      /uvicorn|fastapi|bridge|hub|proxy|gateway|memory|mcp|sshd|tailscale|cloudflared|ngrok|caddy|nginx|node\.exe|pythonw?\.exe|worker|radar|mirror|remote|bot|daemon|codex|cowork|claude/i,
  },
  {
    id: 'security-system',
    match:
      /defender|windefend|mdcore|wdnis|nprotect|nossvc|nosstarter|wizvera|wpmsvc|delfino|nvidia|nvdriver|rtxspark|surface|updater|edgeupdate|platformexperiences|clicktorun|battleye|trustedinstaller|security/i,
  },
  {
    id: 'desktop-tray',
    match:
      /discord|slack|kakao|talk|notion|cron|calendar|mascot|smooth|capture|drive|onedrive|steam|spotify|telegram|aside|gemini|keep.?awake|helper|daou|overlay/i,
  },
];

export function classifyItem(item) {
  const haystack = [
    item.name,
    item.displayName,
    item.command,
    item.processName,
    item.sourceType,
  ]
    .filter(Boolean)
    .join(' ');

  for (const rule of CATEGORY_RULES) {
    if (rule.match.test(haystack)) {
      return rule.id;
    }
  }
  if (item.sourceType === 'service') return 'security-system';
  if (item.sourceType === 'listener') return 'dev-bridge';
  return 'desktop-tray';
}

export function isProtectedItem(item) {
  const key = String(item.rawName || item.name || '').trim();
  return PROTECTED_PATTERNS.some((re) => re.test(key));
}

export function estimateMobilityImpact(item) {
  // High: local LLM / GPU / WSL / heavy Electron apps / Keep-Awake
  const text = `${item.name} ${item.command || ''} ${item.category}`.toLowerCase();
  const ram = Number(item.ramMb || 0);
  const vram = Number(item.vramMb || 0);

  if (vram >= 500 || item.category === 'ai-llm' || item.category === 'virtualization') {
    return 'high';
  }
  if (/keep.?awake|mascot|overlay|voice|comfy|docker/i.test(text) || ram >= 400) {
    return 'high';
  }
  if (item.category === 'dev-bridge' || ram >= 120) {
    return 'medium';
  }
  return 'low';
}

export function recommendModeDefaults(item) {
  // Suggests whether an item should be ON in each built-in mode
  // Returns { 'home-server': bool, focus: bool, 'on-the-go': bool }
  if (item.protected) {
    return { 'home-server': true, focus: true, 'on-the-go': true };
  }

  const text = `${item.name} ${item.displayName || ''} ${item.command || ''}`.toLowerCase();
  const isCrashing = item.health === 'error';

  if (isCrashing) {
    return { 'home-server': false, focus: false, 'on-the-go': false };
  }

  // Always helpful core connectivity/remote when docked
  if (/tailscale|mirror|sshd|remote.?display/i.test(text)) {
    return { 'home-server': true, focus: true, 'on-the-go': true };
  }

  if (/keep.?awake/i.test(text)) {
    return { 'home-server': true, focus: false, 'on-the-go': false };
  }

  if (item.category === 'ai-llm') {
    return { 'home-server': true, focus: false, 'on-the-go': false };
  }

  if (item.category === 'virtualization') {
    return { 'home-server': true, focus: false, 'on-the-go': false };
  }

  if (item.category === 'dev-bridge') {
    const essentialDev = /memory|bridge|sync|mcp/i.test(text);
    return { 'home-server': true, focus: essentialDev, 'on-the-go': false };
  }

  if (item.category === 'desktop-tray') {
    const noisyOrHeavy = /discord|steam|mascot|overlay|kakao|talk|calendar|cron|daou/i.test(text);
    const lightweightUtil = /capture|smooth|drive|gemini/i.test(text);
    if (noisyOrHeavy) {
      return { 'home-server': true, focus: false, 'on-the-go': false };
    }
    if (lightweightUtil) {
      return { 'home-server': true, focus: true, 'on-the-go': true };
    }
    return { 'home-server': true, focus: true, 'on-the-go': false };
  }

  // security-system: leave as-is unless explicitly banking/updater bloat
  const optionalSecurityBloat = /nprotect|nossvc|wizvera|wpmsvc|delfino|updater|platformexperiences/i.test(text);
  if (optionalSecurityBloat) {
    return { 'home-server': false, focus: false, 'on-the-go': false };
  }

  return { 'home-server': true, focus: true, 'on-the-go': true };
}

export function sanitizePathForPrivacy(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/([A-Za-z]:\\Users\\)([^\\/\s"']+)/g, '$1<user>')
    .replace(/(\/Users\/|\/home\/)([^/\s"']+)/g, '$1<user>')
    .replace(/\b100\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '100.x.x.x')
    .replace(/\b[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net\b/gi, '<private-mesh>');
}
