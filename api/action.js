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
 *   { action:'staff', staff:[{name,type,note,active,labels}] }
 *
 * Claims (who is working on what — tab prep_claims):
 *   { action:'start', who, demo, task:{...} }        → claim a task and mark it in progress. Starting a 5 × 192 set
 *       claims box 1 for this person; boxes 2–5 become open set boxes the app hands out to whoever has time.
 *   { action:'startClaim', claim_id, who }            → start an open / handed-over claim
 *   { action:'doneClaim', claim_id, who }             → boxes finished: logs to prep_log, claim done
 *   { action:'handoff', claim_id, who, boxes_done, open_units, to }
 *       → end of day / shift: finished boxes are logged to this person, the rest (incl. a partly filled box)
 *         goes to `to` (the app picks who has time; empty = open) and the person is marked done for the day
 *   { action:'clockout', who }                        → done for the day (their list is re-spread to the crew)
 *   { action:'shift', name, on, fba_from, leaves_at }  → today's crew (Ashley)
 *   { action:'lock' | 'unlock', day, who }            → Del pulled the official list for that day
 *   { action:'release', claim_id, who }               → stop without finishing; goes back on the list
 *
 * Station orders (ShipStation counts are read live; only these taps are saved — tab prep_orders):
 *   { action:'packed', station, who, kind }  → kind 'packed' = "All packed"; kind 'handed' = puller gave the printed + pulled orders to the packers
 *   { action:'allhands', on }          → Ashley's All hands on orders switch (today only)
 *   { action:'pick', request_id, sku, who, picked }  → pick list line pulled from 350 (tab prep_picks)
 */
