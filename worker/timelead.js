// Time leading across a season: for every team in every league with a game clock (or innings), the share of game time
// it spent ahead, averaged over its finished games. Read in the background like the red zone table: each run lists a
// few days of finished games and reads a handful of games' plays. The app asks /api/tl?lg=nba for the whole league.
import { LEAGUE } from '../src/data/leagues.js';
import { gameLead } from '../src/data/lead.js';

const SITE = 'https://site.api.espn.com/apis/site/v2/sports';
const get = async (u) => { const r = await fetch(u, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
export const TL_LEAGUES = ['nba', 'nhl', 'nfl', 'cfb', 'ncaam', 'ncaaw', 'epl', 'mlb', 'wnba', 'mls'];
const q = (L, extra = {}) => new URLSearchParams({ ...(L.params?.groups ? { groups: L.params.groups } : {}), limit: '400', ...extra }).toString();
const ymd = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }).replace(/-/g, '');
const nextDay = (d) => { const t = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) + 86400e3; return new Date(t).toISOString().slice(0, 10).replace(/-/g, ''); };

let ready = null;
function setup(db) {
  ready = ready || db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS tl_games (lg TEXT, gid TEXT, season INTEGER, done INTEGER, tries INTEGER, PRIMARY KEY (lg, gid))'),
    db.prepare('CREATE TABLE IF NOT EXISTS tl_res (lg TEXT, gid TEXT, season INTEGER, team TEXT, lead REAL, trail REAL, PRIMARY KEY (lg, gid, team))'),
    db.prepare('CREATE TABLE IF NOT EXISTS tl_meta (k TEXT PRIMARY KEY, v TEXT)'),
  ]).catch((e) => { ready = null; throw e; });
  return ready;
}
const meta = async (db, k) => (await db.prepare('SELECT v FROM tl_meta WHERE k = ?').bind(k).first())?.v ?? null;
const setMeta = (db, k, v) => db.prepare('INSERT INTO tl_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v));

const resRows = (db, lg, gid, season, r) => [
  db.prepare('INSERT OR REPLACE INTO tl_res (lg, gid, season, team, lead, trail) VALUES (?, ?, ?, ?, ?, ?)').bind(lg, gid, season, r.awayId, r.away, r.home),
  db.prepare('INSERT OR REPLACE INTO tl_res (lg, gid, season, team, lead, trail) VALUES (?, ?, ?, ?, ?, ?)').bind(lg, gid, season, r.homeId, r.home, r.away),
];

// Which season to count, and from when: the current one once it has begun, else the one just finished.
async function seasonOf(db, lg, L, now) {
  const at = Number(await meta(db, `${lg}:infoAt`)) || 0;
  if (now - at < 12 * 3600e3) return { season: Number(await meta(db, `${lg}:season`)), cursor: await meta(db, `${lg}:cursor`), list: 0 };
  let sb = await get(`${SITE}/${L.sport}/${L.slug}/scoreboard?${q(L)}`), list = 1;
  // Off season (the next one hasn't started): the one just finished, read from a day in the middle of it.
  if ((Date.parse(sb.leagues?.[0]?.season?.startDate) || 0) > now) { sb = await get(`${SITE}/${L.sport}/${L.slug}/scoreboard?${q(L, { dates: ymd(now - 150 * 86400e3) })}`); list += 1; }
  const s = sb.leagues?.[0]?.season || {};
  const season = Number(s.year) || new Date(now).getFullYear();
  // Start at the first day on the league's own calendar (its regular season for football), not the far earlier date
  // the season officially opens, so a few hundred empty days aren't read one by one.
  const cal = sb.leagues?.[0]?.calendar || [];
  const first = typeof cal[0] === 'string' ? Date.parse(cal[0]) : Date.parse((cal.find((c) => /regular/i.test(c.label || '')) || cal[0])?.entries?.[0]?.startDate || '');
  const from = Number.isFinite(first) ? first : Date.parse(s.startDate) || now - 200 * 86400e3;
  const old = Number(await meta(db, `${lg}:season`));
  let cursor = await meta(db, `${lg}:cursor`);
  if (old !== season || !cursor) cursor = ymd(from);
  await db.batch([setMeta(db, `${lg}:season`, season), setMeta(db, `${lg}:cursor`, cursor), setMeta(db, `${lg}:infoAt`, now)]);
  return { season, cursor, list };
}

// One day of a league's finished games into the list (baseball's are worked out right here, from their line scores).
async function listDay(db, lg, L, season, day) {
  const sb = await get(`${SITE}/${L.sport}/${L.slug}/scoreboard?${q(L, { dates: day })}`);
  const stmts = [];
  for (const e of sb.events || []) {
    const comp = e.competitions?.[0];
    const type = Number(e.season?.type) || 0;
    // Regular season and playoffs only (soccer numbers its season types its own way, and its leagues have no preseason here).
    if (!comp?.status?.type?.completed || Number(e.season?.year) !== season || (L.sport !== 'soccer' && type !== 2 && type !== 3)) continue;
    const gid = String(e.id);
    if (L.sport === 'baseball') {
      const r = gameLead(comp, null, L);
      stmts.push(db.prepare('INSERT OR REPLACE INTO tl_games (lg, gid, season, done, tries) VALUES (?, ?, ?, ?, 0)').bind(lg, gid, season, r ? 1 : 2));
      if (r) stmts.push(...resRows(db, lg, gid, season, r));
    } else stmts.push(db.prepare('INSERT OR IGNORE INTO tl_games (lg, gid, season, done, tries) VALUES (?, ?, ?, 0, 0)').bind(lg, gid, season));
  }
  if (stmts.length) await db.batch(stmts);
}

// A run: up to `list` scoreboard days (the next unlisted day per league in turn, then refreshes of the last two days
// every half hour), then up to `read` games' plays.
export async function tlStep(env, { list = 4, read = 6 } = {}) {
  const db = env.DB;
  await setup(db);
  const now = Date.now(), today = ymd(now);
  let used = 0;
  const order = [];
  for (const lg of TL_LEAGUES) order.push([lg, Number(await meta(db, `${lg}:t`)) || 0]);
  order.sort((a, b) => a[1] - b[1]);
  for (const [lg] of order) {
    if (used >= list) break;
    const L = LEAGUE[lg]; if (!L) continue;
    try {
      const s = await seasonOf(db, lg, L, now); used += s.list;
      if (used >= list) break;
      if (s.cursor && s.cursor < today) {
        await listDay(db, lg, L, s.season, s.cursor); used += 1;
        await db.batch([setMeta(db, `${lg}:cursor`, nextDay(s.cursor)), setMeta(db, `${lg}:t`, now)]);
      } else if (now - (Number(await meta(db, `${lg}:recent`)) || 0) > 30 * 60e3) {
        const y = ymd(now - 86400e3);
        await listDay(db, lg, L, s.season, y); await listDay(db, lg, L, s.season, today); used += 2;
        await db.batch([setMeta(db, `${lg}:recent`, now), setMeta(db, `${lg}:t`, now)]);
      } else await setMeta(db, `${lg}:t`, now).run();
    } catch { await setMeta(db, `${lg}:t`, now).run().catch(() => {}); }
  }
  // Leagues with the fewest games left go first, so whole leagues finish (and show up in the app) one after another.
  const todo = (await db.prepare(`SELECT g.lg, g.gid, g.season FROM tl_games g JOIN (SELECT lg, COUNT(*) AS c FROM tl_games WHERE done = 0 AND tries < 3 GROUP BY lg) p ON p.lg = g.lg
    WHERE g.done = 0 AND g.tries < 3 ORDER BY p.c ASC, g.gid DESC LIMIT ?`).bind(read).all()).results || [];
  await Promise.all(todo.map(async ({ lg, gid, season }) => {
    const L = LEAGUE[lg];
    try {
      const d = await get(`${SITE}/${L.sport}/${L.slug}/summary?event=${gid}`);
      const r = gameLead(d.header?.competitions?.[0], d, L);
      await db.batch([...(r ? resRows(db, lg, gid, season, r) : []), db.prepare('UPDATE tl_games SET done = ? WHERE lg = ? AND gid = ?').bind(r ? 1 : 2, lg, gid)]);
    } catch { await db.prepare('UPDATE tl_games SET tries = tries + 1 WHERE lg = ? AND gid = ?').bind(lg, gid).run(); }
  }));
}

// GET /api/tl?lg=nba -> { lg, season, teams: { id: { lead, trail, games } }, done, total }. lead and trail are the average
// share of game time (0 to 1) the team spent ahead and behind. Kept in the edge cache ten minutes.
export async function tlTable(env, url, ctx) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(url.toString(), { method: 'GET' });
  const hit = cache ? await cache.match(key) : null;
  if (hit) return hit;
  const db = env.DB;
  await setup(db);
  const lg = String(url.searchParams.get('lg') || '');
  const season = Number(url.searchParams.get('season')) || Number(await meta(db, `${lg}:season`)) || 0;
  const rows = (await db.prepare('SELECT team, COUNT(*) AS games, AVG(lead) AS lead, AVG(trail) AS trail FROM tl_res WHERE lg = ? AND season = ? GROUP BY team').bind(lg, season).all()).results || [];
  const prog = await db.prepare('SELECT SUM(CASE WHEN done > 0 THEN 1 ELSE 0 END) AS done, COUNT(*) AS total FROM tl_games WHERE lg = ? AND season = ?').bind(lg, season).first();
  const teams = Object.fromEntries(rows.map((r) => [r.team, { lead: Math.round(r.lead * 1000) / 1000, trail: Math.round(r.trail * 1000) / 1000, games: r.games }]));
  const listing = (await meta(db, `${lg}:cursor`) || '') < ymd(Date.now() - 86400e3); // still catching up (not just a new day starting)
  const res = new Response(JSON.stringify({ lg, season, teams, done: prog?.done || 0, total: prog?.total || 0, listing }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=600' } });
  if (cache) { const put = cache.put(key, res.clone()); if (ctx?.waitUntil) ctx.waitUntil(put); else await put; }
  return res;
}
