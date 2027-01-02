// Fumblerooski's one bit of server code: alerts for pinned teams (web push).
// - /api/push/* takes subscriptions from the app (who to tell, about which teams, which kinds of alert).
// - A cron every minute checks the games those teams are in and sends "started", "close late" and "final" alerts.
// - App addresses (/game/..., /team/...) get the app's page with a preview for that game or team (preview.js).
// Everything else is the static app, served straight from the built assets.
import { buildPushHTTPRequest } from '@pushforge/builder';
import { LEAGUE } from '../src/data/leagues.js';
import { dueAlerts, alertText } from './alerts.js';
import { rzStep, rzTable } from './redzone.js';
import { ufcStep, ufcRankings } from './ufc.js';
import { tlStep, tlTable } from './timelead.js';
import { nhlStars } from './nhl.js';
import { appPage, previewImage, isAppPath, warmTv } from './preview.js';

const SITE = 'https://site.api.espn.com/apis/site/v2/sports';
// Push services we will send to (a subscription naming any other host is refused).
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|web\.push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;
const KINDS = ['start', 'close', 'final'];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

let ready = null;
function setup(db) {
  ready = ready || db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, p256dh TEXT, auth TEXT, teams TEXT, kinds TEXT, updated INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS watch (team TEXT PRIMARY KEY, gid TEXT, start INTEGER, checked INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, at INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS games (gid TEXT PRIMARY KEY, lg TEXT, start INTEGER, away TEXT, home TEXT, state TEXT, sent TEXT, updated INTEGER)'),
  ]).catch((e) => { ready = null; throw e; });
  return ready;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/og/') && (req.method === 'GET' || req.method === 'HEAD')) {
      try { return await previewImage(req, env, ctx); } catch { return env.ASSETS.fetch(new Request(`${url.origin}/og.png`)); }
    }
    if (isAppPath(url.pathname) && (req.method === 'GET' || req.method === 'HEAD')) return appPage(req, env, ctx);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    if (url.pathname === '/api/push/health') {
      // Says which piece is missing, never the key itself.
      let keyOk = false;
      try { const k = JSON.parse(env.VAPID_PRIVATE_KEY || ''); keyOk = k?.kty === 'EC' && !!k.d && !!k.x && !!k.y; } catch { /* not JSON */ }
      return json({ ok: !!(env.DB && keyOk), database: !!env.DB, key: env.VAPID_PRIVATE_KEY ? (keyOk ? 'ok' : 'set but not valid JSON key') : 'missing' });
    }
    if (url.pathname === '/api/nhl/stars' && req.method === 'GET') {
      try { return await nhlStars(url, ctx); } catch (e) { return json({ stars: [], error: String(e?.message || e) }, 502); }
    }
    if (url.pathname === '/api/ufc/rankings' && req.method === 'GET') {
      if (!env.DB) return json({ ok: false, error: 'No database.' }, 503);
      try { return await ufcRankings(env, url, ctx); } catch (e) { return json({ ok: false, error: String(e?.message || e) }, 500); }
    }
    if (url.pathname === '/api/tl' && req.method === 'GET') {
      if (!env.DB) return json({ ok: false, error: 'no database' }, 503);
      try { return await tlTable(env, url, ctx); } catch (e) { return json({ ok: false, error: String(e?.message || e) }, 500); }
    }
    if (url.pathname === '/api/rz' && req.method === 'GET') {
      if (!env.DB) return json({ ok: false, error: 'No database.' }, 503);
      try { return await rzTable(env, url, ctx); } catch (e) { return json({ ok: false, error: String(e?.message || e) }, 500); }
    }
    if (!env.DB || !env.VAPID_PRIVATE_KEY) return json({ ok: false, error: 'Alerts are not set up yet.' }, 503);
    await setup(env.DB);
    try {
      if (req.method === 'POST' && url.pathname === '/api/push/subscribe') return await subscribe(req, env);
      if (req.method === 'POST' && url.pathname === '/api/push/unsubscribe') {
        const { endpoint } = await req.json();
        await env.DB.prepare('DELETE FROM subs WHERE endpoint = ?').bind(String(endpoint || '')).run();
        return json({ ok: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/push/test') {
        const { endpoint } = await req.json();
        const s = await env.DB.prepare('SELECT * FROM subs WHERE endpoint = ?').bind(String(endpoint || '')).first();
        if (!s) return json({ ok: false, error: 'Not subscribed.' }, 404);
        const r = await push(env, s, { title: 'Alerts are on', body: 'You\'ll hear about your teams here. No odds.', url: '/' });
        return json({ ok: r.ok, status: r.status });
      }
      return json({ ok: false, error: 'Not found' }, 404);
    } catch (e) {
      return json({ ok: false, error: String(e?.message || e) }, 400);
    }
  },

  async scheduled(event, env, ctx) {
    // Every other minute, the college red zone table too: a dozen games' drives, well inside the run's outside-request budget.
    if (env.DB && new Date(event?.scheduledTime || Date.now()).getUTCMinutes() % 2 === 0) ctx.waitUntil(rzStep(env).catch(() => {}));
    // Odd minutes: the UFC rankings, read from ufc.com every six hours.
    else if (env.DB) ctx.waitUntil(ufcStep(env).catch(() => {}));
    // Every minute: time leading across the season (a few days of listings, a few games' plays; lighter beside the red zone).
    if (env.DB) ctx.waitUntil(tlStep(env, new Date(event?.scheduledTime || Date.now()).getUTCMinutes() % 2 === 0 ? { list: 3, read: 6 } : { list: 4, read: 10 }).catch(() => {}));
    // Every five minutes: today's TV guide, ready for a shared /tv link's preview.
    if (env.DB && new Date(event?.scheduledTime || Date.now()).getUTCMinutes() % 5 === 1) ctx.waitUntil(setup(env.DB).then(() => warmTv(env)).catch(() => {}));
    if (!env.DB || !env.VAPID_PRIVATE_KEY) return;
    ctx.waitUntil(run(env));
  },
};

