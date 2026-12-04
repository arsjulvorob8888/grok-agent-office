'use strict';

// Ящик ответов личной читалки. Сюда не попадает сырой токен в лог:
// сравнение — SHA-256 и timingSafeEqual, оба дайджеста одной длины.

const crypto = require('crypto');

const ANSWER_MAX_BYTES = 20 * 1024;
const REQUEST_ID_MAX = 64;
const COMMAND_MAX = 1024;
const ACK_MAX = 100;

function charLength(value) {
  return Array.from(value).length;
}

function tokenEqual(presented, expected) {
  const left = crypto.createHash('sha256').update(String(presented), 'utf8').digest();
  const right = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(left, right);
}

function bearerToken(header) {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(String(header || '').trim());
  return match ? match[1] : '';
}

function authorize(header, expected) {
  const configured = typeof expected === 'string' ? expected.trim() : '';
  const presented = bearerToken(header);
  if (!configured) {
    return { ok: false, status: 503, error: 'Ящик ответов не настроен' };
  }
  if (!presented || !tokenEqual(presented, configured)) {
    return { ok: false, status: 401, error: 'Неверный токен' };
  }
  return { ok: true };
}

function bad(status, error) {
  return { ok: false, status, error };
}

function validId(value) {
  return typeof value === 'string'
    && !value.includes('\0')
    && charLength(value) >= 1
    && charLength(value) <= REQUEST_ID_MAX;
}

function validateWrite(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad(400, 'Нужен JSON-объект');
  if (!validId(body.request_id)) return bad(400, 'Некорректный request_id');
  if (typeof body.command !== 'string' || body.command.includes('\0') || charLength(body.command) < 1 || charLength(body.command) > COMMAND_MAX) {
    return bad(400, 'Некорректная command');
  }
  if (typeof body.answer !== 'string' || body.answer.includes('\0')) return bad(400, 'Нужен текст ответа');
  if (Buffer.byteLength(body.answer, 'utf8') > ANSWER_MAX_BYTES) return bad(413, 'Ответ слишком большой');
  return { ok: true, requestId: body.request_id, command: body.command, answer: body.answer };
}

function validateAck(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.ids)) {
    return bad(400, 'Нужен список ids');
  }
  if (body.ids.length > ACK_MAX) return bad(400, 'Слишком много ids');
  const ids = [];
  for (const id of body.ids) {
    if (!validId(id)) return bad(400, 'Некорректный request_id');
    ids.push(id);
  }
  return { ok: true, ids };
}

function parseSince(raw) {
  if (raw == null || raw === '') return { ok: true, since: null };
  if (typeof raw !== 'string') return bad(400, 'Некорректный since');
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, since: null };
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return bad(400, 'Некорректный since');
  return { ok: true, since: new Date(parsed).toISOString() };
}

module.exports = {
  ANSWER_MAX_BYTES,
  authorize,
  validateWrite,
  validateAck,
  parseSince,
  tokenEqual,
};
