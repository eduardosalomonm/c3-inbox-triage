#!/usr/bin/env node
'use strict';

// Classify a single email JSON file. Useful for checking a rule change against a
// real message without connecting anything.
//
//   node scripts/classify-email.js message.json [rules.json]

const fs = require('fs');
const path = require('path');
const { classifyEmail } = require('../lib/classifier');
const { loadRules } = require('../lib/load-rules');

const emailPath = process.argv[2];
const rulesPath = process.argv[3]
  || path.join(__dirname, '..', 'config', 'profiles', 'example-store.json');

if (!emailPath) {
  process.stderr.write('Usage: node scripts/classify-email.js MESSAGE.json [RULES.json]\n');
  process.exit(2);
}

const email = JSON.parse(fs.readFileSync(emailPath, 'utf8'));
process.stdout.write(`${JSON.stringify(classifyEmail(email, loadRules(rulesPath)), null, 2)}\n`);