async function subscribe(req, env) {
  const b = await req.json();
  const sub = b.subscription || {};
  const endpoint = String(sub.endpoint || '');
  let host = '';
  try { const u = new URL(endpoint); if (u.protocol === 'https:') host = u.hostname; } catch { /* bad url */ }
  if (!host || !PUSH_HOSTS.test(host)) return json({ ok: false, error: 'Unknown push service.' }, 400);
  if (!sub.keys?.p256dh || !sub.keys?.auth) return json({ ok: false, error: 'Missing keys.' }, 400);
  const teams = [...new Set((b.teams || []).map((t) => `${t.lg}:${t.id}`).filter((k) => /^[a-z0-9]+:\d+$/.test(k) && LEAGUE[k.split(':')[0]]))].slice(0, 60);
  const kinds = (b.kinds || KINDS).filter((k) => KINDS.includes(k));
  await env.DB.prepare('INSERT INTO subs (endpoint, p256dh, auth, teams, kinds, updated) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, teams = excluded.teams, kinds = excluded.kinds, updated = excluded.updated')
    .bind(endpoint, sub.keys.p256dh, sub.keys.auth, JSON.stringify(teams), JSON.stringify(kinds), Date.now()).run();
  // New teams get looked up on the next run.
  if (teams.length) await env.DB.batch(teams.map((t) => env.DB.prepare('INSERT OR IGNORE INTO watch (team, gid, start, checked) VALUES (?, NULL, 0, 0)').bind(t)));
  return json({ ok: true, teams: teams.length });
}

