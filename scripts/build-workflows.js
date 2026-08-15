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

const { loadRules } = require('../lib/load-rules');

const root = path.resolve(__dirname, '..');
const workflowsDir = path.join(root, 'workflows');

const RULES_FILE = process.env.TRIAGE_RULES || 'config/profiles/example-store.json';
const POLICIES_FILE = process.env.TRIAGE_POLICIES || 'config/operations.example.json';

const CLASSIFY_FILE = 'workflows/01-classify-and-label.json';
const OPERATE_FILE = 'workflows/02-tickets-and-drafts.json';
const ERRORS_FILE = 'workflows/03-errors-and-alerts.json';
const PANEL_FILE = 'workflows/04-review-panel.json';

const readJson = (relative) => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));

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
    'return $input.all().map((item) => buildDecision(item.json, policies)).filter(Boolean).map((json) => ({ json }));',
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
  const prefix = policies.label_prefix || rules.label_prefix || 'Triage';
  return {
    name: '01 · Classify and label',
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
      node('l', 'CONFIGURE · Apply labels', 'n8n-nodes-base.noOp', {}, [-100, 0], {
        typeVersion: 1,
        rest: {
          notes: 'Replace with Gmail → Message → Add Label. Map the label IDs to '
            + '{{ $json.triage.gmail_labels }}. Gmail needs label IDs, not names, so you '
            + 'select them once in the node after creating them.',
        },
      }),
      node('d', `CONFIGURE · Mark ${prefix}/Done`, 'n8n-nodes-base.noOp', {}, [140, 0], {
        typeVersion: 1,
        rest: { notes: 'Apply only after every other write succeeded, so a failed run is retried cleanly.' },
      }),
    ],
    connections: chain('Manual trigger', 'Read messages to process', 'Classify',
      'CONFIGURE · Apply labels', `CONFIGURE · Mark ${prefix}/Done`),
    pinData: {},
    active: false,
    settings: { executionOrder: 'v1' },
  };
}

