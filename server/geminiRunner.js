import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { toolBinary } from './toolsManager.js';
import { activeProcesses, writeTempAttachments, removeTempDir, releaseProcess } from './claudeRunner.js';
import { isGeminiAuthError, getGeminiAuthState, refreshGeminiOAuthToken } from './geminiAuth.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Binario de Gemini CLI (el del proyecto; si no está, el global)
 */
export function getGeminiBinary() {
  return toolBinary('gemini');
}

// Modos de la web -> modo de aprobación de Gemini (sin terminal, lo que necesita aprobación se deniega)
const APPROVAL_MODES = {
  plan: 'plan',
  manual: 'default',
  acceptEdits: 'auto_edit',
  auto: 'yolo',
  bypassPermissions: 'yolo'
};

/**
 * Herramientas de Gemini -> nombre e input al estilo de Claude Code, para que la web las pinte igual
 */
function mapTool(name, p = {}) {
  switch (name) {
    case 'run_shell_command': return { tool: 'Bash', input: { command: p.command, description: p.description || p.command } };
    case 'read_file': return { tool: 'Read', input: { file_path: p.absolute_path || p.file_path || p.path } };
    case 'read_many_files': return { tool: 'Read', input: { file_path: [].concat(p.paths || p.include || []).join(', ') } };
    case 'write_file': return { tool: 'Write', input: { file_path: p.file_path || p.absolute_path, content: p.content } };
    case 'replace': return { tool: 'Edit', input: { file_path: p.file_path || p.absolute_path, old_string: p.old_string, new_string: p.new_string } };
    case 'glob': return { tool: 'Glob', input: { pattern: p.pattern } };
    case 'list_directory': return { tool: 'Glob', input: { pattern: p.dir_path || p.path } };
    case 'search_file_content':
    case 'grep_search':
    case 'grep': return { tool: 'Grep', input: { pattern: p.pattern } };
    case 'google_web_search': return { tool: 'WebSearch', input: { query: p.query } };
    case 'web_fetch': return { tool: 'WebFetch', input: { url: p.url || p.prompt } };
    case 'write_todos':
      return { tool: 'TodoWrite', input: { todos: (p.todos || []).map(t => ({ content: t.description, status: t.status })) } };
    default: return { tool: name, input: p };
  }
}

/**
 * Ejecutar una tarea con Gemini CLI (cuenta de Google / Google AI Pro). Emite los mismos eventos que el runner de Claude.
 * @param {boolean} [options.restricted] - Usuario con carpetas limitadas: nunca aprueba comandos sin preguntar
 */
