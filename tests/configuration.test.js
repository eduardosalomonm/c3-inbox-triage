'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ConfigurationError, loadConfiguration } = require('../lib/configuration');

const root = path.join(__dirname, '..');
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
const base = readJson('config/base.generic.json');
const profile = readJson('config/profiles/example-store.json');
const policies = readJson('config/operations.example.json');
const clone = (value) => JSON.parse(JSON.stringify(value));

function fixture(profileValue, policiesValue, baseValue = base) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-triage-config-'));
  fs.mkdirSync(path.join(directory, 'config', 'profiles'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'config', 'base.generic.json'), JSON.stringify(baseValue));
  fs.writeFileSync(path.join(directory, 'config', 'profiles', 'store.json'), JSON.stringify(profileValue));
  fs.writeFileSync(path.join(directory, 'config', 'operations.json'), JSON.stringify(policiesValue));
  return {
    directory,
    load: () => loadConfiguration({
      root: directory,
      rulesFile: 'config/profiles/store.json',
      policiesFile: 'config/operations.json',
    }),
  };
}

const valid = fixture(profile, policies);
try {
  const loaded = valid.load();
  assert.equal(loaded.rules.known_contacts[0].counterparty, 'Accounting');
  assert.equal(loaded.policies.rules.length, 4);
} finally {
  fs.rmSync(valid.directory, { recursive: true, force: true });
}
console.log('✓ configuration: example profile and policies pass one shared preflight');

const automatic = fixture(profile, policies);
try {
  fs.renameSync(
    path.join(automatic.directory, 'config', 'profiles', 'store.json'),
    path.join(automatic.directory, 'config', 'classification.rules.json'),
  );
  const loaded = loadConfiguration({ root: automatic.directory });
  assert.match(loaded.paths.rules, /classification\.rules\.json$/);
  assert.match(loaded.paths.policies, /operations\.json$/);
} finally {
  fs.rmSync(automatic.directory, { recursive: true, force: true });
}
console.log('✓ configuration: standard live files are discovered without extra environment variables');

const badProfile = clone(profile);
badProfile.known_contacts[0].addresses = ['not-an-email'];
badProfile.known_contacts[0].business = 'Imaginary business';

const badPolicies = clone(policies);
badPolicies.domains.other = ['fillcraft.example'];
badPolicies.rules[0].when.all_match.push('(');
badPolicies.rules[0].when.moq_atleast = 100;
badPolicies.rules[0].title = 'Close {{unknown_value}}';
badPolicies.rules[1].when.domain_group = 'missing-group';
badPolicies.rules[2].when.moq_below = 1000;
badPolicies.rules.push(clone(badPolicies.rules[0]));

const invalid = fixture(badProfile, badPolicies);
try {
  assert.throws(invalid.load, (error) => {
    assert.ok(error instanceof ConfigurationError);
    for (const signal of [
      'not a valid email address',
      'unknown business "Imaginary business"',
      'already belongs to group "supplier"',
      'invalid regular expression',
      'moq_atleast: unknown field',
      'unknown placeholder {{unknown_value}}',
      'unknown group "missing-group"',
      'moq_at_least must be lower than moq_below',
      'duplicate rule id',
    ]) {
      assert.ok(error.message.includes(signal), `preflight should report: ${signal}`);
    }
    assert.ok(error.problems.length >= 8, 'preflight should aggregate problems instead of stopping at the first');
    return true;
  });
} finally {
  fs.rmSync(invalid.directory, { recursive: true, force: true });
}
console.log('✓ configuration: unsafe and unreachable rules fail together with actionable paths');

const unreachablePolicies = clone(policies);
unreachablePolicies.rules[0].when.domains = ['outside-intake.example'];
const unreachable = fixture(profile, unreachablePolicies);
try {
  assert.throws(unreachable.load, /outside the intake domains/);
} finally {
  fs.rmSync(unreachable.directory, { recursive: true, force: true });
}
console.log('✓ configuration: a rule cannot target mail the intake query will never read');

const impossibleDatePolicies = clone(policies);
impossibleDatePolicies.intake_since = '2026-02-31';
const impossibleDate = fixture(profile, impossibleDatePolicies);
try {
  assert.throws(impossibleDate.load, /real date in YYYY-MM-DD format/);
} finally {
  fs.rmSync(impossibleDate.directory, { recursive: true, force: true });
}
console.log('✓ configuration: impossible calendar dates fail before building Gmail queries');

const wrongShapePolicies = clone(policies);
wrongShapePolicies.quantity_patterns = 'MOQ {{QUANTITY}}';
const wrongShape = fixture(profile, wrongShapePolicies);
try {
  assert.throws(wrongShape.load, /policies\.quantity_patterns: expected an array/);
} finally {
  fs.rmSync(wrongShape.directory, { recursive: true, force: true });
}
console.log('✓ configuration: malformed collection types produce validation errors, not crashes');
