// Vercel serverless function: GET /api/result (also /result via vercel.json)
// Token is read from env OOOBS_TOKEN (fallback to the public test token).
const BASE = 'https://test.ooobs.ru/api/v3';
const TOKEN = process.env.OOOBS_TOKEN || 'ooobs-task-2026';
const MIN_AMOUNT = Number(process.env.MIN_AMOUNT || 200); // "мелочёвка" threshold, if required

async function fetchAll(src) {
  const items = [];
  let page = 1, totalPages = 1;
  do {
    const r = await fetch(`${BASE}/${src}?page=${page}`, { headers: { 'X-Auth-Token': TOKEN } });
    if (!r.ok) throw new Error(`${src} page ${page}: HTTP ${r.status}`);
    const j = await r.json();
    totalPages = j.total_pages || 1;
    items.push(...(j.items || []));
    page++;
  } while (page <= totalPages);
  return items;
}

function normPhone(p) {
  if (p == null) return null;
  const d = String(p).replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '7' || d[0] === '8')) return '+7' + d.slice(1);
  if (d.length === 10 && d[0] === '9') return '+7' + d;
  return null;
}
function normEmail(e) {
  if (e == null) return null;
  const s = String(e).trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : null;
}

function build(crm, erp) {
  const stats = { crm_fetched: crm.length, erp_fetched: erp.length, records_dropped: 0, duplicates_merged: 0, unique_clients: 0 };
  const recs = [];
  for (const l of crm) {
    if (String(l.status || '').toLowerCase() === 'spam') { stats.records_dropped++; continue; }
    recs.push({ src: 'crm', id: 'crm:' + l.id, name: l.name, amount: Number(l.amount) || 0, ts: l.updated_at,
      phones: [normPhone(l.phone)].filter(Boolean), emails: [normEmail(l.email)].filter(Boolean) });
  }
  for (const c of erp) {
    const ct = c.contacts || {};
    recs.push({ src: 'erp', id: 'erp:' + c.code, name: c.full_name, amount: Number(c.balance) || 0, ts: c.changed,
      phones: (ct.phones || []).map(normPhone).filter(Boolean), emails: (ct.emails || []).map(normEmail).filter(Boolean) });
  }
  const valid = recs.filter(r => r.phones.length || r.emails.length);
  stats.records_dropped += recs.length - valid.length;
  valid.forEach(r => { r.phones = [...new Set(r.phones)]; r.emails = [...new Set(r.emails)]; r.keys = [...r.phones.map(p => 'p:' + p), ...r.emails.map(e => 'e:' + e)]; });

  // union-find over records, linking via contacts not in `skip`
  const components = (skip) => {
    const par = valid.map((_, i) => i);
    const f = i => (par[i] === i ? i : (par[i] = f(par[i])));
    const first = new Map();
    valid.forEach((r, i) => r.keys.forEach(k => {
      if (skip.has(k)) return;
      if (first.has(k)) par[f(i)] = f(first.get(k)); else first.set(k, i);
    }));
    return valid.map((_, i) => f(i));
  };

  // Service (shared) contacts: a contact that links 3+ records which are
  // DIFFERENT clients when that contact is ignored. Iterate until stable.
  const service = new Set();
  for (let changed = true; changed;) {
    changed = false;
    const holders = new Map();
    valid.forEach((r, i) => r.keys.forEach(k => { if (!service.has(k)) (holders.get(k) || holders.set(k, []).get(k)).push(i); }));
    for (const [k, idx] of holders) {
      if (idx.length < 3) continue;
      const comp = components(new Set([...service, k]));
      if (new Set(idx.map(i => comp[i])).size >= 3) { service.add(k); changed = true; }
    }
  }

  const comp = components(service);
  const groups = new Map();
  valid.forEach((r, i) => (groups.get(comp[i]) || groups.set(comp[i], []).get(comp[i])).push(r));
  stats.duplicates_merged = valid.length - groups.size;

  let clients = [...groups.values()].map(g => {
    const latest = g.reduce((a, b) => (Date.parse(b.ts) > Date.parse(a.ts) ? b : a));
    return {
      name: latest.name,
      phones: [...new Set(g.flatMap(r => r.phones))].filter(p => !service.has('p:' + p)).sort(),
      emails: [...new Set(g.flatMap(r => r.emails))].filter(e => !service.has('e:' + e)).sort(),
      amount: g.reduce((s, r) => s + r.amount, 0),
      sources: [...new Set(g.map(r => r.src))].sort(),
    };
  });
  if (MIN_AMOUNT > 0) clients = clients.filter(c => c.amount >= MIN_AMOUNT);
  clients.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  stats.unique_clients = clients.length;
  return { clients, stats, service_contacts: [...service].map(k => k.slice(2)) };
}

async function handler(req, res) {
  try {
    const [crm, erp] = await Promise.all([fetchAll('crm'), fetchAll('erp')]);
    const { clients, stats } = build(crm, erp);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).send(JSON.stringify({ clients, stats }, null, 2));
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
}
module.exports = handler;
module.exports.build = build;
