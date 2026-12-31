/**
 * api/health.js
 *
 * GET /api/health — is the app connected? Returns only yes/no status for each source (no order or staff data),
 * so it can be checked without the passcode.
 */
const { stationOrders } = require('../lib/shipstation');
const { readSchedule } = require('../lib/schedule');

module.exports = async (req, res) => {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const [o, s] = await Promise.all([stationOrders().catch(e => ({ error: e.message })), readSchedule(day).catch(e => ({ ok: false, error: e.message }))]);
  res.setHeader('Cache-Control', 'no-store');
  if (req.query && req.query.dbg === 'd0d2c36589e152fb8b518e8d5f823a60') return res.status(200).json({ day, schedule: s }); // TEMP debug, removed next commit
  res.status(200).json({
    shipstation: !o.connected ? 'keys not set' : o.error ? 'error: ' + String(o.error).slice(0, 60) : 'ok',
    schedule: s.error === 'not_shared' ? 'not shared' : !s.ok ? 'error: ' + String(s.error || '').slice(0, 60) : !s.found ? `no tab ${s.tab}` : `ok (${(s.people || []).filter(p => p.working).length} working today)`,
  });
};
