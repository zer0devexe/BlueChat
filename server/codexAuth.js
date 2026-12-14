import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toolBinary } from './toolsManager.js';

const CHECK_INTERVAL_MS = 60_000;
const EXPIRY_MARGIN_MS = 120_000;
const RETRY_DELAY_MS = 300_000;
let refreshInProgress = null;
let reconnect = null;
const listeners = new Set();

export const getCodexBinary = () => toolBinary('codex');

export function readCodexAuth() {
  try {
    const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json');
    const { auth_mode, tokens, last_refresh } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (auth_mode ? auth_mode !== 'chatgpt' : !tokens) return { managed: false };
    const access = tokens?.access_token || '';
    let expiresAt = null;
    try {
      const { exp } = JSON.parse(Buffer.from(access.split('.')[1], 'base64url'));
      if (typeof exp === 'number' && Number.isFinite(exp)) expiresAt = exp * 1000;
    } catch {
      // Cuando no hay una fecha legible, el siguiente error de autenticación activa la renovación.
    }
    return {
      managed: true,
      expiresAt,
      version: createHash('sha256').update(JSON.stringify([access, tokens?.refresh_token, last_refresh])).digest('hex')
    };
  } catch {
    // Codex también puede guardar la sesión en el llavero del sistema.
    return {};
  }
}

function setReconnect(auth) {
  const changed = Boolean(reconnect) !== Boolean(auth);
  reconnect = auth ? { version: auth.version, retryAt: Date.now() + RETRY_DELAY_MS } : null;
  if (changed) for (const listener of listeners) listener(Boolean(reconnect));
}

export function onCodexReconnectChanged(listener) {
  listeners.add(listener);
}

export const codexReconnectRequired = () => Boolean(reconnect);

export function markCodexReconnectRequired() {
  if (!reconnect) console.warn('[codex] ChatGPT rechazó la sesión renovada. Reconecta ChatGPT.');
  setReconnect(readCodexAuth());
}

// El propio CLI renueva y guarda los tokens de su sesión gestionada.
function refreshWithCodex() {
  return new Promise(resolve => {
    const bin = getCodexBinary();
    const shell = process.platform === 'win32' && /\.cmd$/i.test(bin);
    const child = spawn(shell ? `"${bin}" app-server` : bin, shell ? [] : ['app-server'], {
      shell, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    let buffer = '';
    let finished = false;
    const finish = (accountType = null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.kill();
      resolve(accountType);
    };
    const timer = setTimeout(finish, 20_000);
    const send = message => child.stdin.write(JSON.stringify(message) + '\n');
    child.on('error', () => finish());
    child.on('close', () => finish());
    child.stdin.on('error', () => finish());
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 1024 * 1024) return finish();
      let newline;
      while (!finished && (newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let response;
        try { response = JSON.parse(line); } catch { continue; }
        if (response.id === 1) {
          if (response.error) return finish();
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/read', params: { refreshToken: true } });
        } else if (response.id === 2) {
          return finish(response.result?.account?.type);
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'bluechat', version: '1.0.0' } } });
  });
}

// Una sola renovación a la vez, compartida entre tareas y comprobaciones periódicas.
export function ensureCodexAuth({ rejected, manual = false } = {}) {
  if (refreshInProgress) return refreshInProgress;
  const auth = readCodexAuth();
  const expiring = auth.expiresAt != null && auth.expiresAt <= Date.now() + EXPIRY_MARGIN_MS;
  const managed = auth.managed !== false;
  if (reconnect && (auth.version !== reconnect.version || !managed)) setReconnect(null);
  if (!managed) return 'unmanaged';
  if (rejected && auth.version && auth.version !== rejected.version && !expiring) return 'ready';
  if (!rejected && !expiring && !reconnect) return 'ready';
  if (reconnect && Date.now() < reconnect.retryAt && !manual) {
    // Una renovación anticipada fallida aún permite usar un token que sigue vigente.
    if (!rejected && auth.expiresAt != null && auth.expiresAt > Date.now()) return 'ready';
    return 'reconnect';
  }

  console.info(`[codex] Renovando sesión de ChatGPT (${rejected ? 'fallo de autenticación' : 'comprobación de sesión'}).`);
  refreshInProgress = refreshWithCodex().catch(() => null).then(accountType => {
    const updated = readCodexAuth();
    // El RPC puede fallar después de guardar la renovación o devolver un perfil en caché.
    const renewed = updated.version && updated.version !== auth.version
      && (updated.expiresAt == null || updated.expiresAt > Date.now());
    if (renewed || (!auth.version && accountType === 'chatgpt')) {
      setReconnect(null);
      console.info('[codex] Sesión de ChatGPT renovada.');
      return 'ready';
    }
    if (accountType === 'apiKey') {
      setReconnect(null);
      return 'unmanaged';
    }
    console.warn('[codex] No se pudo renovar la sesión. Reconecta ChatGPT.');
    setReconnect(updated);
    return !rejected && updated.expiresAt != null && updated.expiresAt > Date.now() ? 'ready' : 'reconnect';
  }).finally(() => { refreshInProgress = null; });
  return refreshInProgress;
}

export function startCodexAuthChecks() {
  ensureCodexAuth();
  setInterval(ensureCodexAuth, CHECK_INTERVAL_MS).unref();
}
