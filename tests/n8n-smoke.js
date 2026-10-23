'use strict';
// Run ONLY inside an ephemeral n8n container with --network none, no credentials
// or private mounts. Exercises the generated graph + real HTTP ledger; Gmail's
// network boundary is replaced with a loopback synthetic fixture endpoint.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const http = require('http'); const { execFile } = require('child_process');
const { promisify } = require('util');
const run = promisify(execFile);
const { createServer } = require('../lib/desk-server');
const { Ledger } = require('../lib/ledger');
const { build, OPERATE_FILE } = require('../scripts/build-workflows');

(async () => {
  assert.equal(process.env.INBOX_DESK_ISOLATED_TEST, 'yes', 'Use documented isolated container command');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-desk-n8n-'));
  const key = 'fictional-offline-smoke-key-'.repeat(3);
  const desk = createServer({ ledger: new Ledger(dir), key });
  let drafts = 0;
  const gmail = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/draft') { res.writeHead(404); return res.end(); }
    req.resume(); req.on('end', () => { drafts++; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ id: `draft-${drafts}` })); });
  });
  await Promise.all([new Promise((r) => desk.listen(8787, '127.0.0.1', r)), new Promise((r) => gmail.listen(8788, '127.0.0.1', r))]);
  try {
    const workflow = build()[OPERATE_FILE]; workflow.id = 'inbox-desk-offline-smoke';
    const read = workflow.nodes.find((n) => n.name === 'Read approved senders');
    read.type = 'n8n-nodes-base.code'; read.typeVersion = 2;
    read.parameters = { jsCode: 'return ' + JSON.stringify(require('../examples/inbox.json').map((json) => ({ json }))) + ';' };
    for (const node of workflow.nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest')) {
      node.parameters.url = node.parameters.url.replace('inbox-desk', '127.0.0.1');
      node.parameters.authentication = 'none'; delete node.parameters.genericAuthType;
      node.parameters.sendHeaders = true;
      node.parameters.headerParameters = { parameters: [{ name: 'X-Inbox-Desk-Key', value: key }] };
    }
    const create = workflow.nodes.find((n) => n.name === 'Create visible draft');
    create.type = 'n8n-nodes-base.httpRequest'; create.typeVersion = 4.2;
    create.parameters = { method: 'POST', url: 'http://127.0.0.1:8788/draft', sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify({ to: $json.draft_to, subject: $json.draft_subject, body: $json.draft_body }) }}', options: {} };
    const file = path.join(dir, 'workflow.json'); fs.writeFileSync(file, JSON.stringify(workflow));
    const env = { ...process.env, N8N_USER_FOLDER: path.join(dir, 'n8n'), N8N_DIAGNOSTICS_ENABLED: 'false', N8N_RUNNERS_ENABLED: 'false', N8N_LOG_LEVEL: 'error' };
    await run('n8n', ['import:workflow', `--input=${file}`], { env, maxBuffer: 10e6 });
    await run('n8n', ['execute', '--id=inbox-desk-offline-smoke'], { env, maxBuffer: 10e6 });
    assert.equal(drafts, 4, 'first run should create four synthetic drafts');
    await run('n8n', ['execute', '--id=inbox-desk-offline-smoke'], { env, maxBuffer: 10e6 });
    assert.equal(drafts, 4, 'second run must not create additional drafts');
    const tickets = new Ledger(dir).list();
    assert.equal(tickets.length, 5);
    assert.equal(tickets.filter((t) => t.draft_id).length, 4);
    console.log('PASS: real n8n graph, real authenticated ledger, mock Gmail boundary; two runs, five tickets, four drafts total.');
  } finally { await Promise.all([new Promise((r) => desk.close(r)), new Promise((r) => gmail.close(r))]); fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((error) => { console.error(error.message); if (error.stdout) console.error(error.stdout.slice(-3000)); if (error.stderr) console.error(error.stderr.slice(-1000)); process.exitCode = 1; });
