'use strict';

// The labels a person creates in Gmail, the IDs they map, and the labels the
// classifier writes must be the same list, or workflow 01 stops mid-inbox.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ConfigurationError, loadConfiguration } = require('../lib/configuration');
const { classifyEmail } = require('../lib/classifier');
const { appliedLabels, labelIdReport, labelsToCreate } = require('../lib/labels');
const { build, CLASSIFY_FILE } = require('../scripts/build-workflows');

const root = path.join(__dirname, '..');
const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
const profile = readJson('config/profiles/example-store.json');
const policies = readJson('config/operations.example.json');
const inbox = readJson('examples/inbox.json');

function load(profileValue, policiesValue) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-desk-labels-'));
  try {
    fs.mkdirSync(path.join(directory, 'config'), { recursive: true });
    fs.copyFileSync(path.join(root, 'config/base.generic.json'), path.join(directory, 'config/base.generic.json'));
    fs.writeFileSync(path.join(directory, 'config/rules.json'), JSON.stringify(profileValue));
    fs.writeFileSync(path.join(directory, 'config/ops.json'), JSON.stringify(policiesValue));
    return loadConfiguration({ root: directory, rulesFile: 'config/rules.json', policiesFile: 'config/ops.json' });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// Every label the classifier writes on the demo inbox is in the list to create.
const example = load(profile, policies);
const applied = appliedLabels(example.rules, example.policies);
for (const email of inbox) {
  for (const label of classifyEmail(email, example.rules).gmail_labels) {
    assert.ok(applied.includes(label), `classifier wrote ${label}, which npm run labels never lists`);
  }
}
assert.equal(labelsToCreate(example.rules, example.policies)[0], 'Triage/Process');
assert.ok(applied.includes('Triage/Done') && !applied.includes('Triage/Process'));

// A prefix set only in operations.json reaches the classifier. It used not to:
// the labels said Triage/… while the Done label said Ops/Done.
const ops = load(profile, { ...policies, label_prefix: 'Ops' });
assert.equal(ops.rules.label_prefix, 'Ops');
assert.ok(classifyEmail(inbox[0], ops.rules).gmail_labels.every((label) => label.startsWith('Ops/')));

assert.throws(() => load({ ...profile, label_prefix: 'Mail' }, { ...policies, label_prefix: 'Ops' }),
  (error) => error instanceof ConfigurationError && /keep one/.test(error.message));
assert.throws(() => load(profile, { ...policies, label_prefix: 'Ops/Inbox' }), ConfigurationError);
assert.throws(() => load(profile, { ...policies, gmail_label_ids: { 'Triage/Done': 'Label_REPLACE' } }),
  (error) => /not a Gmail label ID/.test(error.message));

// The report drives both doctor's warning and the snippet npm run labels prints.
const partial = { ...policies, gmail_label_ids: { 'Triage/Done': 'Label_12', 'Triage/Status/Review': '', 'Old/Label': 'Label_9' } };
const loaded = load(profile, partial);
const report = labelIdReport(loaded.rules, loaded.policies);
assert.deepEqual(report.mapped, ['Triage/Done']);
assert.ok(report.missing.includes('Triage/Status/Review'));
assert.deepEqual(report.unused, ['Old/Label']);
assert.equal(loaded.warnings.length, 2);
assert.equal(example.warnings.length, 1, 'a fresh configuration warns that label IDs are missing');

// The generated label step names what is missing instead of a generic failure.
const resolve = build()[CLASSIFY_FILE].nodes.find((node) => node.name === 'Resolve label IDs');
// eslint-disable-next-line no-new-func
const run = (items) => new Function('$input', resolve.parameters.jsCode)({ all: () => items });
assert.throws(() => run([{ json: { id: 'm1', triage: { gmail_labels: ['Triage/Group/Supplier'] } } }]),
  /No Gmail label ID configured for: Triage\/Group\/Supplier, Triage\/Done/);

console.log(`✓ labels: ${applied.length} applied labels cover the classifier, prefix resolved once, IDs reported precisely`);
