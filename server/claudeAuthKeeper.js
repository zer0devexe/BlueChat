// Mantiene viva la sesión de la cuenta de Claude del servidor (OAuth del CLI de Claude Code).
//
// El token de acceso dura unas horas. El propio CLI lo renueva con el refresh token cuando hace una
// petición y ya ha caducado; aquí se le pide que lo haga (con «claude -p /usage», que no gasta cuota)
// cada vez que caduca, y también cuando una tarea falla por autenticación. No sirve «claude auth status»:
// con una cuenta ya usada puede responder «loggedIn: true» sin renovar nada. Se deja la renovación al CLI
// a propósito: rota el refresh token y coordina varios procesos con su propio bloqueo; si BlueChat lo
// renovara por su cuenta, podría invalidar la sesión de una tarea en marcha.
//
// Nunca se leen ni se registran los tokens: solo sus fechas de caducidad.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { exec } from 'child_process';
import { toolBinary } from './toolsManager.js';
import { DATA_DIR } from './paths.js';

const CHECK_EVERY_MS = 2 * 60 * 1000;
// Tras un fallo de renovación no se insiste en cada comprobación (el refresh token puede estar revocado)
const RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000;
// «/usage» arranca el CLI entero: con margen para que no se corte a medias de guardar el token nuevo
const RENEW_TIMEOUT_MS = 60 * 1000;

export const CLAUDE_RELOGIN_MESSAGE = 'La sesión de la cuenta de Claude del servidor ha caducado y no se ha podido renovar automáticamente. '
  + 'Un administrador debe volver a iniciar sesión en el servidor con «pnpm auth:login» (o «claude auth login»).';

// Textos con los que Claude Code avisa de que la sesión o la clave no valen
const AUTH_ERROR_RE = /Failed to authenticate|OAuth (?:session|token)[^\n]{0,60}(?:expired|revoked|invalid)|token (?:has )?expired|Invalid API key|invalid[_ ]x-api-key|Please run \/login|authentication_error|\b401\b[^\n]{0,40}(?:Unauthorized|authentication)/i;

export function isClaudeAuthError(text) {
  return AUTH_ERROR_RE.test(String(text || ''));
}

function hosterMode() {
  return (process.env.MODE || 'Hoster').trim().toLowerCase() !== 'client';
}

/** ¿La tarea usa la cuenta del servidor (y no una API key propia o del .env)? */
export function usesHostClaudeLogin(apiKey = null) {
  return hosterMode() && !String(apiKey || '').trim() && !String(process.env.ANTHROPIC_API_KEY || '').trim();
}

function credentialsPath() {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(configDir, '.credentials.json');
}

/**
 * Estado de la sesión guardada en disco, sin los tokens. En macOS va en el llavero y no hay archivo.
 * { stored, changedAt, expiresAt, refreshExpiresAt, canRefresh }
 */
export function readHostLoginState() {
  try {
    const file = credentialsPath();
    const oauth = JSON.parse(fs.readFileSync(file, 'utf-8')).claudeAiOauth;
    if (!oauth?.accessToken) return { stored: false };
    return {
      stored: true,
      changedAt: fs.statSync(file).mtimeMs,
      expiresAt: Number(oauth.expiresAt) || null,
      refreshExpiresAt: Number(oauth.refreshTokenExpiresAt) || null,
      canRefresh: !!oauth.refreshToken
    };
  } catch {
    return { stored: false };
  }
}

const isExpired = (state, now = Date.now()) => !!(state.expiresAt && state.expiresAt <= now);
const at = (ms) => new Date(ms).toLocaleString('es-ES');

// --------------------------------------------------------------------------
// Aviso para el administrador (null = todo en orden)
// --------------------------------------------------------------------------
let notice = null;
const listeners = new Set();

export function onClaudeAuthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setNotice(next) {
  const changed = (notice?.code || null) !== (next?.code || null);
  notice = next;
  if (!changed) return;
  for (const fn of listeners) {
    try {
      fn(notice);
    } catch (err) {
      console.warn('[Claude] Error avisando del estado de la sesión:', err.message);
    }
  }
}

/**
 * Aviso vigente. Si el administrador ya ha vuelto a iniciar sesión (credenciales nuevas en disco tras el aviso),
 * desaparece sin esperar a la comprobación.
 */
export function getClaudeAuthNotice() {
  if (notice) {
    const state = readHostLoginState();
    if (state.stored && !isExpired(state) && state.changedAt > (notice.at || 0)) {
      console.log(`[Claude] Sesión de la cuenta restablecida; válida hasta ${at(state.expiresAt)}.`);
      setNotice(null);
    }
  }
  return notice;
}

