/**
 * lib/fba-latest.js
 *
 * Shared reader: the latest day's FBA numbers per SKU from the daily
 * products log ("VB Cosmetics - Products"), same source and logic as
 * api/fba-inventory.js. Used by the Transfer Request page / prep lists for
 * Amazon days left (available + inbound).
 *
 * latestFbaRows() → { date, rows:[{sku, fulfillable, reserved, inbound_working,
 *   inbound_shipped, inbound_receiving}] }
 */
const { getSheetsToken } = require('./sheets');
const PRODUCTS_SHEET_ID = '1bMseE9sMX5VTPXxPBa-46n1mf42arGDm8G-nB7g-HmM';
const BRAND_TABS = ['Dazzle Dry', 'Vivian Valenty Skincare'];
const num = v => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

async function sheetsGet(token, path) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${PRODUCTS_SHEET_ID}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) return r.json();
    if (attempt === 4 || (r.status < 500 && r.status !== 429)) throw new Error(`Sheets ${r.status}: ${(await r.text()).slice(0, 200)}`);
    await new Promise(res => setTimeout(res, 600 * attempt * attempt));
  }
}

async function latestFbaRows() {
  const token = await getSheetsToken();
  const q = r => encodeURIComponent(r);
  const dates = await sheetsGet(token, `/values:batchGet?${BRAND_TABS.map(t => `ranges=${q(`'${t}'!A2:A`)}`).join('&')}`);
  const blocks = []; let latest = '';
  (dates.valueRanges || []).forEach((vr, i) => {
    const col = (vr.values || []).map(r => String(r[0] || '').trim());
    const max = col.reduce((m, d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > m ? d : m), '');
    if (!max) return;
    if (max > latest) latest = max;
    blocks.push({ tab: BRAND_TABS[i], r1: col.indexOf(max) + 2, r2: col.lastIndexOf(max) + 2 });
  });
  if (!blocks.length) return { date: null, rows: [] };
  const data = await sheetsGet(token, `/values:batchGet?${blocks.map(b => `ranges=${q(`'${b.tab}'!A${b.r1}:H${b.r2}`)}`).join('&')}`);
  const rows = [];
  (data.valueRanges || []).forEach(vr => (vr.values || []).forEach(r => {
    if (!r[1]) return;
    rows.push({ sku: String(r[1]).trim(), fulfillable: num(r[3]), reserved: num(r[4]), inbound_working: num(r[5]), inbound_shipped: num(r[6]), inbound_receiving: num(r[7]) });
  }));
  return { date: latest, rows };
}

module.exports = { latestFbaRows };
