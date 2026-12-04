'use strict';
const crypto = require('node:crypto');

/** AES-256-GCM "secret box" for tokens and API keys stored in SQLite. */
function makeSeal(getSecret) {
  let key = null, keyFor = null;
  const k = () => {
    const s = String(getSecret());
    if (key && keyFor === s) return key;
    key = crypto.scryptSync(s, 'zephyr-vip/secret-box/v1', 32); keyFor = s;
    return key;
  };
  return {
    seal(text) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', k(), iv);
      const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
      return 'v1:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
    },
    open(blob) {
      if (!blob || !String(blob).startsWith('v1:')) return '';
      try {
        const b = Buffer.from(String(blob).slice(3), 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', k(), b.subarray(0, 12));
        d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
      } catch { return ''; }
    },
  };
}
module.exports = { makeSeal };
