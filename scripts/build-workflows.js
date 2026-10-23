#!/usr/bin/env node
'use strict';

// Generates the importable n8n workflows from the local libraries and config.
//
//   node scripts/build-workflows.js
//
// The workflows are generated rather than hand-edited for two reasons. The Code
// nodes have to carry the current library source, and a hand-edited export is the
// easiest place in a project like this to leak a real address or credential.
// Everything written here comes from config/, so a clean config produces a clean
// workflow.
//
// No credentials are embedded. n8n asks the importer to pick their own Gmail
// account the first time they open each Gmail node.

const fs = require('fs');
const path = require('path');

const { loadConfiguration } = require('../lib/configuration');

const root = path.resolve(__dirname, '..');
const workflowsDir = path.join(root, 'workflows');

const CLASSIFY_FILE = 'workflows/01-classify-and-label.json';
const OPERATE_FILE = 'workflows/02-tickets-and-drafts.json';
const ERRORS_FILE = 'workflows/03-errors-and-alerts.json';
const PANEL_FILE = 'workflows/04-review-panel.json';

function inlineLibrary(relative) {
  return fs
    .readFileSync(path.join(root, relative), 'utf8')
    .replace(/^'use strict';\s*/, '')
    .replace(/\nmodule\.exports\s*=\s*\{[\s\S]*$/, '');
}

function buildClassifierCode(rules) {
  return [
    `const rules = ${JSON.stringify(rules, null, 2)};`,
    inlineLibrary('lib/classifier.js'),
    'return $input.all().map((item) => ({ json: { ...item.json, triage: classifyEmail(item.json, rules) } }));',
  ].join('\n\n');
}

function buildDecisionCode(policies) {
  return [
    `const policies = ${JSON.stringify(policies, null, 2)};`,
    inlineLibrary('lib/decision-engine.js'),
    'return $input.all().map((item, index) => ({ json: buildDecision(item.json, policies), pairedItem: { item: index } })).filter((item) => item.json);',
  ].join('\n\n');
}

// Only messages from declared domain groups reach the decision layer, and only
// from the intake date onward. A workflow that reads the whole mailbox by default
// is a workflow nobody should install.
function buildIntakeQuery(policies) {
  const since = String(policies.intake_since || '').replace(/-/g, '/');
  const domains = [...new Set(Object.values(policies.domains || {}).flat())];
  if (!domains.length) throw new Error('config: "domains" must declare at least one group');
  return `after:${since} {${domains.map((domain) => `from:(${domain})`).join(' ')}}`;
}

const node = (id, name, type, parameters, position, extra = {}) => ({
  parameters, id, name, type, typeVersion: extra.typeVersion || 2, position, ...extra.rest,
});

const tableRef = (name) => ({ __rl: true, mode: 'name', value: name });
const chain = (...names) => names.slice(0, -1).reduce((connections, name, index) => {
  connections[name] = { main: [[{ node: names[index + 1], type: 'main', index: 0 }]] };
  return connections;
}, {});

function classifyWorkflow(rules, policies) {
  // Resolved once by loadConfiguration, so classifier and label steps agree.
  const prefix = rules.label_prefix;
  return {
    name: 'Inbox Desk · 01 · Classify and label',
    nodes: [
      node('t', 'Manual trigger', 'n8n-nodes-base.manualTrigger', {}, [-820, 0], { typeVersion: 1 }),
      node('g', 'Read messages to process', 'n8n-nodes-base.gmail', {
        resource: 'message', operation: 'getAll', returnAll: false, limit: 10,
        simple: false,
        filters: { q: `label:${prefix}/Process -label:${prefix}/Done` },
      }, [-580, 0], {
        typeVersion: 2.2,
        rest: { notes: `Reads only messages you labelled ${prefix}/Process. Never the whole inbox.` },
      }),
      node('c', 'Classify', 'n8n-nodes-base.code', { jsCode: buildClassifierCode(rules) }, [-340, 0]),
      node('l', 'Resolve label IDs', 'n8n-nodes-base.code', {
        jsCode: 'const ids = ' + JSON.stringify(policies.gmail_label_ids || {}) + ';\n' +
          'const done = ' + JSON.stringify(prefix + '/Done') + ';\n' +
          'return $input.all().map((item, index) => {\n' +
          '  const names = item.json.triage && item.json.triage.gmail_labels;\n' +
          '  if (!item.json.id || !Array.isArray(names) || !names.length) throw new Error("A message reached labelling without an ID or classification; nothing was labelled.");\n' +
          '  const missing = [...names, done].filter((name) => !ids[name]);\n' +
          '  if (missing.length) throw new Error("No Gmail label ID configured for: " + missing.join(", ") + ". Add them to gmail_label_ids (npm run labels lists them), rebuild and re-import. Nothing was labelled.");\n' +
          '  return { json: { ...item.json, label_ids: names.map((name) => ids[name]), done_id: ids[done] }, pairedItem: { item: index } };\n' +
          '});',
      }, [-100, 0]),
      node('a', 'Apply labels', 'n8n-nodes-base.gmail', {
        resource: 'message', operation: 'addLabels', messageId: '={{ $json.id }}', labelIds: '={{ $json.label_ids }}',
      }, [140, 0], { typeVersion: 2.2 }),
      node('d', 'Mark processed', 'n8n-nodes-base.gmail', {
        resource: 'message', operation: 'addLabels', messageId: "={{ $('Resolve label IDs').item.json.id }}", labelIds: "={{ [$('Resolve label IDs').item.json.done_id] }}",
      }, [380, 0], { typeVersion: 2.2 }),
    ],
    connections: chain('Manual trigger', 'Read messages to process', 'Classify',
      'Resolve label IDs', 'Apply labels', 'Mark processed'),
    pinData: {},
    active: false,
    settings: { executionOrder: 'v1' },
  };
}

function operateWorkflow(policies) {
  return {
    name: 'Inbox Desk · 02 · Tickets and drafts',
    nodes: [
      node('t', 'Manual trigger', 'n8n-nodes-base.manualTrigger', {}, [-980, 0], { typeVersion: 1 }),
      node('s', 'Schedule', 'n8n-nodes-base.scheduleTrigger', {
        rule: { interval: [{ field: 'hours', hoursInterval: 5 }] },
      }, [-980, 180], {
        typeVersion: 1.3,
        rest: { notes: 'Leave the workflow inactive until you have run it manually and checked the output.' },
      }),
      node('g', 'Read approved senders', 'n8n-nodes-base.gmail', {
        resource: 'message', operation: 'getAll', returnAll: true, simple: false,
        filters: { q: buildIntakeQuery(policies) },
      }, [-740, 90], {
        typeVersion: 2.2,
        rest: { notes: 'Generated from "domains" and "intake_since" in your config.' },
      }),
      node('d', 'Decide and build ticket', 'n8n-nodes-base.code',
        { jsCode: buildDecisionCode(policies) }, [-500, 90]),
      node('w', 'Reserve durable ticket', 'n8n-nodes-base.httpRequest', {
        method: 'POST', url: 'http://inbox-desk:8787/claim', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
        sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json) }}', options: { timeout: 15000 },
      }, [-260, 90], { typeVersion: 4.2, rest: { notes: 'Select Header Auth: X-Inbox-Desk-Key, your private INBOX_DESK_KEY. Durable reservation prevents repeated draft creation. Do not enable retry-on-fail.' } }),
      // A Code node rather than a Filter node: Code is the one node type whose
      // shape is stable across the n8n versions this has been run on, so the
      // export imports cleanly instead of failing on a node parameter format.
      node('f', 'Only prepared drafts', 'n8n-nodes-base.code', {
        jsCode: "return $input.all().map((item, index) => ({ ...item, pairedItem: { item: index } })).filter((item) => item.json.create_draft === true);",
      }, [-20, 90]),
      node('c', 'Create visible draft', 'n8n-nodes-base.gmail', {
        resource: 'draft', operation: 'create',
        subject: '={{ $json.draft_subject }}',
        emailType: 'text',
        message: '={{ $json.draft_body }}',
        options: { sendTo: '={{ $json.draft_to }}' },
      }, [220, 90], {
        typeVersion: 2.2,
        rest: {
          notes: 'Draft → Create only. Never Reply or Send: both deliver mail. '
            + 'Standalone drafts are used on purpose, because a draft created with only a '
            + 'threadId is counted inside the thread but Gmail does not open the editor for it.',
        },
      }),
      node('z', 'Confirm durable draft', 'n8n-nodes-base.httpRequest', {
        method: 'POST', url: 'http://inbox-desk:8787/complete', authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
        sendBody: true, specifyBody: 'json', jsonBody: "={{ JSON.stringify({ ticket_key: $('Reserve durable ticket').item.json.ticket_key, reservation: $('Reserve durable ticket').item.json.reservation, draft_id: $json.id }) }}", options: { timeout: 15000 },
      }, [460, 90], { typeVersion: 4.2 }),
    ],
    connections: {
      ...chain('Read approved senders', 'Decide and build ticket', 'Reserve durable ticket',
        'Only prepared drafts', 'Create visible draft', 'Confirm durable draft'),
      'Manual trigger': { main: [[{ node: 'Read approved senders', type: 'main', index: 0 }]] },
      Schedule: { main: [[{ node: 'Read approved senders', type: 'main', index: 0 }]] },
    },
    pinData: {},
    active: false,
    settings: { executionOrder: 'v1' },
  };
}

