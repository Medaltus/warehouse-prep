/**
 * lib/auth.js
 *
 * Simple shared passcode for the warehouse stations (no per-person PIN yet).
 * Set FBA_PREP_PASSCODE in Vercel; the page asks for it once per device and
 * sends it as the x-passcode header. If the env var is missing every request
 * is refused, so the app is never open by accident.
 */
const crypto = require('crypto');

function checkPasscode(req, res) {
  const want = process.env.FBA_PREP_PASSCODE || '';
  const got = String(req.headers['x-passcode'] || '');
  if (!want) { res.status(503).json({ error: 'FBA_PREP_PASSCODE is not set in Vercel yet.' }); return false; }
  const a = Buffer.from(crypto.createHash('sha256').update(got).digest('hex'));
  const b = Buffer.from(crypto.createHash('sha256').update(want).digest('hex'));
  if (!crypto.timingSafeEqual(a, b)) { res.status(401).json({ error: 'Wrong passcode' }); return false; }
  return true;
}

module.exports = { checkPasscode };
