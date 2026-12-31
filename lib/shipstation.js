/**
 * lib/shipstation.js
 *
 * Order counts per ShipStation store for the station checklists (ShipStation v1 API, same keys as the
 * VB Cosmetics dashboard: SS_API_KEY + SS_API_SECRET). Returns only times and counts — no customer data.
 *   waiting: arrival time (ms) of each order still awaiting shipment (no label yet)
 *   labels:  time (ms) each label was created today (voided labels left out)
 * ShipStation v1 dates are Pacific time with no zone, so they're converted here.
 * Cached ~60 s per server instance so a room full of iPads doesn't hit ShipStation's 40 calls/min limit.
 */
const BASE = 'https://ssapi.shipstation.com';
let cache = { at: 0, data: null, pending: null };

const connected = () => !!(process.env.SS_API_KEY && (process.env.SS_API_SECRET || process.env.SS_SECRET_KEY));
const auth = () => 'Basic ' + Buffer.from(`${process.env.SS_API_KEY}:${process.env.SS_API_SECRET || process.env.SS_SECRET_KEY}`).toString('base64');

async function get(path) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(BASE + path, { headers: { Authorization: auth() }, signal: ctl.signal });
    if (!r.ok) throw new Error(`ShipStation ${r.status}: ${(await r.text()).slice(0, 120)}`);
    return r.json();
  } finally { clearTimeout(t); }
}
async function allPages(path, key, max = 10) {
  const out = []; let page = 1, pages = 1;
  do { const j = await get(`${path}${path.includes('?') ? '&' : '?'}pageSize=500&page=${page}`); out.push(...(j[key] || [])); pages = j.pages || 1; page++; } while (page <= pages && page <= max);
  return out;
}

// "2026-12-31T08:15:22.1230000" in America/Los_Angeles → epoch ms
function ptMs(s) {
  if (!s) return 0;
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/); if (!m) return 0;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(asUtc)).map(x => [x.type, x.value]));
  const off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - asUtc; // LA offset (negative)
  return asUtc - off;
}
const nyDay = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

async function fetchCounts() {
  const today = nyDay(Date.now());
  const since = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10); // filtered to today (ET) below
  const [stores, waiting, shipments, shipped] = await Promise.all([
    get('/stores?showInactive=false'),
    allPages('/orders?orderStatus=awaiting_shipment', 'orders'),
    allPages(`/shipments?createDateStart=${since}&includeShipmentItems=false`, 'shipments'),
    allPages(`/orders?orderStatus=shipped&modifyDateStart=${since}`, 'orders', 4),
  ]);
  const nameOf = new Map(stores.map(s => [s.storeId, s.storeName]));
  const storeOfOrder = new Map(shipped.map(o => [o.orderId, o.advancedOptions && o.advancedOptions.storeId]));
  const byStore = {};
  const slot = id => { const nm = nameOf.get(id) || `Store ${id}`; return (byStore[nm] = byStore[nm] || { waiting: [], labels: [] }); };
  waiting.forEach(o => { const id = o.advancedOptions && o.advancedOptions.storeId; if (id != null) slot(id).waiting.push(ptMs(o.createDate) || ptMs(o.orderDate)); });
  shipments.filter(s => !s.voided).forEach(s => {
    const at = ptMs(s.createDate); if (!at || nyDay(at) !== today) return;
    const id = (s.advancedOptions && s.advancedOptions.storeId) ?? storeOfOrder.get(s.orderId);
    if (id != null) slot(id).labels.push(at);
  });
  Object.values(byStore).forEach(v => { v.waiting.sort((a, b) => a - b); v.labels.sort((a, b) => a - b); });
  return { connected: true, asOf: new Date().toISOString(), stores: byStore, activeStores: stores.map(s => s.storeName) };
}

async function stationOrders() {
  if (!connected()) return { connected: false, error: 'SS_API_KEY / SS_API_SECRET are not set in this Vercel project yet.' };
  if (cache.data && Date.now() - cache.at < 60000) return cache.data;
  if (!cache.pending) cache.pending = fetchCounts().then(d => { cache = { at: Date.now(), data: d, pending: null }; return d; })
    .catch(e => { cache.pending = null; if (cache.data) return { ...cache.data, stale: e.message }; return { connected: true, error: e.message }; });
  return cache.pending;
}

module.exports = { stationOrders, ptMs };
