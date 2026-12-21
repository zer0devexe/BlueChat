import crypto from 'crypto';
import fs from 'node:fs';
import path from 'node:path';

// Peticiones de permiso de Claude Code a la espera de que el usuario responda desde la web
const PERMISSION_TIMEOUT_MS = 10 * 60 * 1000;

const tasks = new Map(); // secreto -> { owner, chatId, check, auto }
const pending = new Map(); // id -> petición pendiente
const alwaysAllowed = new Map(); // chatId -> Set de herramientas permitidas para toda la conversación

let notify = () => {};

/**
 * Función que reparte los avisos a la web: notify(username, mensaje)
 */
export function setPermissionNotifier(fn) {
  notify = fn;
}

/**
 * Registrar una tarea que puede pedir permisos. `check(tool, input)` devuelve un motivo
 * para denegar automáticamente (p. ej. ruta fuera de las carpetas permitidas) o null.
 * `auto(tool, input)` (opcional) decide sin preguntar al usuario: devuelve la decisión
 * ({ behavior: 'allow' | 'deny', ... }) o null para preguntar como siempre. Lo usa el revisor
 * del orquestador, que trabaja sin nadie delante y solo puede leer.
 */
export function registerTask({ owner, chatId, check = () => null, auto = null, actions = null, secretRoot = null }) {
  const secret = crypto.randomBytes(24).toString('hex');
  tasks.set(secret, { owner, chatId, check, auto, actions, secretRoot, secretDir: null });
  return secret;
}

/**
 * Herramientas propias de BlueChat (p. ej. crear un proyecto) llamadas desde el servidor MCP de la tarea.
 * Solo las tareas registradas con `actions` (el desarrollador, no el revisor) pueden usarlas.
 */
export async function runTaskAction(secret, name, args) {
  const task = tasks.get(secret);
  const action = task?.actions?.[name];
  if (!action) return { ok: false, error: 'Herramienta no disponible en esta tarea.' };
  try {
    return { ok: true, ...(await action(args && typeof args === 'object' ? args : {})) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * La tarea ha terminado: denegar lo que quede pendiente y olvidar el secreto
 */
export function unregisterTask(secret) {
  if (!tasks.has(secret)) return;
  const task = tasks.get(secret);
  tasks.delete(secret);
  if (task.secretDir) {
    try { fs.rmSync(task.secretDir, { recursive: true, force: true }); }
    catch { console.error('No se pudo borrar un directorio temporal de secretos.'); }
  }
  for (const req of pending.values()) {
    if (req.secret === secret) settle(req, { behavior: 'deny', message: 'La tarea ha terminado.' }, false);
  }
}

export function forgetChat(chatId) {
  alwaysAllowed.delete(chatId);
}

function publicView(req) {
  return { id: req.id, sessionId: req.chatId, tool: req.tool, input: req.input, toolUseId: req.toolUseId, createdAt: req.createdAt };
}

function settle(req, decision, allowed) {
  if (!pending.has(req.id)) return;
  pending.delete(req.id);
  clearTimeout(req.timer);
  req.resolve(decision);
  notify(req.owner, { type: 'permission_resolved', id: req.id, sessionId: req.chatId, allowed });
}

/**
 * Petición del servidor MCP. Resuelve con la decisión en el formato de --permission-prompt-tool.
 */
export function requestPermission(secret, { tool_name, input, tool_use_id }) {
  const task = tasks.get(secret);
  if (!task) return Promise.resolve({ behavior: 'deny', message: 'Petición de permiso no reconocida.' });

  const tool = String(tool_name || 'Herramienta');
  const toolInput = input && typeof input === 'object' ? input : {};

  const sensitive = tool === 'request_secret';
  if (sensitive && !task.secretRoot) return Promise.resolve({ behavior: 'deny', message: 'Esta tarea no puede solicitar secretos.' });
  if (sensitive) {
    if (typeof toolInput.label !== 'string' || !toolInput.label.trim() || toolInput.label.length > 120 ||
        typeof toolInput.reason !== 'string' || !toolInput.reason.trim() || toolInput.reason.length > 1000) {
      return Promise.resolve({ behavior: 'deny', message: 'Indica el nombre y el motivo de la solicitud.' });
    }
  }

  const blocked = sensitive ? null : task.check(tool, toolInput);
  if (blocked) return Promise.resolve({ behavior: 'deny', message: blocked });

  const automatic = !sensitive && task.auto ? task.auto(tool, toolInput) : null;
  if (automatic) return Promise.resolve(automatic.behavior === 'allow' ? { updatedInput: toolInput, ...automatic } : automatic);

  if (!sensitive && alwaysAllowed.get(task.chatId)?.has(tool)) {
    return Promise.resolve({ behavior: 'allow', updatedInput: toolInput });
  }

  return new Promise((resolve) => {
    const req = {
      id: 'perm_' + crypto.randomBytes(8).toString('hex'),
      secret,
      owner: task.owner,
      chatId: task.chatId,
      tool,
      input: sensitive ? { label: toolInput.label, reason: toolInput.reason } : toolInput,
      toolUseId: tool_use_id || null,
      createdAt: Date.now(),
      resolve
    };
    req.timer = setTimeout(() => {
      settle(req, { behavior: 'deny', message: 'Nadie respondió a la petición de permiso a tiempo.' }, false);
    }, PERMISSION_TIMEOUT_MS);
    pending.set(req.id, req);
    notify(req.owner, { type: 'permission_request', request: publicView(req) });
  });
}

/**
 * Respuesta del usuario desde la web. Solo el dueño de la tarea puede responder.
 */
export function answerPermission(id, username, { allow, always = false, message, value } = {}) {
  const req = pending.get(id);
  if (!req || req.owner !== username) return false;

  if (req.tool === 'request_secret') {
    if (!allow) {
      settle(req, { behavior: 'deny', message: 'El usuario ha rechazado la solicitud.' }, false);
      return true;
    }
    const task = tasks.get(req.secret);
    if (!task || typeof value !== 'string' || !value.length || value.length > 65536) return false;
    try {
      if (!task.secretDir) task.secretDir = fs.mkdtempSync(path.join(task.secretRoot, '.bluechat-secret-'));
      const file = path.join(task.secretDir, crypto.randomBytes(16).toString('hex'));
      fs.writeFileSync(file, value, { mode: 0o600, flag: 'wx' });
      settle(req, { behavior: 'allow', updatedInput: { path: file } }, true);
    } catch {
      settle(req, { behavior: 'deny', message: 'No se pudo guardar el secreto de forma segura.' }, false);
    }
    return true;
  }

  if (allow) {
    if (always) {
      if (!alwaysAllowed.has(req.chatId)) alwaysAllowed.set(req.chatId, new Set());
      alwaysAllowed.get(req.chatId).add(req.tool);
    }
    settle(req, { behavior: 'allow', updatedInput: req.input }, true);
  } else {
    const reason = String(message || '').trim().slice(0, 500);
    settle(req, { behavior: 'deny', message: reason || 'El usuario ha denegado el permiso.' }, false);
  }
  return true;
}

export function listPendingFor(username) {
  return [...pending.values()].filter(r => r.owner === username).map(publicView);
}
