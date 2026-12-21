import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const fakeCodex = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const dir = process.env.CODEX_HOME;
const authFile = path.join(dir, 'auth.json');
const trace = (value) => fs.appendFileSync(path.join(dir, 'trace'), value + '\n');
const mode = fs.readFileSync(path.join(dir, 'mode'), 'utf8');
const send = (message) => console.log(JSON.stringify(message));

if (process.argv[2] === 'app-server') {
  readline.createInterface({ input: process.stdin }).on('line', line => {
    const request = JSON.parse(line);
    if (request.method === 'initialize') send({ id: request.id, result: {} });
    if (request.method !== 'account/read') return;
    if (request.params.refreshToken !== true) process.exit(2);
    trace('refresh');
    if (mode !== 'revoked') {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const access = Buffer.from(JSON.stringify({ exp })).toString('base64url');
      fs.writeFileSync(authFile, JSON.stringify({
        auth_mode: 'chatgpt', tokens: { access_token: 'fixture.' + access + '.fixture' }
      }));
      // El CLI puede persistir la renovación aunque falle una operación posterior del RPC.
      send({ id: request.id, error: { code: -32603 } });
    } else {
      // El CLI aún puede devolver el perfil que tenía en caché.
      send({ id: request.id, result: { account: { type: 'chatgpt' } } });
    }
  });
} else {
  process.stdin.resume();
  process.stdin.on('end', () => {
    const resume = process.argv.indexOf('resume');
    trace(resume < 0 ? 'exec' : 'resume ' + process.argv[resume + 1]);
    const attempts = fs.readFileSync(path.join(dir, 'trace'), 'utf8').trim().split('\n').length;
    if ((mode === 'busyOnce' && attempts === 1) || mode === 'busyAfterStart') {
      if (mode === 'busyAfterStart') send({ type: 'turn.started' });
      console.error('thread-store conflict: thread fixture-session already has an active writer');
      process.exitCode = 1;
      return;
    }
    if (['slowClose', 'stuckClose'].includes(mode) && attempts === 1) {
      // El CLI sigue cerrando su almacenamiento durante un instante tras SIGTERM.
      process.on('SIGTERM', () => { if (mode === 'slowClose') setTimeout(() => process.exit(0), 400); });
      fs.writeFileSync(path.join(dir, 'slow-ready'), '');
      setTimeout(() => process.exit(0), 10000);
      return;
    }
    send({ type: 'thread.started', thread_id: 'fixture-session' });
    const expired = mode === 'always401' || (mode === 'first401' && resume < 0);
    if (expired) {
      if (mode === 'first401') send({ type: 'item.completed', item: { id: 'tool', type: 'file_change' } });
      send({ type: 'turn.failed', error: { message: 'Unexpected status 401 Unauthorized' } });
      process.exitCode = 1;
    } else {
      if (mode === 'cliRecovered') send({ type: 'error', message: 'Unexpected status 401 Unauthorized' });
      send({ type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'Listo' } });
      send({ type: 'turn.completed', usage: { output_tokens: 1 } });
    }
  });
}
`;

test('renueva la sesión de Codex y se recupera de errores de autenticación', {
  skip: process.platform === 'win32'
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bluechat-codex-auth-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const previous = { data: process.env.BLUECHAT_DATA_DIR, codex: process.env.CODEX_HOME };
  process.env.BLUECHAT_DATA_DIR = dir;
  process.env.CODEX_HOME = dir;
  t.after(() => {
    for (const [name, value] of [['BLUECHAT_DATA_DIR', previous.data], ['CODEX_HOME', previous.codex]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const { toolSpecs } = await import('../server/toolsManager.js');
  const codex = toolSpecs().codex;
  if (!codex) return t.skip('Plataforma sin binario de Codex');
  const codexDir = path.join(dir, 'tools', 'codex');
  const bin = path.join(codexDir, codex.entry);
  await fs.mkdir(path.dirname(bin), { recursive: true });
  await fs.writeFile(path.join(codexDir, 'bluechat-tool.json'), '{}');
  await fs.writeFile(bin, `#!${process.execPath}\n${fakeCodex}`, { mode: 0o700 });

  const { executeCodexTask } = await import('../server/codexRunner.js');
  const { codexReconnectRequired, onCodexReconnectChanged, ensureCodexAuth, startCodexAuthChecks } = await import('../server/codexAuth.js');
  const { cancelActiveTask, isTaskActive } = await import('../server/claudeRunner.js');
  const notices = [];
  onCodexReconnectChanged(required => notices.push(required));
  const traceFile = path.join(dir, 'trace');
  const trace = async () => (await fs.readFile(traceFile, 'utf8')).trim().split('\n').filter(Boolean);
  async function prepare(mode, { expired = false } = {}) {
    const exp = expired ? 1 : Math.floor(Date.now() / 1000) + 7200;
    const access = Buffer.from(JSON.stringify({ exp })).toString('base64url');
    await fs.writeFile(path.join(dir, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt', last_refresh: mode, tokens: { access_token: 'fixture.' + access + '.fixture' }
    }));
    await fs.writeFile(path.join(dir, 'mode'), mode);
    await fs.writeFile(traceFile, '');
  }
  function run(owner = 'admin', sessionId = null) {
    return new Promise(resolve => executeCodexTask({
      owner, sessionId, workspace: dir, prompt: 'Tarea de prueba', model: 'gpt-test',
      onEvent() {}, onDone: resolve, onError: resolve
    }));
  }

  await t.test('comparte una renovación anticipada entre dos tareas', async () => {
    await prepare('expired', { expired: true });
    const results = await Promise.all([run('admin'), run('reviewer')]);
    assert.ok(results.every(result => result.success));
    assert.deepEqual(await trace(), ['refresh', 'exec', 'exec']);
  });

  await t.test('comprueba periódicamente la sesión aunque no haya tareas', async t => {
    await prepare('initial');
    let check;
    t.mock.method(globalThis, 'setInterval', callback => {
      check = callback;
      return { unref() {} };
    });
    startCodexAuthChecks();
    assert.deepEqual(await trace(), []);
    await prepare('periodic', { expired: true });
    assert.equal(await check(), 'ready');
    assert.deepEqual(await trace(), ['refresh']);
  });

  await t.test('continúa el trabajo del turno tras un 401', async () => {
    await prepare('first401');
    const result = await run();
    assert.equal(result.text, 'Listo');
    assert.deepEqual(await trace(), ['exec', 'refresh', 'resume fixture-session']);
  });

  await t.test('reintenta la misma sesión si Codex aún conserva un escritor al reanudar', async () => {
    await prepare('busyOnce');
    const result = await run('admin', 'fixture-session');
    assert.equal(result.success, true);
    assert.equal(result.sessionId, 'fixture-session');
    assert.equal(result.text, 'Listo');
    assert.deepEqual(await trace(), ['resume fixture-session', 'resume fixture-session']);
  });

  await t.test('no repite un turno que ya había comenzado', async () => {
    await prepare('busyAfterStart');
    const result = await run('admin', 'fixture-session');
    assert.equal(result.success, false);
    assert.match(result.message, /Codex aún está cerrando/);
    assert.deepEqual(await trace(), ['resume fixture-session']);
  });

  await t.test('espera al cierre del escritor anterior antes de reanudar tras cancelar', async () => {
    await prepare('slowClose');
    const first = run('admin', 'fixture-session');
    const marker = path.join(dir, 'slow-ready');
    for (let i = 0; i < 100; i++) {
      try { await fs.access(marker); break; } catch { await new Promise(resolve => setTimeout(resolve, 20)); }
    }
    await fs.access(marker);
    assert.equal(cancelActiveTask('admin').canceled, true);
    const second = run('admin', 'fixture-session');
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.deepEqual(await trace(), ['resume fixture-session']);
    assert.match((await first).message, /cancelada/);
    assert.equal((await second).success, true);
    assert.deepEqual(await trace(), ['resume fixture-session', 'resume fixture-session']);
  });

  await t.test('termina el proceso cancelado si no responde a SIGTERM', async () => {
    await prepare('stuckClose');
    const marker = path.join(dir, 'slow-ready');
    await fs.rm(marker, { force: true });
    const first = run('admin', 'fixture-session');
    for (let i = 0; i < 100; i++) {
      try { await fs.access(marker); break; } catch { await new Promise(resolve => setTimeout(resolve, 20)); }
    }
    await fs.access(marker);
    assert.equal(cancelActiveTask('admin').canceled, true);
    const second = run('admin', 'fixture-session');
    const start = Date.now();
    assert.match((await first).message, /cancelada/);
    assert.ok(Date.now() - start < 6000);
    assert.equal((await second).success, true);
    assert.deepEqual(await trace(), ['resume fixture-session', 'resume fixture-session']);
  });

  await t.test('respeta el turno que Codex recupera por sí mismo', async () => {
    await prepare('cliRecovered');
    assert.equal((await run()).success, true);
    assert.deepEqual(await trace(), ['exec']);
  });

  await t.test('publica un aviso cuando el CLI conserva la credencial vencida', async () => {
    await prepare('revoked', { expired: true });
    assert.match((await run()).message, /Reconecta ChatGPT/);
    assert.equal(codexReconnectRequired(), true);
    assert.match((await run()).message, /Reconecta ChatGPT/);
    assert.deepEqual(await trace(), ['refresh']);
    await prepare('manual-login');
    assert.equal(await ensureCodexAuth(), 'ready');
    assert.deepEqual(notices, [true, false]);
  });

  await t.test('un segundo 401 termina el único reintento', async () => {
    await prepare('always401');
    assert.match((await run()).message, /Reconecta ChatGPT/);
    assert.deepEqual(await trace(), ['exec', 'refresh', 'exec']);
  });

  await t.test('cancelar durante la renovación impide lanzar la tarea', async () => {
    await prepare('cancelled', { expired: true });
    const result = run();
    assert.equal(cancelActiveTask('admin').canceled, true);
    assert.match((await result).message, /cancelada/);
    assert.equal(isTaskActive('admin'), false);
    assert.deepEqual(await trace(), ['refresh']);
  });
});
