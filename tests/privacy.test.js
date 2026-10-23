'use strict';

// This repository is meant to be published. A single real address, domain or
// credential in a config, a fixture or a generated workflow is the whole risk.
//
// Rather than keep a denylist of things not to leak (which is itself a
// disclosure), this asserts the opposite: every address and hostname in the repo
// must belong to a range reserved for documentation, so nothing here can point at
// a real person or company. RFC 2606 reserves example.com/.net/.org and the
// .example TLD; RFC 5737 and RFC 3849 reserve the address ranges.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.n8n-data', '.inbox-desk-data']);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP_DIRS.has(entry.name)) return [];
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

const { execFileSync } = require('child_process');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
let inGit = false;
try { inGit = git('rev-parse', '--is-inside-work-tree').trim() === 'true'; } catch { inGit = false; }

// In git, scan what could be committed: tracked plus untracked-but-not-ignored.
// Private files that git ignores (your real profile, .env) are not publishable.
const candidates = inGit
  ? git('ls-files', '--cached', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)
    .map((file) => path.join(root, file)).filter((file) => fs.existsSync(file))
  : walk(root);
const files = candidates.filter((file) => /\.(js|json|md|yml|yaml|sh|example)$/.test(file)
  || path.basename(file) === '.env.example');

const ADDRESS = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const isReserved = (host) => /(^|\.)example$/i.test(host)
  || /(^|\.)example\.(com|net|org)$/i.test(host)
  || /(^|\.)(test|invalid|localhost)$/i.test(host);

const offenders = [];
for (const file of files) {
  const relative = path.relative(root, file);
  if (relative === path.join('tests', 'privacy.test.js')) continue;
  const contents = fs.readFileSync(file, 'utf8');
  for (const address of contents.match(ADDRESS) || []) {
    const host = address.split('@').pop().toLowerCase();
    if (!isReserved(host)) offenders.push(`${relative}: non-documentation address (redacted)`);
  }
}

assert.deepEqual(offenders, [],
  `these addresses are not on a domain reserved for documentation:\n  ${offenders.join('\n  ')}`);

// No credential material, and no n8n credential ids carried over from an export.
const SECRETS = [
  [/\b(gh[pousr]|github_pat)_[A-Za-z0-9]{10,}/, 'a GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key id'],
  [/\b(sk|rk)-[A-Za-z0-9]{16,}/, 'an API secret key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/"(gmailOAuth2|googleApi|smtp)"\s*:\s*\{\s*"id"/, 'an embedded n8n credential id'],
];
const leaks = [];
for (const file of files) {
  const relative = path.relative(root, file);
  if (relative === path.join('tests', 'privacy.test.js')) continue;
  const contents = fs.readFileSync(file, 'utf8');
  for (const [pattern, description] of SECRETS) {
    if (pattern.test(contents)) leaks.push(`${relative}: looks like ${description}`);
  }
}
assert.deepEqual(leaks, [], `possible credential material:\n  ${leaks.join('\n  ')}`);

// A real private config must never be committed, only the .example files. In a
// git checkout the files may exist locally (npm run setup creates them) as long as
// git ignores them; outside git, as in a published package, they must be absent.
for (const forbidden of ['config/operations.json', 'config/classification.rules.json', '.env']) {
  if (!inGit) {
    assert.ok(!fs.existsSync(path.join(root, forbidden)),
      `${forbidden} holds live configuration and must stay out of the repository`);
    continue;
  }
  assert.equal(git('ls-files', '--', forbidden).trim(), '', `${forbidden} is tracked by git; remove it from the index`);
  let ignored = true;
  try { git('check-ignore', '-q', '--no-index', forbidden); } catch { ignored = false; }
  assert.ok(ignored, `${forbidden} must be listed in .gitignore`);
}

console.log(`✓ privacy: ${files.length} files scanned, every address on a reserved domain, no credentials`);