/** Una tarea ha fallado por autenticación y no se ha podido arreglar: mostrar el aviso */
export function reportClaudeAuthFailure(detail = '') {
  console.warn(`[Claude] La cuenta del servidor no está autenticada${detail ? ` (${String(detail).slice(0, 160)})` : ''}.`);
  setNotice({ code: 'relogin_required', message: CLAUDE_RELOGIN_MESSAGE, at: Date.now() });
}

// --------------------------------------------------------------------------
// Renovación (una sola a la vez aunque fallen varias tareas juntas)
// --------------------------------------------------------------------------
let inflight = null;
let lastFailureAt = 0;

function runClaude(args) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY; // se renueva la sesión OAuth, no se comprueba una clave
    const command = [`"${toolBinary('claude')}"`, ...args].join(' ');
    const child = exec(command, { cwd: os.homedir(), env, timeout: RENEW_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      resolve({ error, stdout: String(stdout || '') });
    });
    child.stdin?.end();
  });
}

// Comando local del CLI que consulta la cuenta (y por eso renueva el token) sin llamar a ningún modelo.
// Sin hooks, servidores MCP ni transcripción en disco. Los ajustes van en un archivo por las comillas de cmd.exe.
function refreshLogin() {
  const settings = path.join(DATA_DIR, '.tmp', 'claude-renew-settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ disableAllHooks: true }));
  return runClaude(['-p', '/usage', '--no-session-persistence', '--strict-mcp-config', '--settings', `"${settings}"`]);
}

async function readAuthStatus() {
  const { error, stdout } = await runClaude(['auth', 'status']);
  try {
    const json = stdout.match(/\{[\s\S]*\}/);
    if (json) return { status: JSON.parse(json[0]), error: null };
  } catch {}
  return { status: null, error: error?.message || null };
}

/**
 * Pedir al CLI que renueve la sesión. Devuelve { ok, expiresAt? }.
 * `reason` solo sirve para el registro.
 */
export function renewClaudeLogin(reason = 'comprobación') {
  if (!hosterMode()) return Promise.resolve({ ok: false, skipped: true });
  if (inflight) return inflight;
  inflight = (async () => {
    const before = readHostLoginState();
    if (before.stored && !before.canRefresh) {
      console.warn('[Claude] La sesión guardada no tiene refresh token: no se puede renovar sola.');
      reportClaudeAuthFailure('sin refresh token');
      return { ok: false };
    }
    if (before.refreshExpiresAt && before.refreshExpiresAt <= Date.now()) {
      reportClaudeAuthFailure(`el refresh token caducó el ${at(before.refreshExpiresAt)}`);
      lastFailureAt = Date.now();
      return { ok: false };
    }
    console.log(`[Claude] Renovando la sesión de la cuenta del servidor (${reason})…`);
    const { error: refreshError } = await refreshLogin();
    const after = readHostLoginState();
    // Con archivo de credenciales se comprueba la nueva caducidad; en el llavero de macOS solo queda lo que diga el CLI
    const { status, error } = after.stored ? { status: null, error: refreshError?.message } : await readAuthStatus();
    const ok = after.stored ? !isExpired(after) : status?.loggedIn === true;
    if (ok) {
      lastFailureAt = 0;
      const renewed = after.expiresAt && after.expiresAt !== before.expiresAt;
      console.log(`[Claude] Sesión ${renewed ? 'renovada' : 'vigente'}${after.expiresAt ? `; válida hasta ${at(after.expiresAt)}` : ''}.`);
      setNotice(null);
      return { ok: true, expiresAt: after.expiresAt || null };
    }
    lastFailureAt = Date.now();
    reportClaudeAuthFailure(error || 'el CLI no pudo renovar la sesión');
    return { ok: false };
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

// --------------------------------------------------------------------------
// Comprobación periódica
// --------------------------------------------------------------------------
async function check() {
  if (!hosterMode()) return;
  const state = readHostLoginState();
  if (!state.stored) return; // sin sesión en disco (llavero de macOS o sin conectar): lo resuelve cada tarea
  if (!isExpired(state)) {
    getClaudeAuthNotice(); // por si el administrador ya volvió a entrar
    return;
  }
  if (lastFailureAt && Date.now() - lastFailureAt < RETRY_AFTER_FAILURE_MS) return;
  await renewClaudeLogin(`token caducado el ${at(state.expiresAt)}`);
}

let timer = null;

export function startClaudeAuthKeeper() {
  if (timer) return;
  const tick = () => check().catch((err) => console.warn('[Claude] Error comprobando la sesión:', err.message));
  setTimeout(tick, 5000).unref?.();
  timer = setInterval(tick, CHECK_EVERY_MS);
  timer.unref?.();
}
