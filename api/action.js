/**
 * api/action.js
 *
 * POST /api/action  (header x-passcode, JSON body)
 *   { action:'done', who, task:{id, sku, name, type, units, boxes, per, dims, lines?} }
 *       → appends to prep_log (feeds progress, what's left, and Del's end-of-day list)
 *   { action:'undo', task_id }            → removes that log entry (wrong tap)
 *   { action:'pin'|'hold', sku, on:true|false, by }
 *   { action:'move', sku, delta, by }     → nudges a SKU up (negative) or down
 *   { action:'qty', sku, delta, by }      → adds/removes units left to prep
 *   { action:'clear', by }                → drops all pins, holds and moves
 *   { action:'settings', values:{cap_mk, cap_lq, cap_sys, target_*, prep_start, mk_dims} }
 *   { action:'staff', staff:[{name,type,note,active}] }
 */
const { appendRows, replaceRows, readRows, getSheetsToken } = require('../lib/sheets');
const { ensureTabs, TR_SHEET_ID, TABS, DEFAULT_SETTINGS } = require('../lib/data');
const { checkPasscode } = require('../lib/auth');

const nyDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const clean = (v, max = 120) => String(v ?? '').replace(/[\r\n\t]/g, ' ').slice(0, max);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!checkPasscode(req, res)) return;
  const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const now = new Date().toISOString();
  try {
    await ensureTabs();
    const tk = await getSheetsToken();
    switch (b.action) {
      case 'done': {
        const t = b.task || {};
        if (!t.sku || !(Number(t.units) > 0)) return res.status(400).json({ error: 'Missing task' });
        const lines = Array.isArray(t.lines) && t.lines.length > 1 ? JSON.stringify(t.lines.map(l => ({ sku: clean(l.sku, 30), name: clean(l.name), units: Number(l.units) || 0 }))) : '';
        const id = `${b.demo ? 'DEMO|' : ''}${clean(t.id, 60)}@${Date.now()}`;
        await appendRows(TR_SHEET_ID, 'prep_log', [[now, nyDay(), clean(b.who, 40), id, clean(t.sku, 30), clean(t.name), clean(t.type, 4),
          Number(t.units), Number(t.boxes) || 1, Number(t.per) || Number(t.units), clean(t.dims, 20), lines]], tk);
        // a pin is for one batch: drop it once that SKU's batch is done
        await appendRows(TR_SHEET_ID, 'prep_overrides', [['pin', clean(t.sku, 30), 'off', 'auto', now]], tk);
        return res.status(200).json({ ok: true, id });
      }
      case 'undo': {
        const rows = await readRows(TR_SHEET_ID, 'prep_log');
        const keep = rows.filter(r => r.task_id !== b.task_id);
        if (keep.length === rows.length) return res.status(404).json({ error: 'Not found' });
        await replaceRows(TR_SHEET_ID, 'prep_log', TABS.prep_log, keep.map(r => TABS.prep_log.map(h => r[h] ?? '')), tk);
        return res.status(200).json({ ok: true });
      }
      case 'pin': case 'hold':
        await appendRows(TR_SHEET_ID, 'prep_overrides', [[b.action, clean(b.sku, 30), b.on ? 'on' : 'off', clean(b.by, 40), now]], tk);
        return res.status(200).json({ ok: true });
      case 'move': case 'qty': {
        const rows = await readRows(TR_SHEET_ID, 'prep_overrides');
        const kind = b.action === 'move' ? 'adj' : 'qty';
        const last = rows.filter(r => r.kind === kind && String(r.sku).toUpperCase() === String(b.sku).toUpperCase()).pop();
        const val = (Number(last && last.value) || 0) + (Number(b.delta) || 0);
        await appendRows(TR_SHEET_ID, 'prep_overrides', [[kind, clean(b.sku, 30), String(val), clean(b.by, 40), now]], tk);
        return res.status(200).json({ ok: true, value: val });
      }
      case 'clear': {
        const rows = await readRows(TR_SHEET_ID, 'prep_overrides');
        const keepQty = rows.filter(r => r.kind === 'qty').map(r => TABS.prep_overrides.map(h => r[h] ?? ''));
        await replaceRows(TR_SHEET_ID, 'prep_overrides', TABS.prep_overrides, keepQty, tk);
        return res.status(200).json({ ok: true });
      }
      case 'settings': {
        const cur = Object.fromEntries((await readRows(TR_SHEET_ID, 'prep_settings')).map(r => [r.key, r.value]));
        Object.entries(b.values || {}).forEach(([k, v]) => { if (k in DEFAULT_SETTINGS) cur[k] = clean(v, 40); });
        await replaceRows(TR_SHEET_ID, 'prep_settings', TABS.prep_settings, Object.entries(cur), tk);
        return res.status(200).json({ ok: true });
      }
      case 'staff': {
        const list = (b.staff || []).filter(s => s && s.name).map(s => [clean(s.name, 40), ['mk', 'lq', 'sys'].includes(s.type) ? s.type : 'lq', clean(s.note, 60), s.active === false ? 'no' : 'yes']);
        await replaceRows(TR_SHEET_ID, 'prep_staff', TABS.prep_staff, list, tk);
        return res.status(200).json({ ok: true });
      }
      default:
        return res.status(400).json({ error: 'Unknown action' });
    }
  } catch (err) {
    console.error('[fba-prep action]', err);
    return res.status(500).json({ error: err.message });
  }
};
