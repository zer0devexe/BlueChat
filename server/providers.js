import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { executeTask, EFFORT_LEVELS } from './claudeRunner.js';
import { executeCodexTask } from './codexRunner.js';
import { codexReconnectRequired, ensureCodexAuth, getCodexBinary } from './codexAuth.js';
import { executeGeminiTask, getGeminiBinary } from './geminiRunner.js';
import { getGeminiAuthState, onGeminiAuthChange } from './geminiAuth.js';
import { geminiPackageDir } from './toolsManager.js';
import { executeAgyTask, getAgyBinary, hasAgy, probeAgyAuth } from './agyRunner.js';
import { readCodexCatalog } from './codexCatalog.js';
import { executeOllamaTask, ollamaModels } from './ollamaRunner.js';

// Proveedores: cada uno usa la suscripción de su CLI oficial (Claude Code, Codex, Gemini CLI)
export const PROVIDERS = {
  claude: { name: 'Claude', cli: 'Claude Code' },
  codex: { name: 'ChatGPT', cli: 'Codex' },
  gemini: { name: 'Gemini', get cli() { return useAgy() ? 'Antigravity CLI' : 'Gemini CLI'; } },
  ollama: { name: 'Modelo local', cli: 'Ollama' }
};

// Gemini se puede usar con Antigravity CLI (suscripción de Google AI) o con Gemini CLI.
// La elección se guarda aparte del resto de la configuración.
const GEMINI_BACKENDS = ['antigravity', 'gemini'];
const GEMINI_BACKEND_FILE = path.join(os.homedir(), '.bluechat_gemini.json');
let geminiBackend = null;
try {
  const saved = JSON.parse(fs.readFileSync(GEMINI_BACKEND_FILE, 'utf-8')).backend;
  if (GEMINI_BACKENDS.includes(saved)) geminiBackend = saved;
} catch {
  // sin elección guardada: Antigravity si está instalado
}

function useAgy() {
  return hasAgy() && geminiBackend !== 'gemini';
}

export function getGeminiBackend() {
  return useAgy() ? 'antigravity' : 'gemini';
}

export function setGeminiBackend(backend) {
  if (!GEMINI_BACKENDS.includes(backend)) throw new Error('Opción de Gemini no válida');
  if (backend === 'antigravity' && !hasAgy()) throw new Error('Antigravity CLI no está instalado');
  geminiBackend = backend;
  fs.writeFileSync(GEMINI_BACKEND_FILE, JSON.stringify({ backend }, null, 2));
  invalidateProvidersStatus();
}

/**
 * Proveedor de un modelo: los de ChatGPT y Gemini llevan `provider` en el catálogo; por el id como respaldo
 */
export function providerOf(modelId) {
  const id = String(modelId || '').toLowerCase();
  if (id.startsWith('ollama:')) return 'ollama';
  if (id.startsWith('agy:')) return 'gemini';
  if (/^(gpt|o\d|codex)/.test(id)) return 'codex';
  if (id.includes('gemini')) return 'gemini';
  return 'claude';
}

// --------------------------------------------------------------------------
// Catálogo de modelos de ChatGPT (lo publica Codex) y de Gemini
// --------------------------------------------------------------------------
const CODEX_REFRESH_MS = 60 * 60 * 1000;
let codexCatalog = null;
let codexCatalogAt = 0;
let codexRefresh = null;
const codexListeners = new Set();

export function onCodexCatalogUpdated(listener) {
  codexListeners.add(listener);
  return () => codexListeners.delete(listener);
}

