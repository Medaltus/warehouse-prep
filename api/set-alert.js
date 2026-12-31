/**
 * api/set-alert.js
 *
 * End-of-day check for 5-box sets (5 identical boxes of 192 that must ship to
 * Amazon together). If a set was started but not all 5 boxes are done, the
 * finished boxes must NOT go out with today's pickup — they go to the set-hold
 * area until the rest are done. This emails who needs to know.
 *
 * Runs on a Vercel cron (vercel.json) on weekdays at 3:05 PM ET, and can be
 * opened by hand. Env:
 *   RESEND_API_KEY   — Resend key (same service the VBC dashboard uses)
 *   SET_ALERT_TO     — comma-separated emails to alert (e.g. Ashley + whoever owns FBA prep)
 *   CRON_SECRET      — if set, the cron call must carry it (Vercel adds it automatically)
 * The app itself also shows the warning on Ashley's queue, the stations and Del's end-of-day list.
 */
const { loadAll } = require('../lib/data');

module.exports = async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (secret && (req.headers.authorization || '') !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const d = await loadAll();
    const open = (d.sets || []).filter(st => !st.complete);
    if (!open.length) return res.status(200).json({ ok: true, incomplete: 0 });
    const to = String(process.env.SET_ALERT_TO || '').split(',').map(s => s.trim()).filter(Boolean);
    const key = process.env.RESEND_API_KEY;
    if (!to.length || !key) return res.status(200).json({ ok: true, incomplete: open.length, emailed: false, reason: 'RESEND_API_KEY / SET_ALERT_TO not set' });
    const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const rows = open.map(st => `<tr><td style="padding:8px;border-bottom:1px solid #e3e8f0"><b>${esc(st.name)}</b><br><span style="color:#5b6b85;font-size:12px">${esc(st.sku)}</span></td>
      <td style="padding:8px;border-bottom:1px solid #e3e8f0;text-align:center;font-weight:700">${st.done} of 5</td>
      <td style="padding:8px;border-bottom:1px solid #e3e8f0;font-size:13px">${st.parts.map(p => `${esc(p.who || 'Not started')} · ${p.boxes} box${p.boxes > 1 ? 'es' : ''} (${esc(p.status === 'open' ? 'waiting for someone' : p.status === 'assigned' ? 'handed over' : 'in progress')})`).join('<br>') || '—'}</td></tr>`).join('');
    const html = `<div style="font-family:Arial,sans-serif;color:#0f2242;max-width:640px">
      <h2 style="margin:0 0 6px">5-box set${open.length > 1 ? 's' : ''} not finished today</h2>
      <p style="margin:0 0 14px">These sets must ship to Amazon together. <b>Move the finished boxes to the set-hold area so they don't go out with today's pickup</b>, and finish the rest first thing tomorrow.</p>
      <table style="border-collapse:collapse;width:100%;font-size:14px"><tr style="background:#001F60;color:#fff"><th style="padding:8px;text-align:left">Set</th><th style="padding:8px">Boxes done</th><th style="padding:8px;text-align:left">Still open</th></tr>${rows}</table>
      <p style="color:#5b6b85;font-size:12px;margin-top:14px">From the FBA Prep app · warehouse-prep</p></div>`;
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `Medaltus Reports <${process.env.FROM_EMAIL || 'reports@medaltus.com'}>`, to, subject: `Hold: ${open.length} unfinished 5-box set${open.length > 1 ? 's' : ''} — don't ship today`, html }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Email failed (${r.status}): ${j.message || ''}`);
    return res.status(200).json({ ok: true, incomplete: open.length, emailed: true });
  } catch (e) {
    console.error('[set-alert]', e);
    return res.status(500).json({ error: e.message });
  }
};
