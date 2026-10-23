#!/usr/bin/env node
'use strict';

// Lists the Gmail labels your configuration needs and which ones still lack an ID.
//
//   npm run labels
//
// Read-only: it touches no mailbox and changes no file. Create the labels in
// Gmail, copy each ID from n8n's label picker, and fill in the printed snippet.

const { ConfigurationError, loadConfiguration } = require('../lib/configuration');
const { labelIdReport, labelsToCreate } = require('../lib/labels');

try {
  const { rules, policies } = loadConfiguration();
  const report = labelIdReport(rules, policies);
  const toCreate = labelsToCreate(rules, policies);

  console.log(`1. Create these ${toCreate.length} labels in Gmail (nesting by "/" is Gmail's own):\n`);
  for (const name of toCreate) console.log(`   ${name}`);
  console.log(`\n   ${toCreate[0]} is the one you apply by hand to mail you want processed.`);

  if (!report.missing.length) {
    console.log(`\n2. ✓ all ${report.needed.length} labels the workflow applies have an ID.`);
  } else {
    console.log(`\n2. ${report.missing.length} of ${report.needed.length} labels still need their Gmail ID.`);
    console.log('   Paste this into config/operations.json and fill the empty values');
    console.log('   (IDs look like Label_123; n8n shows them in the Gmail node label picker):\n');
    const snippet = Object.fromEntries(report.needed.map((name) => [name, (policies.gmail_label_ids || {})[name] || '']));
    console.log(JSON.stringify({ gmail_label_ids: snippet }, null, 2).replace(/^/gm, '   '));
  }
  if (report.unused.length) console.log(`\n   Not used by this configuration: ${report.unused.join(', ')}`);
  console.log('\n3. Then: npm run doctor, npm run build:workflows, and re-import workflow 01.');
} catch (error) {
  if (!(error instanceof ConfigurationError)) throw error;
  console.error(`✗ ${error.message}\n  Fix the configuration first; npm run doctor shows the same list.`);
  process.exitCode = 1;
}