function refreshCodexCatalog() {
  if (codexRefresh) return codexRefresh;
  if (Date.now() - codexCatalogAt < (codexCatalog ? CODEX_REFRESH_MS : 30000)) return Promise.resolve();
  codexRefresh = Promise.resolve(ensureCodexAuth()).then(auth => {
    if (auth === 'reconnect') return null;
    return readCodexCatalog(getCodexBinary());
  }).then(list => {
    if (!list) return;
    const changed = JSON.stringify(list) !== JSON.stringify(codexCatalog);
    codexCatalog = list;
    codexCatalogAt = Date.now();
    if (changed) for (const listener of codexListeners) listener();
  }).catch(error => {
    codexCatalogAt = codexCatalog ? Date.now() - CODEX_REFRESH_MS + 30000 : Date.now();
    console.warn(`[modelos] No se pudo cargar el catálogo de Codex: ${error.message}`);
  }).finally(() => { codexRefresh = null; });
  return codexRefresh;
}

export const waitForCodexCatalog = () => refreshCodexCatalog();

function codexModels() {
  refreshCodexCatalog();
  return (codexCatalog || []).map((m, i) => ({
    id: m.slug,
    name: m.display_name || m.slug,
    tag: 'ChatGPT',
    badge: 'ChatGPT',
    desc: m.description || 'Con tu suscripción de ChatGPT (Codex)',
    provider: 'codex',
    effortLevels: (m.supported_reasoning_levels || [])
      .map(r => (typeof r === 'string' ? r : r.reasoningEffort || r.effort))
      .filter(level => EFFORT_LEVELS.includes(level)),
    ...((m.isDefault || (i === 0 && !codexCatalog.some(model => model.isDefault))) ? { providerDefault: true } : {})
  }));
}

// Gemini: el catálogo sale del propio Gemini CLI instalado (sus modelDefinitions), así siempre
// coincide con lo que el CLI sabe ejecutar. Con GEMINI_API_KEY se completa con la API de Google.
const GEMINI_FALLBACK = [
  { id: 'gemini-3.1-pro-preview', tier: 'pro', isPreview: true },
  { id: 'gemini-3.5-flash', tier: 'flash', isPreview: false }
];
const GEMINI_REFRESH_MS = 60 * 60 * 1000;
const GEMINI_TIER_ORDER = { pro: 0, flash: 1, 'flash-lite': 2 };
const GEMINI_TIER_DESC = {
  pro: 'El más capaz de Gemini',
  flash: 'Rápido para tareas del día a día',
  'flash-lite': 'El más ligero y rápido'
};
let geminiCatalog = null;
let geminiCliCatalog = null;
let geminiCatalogAt = 0;
let geminiCatalogRefresh = null;

function geminiBundleDir() {
  const pkg = geminiPackageDir();
  return pkg ? path.join(pkg, 'bundle') : null;
}

