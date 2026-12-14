// UFC rankings and champions. ESPN's rankings feed stopped updating years ago, so the official list is read from
// ufc.com/rankings every six hours, kept in the database, and handed to the app as plain JSON at /api/ufc/rankings.
const SRC = 'https://www.ufc.com/rankings';

const ENT = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' };
const clean = (t) => String(t || '').replace(/<[^>]*>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&(\w+);/g, (m, w) => ENT[w] ?? m).replace(/\s+/g, ' ').trim();
const ATH = /<a[^>]+href="[^"]*?athlete\/([^"?#/]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/;

// { divisions: [{ name, champion: { name, slug } | null, ranks: [{ rank, name, slug }] }] }
export function parseRankings(html) {
  let parts = html.split(/<div[^>]*class="[^"]*view-grouping-header[^"]*"[^>]*>/).slice(1);
  if (!parts.length) parts = html.split(/<h4[^>]*>/).slice(1); // a different layout: one h4 per division
  const divisions = [];
  for (const p of parts) {
    const name = clean(p.slice(0, p.search(/<\/(div|h4)>/))).replace(/\s*Top Rank$/i, '').trim();
    if (!name || name.length > 60) continue;
    // The champion sits above the numbered rows (in the table's caption); the rows are the table body.
    const end = p.search(/<\/table>/i);
    const block = end > 0 ? p.slice(0, end) : p;
    const t = block.search(/<tr[\s>]/i);
    const head = t > 0 ? block.slice(0, t) : block;
    const body = t > 0 ? block.slice(t) : '';
    const cm = ATH.exec(head);
    const champion = cm && !/pound/i.test(name) && /champion/i.test(head) ? { name: clean(cm[2]), slug: cm[1] } : null;
    const ranks = [];
    for (const row of body.split(/<tr[\s>]/i)) {
      const n = /<td[^>]*>\s*(\d{1,2})\s*<\/td>/.exec(row);
      const a = ATH.exec(row);
      if (n && a) ranks.push({ rank: Number(n[1]), name: clean(a[2]), slug: a[1] });
    }
    // The page shows the list twice (a second, data-driven set further down): the first one is the official list.
    if ((champion || ranks.length) && !divisions.some((d) => d.name === name)) divisions.push({ name, champion, ranks });
  }
  return { divisions };
}

let ready = null;
const setup = (db) => (ready = ready || db.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, at INTEGER)').run().catch((e) => { ready = null; throw e; }));

// One outside request every six hours (a failed read tries again in half an hour).
export async function ufcStep(env) {
  const db = env.DB;
  await setup(db);
  const row = await db.prepare("SELECT at FROM kv WHERE k = 'ufc_rankings_try'").first();
  if (row && Date.now() - row.at < 30 * 60e3) return;
  const got = await db.prepare("SELECT at FROM kv WHERE k = 'ufc_rankings'").first();
  if (got && Date.now() - got.at < 6 * 3600e3) return;
  await db.prepare("INSERT INTO kv (k, v, at) VALUES ('ufc_rankings_try', '', ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at").bind(Date.now()).run();
  const r = await fetch(SRC, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; Fumblerooski/1.0; +https://fumblerooski.app)', accept: 'text/html' } });
  if (!r.ok) return;
  const out = parseRankings(await r.text());
  if (out.divisions.length < 8) return; // the page changed: keep the last good list
  await db.prepare("INSERT INTO kv (k, v, at) VALUES ('ufc_rankings', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at").bind(JSON.stringify({ ...out, updated: Date.now() }), Date.now()).run();
}

export async function ufcRankings(env, url, ctx) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(url.toString(), { method: 'GET' });
  const hit = cache ? await cache.match(key) : null;
  if (hit) return hit;
  await setup(env.DB);
  const row = await env.DB.prepare("SELECT v FROM kv WHERE k = 'ufc_rankings'").first();
  if (!row?.v) return new Response(JSON.stringify({ ok: false, error: 'Not read yet.' }), { status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const res = new Response(row.v, { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=900' } });
  if (cache) { const put = cache.put(key, res.clone()); if (ctx?.waitUntil) ctx.waitUntil(put); else await put; }
  return res;
}