async function push(env, s, msg) {
  const privateJWK = JSON.parse(env.VAPID_PRIVATE_KEY);
  const { endpoint, headers, body } = await buildPushHTTPRequest({
    privateJWK,
    subscription: { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
    message: { payload: msg, adminContact: env.VAPID_SUBJECT || 'mailto:feedback@fumblerooski.app', options: { ttl: 3600, urgency: 'high', topic: msg.topic } },
  });
  const r = await fetch(endpoint, { method: 'POST', headers, body });
  // Gone for good (app deleted, permission revoked): forget it.
  if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM subs WHERE endpoint = ?').bind(s.endpoint).run();
  return r;
}

const get = async (u) => { const r = await fetch(u, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error(`${r.status} ${u}`); return r.json(); };
const side = (c) => ({ id: String(c.team?.id || c.id || ''), abbr: c.team?.abbreviation || '', name: c.team?.shortDisplayName || c.team?.displayName || c.team?.abbreviation || '' });

// The free plan allows 50 outside requests a run: look up a few teams, check a dozen games, and leave room to send.
const LOOKUPS = 6, GAMES = 10;

export async function run(env) {
  const db = env.DB;
  await setup(db);
  const now = Date.now();
  const subs = (await db.prepare('SELECT * FROM subs').all()).results || [];
  if (!subs.length) return;
  const followed = new Set(subs.flatMap((s) => JSON.parse(s.teams || '[]')));

  // 1) Which game each followed team plays next. Re-checked every two hours, and right after its game is over.
  const watch = ((await db.prepare('SELECT * FROM watch').all()).results || []).filter((w) => followed.has(w.team));
  const stale = watch.filter((w) => !w.gid || now - w.checked > 2 * 3600e3 || (w.start && now - w.start > 6 * 3600e3)).sort((a, b) => a.checked - b.checked).slice(0, LOOKUPS);
  for (const w of stale) {
    const [lg, id] = w.team.split(':'); const L = LEAGUE[lg];
    try {
      const d = await get(`${SITE}/${L.sport}/${L.slug}/teams/${id}`);
      const ev = d.team?.nextEvent?.[0], c = ev?.competitions?.[0];
      if (!ev || !c) { await db.prepare('UPDATE watch SET checked = ? WHERE team = ?').bind(now, w.team).run(); continue; }
      const away = c.competitors.find((x) => x.homeAway === 'away'), home = c.competitors.find((x) => x.homeAway === 'home');
      const start = Date.parse(ev.date) || 0;
      await db.batch([
        db.prepare('UPDATE watch SET gid = ?, start = ?, checked = ? WHERE team = ?').bind(String(ev.id), start, now, w.team),
        db.prepare('INSERT OR IGNORE INTO games (gid, lg, start, away, home, state, sent, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .bind(String(ev.id), lg, start, JSON.stringify(side(away)), JSON.stringify(side(home)), c.status?.type?.state || 'pre', '[]', now),
      ]);
    } catch { await db.prepare('UPDATE watch SET checked = ? WHERE team = ?').bind(now - 2 * 3600e3 + 10 * 60e3, w.team).run(); } // try again in ten minutes
  }

  // 2) Games under way, or about to be. Every game we know of that a followed team is in, not just the one its watch row
  // points at now: ESPN's "next event" moves on to the following game while one is still being played.
  const keysOf = (g) => { const a = JSON.parse(g.away), h = JSON.parse(g.home); return [`${g.lg}:${a.id}`, `${g.lg}:${h.id}`]; };
  const games = ((await db.prepare("SELECT * FROM games WHERE state != 'post' AND start <= ? AND start > ?").bind(now + 2 * 60e3, now - 8 * 3600e3).all()).results || [])
    .filter((g) => keysOf(g).some((k) => followed.has(k)))
    .sort((a, b) => a.updated - b.updated).slice(0, GAMES);

  const log = [];
  for (const g of games) {
    const L = LEAGUE[g.lg]; if (!L) continue;
    const away = JSON.parse(g.away), home = JSON.parse(g.home);
    // The site API's one-game scoreboard: status, scores and (football) who has the ball in one small request. The core
    // API this used before never answered from Cloudflare, so no game ever moved past "pre".
    let c;
    try { c = (await get(`${SITE}/${L.sport}/${L.slug}/scoreboard/${g.gid}`)).competitions?.[0]; } catch (e) { log.push(`${g.gid} fetch ${String(e?.message || e).slice(0, 80)}`); continue; }
    if (!c) { log.push(`${g.gid} no competition`); continue; }
    const st = c.status || {};
    const score = (id) => Number(c.competitors?.find((x) => String(x.team?.id || x.id) === id)?.score) || 0;
    const now2 = { state: st.type?.state || 'pre', period: Number(st.period) || 0, clock: Number(st.clock) || 0, away: score(away.id), home: score(home.id) };
    if (L.sport === 'football') { const pos = String(c.situation?.possession || ''); now2.ball = pos === away.id ? 'away' : pos === home.id ? 'home' : null; }
    // ESPN sometimes flips a live game back to 'pre' for a minute: ignore that, keep it live.
    if (g.state === 'in' && now2.state === 'pre') continue;
    const sent = JSON.parse(g.sent || '[]');
    const due = dueAlerts({ state: g.state, sent }, now2, L.sport, L.periods);
    if (now2.state !== g.state) log.push(`${g.gid} ${g.state}->${now2.state}`);
    await db.prepare('UPDATE games SET state = ?, sent = ?, updated = ? WHERE gid = ?').bind(now2.state, JSON.stringify([...sent, ...due]), Date.now(), g.gid).run();
    if (!due.length) continue;
    const keys = [`${g.lg}:${away.id}`, `${g.lg}:${home.id}`];
    const to = subs.filter((s) => JSON.parse(s.teams || '[]').some((k) => keys.includes(k)));
    for (const kind of due) {
      const t = alertText(kind, { away, home, awayScore: now2.away, homeScore: now2.home }, st.type?.shortDetail || '');
      const msg = { ...t, url: `/game/${g.lg}/${g.gid}`, tag: `${g.gid}:${kind}`, topic: `g${g.gid}` };
      const res = await Promise.allSettled(to.filter((s) => JSON.parse(s.kinds || '[]').includes(kind)).map((s) => push(env, s, msg)));
      log.push(`${g.gid} ${kind} -> ${res.map((r) => (r.status === 'fulfilled' ? r.value.status : String(r.reason?.message || r.reason).slice(0, 60))).join(',') || 'nobody'}`);
    }
  }
  // What happened, for checking from the dashboard: the last 40 lines.
  if (log.length) {
    const row = await db.prepare("SELECT v FROM kv WHERE k = 'alerts_log'").first().catch(() => null);
    const old = row ? JSON.parse(row.v || '[]') : [];
    const at = new Date().toISOString().slice(5, 16);
    await db.prepare("INSERT INTO kv (k, v, at) VALUES ('alerts_log', ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at").bind(JSON.stringify([...old, ...log.map((l) => `${at} ${l}`)].slice(-40)), Date.now()).run().catch(() => {});
  }
}
