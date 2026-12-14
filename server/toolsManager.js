// Herramientas de IA opcionales (Claude Code, Codex, Gemini CLI y Antigravity). Los instaladores ya no las llevan dentro
// (juntas ocupaban más de 700 MB): se instalan desde Ajustes cuando hacen falta. Se descargan del registro de
// npm el paquete de este sistema, se comprueba su integridad (sha512) y se descomprimen en <datos>/tools, sin
// necesitar npm. Si no están instaladas desde la app, se usan las de node_modules (desarrollo, VPS) o las del
// sistema (PATH).
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import os from 'os';
import { execFileSync, spawn } from 'child_process';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { DATA_DIR, projectRoot } from './paths.js';

const REGISTRY = process.env.BLUECHAT_NPM_REGISTRY || 'https://registry.npmjs.org';
export const TOOLS_DIR = path.join(DATA_DIR, 'tools');
const isWin = process.platform === 'win32';

// Versiones probadas con BlueChat: las de package.json (optionalDependencies)
function pinnedVersions() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'));
    return { ...pkg.dependencies, ...pkg.optionalDependencies };
  } catch {
    return {};
  }
}

function isMusl() {
  if (process.platform !== 'linux') return false;
  try {
    return !process.report?.getReport?.().header?.glibcVersionRuntime;
  } catch {
    return false;
  }
}

const CODEX_TRIPLES = {
  'linux-x64': 'x86_64-unknown-linux-musl',
  'linux-arm64': 'aarch64-unknown-linux-musl',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc'
};

/** Qué descargar de cada herramienta para este sistema */
export function toolSpecs({ platform = process.platform, arch = process.arch, musl = isMusl() } = {}) {
  const plat = `${platform}-${arch}`;
  const exe = platform === 'win32' ? '.exe' : '';
  const triple = CODEX_TRIPLES[plat];
  return {
    claude: {
      id: 'claude',
      label: 'Claude Code',
      command: 'claude',
      sizeMB: 300,
      source: '@anthropic-ai/claude-code',
      // El paquete principal solo apunta al de cada plataforma, que trae el binario
      package: (version) => ({ name: `@anthropic-ai/claude-code-${plat}${musl ? '-musl' : ''}`, version }),
      keep: (file) => file === `claude${exe}`,
      entry: `claude${exe}`
    },
    codex: triple ? {
      id: 'codex',
      label: 'Codex (ChatGPT)',
      command: 'codex',
      sizeMB: 330,
      source: '@openai/codex',
      package: (version) => ({ name: '@openai/codex', version: `${version}-${plat}` }),
      // Solo el binario y sus utilidades; el host de voz no hace falta
      keep: (file) => file.startsWith(`vendor/${triple}/`) && !file.startsWith(`vendor/${triple}/codex-resources/voice/`),
      entry: `vendor/${triple}/bin/codex${exe}`
    } : null,
    gemini: {
      id: 'gemini',
      label: 'Gemini CLI',
      command: 'gemini',
      sizeMB: 100,
      source: '@google/gemini-cli',
      package: (version) => ({ name: '@google/gemini-cli', version }),
      keep: (file) => file === 'package.json' || file.startsWith('bundle/'),
      // Un script de JavaScript: se lanza con Node mediante un lanzador
      entry: platform === 'win32' ? 'gemini.cmd' : 'gemini',
      launcher: true
    },
    // No está en npm: se instala con el instalador oficial de Google, que deja `agy` en su sitio
    agy: {
      id: 'agy',
      label: 'Antigravity',
      command: 'agy',
      sizeMB: 150,
      installer: platform === 'win32'
        ? { url: 'https://antigravity.google/cli/install.ps1', file: 'install.ps1', run: (file) => ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file]] }
        : { url: 'https://antigravity.google/cli/install.sh', file: 'install.sh', run: (file) => ['bash', [file]] }
    }
  };
}

/** Dónde deja `agy` su instalador oficial (o el del PATH), o null si no está */
export function agyBinaryPath() {
  const home = os.homedir();
  const candidates = isWin
    ? [path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agy', 'bin', 'agy.exe'), path.join(home, '.local', 'bin', 'agy.exe')]
    : [path.join(home, '.local', 'bin', 'agy')];
  return candidates.find(file => fs.existsSync(file)) || systemBinary('agy');
}

const SPECS = toolSpecs();
export const TOOL_IDS = Object.keys(SPECS).filter(id => SPECS[id]);

const toolDir = (id) => path.join(TOOLS_DIR, id);
function readManifest(id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(toolDir(id), 'bluechat-tool.json'), 'utf-8'));
  } catch {
    return null;
  }
}

