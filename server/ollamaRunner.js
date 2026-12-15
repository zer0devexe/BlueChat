import { activeProcesses, releaseProcess } from './claudeRunner.js';

// Modelos locales servidos por Ollama en el propio servidor (sin cuenta ni suscripción)
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

export const OLLAMA_MODELS = [
  {
    id: 'ollama:medgemma:4b',
    name: 'MedGemma 4B',
    desc: 'Modelo médico local (enfermería). Orientativo: no sustituye criterio clínico',
    system: 'Eres un asistente de enfermería. Responde en el idioma del usuario, con claridad y rigor clínico. ' +
      'Si no estás seguro, dilo. Para dosis, diagnósticos o decisiones clínicas recuerda contrastar con protocolos y profesionales.'
  }
];

export function ollamaModels() {
  return OLLAMA_MODELS.map((m, i) => ({
    id: m.id,
    name: m.name,
    desc: m.desc,
    tag: 'Local',
    badge: 'Local',
    provider: 'ollama',
    effortLevels: [],
    ...(i === 0 ? { providerDefault: true } : {})
  }));
}

/**
 * Ejecutar con Ollama (API /api/chat en streaming). Emite los mismos eventos que el runner de Claude.
 * Sin sesión propia: cada turno recibe el historial como contexto (withChatContext).
 */
export function executeOllamaTask({ prompt, owner, model, attachments, onEvent, onDone, onError }) {
  if (activeProcesses.has(owner)) throw new Error('Ya tienes una tarea en ejecución. Cancélala primero.');

  const def = OLLAMA_MODELS.find(m => m.id === model) || OLLAMA_MODELS[0];
  const ollamaModel = def.id.replace(/^ollama:/, '');
  const controller = new AbortController();
  // Sin pid: cancelActiveTask llama a kill()
  const handle = { kill() { controller.abort(); } };
  activeProcesses.set(owner, handle);

  const images = (attachments || [])
    .filter(a => (/^image\//.test(a.type || a.mimeType || '') || /\.(png|jpe?g|webp)$/i.test(a.name || '')) && (a.data || a.base64))
    .map(a => String(a.data || a.base64).replace(/^data:[^,]*,/, ''));

  const taskId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  onEvent({ type: 'system_start', taskId, model: def.id, timestamp: Date.now() });

  let text = '';
  (async () => {
    try {
      const res = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: ollamaModel,
          stream: true,
          options: { num_ctx: 8192, num_thread: 3 },
          keep_alive: '30m',
          messages: [
            { role: 'system', content: def.system },
            { role: 'user', content: prompt, ...(images.length ? { images } : {}) }
          ]
        })
      });
      if (!res.ok) throw new Error(`Ollama respondió ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const decoder = new TextDecoder();
      let buffer = '';
      let stats = null;
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.error) throw new Error(ev.error);
          const delta = ev.message?.content;
          if (delta) {
            text += delta;
            onEvent({ type: 'text_delta', text: delta, sessionId: null });
          }
          if (ev.done) stats = { input_tokens: ev.prompt_eval_count || 0, output_tokens: ev.eval_count || 0 };
        }
      }
      releaseProcess(owner, handle);
      onEvent({ type: 'result', result: text, usage: stats, sessionId: null });
      onDone({ success: true, exitCode: 0, sessionId: null, text, result: stats ? { usage: stats } : null });
    } catch (err) {
      releaseProcess(owner, handle);
      const message = err.name === 'AbortError'
        ? 'Cancelado'
        : /ECONNREFUSED|fetch failed/.test(String(err.cause?.code || err.message))
          ? 'El servidor de modelos locales (Ollama) no está en marcha.'
          : err.message;
      onError({ success: false, sessionId: null, text, message });
    }
  })();

  return { taskId, sessionId: null };
}
