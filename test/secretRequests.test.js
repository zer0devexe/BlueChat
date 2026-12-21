import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { registerTask, unregisterTask, requestPermission, answerPermission, listPendingFor } from '../server/permissionManager.js';

test('La solicitud sensible se responde únicamente por su dueño y devuelve un archivo privado temporal', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bluechat-secret-test-'));
  const task = registerTask({ owner: 'alice', chatId: 'chat', secretRoot: root, auto: () => ({ behavior: 'allow' }) });
  t.after(() => {
    unregisterTask(task);
    fs.rmSync(root, { force: true, recursive: true });
  });

  const result = requestPermission(task, { tool_name: 'request_secret', input: { label: 'API_KEY', reason: 'Autenticación' } });
  const [request] = listPendingFor('alice');
  assert.equal(request.tool, 'request_secret');
  assert.deepEqual(listPendingFor('bob'), []);
  assert.equal(answerPermission(request.id, 'bob', { allow: true, value: 'intruso' }), false);
  assert.equal(answerPermission(request.id, 'alice', { allow: true, value: '' }), false);
  assert.equal(answerPermission(request.id, 'alice', { allow: true, always: true, value: 'clave-de-prueba' }), true);
  const decision = await result;
  assert.equal(decision.behavior, 'allow');
  assert.equal(JSON.stringify(decision).includes('clave-de-prueba'), false);
  assert.equal(fs.readFileSync(decision.updatedInput.path, 'utf8'), 'clave-de-prueba');
  if (process.platform !== 'win32') assert.equal(fs.statSync(decision.updatedInput.path).mode & 0o777, 0o600);
  assert.deepEqual(listPendingFor('alice'), []);

  const another = requestPermission(task, { tool_name: 'request_secret', input: { label: 'TOKEN', reason: 'Acceso' } });
  assert.equal(listPendingFor('alice').length, 1);
  unregisterTask(task);
  assert.equal((await another).behavior, 'deny');
  assert.equal(fs.existsSync(decision.updatedInput.path), false);
});

test('El revisor y las solicitudes incompletas no pueden solicitar un dato sensible', async () => {
  const reviewer = registerTask({ owner: 'alice', chatId: 'review' });
  assert.equal((await requestPermission(reviewer, { tool_name: 'request_secret', input: { label: 'API_KEY', reason: 'Acceso' } })).behavior, 'deny');
  unregisterTask(reviewer);
  const developer = registerTask({ owner: 'alice', chatId: 'chat', secretRoot: os.tmpdir() });
  assert.equal((await requestPermission(developer, { tool_name: 'request_secret', input: { label: 'API_KEY' } })).behavior, 'deny');
  unregisterTask(developer);
});

test('MCP ofrece request_secret y devuelve solo la ruta autorizada', async (t) => {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push(JSON.parse(body));
    res.end(JSON.stringify({ behavior: 'allow', updatedInput: { path: '/private/secret-file' } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/permissionMcp.js', import.meta.url))], {
    env: { ...process.env, BLUECHAT_SECRET_ENABLED: '1', BLUECHAT_PERMISSION_URL: `http://127.0.0.1:${server.address().port}`, BLUECHAT_PERMISSION_SECRET: 'test' }
  });
  const lines = createInterface({ input: child.stdout });
  t.after(() => {
    lines.close();
    child.kill();
    server.close();
  });
  async function ask(id, method, params) {
    const response = once(lines, 'line');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return JSON.parse((await response)[0]);
  }
  const list = await ask(1, 'tools/list');
  assert.ok(list.result.tools.some(tool => tool.name === 'request_secret'));
  const input = { label: 'API_KEY', reason: 'Acceso' };
  const result = await ask(2, 'tools/call', { name: 'request_secret', arguments: input });
  assert.equal(result.result.isError, false);
  assert.match(result.result.content[0].text, /private\/secret-file/);
  assert.deepEqual(calls, [{ tool_name: 'request_secret', input }]);
});
