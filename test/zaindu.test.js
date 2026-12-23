import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { askZaindu, zainduMarkdown, ZAINDU_MAX_CHARS } from '../server/zaindu.js';
import { ollamaModels } from '../server/ollamaRunner.js';

test('Zaindu y MedGemma salen en el catálogo local', () => {
  assert.deepEqual(ollamaModels().map(m => m.id), ['ollama:medgemma:4b', 'ollama:zaindu-eu:1.0']);
  assert.equal(ollamaModels().filter(m => m.providerDefault).length, 1);
});

test('la ficha se muestra literal, con su fuente y el aviso de beta', () => {
  const md = zainduMarkdown({ method: 'card', note: '', cards: [{ title: 'T', text: 'Testua.', refs: ['https://www.nhs.uk/x', 'javascript:alert(1)'] }] });
  assert.match(md, /### Fitxa hau aurkitu dut/);
  assert.match(md, /Testua\./);
  assert.match(md, /\[nhs\.uk\]\(https:\/\/www\.nhs\.uk\/x\)/);
  assert.doesNotMatch(md, /javascript/);
  assert.match(md, /berrikusi gabe/);
});

test('el aviso de emergencia va el primero', () => {
  const md = zainduMarkdown({ method: 'abstain-none', note: 'Norbait gaizki badago une honetan, deitu 112ra orain; ez itxaron erantzun honen zain. Ez dakit. Ez dut fitxarik.', cards: [] });
  assert.match(md, /^### Ez dakit\n\n\*\*Norbait gaizki badago.*zain\.\*\*\n\nEz dut fitxarik\./);
  assert.match(zainduMarkdown({ method: 'emergency-other', note: 'Deitu 112ra orain.', cards: [] }), /^### Deitu 112ra\n\n\*\*Deitu 112ra orain\.\*\*/);
});

test('la pregunta llega entera por stdin y los fallos se explican', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zaindu-'));
  const before = process.env.ZAINDU_HOME;
  process.env.ZAINDU_HOME = dir;
  try {
    await assert.rejects(askZaindu('Kaixo'), /no está instalado/);
    fs.mkdirSync(path.join(dir, 'zaindu'));
    fs.writeFileSync(path.join(dir, 'zaindu/__init__.py'), '');
    fs.writeFileSync(path.join(dir, 'zaindu/core.py'), 'def answer(q):return dict(method="card",note=q,cards=[])\n');
    assert.equal((await askZaindu('--help; "ñ" $HOME')).note, '--help; "ñ" $HOME');
    await assert.rejects(askZaindu('a'.repeat(ZAINDU_MAX_CHARS + 1)), /600/);
    await assert.rejects(askZaindu('  '), /Escribe/);
    await assert.rejects(askZaindu('a', { signal: AbortSignal.abort() }), { name: 'AbortError' });
  } finally {
    if (before === undefined) delete process.env.ZAINDU_HOME; else process.env.ZAINDU_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
