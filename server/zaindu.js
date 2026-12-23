import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

// Zaindu: fichas en euskera sobre lactosa, alergias alimentarias y celiaquía.
// Se arranca un proceso por pregunta y termina al responder: en reposo no consume nada.
// Al modelo no se le habla directamente: solo elige ficha, y el texto que se muestra es el de la ficha.
export const ZAINDU_MODEL = 'zaindu-eu:1.0';
export const ZAINDU_MAX_CHARS = 600;
// Igual que en ollamaRunner: con más hilos que núcleos permitidos, Ollama se atasca
export const OLLAMA_THREADS = Number(process.env.OLLAMA_THREADS) || 3;
const TIMEOUT_MS = 10 * 60 * 1000;
const SCRIPT = 'import sys,json\nfrom zaindu.core import answer\nprint(json.dumps(answer(sys.stdin.buffer.read().decode("utf-8"))))';
const FOOTER = '_Proba-bertsioa: osasun-langile batek berrikusi gabe dago._';
const HEADINGS = { card: 'Fitxa hau aurkitu dut', unsure: 'Ez nago ziur', emergency: 'Deitu 112ra', 'emergency-other': 'Deitu 112ra' };

const zainduHome = () => process.env.ZAINDU_HOME || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'zaindu');

export function zainduMarkdown(r) {
  const heading = HEADINGS[r.method] || (/dose|calc|result/.test(r.method) ? 'Hori ezin dut erantzun' : 'Ez dakit');
  const note = String(r.note || '');
  // Aviso condicional de emergencia: destacado y antes que nada
  const warning = (note.match(/^Norbait gaizki badago.*?zain\. /) || [''])[0];
  const rest = note.slice(warning.length).replace(/^(Ez dakit|Ez nago ziur)\. /, '');
  const parts = [`### ${heading}`];
  if (warning) parts.push(`**${warning.trim()}**`);
  if (rest) parts.push(r.method.startsWith('emergency') ? `**${rest}**` : rest);
  for (const card of r.cards || []) {
    parts.push(`**${card.title}**`, card.text);
    const links = (card.refs || []).filter(u => /^https?:\/\//.test(u)).map(u => `[${new URL(u).hostname.replace(/^www\./, '')}](${u})`);
    if (links.length) parts.push(`Iturria: ${links.join(', ')}`);
  }
  return [...parts, FOOTER].join('\n\n');
}

export function askZaindu(question, { signal, python = 'python3' } = {}) {
  const text = String(question || '').trim();
  if (!text) return Promise.reject(new Error('Escribe una pregunta para Zaindu.'));
  if (text.length > ZAINDU_MAX_CHARS) return Promise.reject(new Error(`Zaindu admite preguntas de hasta ${ZAINDU_MAX_CHARS} caracteres.`));
  return new Promise((resolve, reject) => {
    // La pregunta va por stdin: así no aparece en la lista de procesos
    const child = spawn(python, ['-c', SCRIPT], {
      cwd: os.tmpdir(),
      env: { PATH: process.env.PATH, HOME: os.homedir(), LANG: 'C.UTF-8', PYTHONPATH: zainduHome(), ZAINDU_THREADS: String(OLLAMA_THREADS) },
      signal,
      timeout: TIMEOUT_MS,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err = (err + d).slice(-2000); });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) {
        return reject(new Error(/No module named 'zaindu'/.test(err)
          ? 'Zaindu no está instalado en este servidor.'
          : /OllamaError/.test(err)
            ? 'Zaindu no ha podido usar el servidor de modelos locales (Ollama).'
            : 'Zaindu no ha podido responder.'));
      }
      try { resolve(JSON.parse(out)); } catch { reject(new Error('Zaindu no ha podido responder.')); }
    });
    child.stdin.end(text);
  });
}
