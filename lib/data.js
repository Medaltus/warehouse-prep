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
const { readRows, ensureTab } = require('./sheets');
const { latestFbaRows } = require('./fba-latest');

const TR_SHEET_ID = '1oOFloMCa4oQN2sjQ4y5NWkqC39eL1EVTPxsrV9dfAwE';
const PRODUCTS_SHEET_ID = '1bMseE9sMX5VTPXxPBa-46n1mf42arGDm8G-nB7g-HmM';
const MASTER_CSV = 'https://docs.google.com/spreadsheets/d/1UORTjcMTGcXj-bGotCNTtph7OMOaIrEUC7P003GI_Mc/export?format=csv&gid=494906504';

const DEMO_TAB = 'DEMO transfer request';
const TABS = {
  prep_log: ['logged_at', 'day', 'who', 'task_id', 'sku', 'name', 'type', 'units', 'boxes', 'per', 'dims', 'lines'],
  prep_overrides: ['kind', 'sku', 'value', 'by', 'at'],
  prep_settings: ['key', 'value'],
  prep_staff: ['name', 'type', 'note', 'active'],
};
const DEFAULT_SETTINGS = { cap_mk: '40', cap_lq: '1600', cap_sys: '8', target_mk: '20', target_lq: '800', target_sys: '8', prep_start: '', mk_dims: '16 x 12 x 12' };
const DEFAULT_STAFF = [
  ['Adrienne', 'mk', 'Prep after orders', 'yes'], ['Kayla', 'mk', 'Prep after orders', 'yes'],
  ['Frankie', 'lq', 'Lacquers AM + PM', 'yes'], ['Jonathan', 'lq', 'Lacquers AM + PM', 'yes'],
  ['Armando', 'lq', 'Prep after orders', 'yes'], ['Shasha', 'lq', 'Prep after orders', 'yes'],
  ['Banks', 'sys', 'Restock DD supplies', 'yes'],
];

const up = s => String(s || '').trim().toUpperCase();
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
  const [requests, approvals, statuses, velocity, log, overrides, settingsRows, staffRows, fnskuRows, fba, masterText] = await Promise.all([
    readRows(TR_SHEET_ID, 'requests'), readRows(TR_SHEET_ID, 'approvals'), readRows(TR_SHEET_ID, 'request_status'),
    readRows(TR_SHEET_ID, 'velocity').catch(() => []),
    readRows(TR_SHEET_ID, 'prep_log'), readRows(TR_SHEET_ID, 'prep_overrides'),
    readRows(TR_SHEET_ID, 'prep_settings'), readRows(TR_SHEET_ID, 'prep_staff'),
    readRows(PRODUCTS_SHEET_ID, 'fnsku').catch(() => []),
    latestFbaRows().catch(e => { console.warn('[fba-prep] FBA numbers unavailable', e.message); return { date: null, rows: [] }; }),
    fetch(MASTER_CSV).then(r => r.ok ? r.text() : '').catch(() => ''),
  ]);
  // Demo mode: while a 'DEMO transfer request' tab (sku | qty) has rows, it stands in for real closed transfers.
  const demoRows = (await readRows(TR_SHEET_ID, DEMO_TAB).catch(() => [])).filter(r => r.sku && num(r.qty) > 0);
  const demo = demoRows.length > 0;

  const settings = { ...DEFAULT_SETTINGS };
  settingsRows.forEach(r => { if (r.key) settings[r.key] = String(r.value ?? ''); });
  const staff = (staffRows.length ? staffRows.map(r => [r.name, r.type, r.note, r.active]) : DEFAULT_STAFF)
    .filter(r => r[0] && String(r[3] || 'yes').toLowerCase() !== 'no')
    .map(([name, type, note]) => ({ name: String(name).trim(), type: ['mk', 'lq', 'sys'].includes(String(type).trim()) ? String(type).trim() : 'lq', note: note || '' }));

  // master list → name + category
  const master = new Map();
  const m = parseCsv(masterText);
  if (m.length) {
    const h = m[0].map(x => x.trim());
    const iS = h.indexOf('SKU'), iMed = h.indexOf('Medaltus Product Name'), iMan = h.indexOf('Manufacturer Product Name'), iCat = h.indexOf('Category');
    m.slice(1).forEach(r => { const k = up(r[iS]); if (k) master.set(k, { med: String(r[iMed] || '').replace(/\s+/g, ' ').trim(), man: String(r[iMan] || '').trim(), cat: String(r[iCat] || '').trim() }); });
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

  const skus = [...bySku.entries()].map(([k, s]) => {
    const mm = master.get(k) || {};
    const done = prepped.get(k) || 0;
    const qty = s.qty + (extra[k] || 0);
    const f = fbaBy.get(k) || { avail: 0, inbound: 0 };
    return {
      sku: s.sku, name: mm.med ? mm.med.replace(/^\S+\s+/, '') : (mm.man || s.title || s.sku), code: mm.med ? mm.med.split(' ')[0] : '',
      type: typeOf(mm.cat, s.sku), vel: +(velBy.get(k) || 0).toFixed(2), avail: f.avail, inbound: f.inbound + (sinceFba.get(k) || 0), // boxes prepped since Amazon's last daily numbers count as inbound
      qty, left: Math.max(0, qty - done), tr: s.trs[s.trs.length - 1], fnsku: fnBy.get(k) || '',
    };
  }).sort((a, b) => a.sku.localeCompare(b.sku));

  return {
    skus, staff, pins, holds, adj, log: logRows.slice(-400),
    cap: { mk: num(settings.cap_mk), lq: num(settings.cap_lq), sys: num(settings.cap_sys) },
    target: { mk: num(settings.target_mk), lq: num(settings.target_lq), sys: num(settings.target_sys) },
    mkDims: settings.mk_dims, prepStart: settings.prep_start,
    requests: [...reqInfo.values()], asOf: { fba: fba.date }, demo,
  };
}

module.exports = { loadAll, ensureTabs, TR_SHEET_ID, TABS, DEFAULT_SETTINGS };