/** Lee los modelos visibles de los modelDefinitions del bundle de Gemini CLI */
function readGeminiCliCatalog() {
  const dir = geminiBundleDir();
  if (!dir || !fs.existsSync(dir)) return [];
  const entry = /"(gemini-[\w.-]+)":\s*\{\s*(?:displayName:\s*"[^"]*",\s*)?tier:\s*"([^"]+)",\s*family:\s*"[^"]+",\s*isPreview:\s*(true|false),\s*isVisible:\s*(true|false)/g;
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    const text = fs.readFileSync(path.join(dir, file), 'utf-8');
    const at = text.indexOf('modelDefinitions: {\n    // Concrete Models');
    if (at === -1) continue;
    const block = text.slice(at, text.indexOf('// Aliases', at));
    const models = [];
    for (const m of block.matchAll(entry)) {
      if (m[4] === 'true') models.push({ id: m[1], tier: m[2], isPreview: m[3] === 'true' });
    }
    if (models.length) return models;
  }
  return [];
}

/** Modelos de la API de Gemini (solo si hay GEMINI_API_KEY en el .env) */
async function fetchGeminiApiCatalog() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return [];
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', {
    headers: { 'x-goog-api-key': key },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) return [];
  const data = await res.json();
  return geminiEntries((data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => String(m.name || '').replace(/^models\//, '')));
}

/** Ids de modelo de texto de Gemini -> entradas del catálogo (sin imagen, audio, embeddings, etc.) */
function geminiEntries(ids) {
  return [...new Set(ids)]
    .filter(id => /^gemini-\d[\w.]*(-[a-z0-9.]+)*$/.test(id) && !/(image|tts|audio|live|embedding|computer-use|customtools|-\d{2,}$)/.test(id))
    .map(id => ({
      id,
      tier: id.includes('flash-lite') ? 'flash-lite' : id.includes('flash') ? 'flash' : 'pro',
      isPreview: /preview|exp/.test(id)
    }));
}

/**
 * Con la cuenta de Google de Gemini CLI (sin GEMINI_API_KEY): los modelos que Code Assist da a la cuenta,
 * según su cuota (lo mismo que consulta el CLI para /stats). Así aparecen modelos nuevos antes de que el
 * CLI instalado los conozca. Solo lee el token guardado por el CLI: si ha caducado no se renueva aquí
 * (lo hace el propio CLI al usarlo) y se queda el catálogo del CLI.
 */
async function fetchGeminiCodeAssistCatalog() {
  if (process.env.GEMINI_API_KEY) return [];
  let creds;
  try {
    creds = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.gemini', 'oauth_creds.json'), 'utf-8'));
  } catch {
    return [];
  }
  const token = creds?.access_token;
  if (!token || (creds.expiry_date && Date.now() > Number(creds.expiry_date) - 60 * 1000)) return [];
  const base = `${process.env.CODE_ASSIST_ENDPOINT || 'https://cloudcode-pa.googleapis.com'}/${process.env.CODE_ASSIST_API_VERSION || 'v1internal'}`;
  const post = async (method, body) => {
    const res = await fetch(`${base}:${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`Code Assist ${method}: HTTP ${res.status}`);
    return res.json();
  };
  const envProject = process.env.GOOGLE_CLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT_ID || undefined;
  const load = await post('loadCodeAssist', {
    cloudaicompanionProject: envProject,
    metadata: { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI', duetProject: envProject }
  });
  const project = load?.cloudaicompanionProject?.id || load?.cloudaicompanionProject || envProject;
  if (typeof project !== 'string' || !project) return [];
  const quota = await post('retrieveUserQuota', { project });
  return geminiEntries((quota?.buckets || []).map(b => String(b?.modelId || '')));
}

function refreshGeminiCatalog() {
  if (geminiCatalogRefresh) return geminiCatalogRefresh;
  if (Date.now() - geminiCatalogAt < GEMINI_REFRESH_MS) return;
  geminiCatalogAt = Date.now();
  const fromCli = readGeminiCliCatalog();
  if (fromCli.length) geminiCliCatalog = fromCli;
  if (!geminiCatalog && geminiCliCatalog) geminiCatalog = geminiCliCatalog;
  const remote = (source, read) => read().catch(err => {
    console.warn(`[modelos] No se pudo consultar ${source}: ${err.message}`);
    return [];
  });
  geminiCatalogRefresh = Promise.all([
    remote('la API de Gemini', fetchGeminiApiCatalog),
    remote('Code Assist (cuenta de Gemini CLI)', fetchGeminiCodeAssistCatalog)
  ])
    .then(lists => {
      // Lo del CLI primero y, después, lo que solo conocen la API o Code Assist (sin arrastrar consultas viejas)
      const base = geminiCliCatalog || [];
      const known = new Set(base.map(m => m.id));
      // Nada más antiguo que lo que ofrece el CLI (Code Assist también lista modelos retirados del selector)
      const oldest = Math.min(...base.map(m => geminiLabel(m.id).version));
      const extra = lists.flat().filter(m => geminiLabel(m.id).version >= (base.length ? oldest : 0) && !known.has(m.id) && known.add(m.id));
      if (base.length || extra.length) geminiCatalog = [...base, ...extra];
    })
    .finally(() => { geminiCatalogRefresh = null; });
  return geminiCatalogRefresh;
}

/** gemini-3.1-pro-preview -> { version: 3.1, name: 'Gemini 3.1 Pro' } */
function geminiLabel(id) {
  const [, version = '0', rest = ''] = id.match(/^gemini-([\d.]+)-?(.*)$/) || [];
  const words = rest.replace(/-?preview/, '').split('-').filter(Boolean)
    .map(w => (w === 'lite' ? 'Lite' : w[0].toUpperCase() + w.slice(1)));
  return { version: parseFloat(version), name: `Gemini ${version} ${words.join(' ')}`.trim() };
}

// Antigravity CLI (sustituye a Gemini CLI para Google AI Pro/Ultra): `agy models` lista lo que permite
// la cuenta, una entrada por esfuerzo (gemini-3.8-flash-high/-medium/-low). Se agrupan en un modelo
// con sus niveles de esfuerzo, que el runner pasa con --effort.
const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
let agyCatalog = null;
let agyCatalogAt = 0;
let agyCatalogRefresh = null;

export function refreshAgyCatalog() {
  if (!useAgy()) return;
  if (agyCatalogRefresh) return agyCatalogRefresh;
  if (Date.now() - agyCatalogAt < GEMINI_REFRESH_MS) return;
  agyCatalogAt = Date.now();
  agyCatalogRefresh = new Promise(resolve => {
    execFile(getAgyBinary(), ['models'], { timeout: 5000, maxBuffer: 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
  }).then(stdout => {
    const groups = new Map();
    for (const line of stdout.split('\n')) {
      const [slug, display] = line.split('\t').map(x => x && x.trim());
      if (!slug || !display || !/^[a-z0-9][a-z0-9.-]*$/.test(slug)) continue;
      const [, base = slug, effort] = slug.match(/^(.*?)(?:-(low|medium|high|xhigh|max))?$/) || [];
      if (!groups.has(base)) groups.set(base, { id: base, name: display.replace(/\s*\((High|Medium|Low|XHigh|Max)\)$/, ''), efforts: [] });
      if (effort) groups.get(base).efforts.push(effort);
    }
    if (groups.size) agyCatalog = [...groups.values()];
  }).finally(() => { agyCatalogRefresh = null; });
  return agyCatalogRefresh;
}

function agyModels() {
  refreshAgyCatalog();
  return (agyCatalog || [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', efforts: AGY_EFFORTS }]).map((m, i) => {
    return {
      id: m.id.startsWith('gemini-') ? m.id : `agy:${m.id}`,
      name: m.name,
      desc: 'Disponible en Antigravity',
      tag: 'Antigravity',
      badge: 'Antigravity',
      provider: 'gemini',
      effortLevels: AGY_EFFORTS.filter(level => m.efforts.includes(level) && EFFORT_LEVELS.includes(level)),
      ...(i === 0 ? { providerDefault: true } : {})
    };
  });
}

function geminiModels() {
  if (useAgy()) return agyModels();
  refreshGeminiCatalog();
  const sorted = (geminiCatalog || GEMINI_FALLBACK)
    .map(m => ({ ...m, ...geminiLabel(m.id) }))
    .sort((a, b) => b.version - a.version || (GEMINI_TIER_ORDER[a.tier] ?? 9) - (GEMINI_TIER_ORDER[b.tier] ?? 9) || a.isPreview - b.isPreview);
  const models = [
    { id: 'auto-gemini-3', name: 'Gemini Auto', desc: 'Elige entre Pro y Flash según la tarea' },
    ...sorted.map(m => ({
      id: m.id,
      name: m.name,
      desc: `${GEMINI_TIER_DESC[m.tier] || 'Modelo de Gemini'}${m.isPreview ? ' · preview' : ''}`
    }))
  ];
  return models.map((m, i) => ({
    ...m,
    tag: 'Gemini',
    badge: 'Gemini',
    provider: 'gemini',
    effortLevels: [],
    ...(i === 0 ? { providerDefault: true } : {})
  }));
}

/**
 * Vuelve a leer ya los catálogos de Codex, Gemini CLI y Antigravity, sin esperar a que caduque la caché
 * (tras actualizar una herramienta o al sincronizar a mano). Si había una lectura en curso, se espera y se
 * repite, porque pudo empezar con el ejecutable anterior.
 */
export async function refreshProviderCatalogs() {
  await Promise.all([codexRefresh, geminiCatalogRefresh, agyCatalogRefresh].map(p => p && p.catch(() => {})));
  codexCatalogAt = 0;
  geminiCatalogAt = 0;
  agyCatalogAt = 0;
  await Promise.all([refreshCodexCatalog(), refreshGeminiCatalog(), refreshAgyCatalog()]);
}

/**
 * Modelos de ChatGPT y Gemini que se añaden al catálogo de Claude
 */
export function getProviderModels() {
  return [...codexModels(), ...geminiModels(), ...ollamaModels()];
}

// --------------------------------------------------------------------------
// Estado de las cuentas
// --------------------------------------------------------------------------
const STATUS_TTL_MS = 30 * 1000;
let statusCache = null;
let statusAt = 0;
let agyAuth = null;
let agyAuthAt = 0;
let agyAuthProbe = null;

export function refreshAgyAuth({ force = false } = {}) {
  if (!useAgy()) return;
  if (agyAuthProbe) return agyAuthProbe;
  if (!force && Date.now() - agyAuthAt < STATUS_TTL_MS) return;
  agyAuthProbe = probeAgyAuth().then(result => {
    agyAuth = result;
    agyAuthAt = Date.now();
    statusCache = null;
  }).finally(() => { agyAuthProbe = null; });
  return agyAuthProbe;
}

/** Olvidar el estado en caché (p. ej. tras instalar Antigravity o Gemini CLI) */
export function invalidateProvidersStatus() {
  agyAuthAt = 0;
  agyCatalogAt = 0;
  statusCache = null;
}

onGeminiAuthChange(() => invalidateProvidersStatus());

export function getProvidersStatus() {
  refreshAgyAuth();
  const reconnectRequired = codexReconnectRequired();
  const withCodexNotice = () => ({
    ...statusCache,
    codex: { loggedIn: statusCache.codex.loggedIn && !reconnectRequired, reconnectRequired }
  });
  if (statusCache && Date.now() - statusAt < STATUS_TTL_MS) return withCodexNotice();
  let codex = false;
  try {
    // Codex escribe el estado en stderr y sale con código 1 si no hay sesión
    execFileSync(getCodexBinary(), ['login', 'status'], { encoding: 'utf-8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
    codex = true;
  } catch {
    codex = false;
  }
  const geminiAuth = getGeminiAuthState();
  const agyActive = useAgy();
  const gemini = agyActive ? agyAuth : geminiAuth.loggedIn;
  statusCache = {
    codex: { loggedIn: codex },
    gemini: {
      loggedIn: gemini,
      account: geminiAuth.account,
      expiresAt: geminiAuth.expiresAt,
      expired: geminiAuth.expired,
      hasRefreshToken: geminiAuth.hasRefreshToken,
      refreshing: geminiAuth.refreshing,
      needsReauth: agyActive ? false : geminiAuth.needsReauth,
      notice: agyActive ? null : geminiAuth.notice,
      lastRefreshAt: geminiAuth.lastRefreshAt,
      backend: getGeminiBackend(),
      backends: hasAgy() ? GEMINI_BACKENDS : ['gemini']
    }
  };
  statusAt = Date.now();
  return withCodexNotice();
}

// --------------------------------------------------------------------------
// Ejecutar con el proveedor del modelo
// --------------------------------------------------------------------------
export function executeWithProvider(provider, options) {
  if (provider === 'ollama') return executeOllamaTask(options);
  if (provider === 'codex') return executeCodexTask(options);
  if (provider === 'gemini') return (useAgy() || options.model?.startsWith('agy:')) ? executeAgyTask(options) : executeGeminiTask(options);
  return executeTask(options);
}
