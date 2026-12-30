/**
 * Generic auto-classification, deduplication, secret redaction, and safety rules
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
  /^dockshift-autoserver-daemon$/i,
];

const CATEGORY_RULES = [
  {
    id: 'ai-llm',
    match:
      /basalt|llama-server|llamacpp|llama|ollama|vllm|lmstudio|comfyui|whisper|voice|voicebox|tts|stt|asr|transcribe|cohere|embedding|gguf|qwen|glimmer|strata|mistral|vlm|npu|tensor|onnx|inference|ai-model|local-llm|router-api|llm/i,
  },
  {
    id: 'virtualization',
    match: /wsl|vmmem|docker|vmms|hyper-v|colima|podman|qemu|virtualbox/i,
  },
  {
    id: 'dev-bridge',
    match:
      /uvicorn|fastapi|bridge|hub|proxy|gateway|memory|agentmem|focushub|byom|quant|desk|orbit|transgen|agy|dockshift|opencli|mcp|sshd|tailscale|cloudflared|ngrok|caddy|nginx|node\.exe|pythonw?\.exe|worker|radar|mirror|remote|bot|daemon|codex|cowork|claude/i,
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
  if (item.protected) {
    return { 'home-server': true, focus: true, 'on-the-go': true };
  }

  const text = `${item.name} ${item.displayName || ''} ${item.command || ''}`.toLowerCase();
  const isCrashing = item.health === 'error';

  if (isCrashing) {
    return { 'home-server': false, focus: false, 'on-the-go': false };
  }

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
    const essentialDev = /memory|agentmem|focushub|bridge|sync|mcp/i.test(text);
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

  const optionalSecurityBloat = /nprotect|nossvc|wizvera|wpmsvc|delfino|updater|platformexperiences/i.test(text);
  if (optionalSecurityBloat) {
    return { 'home-server': false, focus: false, 'on-the-go': false };
  }

  return { 'home-server': true, focus: true, 'on-the-go': true };
}

export function redactSecrets(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, '[REDACTED_KEY]')
    .replace(/\b(Bearer\s+|Basic\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z\-_]{24,}|hf_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,})\b/g, '[REDACTED]')
    .replace(/\b([a-f0-9]{32,})\b/gi, '[REDACTED_HEX]')
    .replace(/([?&](?:sig|signature|token|auth|api[_-]?key|key)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, '$1[REDACTED]');
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function sanitizePathForPrivacy(text, { hostname = '', username = '' } = {}) {
  if (typeof text !== 'string') return text;
  let out = redactSecrets(text)
    .replace(/([A-Za-z]:\\Users\\)([^\\/\s"']+)/g, '$1<user>')
    .replace(/(\/Users\/|\/home\/)([^/\s"']+)/g, '$1<user>')
    .replace(/\b100\.(?:[6-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, '100.x.x.x')
    .replace(/\b192\.168\.\d{1,3}\.\d{1,3}\b/g, '192.168.x.x')
    .replace(/\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '10.x.x.x')
    .replace(/\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/g, '172.x.x.x')
    .replace(/\b(?:fd7a|fc00|fd[0-9a-f]{2}|fe80):[0-9a-f:]+\b/gi, '<private-ipv6>')
    .replace(/\b[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net\b/gi, '<private-mesh>');

  if (hostname && hostname.length >= 3 && !/^(localhost|hybrid-laptop-01)$/i.test(hostname)) {
    out = out.replace(new RegExp(`\\b${escapeRegExp(hostname)}\\b`, 'gi'), '<host>');
  }
  if (username && username.length >= 3 && !/^(user|admin|guest|system)$/i.test(username)) {
    out = out.replace(new RegExp(`\\b${escapeRegExp(username)}\\b`, 'gi'), '<user>');
  }
  return out;
}
