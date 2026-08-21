#!/usr/bin/env node
'use strict';

// Classify a single email JSON file. Useful for checking a rule change against a
// real message without connecting anything.
//
//   node scripts/classify-email.js message.json [rules.json]

const fs = require('fs');
const path = require('path');
const { classifyEmail } = require('../lib/classifier');
const { loadConfiguration } = require('../lib/configuration');

const emailPath = process.argv[2];
const rulesPath = process.argv[3];
const root = path.join(__dirname, '..');

if (!emailPath) {
  process.stderr.write('Usage: node scripts/classify-email.js MESSAGE.json [RULES.json]\n');
  process.exit(2);
}

const email = JSON.parse(fs.readFileSync(emailPath, 'utf8'));
const { rules } = loadConfiguration({ root, rulesFile: rulesPath });
process.stdout.write(`${JSON.stringify(classifyEmail(email, rules), null, 2)}\n`);