const ERROR_COLUMNS = [
  ['error_key', 'string'], ['occurred_at', 'date'], ['workflow_name', 'string'],
  ['execution_id', 'string'], ['execution_url', 'string'], ['last_node', 'string'],
  ['message', 'string'], ['status', 'string'], ['acknowledged', 'boolean'],
].map(([name, type]) => ({ name, type }));

function errorsWorkflow(policies) {
  return {
    name: 'Inbox Desk · 03 · Errors and alerts',
    nodes: [
      node('e', 'Capture error', 'n8n-nodes-base.errorTrigger', {}, [-760, 0], {
        typeVersion: 1,
        rest: { notes: 'Set this workflow as the error workflow of the others, in their settings.' },
      }),
      node('n', 'Normalise error', 'n8n-nodes-base.code', {
        jsCode: `const payload = $input.first().json;
const execution = payload.execution || {};
const workflow = payload.workflow || {};
const error = execution.error || {};
const executionId = String(execution.id || 'no-id');
return [{ json: {
  error_key: \`ERR-\${executionId}-\${Date.now()}\`,
  occurred_at: new Date().toISOString(),
  workflow_name: String(workflow.name || 'Triage workflow'),
  execution_id: executionId,
  execution_url: String(execution.url || ''),
  last_node: String(execution.lastNodeExecuted || 'unavailable'),
  message: String(error.message || payload.message || 'Error without detail').slice(0, 4000),
  status: 'New',
  acknowledged: false,
} }];`,
      }, [-520, 0]),
      node('i', 'CONFIGURE · Record error', 'n8n-nodes-base.dataTable', {
        resource: 'row', operation: 'insert', dataTableId: tableRef('Triage Errors'),
        columns: { mappingMode: 'autoMapInputData', value: null }, options: {},
      }, [-280, 0], {
        typeVersion: 1.1,
        rest: { notes: `Create a Data Table "Triage Errors" with columns: ${ERROR_COLUMNS.map((c) => c.name).join(', ')}.` },
      }),

    ],
    connections: chain('Capture error', 'Normalise error', 'CONFIGURE · Record error'),
    pinData: {},
    active: false,
    settings: { executionOrder: 'v1' },
  };
}

