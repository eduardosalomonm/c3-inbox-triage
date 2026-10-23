#!/usr/bin/env node
'use strict';

// First-run helper for a real installation.
//
//   npm run setup
//
// Creates the three private files from their examples — profile, operations and
// .env with two fresh random keys — and never overwrites one that exists. It
// contacts no mailbox and starts nothing. Everything it writes is git-ignored.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { ConfigurationError, loadConfiguration } = require('../lib/configuration');

const FILES = [
  ['config/profiles/example-store.json', 'config/classification.rules.json', 'your businesses and known contacts'],
  ['config/operations.example.json', 'config/operations.json', 'mailbox, sender domains and decision rules'],
];

const randomKey = () => crypto.randomBytes(32).toString('hex');

function envFromExample(example) {
  // Two different keys: the n8n one encrypts stored credentials, the Inbox Desk
  // one protects the panel. Reusing one would make a leak of either cost both.
  return example
    .replace(/^N8N_ENCRYPTION_KEY=.*$/m, `N8N_ENCRYPTION_KEY=${randomKey()}`)
    .replace(/^INBOX_DESK_KEY=.*$/m, `INBOX_DESK_KEY=${randomKey()}`);
}

function setup(root = path.resolve(__dirname, '..')) {
  const results = [];
  for (const [from, to, holds] of FILES) {
    const target = path.join(root, to);
    if (fs.existsSync(target)) {
      results.push({ file: to, created: false, holds });
      continue;
    }
    fs.copyFileSync(path.join(root, from), target, fs.constants.COPYFILE_EXCL);
    results.push({ file: to, created: true, holds });
  }

  const env = path.join(root, '.env');
  if (fs.existsSync(env)) {
    results.push({ file: '.env', created: false, holds: 'the two private keys' });
  } else {
    const contents = envFromExample(fs.readFileSync(path.join(root, '.env.example'), 'utf8'));
    fs.writeFileSync(env, contents, { mode: 0o600, flag: 'wx' });
    results.push({ file: '.env', created: true, holds: 'two new random keys (panel password: INBOX_DESK_KEY)' });
  }
  return results;
}

function main() {
  const root = path.resolve(__dirname, '..');
  console.log('Inbox Desk setup · nothing here contacts Gmail or starts a service\n');
  for (const result of setup(root)) {
    console.log(`${result.created ? '✓ created' : '· kept   '} ${result.file.padEnd(34)} ${result.holds}`);
  }

  try {
    const { warnings } = loadConfiguration({ root });
    console.log('\n✓ configuration is valid (still the fictional example until you edit it)');
    if (warnings.length) console.log(`  ${warnings.length} item(s) to finish later; npm run doctor lists them`);
  } catch (error) {
    if (!(error instanceof ConfigurationError)) throw error;
    console.log(`\n✗ ${error.message}`);
    process.exitCode = 1;
  }

  console.log(`
Next steps
  1. Edit config/classification.rules.json: your businesses and known contacts.
  2. Edit config/operations.json: mailbox, owner_name, sender domains, rules.
  3. npm run doctor        — repeat until it reports no problems.
  4. npm run labels        — create those labels in Gmail and add their IDs.
  5. npm run build:workflows, then follow SETUP.md to start Docker and import.

To see the review panel with fictional tickets first: npm run desk:demo`);
}

if (require.main === module) main();

module.exports = { setup, envFromExample };