const { appendRows, replaceRows, readRows, getSheetsToken } = require('../lib/sheets');
const crypto = require('crypto');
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
        const cid = (String(b.task_id).split('::')[1] || '').split('@')[0];
        if (cid) { const H = TABS.prep_claims; const crows = (await readRows(TR_SHEET_ID, 'prep_claims')).map(r => H.map(h => r[h] ?? ''));
          const c = crows.find(r => r[0] === cid); if (c && c[3] === 'done') { c[3] = 'active'; c[15] = ''; c[18] = ''; await replaceRows(TR_SHEET_ID, 'prep_claims', H, crows, tk); } }
        return res.status(200).json({ ok: true });
      }
      case 'start': case 'startClaim': case 'doneClaim': case 'handoff': case 'release': {
        const H = TABS.prep_claims;
        const rows = (await readRows(TR_SHEET_ID, 'prep_claims')).map(r => H.map(h => r[h] ?? ''));
        const col = Object.fromEntries(H.map((h, i) => [h, i]));
        const find = id => rows.find(r => r[col.claim_id] === id);
        const pre = b.demo ? 'DEMO' : '';
        const newId = () => `${pre}C${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`;
        const mk = o => H.map(h => o[h] ?? '');
        const who = clean(b.who, 40);
        let out = { ok: true };

        if (b.action === 'start') {
          const t = b.task || {};
          if (!t.sku || !(Number(t.units) > 0)) return res.status(400).json({ error: 'Missing task' });
          if (rows.some(r => r[col.who] === who && r[col.status] === 'active')) return res.status(409).json({ error: 'You already have a box in progress. Finish or hand it off first.' });
          const lines = Array.isArray(t.lines) && t.lines.length > 1 ? JSON.stringify(t.lines.map(l => ({ sku: clean(l.sku, 30), name: clean(l.name), units: Number(l.units) || 0 }))) : '';
          const base = { created_at: now, sku: clean(t.sku, 30), name: clean(t.name), type: clean(t.type, 4), per: Number(t.per) || Number(t.units), dims: clean(t.dims, 20), lines };
          if (t.set) {
            // one box per claim so the app can spread the set across whoever has time today
            const setId = `${b.demo ? 'DEMO|' : ''}SET-${clean(t.sku, 30)}-${Date.now().toString(36)}`;
            const id = newId();
            rows.push(mk({ ...base, claim_id: id, who, status: 'active', units: 192, boxes: 1, per: 192, set_id: setId, set_boxes: 'box 1 of 5', started_at: now }));
            for (let k = 2; k <= 5; k++) rows.push(mk({ ...base, claim_id: newId(), who: '', status: 'open', units: 192, boxes: 1, per: 192, set_id: setId, set_boxes: `box ${k} of 5`, note: 'Part of a 5-box set — all 5 ship together' }));
            out.claim_id = id;
          } else {
            const id = newId();
            rows.push(mk({ ...base, claim_id: id, who, status: 'active', units: Number(t.units), boxes: Number(t.boxes) || 1, started_at: now }));
            out.claim_id = id;
          }
        } else {
          const r = find(b.claim_id);
          if (!r) return res.status(404).json({ error: 'That task is no longer there. Refresh.' });
          if (b.action === 'startClaim') {
            if (!['open', 'assigned'].includes(r[col.status])) return res.status(409).json({ error: 'Someone already started this one.' });
            if (rows.some(x => x[col.who] === who && x[col.status] === 'active')) return res.status(409).json({ error: 'You already have a box in progress. Finish or hand it off first.' });
            r[col.who] = who; r[col.status] = 'active'; r[col.started_at] = now;
          }
          if (b.action === 'doneClaim' || b.action === 'handoff') {
            if (r[col.status] !== 'active') return res.status(409).json({ error: 'This task is not in progress.' });
            const per = Number(r[col.per]) || 0, boxes = Number(r[col.boxes]) || 1;
            const doneBoxes = b.action === 'doneClaim' ? boxes : Math.max(0, Math.min(boxes, Math.round(Number(b.boxes_done) || 0)));
            const openUnits = b.action === 'doneClaim' ? 0 : Math.max(0, Math.min(per - 1, Math.round(Number(b.open_units) || 0)));
            const logId = `${b.demo ? 'DEMO|' : ''}${r[col.set_id] || 'T'}::${r[col.claim_id]}@${Date.now()}`;
            if (doneBoxes > 0) {
              const lines = r[col.lines] && doneBoxes === boxes ? r[col.lines] : '';
              await appendRows(TR_SHEET_ID, 'prep_log', [[now, nyDay(), who, logId, r[col.sku], r[col.name], r[col.type],
                b.action === 'doneClaim' ? Number(r[col.units]) : doneBoxes * per, doneBoxes, per, r[col.dims], lines]], tk);
              await appendRows(TR_SHEET_ID, 'prep_overrides', [['pin', r[col.sku], 'off', 'auto', now]], tk);
            }
            r[col.ended_at] = now; r[col.done_boxes] = doneBoxes;
            if (b.action === 'doneClaim' || doneBoxes === boxes) { r[col.status] = 'done'; if (b.action === 'handoff') await appendRows(TR_SHEET_ID, 'prep_shifts', [[nyDay(), who, '', '', '', now]], tk); }
            else {
              const to = clean(b.to, 40);
              if (b.action === 'handoff') await appendRows(TR_SHEET_ID, 'prep_shifts', [[nyDay(), who, '', '', '', now]], tk);
              r[col.status] = 'handed'; r[col.open_units] = openUnits; r[col.to_who] = to || 'anyone';
              const left = boxes - doneBoxes;
              rows.push(mk({ claim_id: newId(), created_at: now, who: to, status: to ? 'assigned' : 'open', sku: r[col.sku], name: r[col.name], type: r[col.type],
                units: left * per, boxes: left, per, dims: r[col.dims], lines: r[col.lines], set_id: r[col.set_id],
                set_boxes: r[col.set_boxes] || '', from_who: who,
                note: openUnits ? `Handed over by ${who}: open box already has ${openUnits} of ${per} units` : `Handed over by ${who}`, open_units: openUnits }));
            }
            out.logged_boxes = doneBoxes;
          }
          if (b.action === 'release') {
            if (r[col.status] !== 'active') return res.status(409).json({ error: 'This task is not in progress.' });
            r[col.ended_at] = now;
            if (r[col.set_id] || r[col.from_who]) { r[col.status] = 'open'; r[col.who] = ''; r[col.started_at] = ''; } // set parts / handed-over work stay visible
            else r[col.status] = 'released';
          }
        }
        // keep the tab small: drop finished history older than 14 days
        const cutoff = new Date(Date.now() - 14 * 864e5).toISOString();
        const keep = rows.filter(r => ['active', 'assigned', 'open'].includes(r[col.status]) || String(r[col.ended_at] || r[col.created_at]) >= cutoff);
        await replaceRows(TR_SHEET_ID, 'prep_claims', H, keep, tk);
        return res.status(200).json(out);
      }
      case 'clockout':
        await appendRows(TR_SHEET_ID, 'prep_shifts', [[nyDay(), clean(b.who, 40), '', '', '', now]], tk);
        return res.status(200).json({ ok: true });
      case 'shift': {
        const t = v => { const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : ''; };
        await appendRows(TR_SHEET_ID, 'prep_shifts', [[nyDay(), clean(b.name, 40), b.on === false ? 'no' : b.on === true ? 'yes' : '', t(b.fba_from), t(b.leaves_at), b.back ? 'back' : '']], tk);
        return res.status(200).json({ ok: true });
      }
      case 'lock': case 'unlock': {
        const day = /^\d{4}-\d{2}-\d{2}$/.test(String(b.day)) ? b.day : nyDay();
        await appendRows(TR_SHEET_ID, 'prep_locks', [[day, b.action === 'lock' ? now : '', clean(b.who || b.by, 40)]], tk);
        return res.status(200).json({ ok: true, day, locked_at: b.action === 'lock' ? now : '' });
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
      case 'packed': { // station order step: every printed order for this station is packed
        const st = clean(b.station, 4); if (!st) return res.status(400).json({ error: 'Missing station' });
        await appendRows(TR_SHEET_ID, 'prep_orders', [[now, nyDay(), st, clean(b.who, 40), b.kind === 'handed' ? 'handed' : 'packed']], tk);
        return res.status(200).json({ ok: true });
      }
      case 'pick': { // pick list line picked (or un-picked)
        if (!b.request_id || !b.sku) return res.status(400).json({ error: 'Missing line' });
        await appendRows(TR_SHEET_ID, 'prep_picks', [[now, clean(b.request_id, 60), clean(b.sku, 30), clean(b.who, 40), b.picked === false ? 'no' : 'yes']], tk);
        return res.status(200).json({ ok: true });
      }
      case 'allhands': { // Ashley: everyone helps with orders until she switches it off
        const cur = Object.fromEntries((await readRows(TR_SHEET_ID, 'prep_settings')).map(r => [r.key, r.value]));
        cur.all_hands = b.on ? nyDay() : '';
        await replaceRows(TR_SHEET_ID, 'prep_settings', TABS.prep_settings, Object.entries(cur), tk);
        return res.status(200).json({ ok: true });
      }
      case 'settings': {
        const cur = Object.fromEntries((await readRows(TR_SHEET_ID, 'prep_settings')).map(r => [r.key, r.value]));
        Object.entries(b.values || {}).forEach(([k, v]) => { if (k in DEFAULT_SETTINGS) cur[k] = clean(v, 40); });
        await replaceRows(TR_SHEET_ID, 'prep_settings', TABS.prep_settings, Object.entries(cur), tk);
        return res.status(200).json({ ok: true });
      }
      case 'staff': {
        const list = (b.staff || []).filter(s => s && s.name).map(s => [clean(s.name, 40), ['mk', 'lq', 'sys'].includes(s.type) ? s.type : 'lq', clean(s.note, 60), s.active === false ? 'no' : 'yes', s.labels === false ? 'no' : 'yes']);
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
