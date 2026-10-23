'use strict';

// What actually runs against the mailbox is not lib/*.js: it is the string injected
// into the n8n Code nodes. Nothing used to check it, so a syntax error introduced
// while editing a library broke no test at all — only the next scheduled run.

// The committed workflows are generated from the example configuration. Pin it,
// so the suite still passes in an installation where npm run setup created the
// private files next to it.
process.env.TRIAGE_RULES = 'config/profiles/example-store.json';
process.env.TRIAGE_POLICIES = 'config/operations.example.json';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  build, buildIntakeQuery, OPERATE_FILE,
} = require('../scripts/build-workflows');
const { loadConfiguration } = require('../lib/configuration');

const root = path.join(__dirname, '..');
const generated = build();

// The libraries explain the no-require constraint in prose, so the check has to
// look at code rather than at comments about code.
const withoutComments = (code) => code
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .filter((line) => !line.trim().startsWith('//'))
  .join('\n');

const parses = (code, artefact) => {
  try {
    // new Function parses the body without running it: $input does not exist here.
    // eslint-disable-next-line no-new-func
    new Function(code);
  } catch (error) {
    assert.fail(`injected code for ${artefact} does not parse: ${error.message}`);
  }
};

let codeNodes = 0;
for (const [relative, workflow] of Object.entries(generated)) {
  assert.ok(workflow.nodes.length > 0, `${relative} has no nodes`);
  assert.equal(workflow.active, false, `${relative} must ship inactive, never scheduled on import`);

  for (const node of workflow.nodes) {
    const code = node.parameters && node.parameters.jsCode;
    if (!code) continue;
    codeNodes += 1;
    parses(code, `${relative} › ${node.name}`);
    const executable = withoutComments(code);
    assert.ok(!/\brequire\s*\(/.test(executable),
      `${relative} › ${node.name}: a Code node cannot require() a local file`);
    assert.ok(!executable.includes('module.exports'),
      `${relative} › ${node.name}: module.exports must not travel to n8n`);
  }

  // No embedded credentials: the importer picks their own account.
  for (const node of workflow.nodes) {
    assert.ok(!node.credentials, `${relative} › ${node.name} carries an embedded credential`);
  }
}
assert.ok(codeNodes >= 4, 'expected the generated workflows to carry the libraries');
for (const workflow of Object.values(generated)) {
  for (const node of workflow.nodes) {
    assert.notEqual(node.type, 'n8n-nodes-base.webhook', 'public exports must not create unauthenticated webhooks');
    assert.notEqual(node.type, 'n8n-nodes-base.noOp', 'no placeholder write operations');
    assert.notEqual(node.retryOnFail, true, 'blind retries must not repeat an ambiguous external write');
    if (node.type === 'n8n-nodes-base.gmail') {
      assert.ok(['getAll', 'addLabels', 'create'].includes(node.parameters.operation));
      if (node.parameters.operation === 'create') assert.equal(node.parameters.resource, 'draft');
    }
    if (node.type === 'n8n-nodes-base.httpRequest') {
      assert.ok(['http://inbox-desk:8787/claim', 'http://inbox-desk:8787/complete'].includes(node.parameters.url));
      assert.equal(node.parameters.genericAuthType, 'httpHeaderAuth');
    }
  }
}

// The mailbox read must stay bounded: only declared domains, only from the intake
// date. A workflow that reads the whole inbox by default is one nobody should install.
const { policies } = loadConfiguration({ root });
const query = buildIntakeQuery(policies);
const domains = [...new Set(Object.values(policies.domains || {}).flat())];
assert.ok(domains.length > 0, 'the example config declares no domain groups');
for (const domain of domains) {
  assert.ok(query.includes(`from:(${domain})`), `the intake query does not include ${domain}`);
}
assert.match(query, /^after:\d{4}\/\d{2}\/\d{2} \{/, 'the intake query must be bounded by date');

const operate = generated[OPERATE_FILE];
assert.equal(operate.nodes.find((node) => node.name === 'Read approved senders').parameters.returnAll, true,
  'intake must traverse pages instead of permanently repeating the same top batch');
const gmailNodes = operate.nodes.filter((node) => node.type === 'n8n-nodes-base.gmail');
assert.ok(gmailNodes.length > 0, 'the operating workflow should touch Gmail');
for (const node of gmailNodes) {
  // The whole safety promise of the project: it drafts, it never delivers.
  assert.ok(!['send', 'reply'].includes(node.parameters.operation),
    `${node.name} uses the "${node.parameters.operation}" operation, which sends mail`);
}

// The workflows committed to the repository must match the current libraries.
const stale = Object.entries(generated)
  .filter(([relative, workflow]) => {
    const file = path.join(root, relative);
    if (!fs.existsSync(file)) return true;
    return fs.readFileSync(file, 'utf8') !== `${JSON.stringify(workflow, null, 2)}\n`;
  })
  .map(([relative]) => relative);
assert.deepEqual(stale, [],
  `these workflows do not reflect the current libraries, run npm run build:workflows:\n  ${stale.join('\n  ')}`);

console.log(`✓ workflows: ${Object.keys(generated).length} generated, ${codeNodes} code nodes parse, no sends, no credentials, in sync`);

// Native n8n Gmail simple:false passes mailparser AddressObject + text,
// not raw payload.headers[]. Exercise the actual generated Code boundary.
const fixture = require('../examples/inbox.json').find((message) => message.from.includes('fillcraft.example'));
const address = fixture.from.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)[0];
const native = { ...fixture, from: { value: [{ address, name: 'Fictional supplier' }], text: fixture.from }, text: fixture.textPlain || fixture.text || fixture.snippet, textPlain: undefined,
  headers: { from: `From: ${fixture.from}`, subject: `Subject: ${fixture.subject}` } };
const decideCode = operate.nodes.find((node) => node.name === 'Decide and build ticket').parameters.jsCode;
const decideNative = new Function('$input', decideCode)({ all: () => [{ json: native }] });
assert.equal(decideNative.length, 1);
assert.equal(decideNative[0].json.source_from, address);
assert.equal(decideNative[0].json.draft_status, 'Prepared - review');
assert.deepEqual(decideNative[0].pairedItem, { item: 0 });
console.log('✓ generated decision Code accepts native mailparser-style Gmail data and keeps item linkage');