export function executeGeminiTask({
  prompt,
  workspace,
  sessionId,
  owner,
  permissionMode = 'acceptEdits',
  restricted = false,
  model,
  attachments,
  onEvent,
  onDone,
  onError,
  _deps = {}
}) {
  if (activeProcesses.has(owner)) {
    throw new Error('Ya tienes una tarea en ejecución. Cancélala primero.');
  }

  const spawnFn = _deps.spawn || spawn;
  const binaryFn = _deps.getGeminiBinary || getGeminiBinary;
  const getAuthState = _deps.getGeminiAuthState || getGeminiAuthState;
  const refreshAuth = _deps.refreshGeminiOAuthToken || refreshGeminiOAuthToken;
  const checkAuthError = _deps.isGeminiAuthError || isGeminiAuthError;

  const targetDir = workspace && fs.existsSync(workspace) ? workspace : projectRoot;
  const temp = writeTempAttachments(attachments);
  if (temp) {
    // La sintaxis @ruta hace que Gemini lea los archivos (también imágenes)
    prompt = `${prompt}\n\nArchivos adjuntos por el usuario: ${temp.files.map(f => `@${f}`).join(' ')}`;
  }

  let approval = APPROVAL_MODES[permissionMode] || 'default';
  if (restricted && approval === 'yolo') approval = 'auto_edit';

  const args = ['-o', 'stream-json', '--skip-trust', '--approval-mode', approval];
  if (model) args.push('-m', model);
  if (temp) args.push('--include-directories', temp.dir);
  if (sessionId) args.push('--resume', sessionId);
  // El prompt va por stdin: -p '' activa el modo sin terminal y Gemini le añade lo que llega por stdin
  args.push('-p', '');

  const taskId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  onEvent({ type: 'system_start', taskId, model: model || 'gemini', workspace: targetDir, timestamp: Date.now() });

  let capturedSessionId = sessionId || null;
  let canceled = false;
  const pendingHandle = {
    kill() {
      canceled = true;
    }
  };

  function formatFailureMessage({ code, failure, stderr, refreshMessage }) {
    const combined = `${failure || ''}\n${stderr || ''}`;
    // Google ya no atiende a Gemini CLI con cuentas personales: hay que usar Antigravity
    if (/IneligibleTierError|no longer supported for Gemini Code Assist/.test(combined)) {
      return 'Google ya no admite Gemini CLI con cuentas personales. Cambia el motor de Gemini a Antigravity (selector de modelos → pestaña Gemini → Motor) o instálalo desde Ajustes.';
    }
    if (checkAuthError({ exitCode: code, failure, stderr })) {
      return refreshMessage || 'La sesión de Gemini ha caducado o no está conectada. Usa «Cambiar cuenta de Gemini» en Clave y modo → Herramientas del servidor para iniciar sesión con tu cuenta de Google.';
    }
    return failure || String(stderr).replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').slice(-6).join('\n') || `Gemini finalizó con código ${code}`;
  }

  function runAttempt(attempt) {
    if (canceled) {
      releaseProcess(owner, pendingHandle);
      removeTempDir(temp?.dir);
      return;
    }

    const isWin = process.platform === 'win32';
    const bin = binaryFn();
    const child = isWin
      ? spawnFn('cmd.exe', ['/c', bin, ...args], { cwd: targetDir, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] })
      : spawnFn(bin, args, { cwd: targetDir, env: process.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    activeProcesses.set(owner, child);
    child.stdin.end(prompt);

    let accumulatedText = '';
    let accumulatedStderr = '';
    let failure = null;
    let stats = null;
    let lastWasTool = false;
    let emittedOutput = false;
    let settled = false;

    let buffer = '';
    child.stdout.on('data', (data) => {
      buffer += data.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }

        if (event.type === 'init') {
          if (event.session_id) capturedSessionId = event.session_id;
        } else if (event.type === 'message' && event.role === 'assistant' && event.content) {
          // Texto nuevo tras herramientas: párrafo aparte
          if (lastWasTool && accumulatedText) {
            accumulatedText += '\n\n';
            onEvent({ type: 'text_delta', text: '\n\n', sessionId: capturedSessionId });
          }
          lastWasTool = false;
          emittedOutput = true;
          accumulatedText += event.content;
          onEvent({ type: 'text_delta', text: event.content, sessionId: capturedSessionId });
        } else if (event.type === 'tool_use') {
          lastWasTool = true;
          emittedOutput = true;
          const { tool, input } = mapTool(event.tool_name, event.parameters);
          onEvent({ type: 'tool_use', id: event.tool_id, tool, input, subagent: false, sessionId: capturedSessionId });
        } else if (event.type === 'tool_result') {
          const isError = event.status === 'error';
          const content = isError ? (event.error?.message || event.output || '') : (event.output || '');
          onEvent({ type: 'tool_result', id: event.tool_id, isError, content: String(content).slice(0, 2000), sessionId: capturedSessionId });
        } else if (event.type === 'error') {
          if (event.severity !== 'warning') failure = event.message || 'Error de Gemini';
        } else if (event.type === 'result') {
          stats = event.stats || null;
          if (event.status === 'error') failure = event.error?.message || failure || 'Gemini no pudo completar la tarea';
        }
      }
    });

    child.stderr.on('data', (data) => {
      const str = data.toString().trim();
      if (str) accumulatedStderr += (accumulatedStderr ? '\n' : '') + str;
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;

      if (code === 0 && !failure) {
        releaseProcess(owner, child);
        removeTempDir(temp?.dir);
        onEvent({ type: 'result', result: accumulatedText, usage: stats, sessionId: capturedSessionId });
        onDone({
          success: true,
          exitCode: code,
          sessionId: capturedSessionId,
          text: accumulatedText,
          result: stats ? { ...(stats.duration_ms ? { duration_ms: stats.duration_ms } : {}), usage: stats } : null
        });
        return;
      }

      const stillOwned = activeProcesses.get(owner) === child;
      const canRetryAuth = attempt === 0
        && !emittedOutput
        && !canceled
        && !signal
        && stillOwned
        && !process.env.GEMINI_API_KEY
        && checkAuthError({ exitCode: code, failure, stderr: accumulatedStderr });

      if (canRetryAuth) {
        // Mantener reservado el hueco del usuario mientras se renueva el token OAuth
        activeProcesses.set(owner, pendingHandle);
        Promise.resolve(refreshAuth({ force: true, reason: 'on_error' }))
          .then((res) => {
            if (canceled || activeProcesses.get(owner) !== pendingHandle) {
              releaseProcess(owner, pendingHandle);
              removeTempDir(temp?.dir);
              return;
            }
            if (res?.ok) {
              runAttempt(1);
              return;
            }
            releaseProcess(owner, pendingHandle);
            removeTempDir(temp?.dir);
            onError({
              success: false,
              exitCode: code,
              sessionId: capturedSessionId,
              text: accumulatedText,
              stderr: accumulatedStderr,
              message: formatFailureMessage({ code, failure, stderr: accumulatedStderr, refreshMessage: res?.message })
            });
          })
          .catch((err) => {
            releaseProcess(owner, pendingHandle);
            removeTempDir(temp?.dir);
            onError({
              success: false,
              exitCode: code,
              sessionId: capturedSessionId,
              text: accumulatedText,
              stderr: accumulatedStderr,
              message: formatFailureMessage({ code, failure, stderr: accumulatedStderr, refreshMessage: err?.message })
            });
          });
        return;
      }

      releaseProcess(owner, child);
      removeTempDir(temp?.dir);
      onError({
        success: false,
        exitCode: code,
        sessionId: capturedSessionId,
        text: accumulatedText,
        stderr: accumulatedStderr,
        message: formatFailureMessage({ code, failure, stderr: accumulatedStderr })
      });
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      releaseProcess(owner, child);
      removeTempDir(temp?.dir);
      onError({ success: false, message: err.message });
    });
  }

  // Comprobación previa: si el token OAuth ya caducó, renovarlo antes del primer intento
  const authState = !process.env.GEMINI_API_KEY ? getAuthState() : null;
  if (authState?.hasCredentials && (authState.expired || authState.needsReauth)) {
    activeProcesses.set(owner, pendingHandle);
    Promise.resolve(refreshAuth({ force: true, reason: 'pre_task' }))
      .then((res) => {
        if (canceled || activeProcesses.get(owner) !== pendingHandle) {
          releaseProcess(owner, pendingHandle);
          removeTempDir(temp?.dir);
          return;
        }
        if (res?.reauthRequired) {
          releaseProcess(owner, pendingHandle);
          removeTempDir(temp?.dir);
          onError({
            success: false,
            sessionId: capturedSessionId,
            message: res.message
          });
          return;
        }
        runAttempt(0);
      })
      .catch(() => {
        if (canceled || activeProcesses.get(owner) !== pendingHandle) {
          releaseProcess(owner, pendingHandle);
          removeTempDir(temp?.dir);
          return;
        }
        runAttempt(0);
      });
  } else {
    runAttempt(0);
  }

  return { taskId, sessionId: capturedSessionId };
}
