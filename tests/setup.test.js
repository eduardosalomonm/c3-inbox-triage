'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { setup } = require('../scripts/setup');

const root = path.join(__dirname, '..');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-desk-setup-'));
try {
  for (const file of ['config/profiles/example-store.json', 'config/operations.example.json', '.env.example']) {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(directory, file));
  }

  const first = setup(directory);
  assert.ok(first.every((result) => result.created), 'a fresh checkout gets all three private files');
  const env = fs.readFileSync(path.join(directory, '.env'), 'utf8');
  const n8nKey = env.match(/^N8N_ENCRYPTION_KEY=([a-f0-9]{64})$/m);
  const deskKey = env.match(/^INBOX_DESK_KEY=([a-f0-9]{64})$/m);
  assert.ok(n8nKey && deskKey, 'both placeholders are replaced by 64 hex characters');
  assert.notEqual(n8nKey[1], deskKey[1], 'the two keys must differ');
  assert.ok(!/replace-with/.test(env));
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(directory, '.env')).mode & 0o777, 0o600);

  // Running it again must never overwrite an edited file or rotate a key.
  fs.writeFileSync(path.join(directory, 'config/operations.json'), '{"edited":true}');
  const second = setup(directory);
  assert.ok(second.every((result) => !result.created));
  assert.equal(fs.readFileSync(path.join(directory, 'config/operations.json'), 'utf8'), '{"edited":true}');
  assert.equal(fs.readFileSync(path.join(directory, '.env'), 'utf8'), env);
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}

console.log('✓ setup: creates profile, operations and two distinct keys once, never overwrites');
