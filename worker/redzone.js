// College red zone ranks. ESPN has no red zone numbers for college, so every FBS game's drives are read here in the
// background, a dozen games a run, and each team's trips, touchdowns and points are kept (for and against). The app asks
// /api/rz for the whole table and ranks a team against the rest.
import { tallyDrives } from '../src/data/redzone.js';

const SITE = 'https://site.api.espn.com/apis/site/v2/sports/football/college-football';
const get = async (u) => { const r = await fetch(u, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
const PER_RUN = 12; // summaries a run; with the alert check that still leaves room under the free plan's 50 outside requests

let ready = null;
function setup(db) {
  ready = ready || db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS rz_games (gid TEXT PRIMARY KEY, season INTEGER, done INTEGER, tries INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS rz_rows (gid TEXT, season INTEGER, team TEXT, trips INTEGER, td INTEGER, pts INTEGER, opp_trips INTEGER, opp_td INTEGER, opp_pts INTEGER, PRIMARY KEY (gid, team))'),
    db.prepare('CREATE TABLE IF NOT EXISTS rz_meta (k TEXT PRIMARY KEY, v TEXT)'),
  ]).catch((e) => { ready = null; throw e; });
  return ready;
}
const meta = async (db, k) => (await db.prepare('SELECT v FROM rz_meta WHERE k = ?').bind(k).first())?.v ?? null;
const setMeta = (db, k, v) => db.prepare('INSERT INTO rz_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, String(v)).run();

// One run: every six hours, list the season's finished FBS games; otherwise read the next few games' drives.
export async function rzStep(env) {
  const db = env.DB;
  await setup(db);
  const now = Date.now();
  const listed = Number(await meta(db, 'listed')) || 0;
  if (now - listed > 6 * 3600e3) {
    const sb = await get(`${SITE}/scoreboard?groups=80`);
    const season = Number(sb.season?.year || sb.leagues?.[0]?.season?.year) || new Date().getFullYear();
    const weeks = (sb.leagues?.[0]?.calendar || []).flatMap((t) => (t.entries || []).map((e) => ({ type: t.value, week: e.value, start: Date.parse(e.startDate) || 0 }))).filter((w) => w.start && w.start < now);
    const ids = [];
    for (const w of weeks.slice(0, 30)) {
      try {
        const d = await get(`${SITE}/scoreboard?groups=80&seasontype=${w.type}&week=${w.week}&limit=300`);
        for (const e of d.events || []) if (e.competitions?.[0]?.status?.type?.completed) ids.push(String(e.id));
      } catch { /* that week another time */ }
    }
    if (ids.length) await db.batch(ids.map((g) => db.prepare('INSERT OR IGNORE INTO rz_games (gid, season, done, tries) VALUES (?, ?, 0, 0)').bind(g, season)));
    await setMeta(db, 'season', season);
    await setMeta(db, 'listed', now);
    return;
  }
  const todo = (await db.prepare('SELECT gid, season FROM rz_games WHERE done = 0 AND tries < 3 LIMIT ?').bind(PER_RUN).all()).results || [];
  await Promise.all(todo.map(async ({ gid, season }) => {
    try {
      const t = tallyDrives(await get(`${SITE}/summary?event=${gid}`));
      const teams = t ? Object.keys(t) : [];
      const stmts = teams.length === 2 ? teams.map((me, i) => {
        const a = t[me], b = t[teams[1 - i]];
        return db.prepare('INSERT OR REPLACE INTO rz_rows (gid, season, team, trips, td, pts, opp_trips, opp_td, opp_pts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(gid, season, me, a.trips, a.td, a.pts, b.trips, b.td, b.pts);
      }) : [];
      await db.batch([...stmts, db.prepare('UPDATE rz_games SET done = ? WHERE gid = ?').bind(teams.length === 2 ? 1 : 0, gid), ...(teams.length === 2 ? [] : [db.prepare('UPDATE rz_games SET tries = tries + 1 WHERE gid = ?').bind(gid)])]);
    } catch { await db.prepare('UPDATE rz_games SET tries = tries + 1 WHERE gid = ?').bind(gid).run(); }
  }));
}

// GET /api/rz?season=2026 -> { season, teams: { id: { off: {trips, td, pts}, def: {...}, games } }, done, total }
export async function rzTable(env, url, ctx) {
  // One table read per ten minutes per data center, however many team pages open: the answer is kept in the edge cache.
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(url.toString(), { method: 'GET' });
  const hit = cache ? await cache.match(key) : null;
  if (hit) return hit;
  const db = env.DB;
  await setup(db);
  const season = Number(url.searchParams.get('season')) || Number(await meta(db, 'season')) || 0;
  const rows = (await db.prepare('SELECT team, COUNT(*) AS games, SUM(trips) AS t, SUM(td) AS d, SUM(pts) AS p, SUM(opp_trips) AS ot, SUM(opp_td) AS od, SUM(opp_pts) AS op FROM rz_rows WHERE season = ? GROUP BY team').bind(season).all()).results || [];
  const prog = await db.prepare('SELECT SUM(done) AS done, COUNT(*) AS total FROM rz_games WHERE season = ?').bind(season).first();
  const teams = Object.fromEntries(rows.map((r) => [r.team, { games: r.games, off: { trips: r.t, td: r.d, pts: r.p }, def: { trips: r.ot, td: r.od, pts: r.op } }]));
  const res = new Response(JSON.stringify({ season, teams, done: prog?.done || 0, total: prog?.total || 0 }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=600' } });
  if (cache) { const put = cache.put(key, res.clone()); if (ctx?.waitUntil) ctx.waitUntil(put); else await put; }
  return res;
}