/** Ruta del ejecutable instalado desde la app (o null) */
export function appToolBinary(id) {
  const spec = SPECS[id];
  if (!spec || spec.installer || !readManifest(id)) return null;
  const file = path.join(toolDir(id), spec.entry);
  return fs.existsSync(file) ? file : null;
}

function nodeModulesBinary(command) {
  for (const name of isWin ? [`${command}.cmd`, command] : [command]) {
    const file = path.join(projectRoot, 'node_modules', '.bin', name);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function systemBinary(command) {
  try {
    const out = execFileSync(isWin ? 'where' : 'which', [command], { encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).find(Boolean) || null;
  } catch {
    return null;
  }
}

/** El ejecutable que usar para una herramienta: la de la app, la de node_modules o el comando del sistema */
export function toolBinary(id) {
  const spec = SPECS[id];
  if (!spec) return id;
  if (spec.installer) return agyBinaryPath() || spec.command;
  return appToolBinary(id) || nodeModulesBinary(spec.command) || (isWin ? `${spec.command}.cmd` : spec.command);
}

/** ¿Hay algún ejecutable de esta herramienta? (de la app, de node_modules o del sistema) */
export function toolAvailable(id) {
  const spec = SPECS[id];
  if (!spec) return true;
  if (spec.installer) return !!agyBinaryPath();
  return !!(appToolBinary(id) || nodeModulesBinary(spec.command) || systemBinary(spec.command));
}

export const toolLabel = (id) => SPECS[id]?.label || id;

/** Carpeta del paquete de Gemini CLI (para leer su catálogo de modelos) */
export function geminiPackageDir() {
  if (appToolBinary('gemini')) return toolDir('gemini');
  try {
    return fs.realpathSync(path.join(projectRoot, 'node_modules', '@google', 'gemini-cli'));
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------
// Estado
// --------------------------------------------------------------------------
const installs = new Map(); // id -> { status, progress, error }
const latestKnown = new Map(); // id -> versión de npm más nueva que la instalada desde la app
let notify = () => {};
export function setToolsNotifier(fn) { notify = fn; }

const report = (id, patch) => {
  const next = { ...(installs.get(id) || {}), ...patch };
  installs.set(id, next);
  notify({ type: 'tool_install', id, ...next });
};

const LOGIN_ARGS = {
  claude: 'auth login',
  codex: 'login --device-auth',
  agy: 'acp --login'
};

function toolLoginCommand(id, binary) {
  const args = LOGIN_ARGS[id];
  if (!args || !binary) return null;
  const command = isWin
    ? `& '${binary.replaceAll("'", "''")}'`
    : `'${binary.replaceAll("'", "'\"'\"'")}'`;
  return `${command} ${args}`;
}

export function listTools({ includeLoginCommands = false } = {}) {
  return TOOL_IDS.map((id) => {
    const spec = SPECS[id];
    const job = installs.get(id);
    const progressInfo = {
      installing: job?.status === 'installing',
      progress: job?.status === 'installing' ? job.progress || 0 : null,
      error: job?.status === 'error' ? job.error : null
    };
    if (spec.installer) {
      const bin = agyBinaryPath();
      return { id, label: spec.label, sizeMB: spec.sizeMB, installed: !!bin, source: bin ? 'system' : null, version: job?.version || null, ...(includeLoginCommands ? { loginCommand: toolLoginCommand(id, bin) } : {}), ...progressInfo };
    }
    const manifest = readManifest(id);
    const app = appToolBinary(id);
    const bundled = !app && nodeModulesBinary(spec.command);
    const system = !app && !bundled ? systemBinary(spec.command) : null;
    return {
      id,
      label: spec.label,
      sizeMB: spec.sizeMB,
      installed: !!(app || bundled || system),
      source: app ? 'app' : bundled ? 'bundled' : system ? 'system' : null,
      version: app ? manifest.version : null,
      latestVersion: app ? latestKnown.get(id) || null : null,
      ...(includeLoginCommands ? { loginCommand: toolLoginCommand(id, app || bundled || system) } : {}),
      ...progressInfo
    };
  });
}

// --------------------------------------------------------------------------
// Instalar
// --------------------------------------------------------------------------
async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`El registro de npm respondió ${res.status} (${url})`);
  return res.json();
}

// Actualización automática: los modelos nuevos (p. ej. de ChatGPT o Gemini) solo aparecen cuando la
// herramienta que los publica los conoce, así que se sigue la etiqueta `latest` de npm. Se desactiva con
// BLUECHAT_TOOLS_AUTO_UPDATE=0 (entonces solo se avisa de que hay versión nueva).
const AUTO_UPDATE_INTERVAL_MS = 12 * 60 * 60 * 1000;
export function toolsAutoUpdateEnabled() {
  return !/^(0|false|no|off)$/i.test(String(process.env.BLUECHAT_TOOLS_AUTO_UPDATE ?? '').trim());
}

/** Compara x.y.z (sin sufijos): >0 si a es más nueva que b */
export function compareVersions(a, b) {
  const pa = String(a || '').split(/[.-]/).slice(0, 3).map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').split(/[.-]/).slice(0, 3).map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** Última versión estable publicada en npm (etiqueta `latest`), o null si no es x.y.z */
async function latestVersion(spec) {
  const { version } = await getJson(`${REGISTRY}/${spec.source.replace('/', '%2F')}/latest`);
  return /^\d+\.\d+\.\d+$/.test(String(version || '')) ? version : null;
}

/**
 * Versión a instalar. Con la actualización automática, la más nueva entre la fijada y la última de npm.
 * Sin ella: la fijada; con ^x.y.z, la última de esa versión mayor.
 */
async function resolveVersion(spec, { newest = toolsAutoUpdateEnabled() } = {}) {
  const wanted = String(pinnedVersions()[spec.source] || 'latest');
  const exact = wanted.replace(/^[\^~=v]+/, '');
  const fixed = /^\d+\.\d+\.\d+/.test(exact);
  if (fixed && !wanted.startsWith('^') && !newest) return exact;
  let latest = null;
  try {
    latest = await latestVersion(spec);
  } catch (err) {
    if (!fixed) throw err;
  }
  if (!latest) {
    if (fixed) return exact;
    throw new Error(`npm no tiene una versión estable de ${spec.source}`);
  }
  if (!fixed) return latest;
  if (newest) return compareVersions(latest, exact) > 0 ? latest : exact;
  return latest.split('.')[0] === exact.split('.')[0] ? latest : exact;
}

/**
 * Lee un .tgz de npm en streaming y escribe en `dest` los archivos de `package/` que acepta `keep(ruta)`.
 * Formato tar ustar con cabeceras pax y nombres largos de GNU.
 */
export function tarExtractor(dest, keep) {
  let buf = Buffer.alloc(0);
  let file = null; // { remaining, pad, fd | null }
  let longName = null;
  let paxPath = null;
  const destRoot = path.resolve(dest);

  const parseOctal = (b) => parseInt(b.toString('ascii').replace(/\0.*$/s, '').trim() || '0', 8);
  const openEntry = (name, size, mode, type) => {
    const rel = name.replace(/^package\//, '');
    const target = path.resolve(destRoot, rel);
    const safe = name.startsWith('package/') && (target + path.sep).startsWith(destRoot + path.sep);
    let fd = null;
    if (safe && (type === '0' || type === '\0') && keep(rel)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fd = fs.openSync(target, 'w', (mode & 0o111) ? 0o755 : 0o644);
    }
    return { remaining: size, pad: (512 - (size % 512)) % 512, fd, type, chunks: type === 'x' || type === 'L' ? [] : null };
  };

  return new Transform({
    transform(chunk, _enc, done) {
      try {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        for (;;) {
          if (file) {
            if (file.remaining > 0) {
              if (!buf.length) break;
              const take = Math.min(file.remaining, buf.length);
              const part = buf.subarray(0, take);
              if (file.fd !== null) fs.writeSync(file.fd, part);
              if (file.chunks) file.chunks.push(Buffer.from(part));
              file.remaining -= take;
              buf = buf.subarray(take);
              if (file.remaining > 0) break;
            }
            if (buf.length < file.pad) break;
            buf = buf.subarray(file.pad);
            if (file.fd !== null) fs.closeSync(file.fd);
            if (file.type === 'L') longName = Buffer.concat(file.chunks).toString('utf-8').replace(/\0.*$/s, '');
            if (file.type === 'x') {
              const m = Buffer.concat(file.chunks).toString('utf-8').match(/\d+ path=([^\n]*)\n/);
              if (m) paxPath = m[1];
            }
            file = null;
          }
          if (buf.length < 512) break;
          const header = buf.subarray(0, 512);
          buf = buf.subarray(512);
          if (header.every(b => b === 0)) continue; // fin del archivo (bloques vacíos)
          const type = String.fromCharCode(header[156]);
          const prefix = header.subarray(345, 500).toString('utf-8').replace(/\0.*$/s, '');
          const base = header.subarray(0, 100).toString('utf-8').replace(/\0.*$/s, '');
          let name = paxPath || longName || (prefix ? `${prefix}/${base}` : base);
          if (type !== 'x' && type !== 'L' && type !== 'g') { paxPath = null; longName = null; }
          if (type === 'g') name = '';
          file = openEntry(name, parseOctal(header.subarray(124, 136)), parseOctal(header.subarray(100, 108)), type);
        }
        done();
      } catch (err) {
        done(err);
      }
    },
    flush(done) {
      if (file?.fd) fs.closeSync(file.fd);
      done(file && file.remaining > 0 ? new Error('El paquete descargado está incompleto') : null);
    }
  });
}

function writeLauncher(dir, spec) {
  const script = path.join(dir, 'bundle', 'gemini.js');
  if (!fs.existsSync(script)) throw new Error('El paquete de Gemini CLI no trae bundle/gemini.js');
  // `node` del PATH: en la app de escritorio es el atajo al Node de Electron, que cambia de sitio en cada arranque
  if (isWin) fs.writeFileSync(path.join(dir, spec.entry), '@echo off\r\nnode "%~dp0bundle\\gemini.js" %*\r\n');
  else fs.writeFileSync(path.join(dir, spec.entry), '#!/bin/sh\nexec node "$(dirname "$0")/bundle/gemini.js" "$@"\n', { mode: 0o755 });
}

/** Ejecuta el instalador oficial (descargado por HTTPS desde el dominio del fabricante) */
async function runOfficialInstaller(id, spec) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), `bluechat-${id}-`));
  try {
    const res = await fetch(spec.installer.url, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`No se pudo descargar el instalador (${res.status})`);
    const file = path.join(staging, spec.installer.file);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()), { mode: 0o700 });
    report(id, { progress: 20 });
    const [cmd, args] = spec.installer.run(file);
    let output = '';
    await new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { cwd: staging, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const timer = setTimeout(() => { child.kill(); reject(new Error('El instalador tardó demasiado')); }, 10 * 60 * 1000);
      const collect = (d) => {
        output = (output + d.toString()).slice(-4000);
        report(id, { progress: Math.min(90, (installs.get(id)?.progress || 20) + 5) });
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`El instalador terminó con error (${code}): ${output.trim().split(/\r?\n/).slice(-3).join(' ')}`));
      });
    });
    const bin = agyBinaryPath();
    if (!bin) throw new Error('El instalador terminó, pero no se encuentra el ejecutable');
    const version = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
    report(id, { status: 'done', progress: 100, version });
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** Descarga e instala una herramienta (solo una a la vez por herramienta). `version` fuerza una versión concreta */
export async function installTool(id, { version: wantedVersion = null } = {}) {
  const spec = SPECS[id];
  if (!spec) throw new Error('Herramienta desconocida para este sistema');
  if (installs.get(id)?.status === 'installing') return;
  if (spec.installer) {
    report(id, { status: 'installing', progress: 0, error: null });
    try {
      await runOfficialInstaller(id, spec);
    } catch (err) {
      report(id, { status: 'error', error: err.message });
      throw err;
    }
    return;
  }
  report(id, { status: 'installing', progress: 0, error: null });
  const staging = path.join(TOOLS_DIR, `.${id}-${Date.now()}`);
  try {
    const version = wantedVersion || latestKnown.get(id) || await resolveVersion(spec);
    const { name, version: pkgVersion } = spec.package(version);
    const meta = await getJson(`${REGISTRY}/${name.replace('/', '%2F')}/${encodeURIComponent(pkgVersion)}`);
    const { tarball, integrity } = meta.dist || {};
    if (!tarball || !/^sha512-/.test(integrity || '')) throw new Error('El paquete no tiene suma de integridad sha512');

    const res = await fetch(tarball, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`La descarga falló (${res.status})`);
    const total = Number(res.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha512');
    let received = 0;
    let lastReport = 0;
    const meter = new Transform({
      transform(chunk, _enc, done) {
        hash.update(chunk);
        received += chunk.length;
        if (total && Date.now() - lastReport > 300) {
          lastReport = Date.now();
          report(id, { progress: Math.min(99, Math.round((received / total) * 100)) });
        }
        done(null, chunk);
      }
    });
    fs.mkdirSync(staging, { recursive: true });
    await pipeline(Readable.fromWeb(res.body), meter, zlib.createGunzip(), tarExtractor(staging, spec.keep));
    if (`sha512-${hash.digest('base64')}` !== integrity) throw new Error('La descarga no coincide con la suma de integridad: se ha descartado');

    if (spec.launcher) writeLauncher(staging, spec);
    if (!fs.existsSync(path.join(staging, spec.entry))) throw new Error(`El paquete no trae ${spec.entry}`);
    fs.writeFileSync(path.join(staging, 'bluechat-tool.json'), JSON.stringify({ id, package: name, version, entry: spec.entry, installedAt: Date.now() }, null, 2));

    // Cambio atómico: la versión anterior (si había) se borra después
    const dir = toolDir(id);
    const old = fs.existsSync(dir) ? `${dir}.old-${Date.now()}` : null;
    if (old) fs.renameSync(dir, old);
    fs.renameSync(staging, dir);
    if (old) fs.rmSync(old, { recursive: true, force: true });
    if (compareVersions(latestKnown.get(id), version) <= 0) latestKnown.delete(id);
    report(id, { status: 'done', progress: 100, version });
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    report(id, { status: 'error', error: err.message });
    throw err;
  }
}

/** Desinstalar la copia instalada desde la app (las de node_modules o del sistema no se tocan) */
export function uninstallTool(id) {
  if (!SPECS[id]) throw new Error('Herramienta desconocida');
  if (SPECS[id].installer) throw new Error(`${SPECS[id].label} se instala con su instalador oficial: desinstálalo desde el sistema`);
  fs.rmSync(toolDir(id), { recursive: true, force: true });
  installs.delete(id);
  notify({ type: 'tool_install', id, status: 'removed' });
}


// --------------------------------------------------------------------------
// Actualización automática
// --------------------------------------------------------------------------
let checking = null;

/**
 * Compara las herramientas instaladas desde la app con la última versión de npm. Si hay una más nueva,
 * la instala en segundo plano (misma comprobación sha512 que una instalación manual) salvo que la
 * actualización automática esté desactivada: entonces solo se anota para mostrar "Actualizar a x.y.z".
 * Devuelve los ids actualizados. Las de node_modules o del sistema no se tocan.
 */
export function checkToolUpdates({ install = toolsAutoUpdateEnabled() } = {}) {
  if (checking) return checking;
  checking = (async () => {
    const updated = [];
    for (const id of TOOL_IDS) {
      const spec = SPECS[id];
      const manifest = readManifest(id);
      if (spec.installer || !manifest?.version || !appToolBinary(id)) continue;
      let latest;
      try {
        latest = await latestVersion(spec);
      } catch (err) {
        console.warn(`[herramientas] No se pudo consultar la última versión de ${spec.label}: ${err.message}`);
        continue;
      }
      if (!latest || compareVersions(latest, manifest.version) <= 0) {
        latestKnown.delete(id);
        continue;
      }
      const isNew = latestKnown.get(id) !== latest;
      latestKnown.set(id, latest);
      if (!install) {
        if (isNew) notify({ type: 'tool_install', id, ...(installs.get(id) || {}), latestVersion: latest });
        continue;
      }
      if (installs.get(id)?.status === 'installing') continue;
      console.log(`[herramientas] Actualizando ${spec.label} ${manifest.version} → ${latest}`);
      try {
        await installTool(id, { version: latest });
        updated.push(id);
      } catch (err) {
        console.warn(`[herramientas] No se pudo actualizar ${spec.label}: ${err.message}`);
      }
    }
    return updated;
  })().finally(() => { checking = null; });
  return checking;
}

/** Comprueba actualizaciones poco después de arrancar y cada 12 horas */
export function startToolsAutoUpdate({ delayMs = 60 * 1000, intervalMs = AUTO_UPDATE_INTERVAL_MS } = {}) {
  const run = () => checkToolUpdates().catch(err => console.warn(`[herramientas] Error comprobando actualizaciones: ${err.message}`));
  setTimeout(run, delayMs).unref();
  setInterval(run, intervalMs).unref();
}
