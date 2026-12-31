/**
 * lib/schedule.js
 *
 * Reads Ashley's daily warehouse schedule (Google Sheet, one tab per day named MM-DD-YYYY):
 *   row 2: Station 1 | | Station 2 | | Station 3 | | Station 4      row 3: Name | AM | PM | AM | PM | ... | FBA Prep/Notes:
 *   rows 4+: name (emoji ok) | role per station + half day (Pull / Pack / Pro) | notes
 * Pull = prints + pulls that station's orders, Pack = packs them, Pro = PRO store orders.
 * A row with nothing filled in = not working that day.
 * The sheet must be shared (Viewer) with the app's Google service account (GOOGLE_WRITER_3_CLIENT_EMAIL).
 */
const { readValues } = require('./sheets');

const SCHEDULE_SHEET_ID = '10bUKbjDdPTlkE6q7va_dyE1M3u4VBVrVFjqS7A9EcP0';
const ROLE = v => { const s = String(v || '').trim().toLowerCase(); return s.startsWith('pull') ? 'pull' : s.startsWith('pack') ? 'pack' : s.startsWith('pro') ? 'pro' : s ? 'other' : ''; };
const cleanName = v => String(v || '').replace(/[^\p{L}\s'-]/gu, ' ').trim().split(/\s+/)[0] || '';

async function readSchedule(day) { // day = YYYY-MM-DD
  const [y, m, d] = day.split('-');
  const tab = `${m}-${d}-${y}`;
  let rows;
  try { rows = await readValues(SCHEDULE_SHEET_ID, `'${tab}'!A1:L60`); }
  catch (e) {
    const msg = String(e.message || e);
    if (/Unable to parse range|not found/i.test(msg)) return { ok: true, found: false, tab, people: [] };
    return { ok: false, found: false, tab, people: [], error: /permission|403/i.test(msg) ? 'not_shared' : msg.slice(0, 160) };
  }
  // find the header row ("Name" in column A) and the station columns from the row above it
  const hi = rows.findIndex(r => String(r[0] || '').trim().toLowerCase() === 'name');
  if (hi < 1) return { ok: true, found: true, tab, people: [], error: 'Could not find the Name / AM / PM header row' };
  const top = rows[hi - 1] || [], head = rows[hi] || [];
  const cols = []; let st = 0;
  for (let c = 1; c < Math.max(top.length, head.length); c++) {
    const t = String(top[c] || ''); const sm = t.match(/station\s*(\d)/i); if (sm) st = +sm[1];
    const h = String(head[c] || '').trim().toUpperCase();
    if (st && (h === 'AM' || h === 'PM')) cols.push({ c, st, half: h.toLowerCase() });
  }
  const noteCol = head.findIndex(h => /fba|note/i.test(String(h || '')));
  const people = rows.slice(hi + 1).map(r => {
    const name = cleanName(r[0]); if (!name) return null;
    const stations = {};
    cols.forEach(({ c, st: s, half }) => { const role = ROLE(r[c]); if (role) (stations[s] = stations[s] || {})[half] = role; });
    const note = noteCol > 0 ? String(r[noteCol] || '').trim() : '';
    const emoji = (String(r[0] || '').match(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*/gu) || []).join('');
    return { name, emoji, stations, note, working: Object.keys(stations).length > 0 || !!note };
  }).filter(Boolean);
  return { ok: true, found: true, tab, people };
}

module.exports = { readSchedule, SCHEDULE_SHEET_ID };