function operateWorkflow(policies) {
  return {
    name: '02 · Tickets and drafts',
    nodes: [
      node('t', 'Manual trigger', 'n8n-nodes-base.manualTrigger', {}, [-980, 0], { typeVersion: 1 }),
      node('s', 'Schedule', 'n8n-nodes-base.scheduleTrigger', {
        rule: { interval: [{ field: 'hours', hoursInterval: 5 }] },
      }, [-980, 180], {
        typeVersion: 1.3,
        rest: { notes: 'Leave the workflow inactive until you have run it manually and checked the output.' },
      }),
      node('g', 'Read approved senders', 'n8n-nodes-base.gmail', {
        resource: 'message', operation: 'getAll', returnAll: false, limit: 25, simple: false,
        filters: { q: buildIntakeQuery(policies) },
      }, [-740, 90], {
        typeVersion: 2.2,
        rest: { notes: 'Generated from "domains" and "intake_since" in your config.' },
      }),
      node('d', 'Decide and build ticket', 'n8n-nodes-base.code',
        { jsCode: buildDecisionCode(policies) }, [-500, 90]),
      node('w', 'CONFIGURE · Write ticket', 'n8n-nodes-base.dataTable', {
        resource: 'row', operation: 'insert', dataTableId: tableRef('Triage Tickets'),
        columns: { mappingMode: 'autoMapInputData', value: null }, options: {},
      }, [-260, 90], {
        typeVersion: 1.1,
        rest: { notes: 'Create a Data Table called "Triage Tickets" first, or swap this node for Google Sheets.' },
      }),
      // A Code node rather than a Filter node: Code is the one node type whose
      // shape is stable across the n8n versions this has been run on, so the
      // export imports cleanly instead of failing on a node parameter format.
      node('f', 'Only prepared drafts', 'n8n-nodes-base.code', {
        jsCode: "return $input.all().filter((item) => item.json.draft_status === 'Prepared - review');",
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
    ],
    connections: {
      ...chain('Read approved senders', 'Decide and build ticket', 'CONFIGURE · Write ticket',
        'Only prepared drafts', 'Create visible draft'),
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
    name: '03 · Errors and alerts',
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
      node('a', 'CONFIGURE · Alert yourself', 'n8n-nodes-base.noOp', {}, [-40, 0], {
        typeVersion: 1,
        rest: {
          notes: `Optional. Replace with Gmail → Message → Send addressed to your own mailbox `
            + `(${policies.mailbox || 'your address'}). This is the only send in the project, `
            + 'and it goes to you, never to a contact.',
        },
      }),
    ],
    connections: chain('Capture error', 'Normalise error', 'CONFIGURE · Record error', 'CONFIGURE · Alert yourself'),
    pinData: {},
    active: false,
    settings: { executionOrder: 'v1' },
  };
}

const PANEL_STATUSES = ['Needs human decision', 'Proposed decision - review', 'Approved', 'Sent', 'Closed'];

const PANEL_CODE = `const rows = $input.all().map((item) => item.json);
const statuses = ${JSON.stringify(PANEL_STATUSES)};
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const fmt = (value) => { if (!value) return '—'; const date = new Date(value); return Number.isNaN(date.valueOf()) ? esc(value) : date.toLocaleString(); };
const open = rows.filter((row) => !['Sent','Closed'].includes(row.status)).length;
const cards = rows.sort((a,b) => String(b.updated_at||b.created_at).localeCompare(String(a.updated_at||a.created_at))).map((ticket) => {
  const options = statuses.map((status) => \`<option value="\${esc(status)}" \${status===ticket.status?'selected':''}>\${esc(status)}</option>\`).join('');
  return \`<article class="card"><div class="head"><div><span class="pill">\${esc(ticket.business||'—')}</span><span class="muted">\${esc(ticket.counterparty||'')}</span><h2>\${esc(ticket.title||ticket.source_subject||ticket.ticket_key)}</h2></div><span class="status">\${esc(ticket.status||'')}</span></div><div class="action"><strong>Proposed decision</strong><p>\${esc(ticket.next_action||'Not defined yet')}</p></div><dl><div><dt>From</dt><dd>\${esc(ticket.source_from)}</dd></div><div><dt>Updated</dt><dd>\${fmt(ticket.updated_at||ticket.created_at)}</dd></div><div><dt>Draft</dt><dd>\${esc(ticket.draft_status||'Not required')}</dd></div><div><dt>Rule</dt><dd>\${esc(ticket.matched_rule||'none')}</dd></div></dl><details><summary>Show prepared reply</summary><pre>\${esc(ticket.draft_body||'This case needs a decision before a reply is prepared.')}</pre></details><form method="post" action="/webhook/triage-review-update"><input type="hidden" name="ticket_key" value="\${esc(ticket.ticket_key)}"><select name="status">\${options}</select><button type="submit">Save status</button></form></article>\`;
}).join('') || '<div class="empty">No tickets yet.</div>';
const html = \`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Inbox triage · review</title><style>:root{font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;color:#17231d;background:#f5f2eb}*{box-sizing:border-box}body{margin:0}header{background:#173d2d;color:#fff;padding:32px max(24px,calc((100vw - 1040px)/2))}header h1{margin:0 0 6px;font-size:28px}header p{margin:0;color:#cce0d5}main{max-width:1040px;margin:26px auto;padding:0 20px 60px}.card{background:#fff;border:1px solid #e1ded5;border-radius:16px;padding:20px;margin-bottom:14px}.head{display:flex;gap:16px;justify-content:space-between}.card h2{margin:10px 0 0;font-size:19px}.pill{background:#dff1e7;color:#175b42;border-radius:99px;padding:4px 10px;font-size:12px;font-weight:700;margin-right:8px}.muted{color:#647168;font-size:13px}.status{height:max-content;background:#f2e8c9;color:#6b571a;padding:6px 10px;border-radius:8px;font-size:12px;font-weight:700}.action{background:#f7faf8;border-radius:10px;padding:14px;margin:16px 0}.action p{margin:6px 0 0;line-height:1.5}dl{display:flex;gap:26px;flex-wrap:wrap}dl div{min-width:140px}dt{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#748078}dd{margin:4px 0;font-size:14px}details{border-top:1px solid #ece9e1;padding-top:12px;margin-top:12px}summary{cursor:pointer;font-weight:650}pre{white-space:pre-wrap;font:14px/1.5 ui-monospace,monospace;background:#f6f4ef;padding:13px;border-radius:9px}form{display:flex;gap:8px;margin-top:16px}select,button{font:inherit;border-radius:8px;padding:8px 11px;border:1px solid #c9cec9;background:#fff}button{background:#173d2d;color:#fff;border-color:#173d2d;cursor:pointer}.empty{color:#66736b;padding:20px;background:#fff;border-radius:12px}</style></head><body><header><h1>Inbox triage</h1><p>\${rows.length} tickets · \${open} open · nothing is ever sent from here</p></header><main>\${cards}</main></body></html>\`;
return [{json:{html}}];`;

function panelWorkflow() {
  return {
    name: '04 · Local review panel',
    nodes: [
      node('g', 'Open panel', 'n8n-nodes-base.webhook', {
        httpMethod: 'GET', path: 'triage-review', responseMode: 'responseNode', options: {},
      }, [-820, 0], { typeVersion: 2.1, rest: { webhookId: 'triage-review-get' } }),
      node('r', 'Read tickets', 'n8n-nodes-base.dataTable', {
        resource: 'row', operation: 'get', dataTableId: tableRef('Triage Tickets'),
        returnAll: true, orderBy: false,
      }, [-580, 0], { typeVersion: 1.1 }),
      node('h', 'Build panel', 'n8n-nodes-base.code', { jsCode: PANEL_CODE }, [-340, 0]),
      node('s', 'Show panel', 'n8n-nodes-base.respondToWebhook', {
        respondWith: 'text', responseBody: '={{ $json.html }}',
        options: { responseHeaders: { entries: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] } },
      }, [-100, 0], { typeVersion: 1.5 }),
      node('p', 'Change status', 'n8n-nodes-base.webhook', {
        httpMethod: 'POST', path: 'triage-review-update', responseMode: 'responseNode', options: {},
      }, [-820, 260], { typeVersion: 2.1, rest: { webhookId: 'triage-review-update-post' } }),
      node('v', 'Validate change', 'n8n-nodes-base.code', {
        jsCode: `const body = $input.first().json.body || $input.first().json;
const allowed = ${JSON.stringify(PANEL_STATUSES)};
const ticketKey = String(body.ticket_key || '').trim();
const status = String(body.status || '').trim();
if (!ticketKey.startsWith('TRIAGE-')) throw new Error('invalid ticket_key');
if (!allowed.includes(status)) throw new Error('status not allowed');
return [{ json: { ticket_key: ticketKey, status, needs_review: !['Approved','Sent','Closed'].includes(status), updated_at: new Date().toISOString() } }];`,
      }, [-580, 260]),
      node('u', 'Update ticket', 'n8n-nodes-base.dataTable', {
        resource: 'row', operation: 'update', dataTableId: tableRef('Triage Tickets'),
        matchType: 'allConditions',
        filters: { conditions: [{ keyName: 'ticket_key', condition: 'eq', keyValue: '={{ $json.ticket_key }}' }] },
        columns: {
          mappingMode: 'defineBelow',
          value: {
            status: '={{ $json.status }}',
            needs_review: '={{ $json.needs_review }}',
            updated_at: '={{ $json.updated_at }}',
          },
        },
        options: {},
      }, [-340, 260], { typeVersion: 1.1 }),
      node('b', 'Back to panel', 'n8n-nodes-base.respondToWebhook', {
        respondWith: 'text',
        responseBody: '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/webhook/triage-review"><p>Saved. <a href="/webhook/triage-review">Back to the panel</a></p>',
        options: { responseHeaders: { entries: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] } },
      }, [-100, 260], { typeVersion: 1.5 }),
    ],
    connections: {
      ...chain('Open panel', 'Read tickets', 'Build panel', 'Show panel'),
      ...chain('Change status', 'Validate change', 'Update ticket', 'Back to panel'),
    },
    pinData: {},
    active: false,
    settings: { executionOrder: 'v1' },
  };
}

function build() {
  const rules = loadRules(path.join(root, RULES_FILE));
  const policies = readJson(POLICIES_FILE);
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
  CLASSIFY_FILE, OPERATE_FILE, ERRORS_FILE, PANEL_FILE, RULES_FILE, POLICIES_FILE,
};