function panelWorkflow() {
  return {
    name: 'Inbox Desk · 04 · Authenticated panel',
    nodes: [node('info', 'Open authenticated panel', 'n8n-nodes-base.stickyNote', {
      content: '## Inbox Desk\nReview tickets at http://127.0.0.1:8787 after starting the authenticated sidecar. Username: inboxdesk. Password: your INBOX_DESK_KEY. No public webhook is installed. See SETUP.md.', height: 260, width: 500,
    }, [0, 0], { typeVersion: 1 })], connections: {}, pinData: {}, active: false, settings: { executionOrder: 'v1' },
  };
}

function build() {
  const { rules, policies } = loadConfiguration({ root });
  return {
    [CLASSIFY_FILE]: classifyWorkflow(rules, policies),
    [OPERATE_FILE]: operateWorkflow(policies),
    [ERRORS_FILE]: errorsWorkflow(policies),
    [PANEL_FILE]: panelWorkflow(),
  };
}

function write() {
  fs.mkdirSync(workflowsDir, { recursive: true });
  for (const [relative, workflow] of Object.entries(build())) {
    fs.writeFileSync(path.join(root, relative), `${JSON.stringify(workflow, null, 2)}\n`);
    console.log(`Generated: ${relative}`);
  }
}

if (require.main === module) write();

module.exports = {
  build, write, buildClassifierCode, buildDecisionCode, buildIntakeQuery,
  CLASSIFY_FILE, OPERATE_FILE, ERRORS_FILE, PANEL_FILE,
};
