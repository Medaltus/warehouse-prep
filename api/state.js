/**
 * api/state.js
 *
 * GET /api/state  (header x-passcode)
 * Everything the stations and office views need: SKUs left to prep (from
 * closed transfer requests), Amazon available/inbound, velocity, FNSKUs,
 * staff, Ashley's pins/holds/moves, capacity settings and the prep log.
 * The page works out the order, batches and day slots from this.
 */
const { loadAll } = require('../lib/data');
const { checkPasscode } = require('../lib/auth');

module.exports = async (req, res) => {
  if (!checkPasscode(req, res)) return;
  try {
    const data = await loadAll();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(data);
  } catch (err) {
    console.error('[fba-prep state]', err);
    return res.status(500).json({ error: err.message });
  }
};
