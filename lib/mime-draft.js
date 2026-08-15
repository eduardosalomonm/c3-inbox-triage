'use strict';

function cleanHeader(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function encodedSubject(value) {
  return `=?UTF-8?B?${Buffer.from(cleanHeader(value), 'utf8').toString('base64')}?=`;
}

function toBase64Url(value) {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function buildDraftRequest({ to, subject, body, threadId, inReplyTo }) {
  if (!to || !subject || !body) throw new Error('to, subject and body are required');
  const headers = [
    `To: ${cleanHeader(to)}`,
    `Subject: ${encodedSubject(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
  ];
  if (inReplyTo) {
    const messageId = cleanHeader(inReplyTo);
    headers.push(`In-Reply-To: ${messageId}`, `References: ${messageId}`);
  }
  const raw = `${headers.join('\r\n')}\r\n\r\n${String(body).replace(/\r?\n/g, '\r\n')}`;
  return {
    message: {
      raw: toBase64Url(raw),
      ...(threadId ? { threadId: cleanHeader(threadId) } : {}),
    },
  };
}

module.exports = { buildDraftRequest, cleanHeader, toBase64Url };
