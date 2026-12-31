/**
 * lib/data.js
 *
 * Builds everything the FBA Prep app needs, from the same sources as the
 * VB Cosmetics dashboard:
 *   - "[A] VBC - Transfer Requests (internal)" sheet: requests / approvals /
 *     request_status (written by the dashboard's Transfer Request page) and
 *     velocity (api/cron/compute-transfer-velocity.js). This app adds its own
 *     tabs there: prep_log, prep_overrides, prep_settings, prep_staff.
 *   - "VB Cosmetics - Products" sheet: latest day's FBA available/inbound per
 *     SKU, and the fnsku tab (api/cron/sync-vbc-fnsku.js).
 *   - Master SKU List (link-readable CSV): Medaltus product name + category.
 *
 * What's left to prep per SKU = approved units on CLOSED transfer requests
 * closed on/after the prep_start setting, minus units logged done in prep_log
 * since then (plus any adjustments Ashley makes).
 */
const { readRows, ensureTab, updateRange, getSheetsToken } = require('./sheets');
const { latestFbaRows } = require('./fba-latest');
const { stationOrders } = require('./shipstation');
const { readSchedule } = require('./schedule');
const { STATIONS, STORE_STATION, ASHLEY_QUESTIONS } = require('./stations');

const TR_SHEET_ID = '1oOFloMCa4oQN2sjQ4y5NWkqC39eL1EVTPxsrV9dfAwE';
const PRODUCTS_SHEET_ID = '1bMseE9sMX5VTPXxPBa-46n1mf42arGDm8G-nB7g-HmM';
const MASTER_CSV = 'https://docs.google.com/spreadsheets/d/1UORTjcMTGcXj-bGotCNTtph7OMOaIrEUC7P003GI_Mc/export?format=csv&gid=494906504';

const DEMO_TAB = 'DEMO transfer request';
const TABS = {
  prep_log: ['logged_at', 'day', 'who', 'task_id', 'sku', 'name', 'type', 'units', 'boxes', 'per', 'dims', 'lines'],
  prep_overrides: ['kind', 'sku', 'value', 'by', 'at'],
  prep_settings: ['key', 'value'],
  prep_staff: ['name', 'type', 'note', 'active', 'labels', 'fba_from', 'leaves_at'],
  // today's crew (Ashley sets; Homebase later): on today, when FBA prep starts (after orders), when they leave, when they ended the day
  prep_shifts: ['day', 'name', 'on', 'fba_from', 'leaves_at', 'out_at'],
  // Del's lock: once she pulls the official list for a day, boxes finished later ship the next workday
  prep_locks: ['day', 'locked_at', 'by'],
  // station order steps: kind = packed (someone tapped "All packed" for that station's printed orders)
  prep_orders: ['at', 'day', 'station', 'who', 'kind'],
  // pick list (Warehouse 350 → 360 prep area): one row per tap; the last row per request + SKU wins
  prep_picks: ['at', 'request_id', 'sku', 'who', 'picked'],
  // who is working on what: active = prepping now, assigned = handed to someone, open = anyone of that
  // type can take it (e.g. the rest of a 5-box set); done / handed / released are history
  prep_claims: ['claim_id', 'created_at', 'who', 'status', 'sku', 'name', 'type', 'units', 'boxes', 'per', 'dims', 'lines',
    'set_id', 'set_boxes', 'started_at', 'ended_at', 'from_who', 'note', 'done_boxes', 'open_units', 'to_who'],
};
// Warehouse closed (Medaltus holiday schedule). Weekends are closed too, except the weekend after Thanksgiving
// (Black Friday weekend). Add future years here, or list extra dates in prep_settings → closed_days (comma-separated).
const CLOSED_DAYS = [
  '2027-01-01', '2027-01-18', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-10-11', '2027-11-25', '2027-12-24',
];
const DEFAULT_SETTINGS = { closed_days: '', fba_from: '08:00', leaves_at: '16:30', cap_mk: '40', cap_lq: '1600', cap_sys: '8', target_mk: '20', target_lq: '800', target_sys: '8', prep_start: '', mk_dims: '16 x 12 x 12', all_hands: '', exp_date: '01/01/2029' }; // exp_date = expiration date put on every line of Amazon's upload file // all_hands = the day Ashley switched All hands on orders on
const DEFAULT_STAFF = [
  ['Adrienne', 'mk', 'Prep after orders', 'yes'], ['Kayla', 'mk', 'Prep after orders', 'yes'],
  ['Frankie', 'lq', 'Lacquers AM + PM', 'yes'], ['Jonathan', 'lq', 'Lacquers AM + PM', 'yes'],
  ['Armando', 'lq', 'Prep after orders', 'yes'], ['Shasha', 'lq', 'Prep after orders', 'yes'],
  ['Banks', 'sys', 'Restock DD supplies', 'yes'],
];

