'use strict';

// Optional helper for building a raw MIME draft, for anyone replacing the native
// Gmail draft node with a direct API call.

const assert = require('assert');
const { buildDraftRequest, cleanHeader, toBase64Url } = require('../lib/mime-draft');

const request = buildDraftRequest({
  to: 'contact@supplier.example',
  subject: 'DRAFT — Quotation ünïcode',
  body: 'Line one\nLine two',
  threadId: 'thread-1',
});

const raw = Buffer.from(request.message.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
assert.match(raw, /^To: contact@supplier\.example\r\n/);
assert.match(raw, /Subject: =\?UTF-8\?B\?/, 'a non-ASCII subject must be encoded, not sent raw');
assert.match(raw, /\r\n\r\nLine one\r\nLine two$/, 'the body must use CRLF line endings');
assert.equal(request.message.threadId, 'thread-1');

// Header injection: a newline in a header would let a crafted subject add its own
// headers, including recipients.
assert.equal(cleanHeader('a\r\nBcc: someone@elsewhere.example'), 'a Bcc: someone@elsewhere.example');
const decode = (message) => Buffer
  .from(message.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  .toString('utf8');

const benign = decode(buildDraftRequest({ to: 'a@b.example', subject: 'x', body: 'hi' }).message);
const injected = decode(buildDraftRequest({
  to: 'a@b.example', subject: 'x\r\nBcc: victim@elsewhere.example', body: 'hi',
}).message);

// The crafted subject must not become a header of its own: same number of lines as
// a benign message, and no Bcc line anywhere.
assert.equal(injected.split('\r\n').length, benign.split('\r\n').length,
  'a crafted subject must not add header lines');
assert.ok(!/^Bcc:/mi.test(injected), 'a crafted subject must not introduce a Bcc header');
assert.ok(!injected.includes('victim@elsewhere.example'),
  'the injected address must survive only inside the encoded subject');

assert.equal(toBase64Url('??>>'), Buffer.from('??>>').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
assert.throws(() => buildDraftRequest({ to: 'a@b.example', subject: 's' }), /required/);

console.log('✓ MIME draft: valid, CRLF body, encoded subject, headers sanitised');
