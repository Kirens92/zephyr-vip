'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { totpOk, b32enc } = require('../lib/trust');

function hotp(secretB32, counter) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretB32) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const keyBytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) keyBytes.push(parseInt(bits.slice(i, i + 8), 2));
  const key = Buffer.from(keyBytes);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(message).digest();
  const offset = digest[19] & 15;
  const binary = ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];
  return String(binary % 1000000).padStart(6, '0');
}

test('TOTP accepts a valid code for the current time step', () => {
  const secret = b32enc(Buffer.from('zephyr-vip-test-secret-2026'));
  const counter = Math.floor(Date.now() / 30000);
  assert.equal(totpOk(secret, hotp(secret, counter)), true);
});

test('TOTP rejects malformed codes', () => {
  const secret = b32enc(Buffer.from('zephyr-vip-test-secret-2026'));
  for (const code of ['', '12345', '1234567', '12a456', null, undefined]) {
    assert.equal(totpOk(secret, code), false, String(code));
  }
});

test('TOTP rejects a different six-digit code', () => {
  const secret = b32enc(Buffer.from('zephyr-vip-test-secret-2026'));
  const counter = Math.floor(Date.now() / 30000);
  const valid = Number(hotp(secret, counter));
  const invalid = String((valid + 1) % 1000000).padStart(6, '0');
  assert.equal(totpOk(secret, invalid), false);
});

test('Base32 secret generation uses the RFC 4648 alphabet', () => {
  const encoded = b32enc(Buffer.from([0, 1, 2, 3, 250, 255]));
  assert.match(encoded, /^[A-Z2-7]+$/);
});