const up = s => String(s || '').trim().toUpperCase();
const hhmm = v => { const m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/i); if (!m) return ''; let h = +m[1]; if (m[3]) { h = h % 12 + (/pm/i.test(m[3]) ? 12 : 0); } return `${String(h).padStart(2, '0')}:${m[2]}`; };
const nyDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const num = v => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

let tabsReady = false;
async function ensureTabs() {
  if (tabsReady) return;
  for (const [t, h] of Object.entries(TABS)) await ensureTab(TR_SHEET_ID, t, h);
  // tabs created by an earlier version get any new columns added to their header row
  const tk = await getSheetsToken();
  for (const t of ['prep_staff', 'prep_claims', 'prep_shifts', 'prep_locks']) await updateRange(TR_SHEET_ID, `${t}!A1`, [TABS[t]], tk);
  tabsReady = true;
}

function typeOf(category, sku) {
  const c = String(category || '').toLowerCase();
  if (/mini/.test(c) || /DD(KT|MF)/i.test(sku)) return 'mk';
  if (/system/.test(c)) return 'sys';
  return 'lq';
}

async function loadAll() {
  await ensureTabs();
  const [requests, approvals, statuses, velocity, log, overrides, settingsRows, staffRows, fnskuRows, fba, masterText, claimRows, shiftRows, lockRows] = await Promise.all([
    readRows(TR_SHEET_ID, 'requests'), readRows(TR_SHEET_ID, 'approvals'), readRows(TR_SHEET_ID, 'request_status'),
    readRows(TR_SHEET_ID, 'velocity').catch(() => []),
    readRows(TR_SHEET_ID, 'prep_log'), readRows(TR_SHEET_ID, 'prep_overrides'),
    readRows(TR_SHEET_ID, 'prep_settings'), readRows(TR_SHEET_ID, 'prep_staff'),
    readRows(PRODUCTS_SHEET_ID, 'fnsku').catch(() => []),
    latestFbaRows().catch(e => { console.warn('[fba-prep] FBA numbers unavailable', e.message); return { date: null, rows: [] }; }),
    fetch(MASTER_CSV).then(r => r.ok ? r.text() : '').catch(() => ''),
    readRows(TR_SHEET_ID, 'prep_claims'),
    readRows(TR_SHEET_ID, 'prep_shifts'), readRows(TR_SHEET_ID, 'prep_locks'),
  ]);
  const [orders, schedule, orderRows] = await Promise.all([
    stationOrders().catch(e => ({ connected: true, error: e.message })),
    readSchedule(nyDay()).catch(e => ({ ok: false, people: [], error: e.message })),
    readRows(TR_SHEET_ID, 'prep_orders').catch(() => []),
  ]);
  const [pickRows, fbaShipRows] = await Promise.all([readRows(TR_SHEET_ID, 'prep_picks').catch(() => []), readRows(TR_SHEET_ID, 'fba_shipments').catch(() => null)]);
  // Demo mode: while a 'DEMO transfer request' tab (sku | qty) has rows, it stands in for real closed transfers.
  const demoRows = (await readRows(TR_SHEET_ID, DEMO_TAB).catch(() => [])).filter(r => r.sku && num(r.qty) > 0);
  const demo = demoRows.length > 0;

  const settings = { ...DEFAULT_SETTINGS };
  settingsRows.forEach(r => { if (r.key) settings[r.key] = String(r.value ?? ''); });
  const staff = (staffRows.length ? staffRows.map(r => [r.name, r.type, r.note, r.active, r.labels, r.fba_from, r.leaves_at]) : DEFAULT_STAFF)
    .filter(r => r[0] && String(r[3] || 'yes').toLowerCase() !== 'no')
    .map(([name, type, note, , labels, fbaFrom, leavesAt]) => ({ name: String(name).trim(), type: ['mk', 'lq', 'sys'].includes(String(type).trim()) ? String(type).trim() : 'lq', note: note || '',
      labels: String(labels || 'yes').trim().toLowerCase() !== 'no', fba_from: hhmm(fbaFrom) || settings.fba_from, leaves_at: hhmm(leavesAt) || settings.leaves_at })); // labels = allowed to print labels (optional step)

  // master list → name + category
  const master = new Map();
  const m = parseCsv(masterText);
  if (m.length) {
    const h = m[0].map(x => x.trim());
    const iS = h.indexOf('SKU'), iMed = h.indexOf('Medaltus Product Name'), iMan = h.indexOf('Manufacturer Product Name'), iCat = h.indexOf('Category'), iCp = h.findIndex(x => /^case\s*pack$/i.test(x));
    m.slice(1).forEach(r => { const k = up(r[iS]); if (k) master.set(k, { med: String(r[iMed] || '').replace(/\s+/g, ' ').trim(), man: String(r[iMan] || '').trim(), cat: String(r[iCat] || '').trim(), cp: iCp >= 0 ? num(r[iCp]) : 0 }); });
  }

  // closed transfer requests since prep_start → approved units per SKU
  const status = new Map(statuses.map(s => [s.request_id, s]));
  const appr = new Map(approvals.map(a => [`${a.request_id}|${up(a.sku)}`, a]));
  const start = settings.prep_start ? new Date(settings.prep_start).getTime() : 0;
  const bySku = new Map();
  const reqInfo = new Map();
  if (demo) demoRows.forEach(r => { const k = up(r.sku); const cur = bySku.get(k) || { sku: String(r.sku).trim(), title: r.title || '', qty: 0, trs: [] };
    cur.qty += num(r.qty); cur.trs.push('DEMO'); bySku.set(k, cur); });
  if (!demo) requests.forEach(r => {
    const st = status.get(r.request_id);
    if (!st || (st.status !== 'closed' && st.status !== 'partial')) return;
    const closedAt = new Date(st.closed_at || r.sent_at).getTime();
    if (start && closedAt < start) return;
    const a = appr.get(`${r.request_id}|${up(r.sku)}`);
    const qty = a && a.approved !== '' && a.approved != null ? num(a.approved) : num(r.requested);
    if (a && a.ss_result && a.ss_result !== 'ok' && st.status === 'partial') return; // line wasn't moved out of 350
    if (qty <= 0) return;
    const k = up(r.sku);
    const cur = bySku.get(k) || { sku: String(r.sku).trim(), title: r.title, qty: 0, trs: [] };
    cur.qty += qty; cur.trs.push(r.request_id);
    bySku.set(k, cur);
    if (!reqInfo.has(r.request_id)) reqInfo.set(r.request_id, { id: r.request_id, closed_at: st.closed_at || r.sent_at });
  });

  // prep log since prep_start
  // demo boxes (task_id starts DEMO|) only count in demo mode, and real boxes only outside it
  const logRows = log.filter(l => (String(l.task_id || '').startsWith('DEMO|')) === demo && (demo || !start || new Date(l.logged_at).getTime() >= start)).map(l => ({
    logged_at: l.logged_at, day: l.day, who: l.who, task_id: l.task_id, sku: l.sku, name: l.name, type: l.type,
    units: num(l.units), boxes: num(l.boxes), per: num(l.per), dims: l.dims, lines: (() => { try { return l.lines ? JSON.parse(l.lines) : null; } catch (e) { return null; } })(),
  }));
  const prepped = new Map(), sinceFba = new Map();
  const fbaDay = fba.date || '9999-12-31';
  logRows.forEach(l => { if (String(l.day) >= fbaDay) (l.lines && l.lines.length ? l.lines : [{ sku: l.sku, units: l.units }]).forEach(x => sinceFba.set(up(x.sku), (sinceFba.get(up(x.sku)) || 0) + num(x.units))); });
  logRows.forEach(l => (l.lines && l.lines.length ? l.lines : [{ sku: l.sku, units: l.units }]).forEach(x => prepped.set(up(x.sku), (prepped.get(up(x.sku)) || 0) + num(x.units))));

  // claims (who is working on what). Units on live claims are taken out of "left" so nobody else gets them.
  const parseJson = v => { try { return v ? JSON.parse(v) : null; } catch (e) { return null; } };
  const claims = claimRows.filter(c => c.claim_id && (!demo) === !String(c.claim_id).startsWith('DEMO')).map(c => ({
    claim_id: c.claim_id, created_at: c.created_at, who: c.who, status: c.status, sku: c.sku, name: c.name, type: c.type,
    units: num(c.units), boxes: num(c.boxes), per: num(c.per), dims: c.dims, lines: parseJson(c.lines), set_id: c.set_id, set_boxes: c.set_boxes,
    started_at: c.started_at, ended_at: c.ended_at, from_who: c.from_who, note: c.note, done_boxes: num(c.done_boxes), open_units: num(c.open_units), to_who: c.to_who,
  }));
  const LIVE = new Set(['active', 'assigned', 'open']);
  const claimed = new Map();
  claims.filter(c => LIVE.has(c.status)).forEach(c => (c.lines && c.lines.length > 1 ? c.lines : [{ sku: c.sku, units: c.units }])
    .forEach(x => claimed.set(up(x.sku), (claimed.get(up(x.sku)) || 0) + num(x.units))));

  // 5-box sets: boxes done (prep_log task_id starts with the set id) vs 5, plus parts still being worked
  const sets = new Map();
  claims.filter(c => c.set_id).forEach(c => { const st = sets.get(c.set_id) || { set_id: c.set_id, sku: c.sku, name: c.name, total: 5, done: 0, parts: [], started: c.created_at };
    if (LIVE.has(c.status)) st.parts.push({ who: c.who, status: c.status, boxes: c.boxes, set_boxes: c.set_boxes }); if (c.created_at < st.started) st.started = c.created_at; sets.set(c.set_id, st); });
  logRows.forEach(l => { const sid = String(l.task_id || '').split('::')[0]; const st = sets.get(sid); if (st && sid.includes('SET-')) { st.done += l.boxes; if (!st.lastDay || l.day > st.lastDay) st.lastDay = l.day; } });
  const setList = [...sets.values()].map(st => ({ ...st, complete: st.done >= st.total }));

  // pick lists: one per closed transfer request (approved units per SKU), with what's been picked so far
  const picked = new Map(); pickRows.forEach(r => picked.set(`${r.request_id}|${up(r.sku)}`, r));
  const pickLine = (rid, sku, title, qty) => { const k = up(sku), mm = master.get(k) || {}, pr = picked.get(`${rid}|${k}`);
    return { sku: String(sku).trim(), name: mm.med ? mm.med.replace(/^\S+\s+/, '') : (mm.man || title || sku), code: mm.med ? mm.med.split(' ')[0] : '', category: mm.cat || '',
      type: typeOf(mm.cat, sku), qty, casePack: mm.cp || 96, picked: !!pr && pr.picked === 'yes', by: pr && pr.picked === 'yes' ? pr.who : '', at: pr && pr.picked === 'yes' ? pr.at : '' }; };
  const pickLists = [];
  if (demo) pickLists.push({ id: 'DEMO', closed_at: '', lines: demoRows.map(r => pickLine('DEMO', r.sku, r.title, num(r.qty))) });
  else {
    const since = Date.now() - 30 * 864e5;
    requests.reduce((mp, r) => { (mp.get(r.request_id) || mp.set(r.request_id, []).get(r.request_id)).push(r); return mp; }, new Map()).forEach((rows, rid) => {
      const st = status.get(rid); if (!st || (st.status !== 'closed' && st.status !== 'partial')) return;
      const closedAt = st.closed_at || rows[0].sent_at; if (new Date(closedAt).getTime() < Math.max(since, start || 0)) return;
      const lines = rows.map(r => { const a = appr.get(`${rid}|${up(r.sku)}`); const qty = a && a.approved !== '' && a.approved != null ? num(a.approved) : num(r.requested);
        if (a && a.ss_result && a.ss_result !== 'ok' && st.status === 'partial') return null; return qty > 0 ? pickLine(rid, r.sku, r.title, qty) : null; }).filter(Boolean);
      if (lines.length) pickLists.push({ id: rid, sent_at: rows[0].sent_at, closed_at: closedAt, lines });
    });
    pickLists.sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)));
  }

  // overrides: last row per (kind, sku) wins
  const ov = new Map();
  overrides.forEach(o => ov.set(`${o.kind}|${up(o.sku)}`, o));
  const pins = [], holds = [], adj = {}, extra = {};
  [...ov.values()].sort((a, b) => String(a.at).localeCompare(String(b.at))).forEach(o => {
    const k = up(o.sku);
    if (o.kind === 'pin' && o.value === 'on') pins.push(k);
    if (o.kind === 'hold' && o.value === 'on') holds.push(k);
    if (o.kind === 'adj' && num(o.value)) adj[k] = num(o.value);
    if (o.kind === 'qty' && num(o.value)) extra[k] = num(o.value); // manual +/- to what's left (e.g. counted short)
  });

  const fbaBy = new Map();
  fba.rows.forEach(r => { const k = up(r.sku); const c = fbaBy.get(k) || { avail: 0, inbound: 0 };
    c.avail += r.fulfillable; c.inbound += r.inbound_shipped + r.inbound_receiving + r.inbound_working; fbaBy.set(k, c); });
  const velBy = new Map(velocity.map(v => [up(v.sku), Math.max(num(v.recent_120), num(v.ly_next_120)) / 120]));
  const fnBy = new Map(fnskuRows.map(f => [up(f.seller_sku), String(f.fnsku || '').trim()]));

  // paper prep lists (temporary, until iPads): approved units on the last 3 closed transfer requests minus what's already
  // in an Amazon FBA inbound shipment from the last 60 days (fba_shipments tab, synced by the VBC dashboard)
  const paper = (() => {
    // Shipments are matched to requests oldest-first, per SKU: a shipment counts toward a request only if it was created on
    // or after that request was sent, and older requests are filled first. Two older requests are included as lookback so
    // shipments that were really filling them don't get counted against the last 3.
    const byReq = new Map(); requests.forEach(r => (byReq.get(r.request_id) || byReq.set(r.request_id, []).get(r.request_id)).push(r));
    const dayOf = x => String(x.st.closed_at || x.rows[0].sent_at || '').slice(0, 10);
    const sentDay = x => String(x.rows[0].sent_at || x.st.closed_at || '').slice(0, 10);
    const closedAll = [...byReq.entries()].map(([rid, rows]) => ({ rid, rows, st: status.get(rid) })).filter(x => x.st && ['closed', 'partial', 'archived'].includes(x.st.status)) // archived = past requests imported from email
      .sort((a, b) => sentDay(b).localeCompare(sentDay(a)));
    const last3 = closedAll.slice(0, 3), pool = closedAll.slice(0, 5).reverse(); // oldest first
    const need = new Map(); // sku → [{rid, day, qty, left}]
    pool.forEach(x => x.rows.forEach(r => { const a = appr.get(`${x.rid}|${up(r.sku)}`);
      if (a && a.ss_result && a.ss_result !== 'ok' && x.st.status === 'partial') return;
      const q = a && a.approved !== '' && a.approved != null ? num(a.approved) : num(r.requested); if (q <= 0) return;
      const k = up(r.sku); (need.get(k) || need.set(k, []).get(k)).push({ rid: x.rid, day: sentDay(x), qty: q, left: q, title: r.title, sku: String(r.sku).trim() }); }));
    const from = pool.length ? pool[0] && sentDay(pool[0]) : '9999';
    const ships = (fbaShipRows || []).filter(r => String(r.shipment_date || '') >= from).map(r => ({ day: String(r.shipment_date), k: up(r.sku), q: num(r.qty_shipped), id: r.shipment_id }))
      .sort((a, b) => a.day.localeCompare(b.day));
    const shipIds = new Set();
    ships.forEach(sh => { let q = sh.q; for (const ln of need.get(sh.k) || []) { if (q <= 0) break; if (ln.day <= sh.day && ln.left > 0) { const t = Math.min(q, ln.left); ln.left -= t; q -= t; shipIds.add(sh.id); } } });
    const ids = new Set(last3.map(x => x.rid));
    const lines = [...need.entries()].map(([k, lns]) => { const mine = lns.filter(l => ids.has(l.rid)); if (!mine.length) return null;
      const mm = master.get(k) || {}, f = fbaBy.get(k) || { avail: 0, inbound: 0 };
      const approved = mine.reduce((t, l) => t + l.qty, 0), left = mine.reduce((t, l) => t + l.left, 0);
      return { sku: mine[0].sku, name: mm.med ? mm.med.replace(/^\S+\s+/, '') : (mm.man || mine[0].title || mine[0].sku), code: mm.med ? mm.med.split(' ')[0] : '', title: mine[0].title || '', category: mm.cat || '', type: typeOf(mm.cat, mine[0].sku),
        approved, shipped: approved - left, left, casePack: mm.cp || 96, avail: f.avail, inbound: f.inbound, vel: +(velBy.get(k) || 0).toFixed(2),
        byReq: mine.map(l => ({ rid: l.rid, day: l.day, qty: l.qty, left: l.left })) }; }).filter(Boolean).sort((a, b) => a.sku.localeCompare(b.sku));
    return { connected: fbaShipRows !== null, requests: last3.map(x => ({ id: x.rid, closed_at: x.rows[0].sent_at || x.st.closed_at })), lines, shipments: shipIds.size, since: from,
      syncedAt: (fbaShipRows || []).reduce((m, r) => String(r.synced_at || '') > m ? String(r.synced_at) : m, '') };
  })();


  const skus = [...bySku.entries()].map(([k, s]) => {
    const mm = master.get(k) || {};
    const done = prepped.get(k) || 0;
    const qty = s.qty + (extra[k] || 0);
    const f = fbaBy.get(k) || { avail: 0, inbound: 0 };
    return {
      sku: s.sku, name: mm.med ? mm.med.replace(/^\S+\s+/, '') : (mm.man || s.title || s.sku), code: mm.med ? mm.med.split(' ')[0] : '',
      type: typeOf(mm.cat, s.sku), vel: +(velBy.get(k) || 0).toFixed(2), avail: f.avail, inbound: f.inbound + (sinceFba.get(k) || 0), // boxes prepped since Amazon's last daily numbers count as inbound
      qty, left: Math.max(0, qty - done - (claimed.get(k) || 0)), claimed: claimed.get(k) || 0, tr: s.trs[s.trs.length - 1], fnsku: fnBy.get(k) || '',
    };
  }).sort((a, b) => a.sku.localeCompare(b.sku));

  // today's crew: defaults from prep_staff, overridden by today's prep_shifts rows (last row per person wins)
  const today = nyDay();
  const shifts = {};
  staff.forEach(p => { shifts[p.name] = { on: true, fba_from: p.fba_from, leaves_at: p.leaves_at, out_at: '' }; });
  // the daily schedule sheet: a person with an empty row there is off today (Ashley can still switch them on in the app)
  if (schedule.found) staff.forEach(p => { const row = schedule.people.find(x => x.name.toLowerCase() === p.name.toLowerCase()); if (row && !row.working) shifts[p.name].on = false; });
  shiftRows.filter(r => r.day === today && shifts[r.name]).forEach(r => { const sh = shifts[r.name];
    if (r.on !== '') { sh.on = String(r.on).toLowerCase() !== 'no'; sh.on_set = sh.on; } /* on_set = explicitly put on today (needed on a closed day) */ if (hhmm(r.fba_from)) sh.fba_from = hhmm(r.fba_from); if (hhmm(r.leaves_at)) sh.leaves_at = hhmm(r.leaves_at); if (r.out_at) sh.out_at = r.out_at === 'back' ? '' : r.out_at; });
  const locks = {}; lockRows.forEach(r => { if (r.day) locks[r.day] = r.locked_at ? { at: r.locked_at, by: r.by } : null; });
  // pace: minutes per unit per person + type, from finished claims (started → done) in the last 14 days
  const samples = {};
  claims.filter(c => c.status === 'done' && c.started_at && c.ended_at && c.units > 0).forEach(c => {
    const min = (new Date(c.ended_at) - new Date(c.started_at)) / 60000; if (min < 3 || min > 600) return;
    (samples[`${c.who}|${c.type}`] = samples[`${c.who}|${c.type}`] || []).push(min / c.units); });
  const pace = {}; Object.entries(samples).forEach(([k, v]) => { if (v.length >= 3) { v.sort((a, b) => a - b); pace[k] = v[Math.floor(v.length / 2)]; } });

  return {
    skus, staff, pins, holds, adj, log: logRows.slice(-400),
    cap: { mk: num(settings.cap_mk), lq: num(settings.cap_lq), sys: num(settings.cap_sys) },
    target: { mk: num(settings.target_mk), lq: num(settings.target_lq), sys: num(settings.target_sys) },
    mkDims: settings.mk_dims, prepStart: settings.prep_start, expDate: settings.exp_date,
    requests: [...reqInfo.values()], asOf: { fba: fba.date }, demo,
    claims: claims.filter(c => LIVE.has(c.status) || String(c.ended_at || c.created_at).slice(0, 10) >= new Date(Date.now() - 864e5).toISOString().slice(0, 10)),
    today, shifts, locks, pace,
    orders, schedule, stationInfo: STATIONS, storeStation: STORE_STATION, ashleyQuestions: ASHLEY_QUESTIONS,
    packs: orderRows.filter(r => r.day === today && (r.kind === 'packed' || r.kind === 'handed')).map(r => ({ at: r.at, station: String(r.station), who: r.who, kind: r.kind })),
    allHands: settings.all_hands === today,
    pickLists, paper,
    closedDays: [...new Set([...CLOSED_DAYS, ...String(settings.closed_days || '').split(/[,\s]+/).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d))])],
    sets: setList.filter(st => !st.complete || st.parts.length || String(st.lastDay || '') >= new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10)),
  };
}

module.exports = { loadAll, ensureTabs, TR_SHEET_ID, TABS, DEFAULT_SETTINGS };
