'use strict';

const crypto = require('node:crypto');

/**
 * UUIDv7: 48-bit Unix timestamp (ms) + random bits. Sortable by creation time.
 * New persisted identifiers must use UUIDv7 (project rule).
 */
function uuidv7() {
  const bytes = crypto.randomBytes(16);
  let ts = BigInt(Date.now());

  // 48-bit big-endian timestamp
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(ts & 0xffn);
    ts >>= 8n;
  }

  // version 7
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  // variant 10xx
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

module.exports = { uuidv7 };
