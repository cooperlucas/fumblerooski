// The official UFC rankings (read from ufc.com by our worker; ESPN's own list stopped updating years ago).
import { useQuery } from './store.js';

export async function getUfcRankings() {
  const r = await fetch('/api/ufc/rankings', { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error('No UFC rankings yet.');
  return r.json();
}
export const useUfcRankings = (on = true) => useQuery(on ? 'ufc:rankings' : null, getUfcRankings, () => 3600000).data || null;
// The first list per division wins (the page repeats them in a second, data-driven set).
export const firstDivs = (data) => (data?.divisions || []).filter((d, i, all) => all.findIndex((x) => x.name === d.name) === i);

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
const same = (x, name) => { const n = norm(name); return !!n && (norm(x.name) === n || norm(x.slug) === n); };
const isP4P = (d) => /pound/i.test(d.name);

// Where one fighter stands: { champ, rank, division, p4p }. weight (the bout's class) picks the division first.
export function ufcStanding(data, name, weight) {
  if (!data?.divisions?.length || !name) return null;
  const all = firstDivs(data);
  const divs = all.filter((d) => !isP4P(d));
  const w = norm(weight);
  const order = [...divs.filter((d) => w && norm(d.name) === w), ...divs.filter((d) => !w || norm(d.name) !== w)];
  let out = null;
  for (const d of order) {
    if (d.champion && same(d.champion, name)) { out = { champ: true, rank: null, division: d.name }; break; }
    const r = d.ranks.find((x) => same(x, name));
    if (r) { out = { champ: false, rank: r.rank, division: d.name }; break; }
  }
  const p = all.filter(isP4P).map((d) => d.ranks.find((x) => same(x, name))).find(Boolean);
  if (!out && !p) return null;
  return { champ: false, rank: null, division: '', ...out, p4p: p?.rank || null };
}
// The corner tag on a fighter's chip: 'C' for a champion, the number for a ranked fighter.
export const ufcTag = (s) => (s?.champ ? 'C' : s?.rank || null);
