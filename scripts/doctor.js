#!/usr/bin/env node
'use strict';

// Read-only preflight for a real installation. It uses the exact same
// configuration seam and workflow builder as production generation, but writes
// nothing and touches no mailbox.

const path = require('path');

const { ConfigurationError, loadConfiguration } = require('../lib/configuration');
const { build } = require('./build-workflows');

const root = path.resolve(__dirname, '..');

function relative(file) {
  const value = path.relative(root, file);
  return value.startsWith('..') ? file : value;
}

try {
  const { rules, policies, paths, warnings } = loadConfiguration({ root });
  const workflows = build();
  const domainCount = new Set(Object.values(policies.domains).flat()).size;

  console.log('✓ configuration is valid');
  console.log(`  rules:    ${relative(paths.rules)}`);
  console.log(`  policies: ${relative(paths.policies)}`);
  console.log(`  ${Object.keys(rules.business_keywords).length} businesses`);
  console.log(`  ${rules.known_contacts.length} known contacts`);
  console.log(`  ${Object.keys(policies.domains).length} domain groups · ${domainCount} domains`);
  console.log(`  ${policies.rules.length} decision rules`);
  console.log(`✓ ${Object.keys(workflows).length} inactive workflows can be generated`);
  for (const warning of warnings) console.log(`⚠ ${warning}`);
  const fictional = [paths.rules, paths.policies].some((file) => /example/.test(path.basename(file)));
  if (fictional) console.log('⚠ using the fictional example configuration; run npm run setup to create your own');
  console.log('✓ no mailbox was contacted and no files were changed');
} catch (error) {
  if (error instanceof ConfigurationError) {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
