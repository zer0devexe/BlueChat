import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Como el CLI real: «auth status» dice que hay sesión pero no renueva; «-p /usage» sí.
const fakeClaude = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.CLAUDE_CONFIG_DIR;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'trace'), args.join(' ') + '\\n');
if (args[0] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true }));
} else if (args[0] === '-p' && args[1] === '/usage' && !fs.existsSync(path.join(dir, 'revoked'))) {
  fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: 'new', refreshToken: 'new', expiresAt: Date.now() + 3600000 }
  }));
}
`;

test('renueva la sesión caducada aunque «auth status» no lo haga', { skip: process.platform === 'win32' }, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bluechat-claude-auth-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const tool = path.join(root, 'data', 'tools', 'claude');
  const config = path.join(root, 'config');
  await fs.mkdir(tool, { recursive: true });
  await fs.mkdir(config);
  await fs.writeFile(path.join(tool, 'claude'), fakeClaude, { mode: 0o755 });
  await fs.writeFile(path.join(tool, 'bluechat-tool.json'), '{"version":"0.0.0"}');
  process.env.BLUECHAT_DATA_DIR = path.join(root, 'data');
  process.env.CLAUDE_CONFIG_DIR = config;
  process.env.MODE = 'Hoster';

  const expire = () => fs.writeFile(path.join(config, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: 'old', refreshToken: 'old', expiresAt: Date.now() - 1000 }
  }));
  const { renewClaudeLogin, getClaudeAuthNotice } = await import('../server/claudeAuthKeeper.js');

  await expire();
  const renewed = await renewClaudeLogin('test');
  assert.equal(renewed.ok, true);
  assert.ok(renewed.expiresAt > Date.now());
  assert.equal(getClaudeAuthNotice(), null);
  const trace = await fs.readFile(path.join(config, 'trace'), 'utf8');
  assert.match(trace, /^-p \/usage --no-session-persistence --strict-mcp-config --settings /);

  await expire();
  await fs.writeFile(path.join(config, 'revoked'), '');
  assert.equal((await renewClaudeLogin('test')).ok, false);
  assert.equal(getClaudeAuthNotice()?.code, 'relogin_required');
});
