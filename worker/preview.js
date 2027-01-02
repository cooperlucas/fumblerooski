// Shared links that say what they're about. An app address like /game/cfb/401769072 is served here: the app's own page,
// with its title, description and preview picture set for that game, team or player, so a text, tweet or Slack message
// shows the score or the team instead of the generic card. The pictures (/og/...png) are drawn here too.
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm';
import fontDisplay from './fonts/RooskiDisplay.ttf';
import fontBold from './fonts/RooskiBold.ttf';
import fontText from './fonts/RooskiText.ttf';
import { gameFacts, teamFacts, playerFacts, tvFacts, screenFacts } from './preview-data.js';
import { gameSvg, teamSvg, playerSvg, tvSvg, tvGridSvg } from './preview-svg.js';

const HOME = 'https://fumblerooski.app';
// First piece of every address the app answers to (src/App.jsx). Anything else is a file or the 404 page.
export const APP_ROOTS = ['scores', 'leagues', 'stats', 'league', 'team', 'leaders', 'player', 'game', 'replay', 'bracket', 'search', 'welcome', 'about', 'settings', 'tv'];
const ROOTS = new Set(APP_ROOTS);
const partsOf = (path) => path.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
export const isAppPath = (path) => ROOTS.has(partsOf(path)[0]);

const getJSON = async (u) => {
  const r = await fetch(u, { headers: { accept: 'application/json' }, cf: { cacheTtl: 20, cacheEverything: true } });
  if (!r.ok) throw new Error(`${r.status} ${u}`);
  return r.json();
};
const tvToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).replace(/-/g, '');
const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('slow')), ms))]);

// The facts for an address, kept a little while at the edge (a live game for 30 seconds, a final for an hour).
// Today's TV guide takes ten scoreboards to put together, slower than a link preview waits, so the cron keeps a copy.
export async function warmTv(env) {
  const day = tvToday();
  const f = await tvFacts(day, getJSON);
  if (f) await env.DB.prepare('INSERT OR REPLACE INTO kv (k, v, at) VALUES (?, ?, ?)').bind(`tv:${day}`, JSON.stringify(f), Date.now()).run();
}
async function keptTv(env, day) {
  try {
    const row = await env.DB?.prepare('SELECT v, at FROM kv WHERE k = ?').bind(`tv:${day}`).first();
    return row && Date.now() - row.at < 12 * 60000 ? JSON.parse(row.v) : null;
  } catch { return null; }
}

async function factsFor(parts, ctx, env) {
  let [name, lg, id] = parts;
  if (name === 'tv') { id = /^\d{8}$/.test(lg || '') ? lg : tvToday(); lg = 'all'; } // /tv is today's guide, /tv/20270102 that day's
  const kind = name === 'game' || name === 'replay' ? 'game' : name === 'team' ? 'team' : name === 'player' ? 'player' : name === 'tv' ? 'tv' : null;
  if (!kind || !lg || !id) return screenFacts(parts);
  const key = new Request(`${HOME}/__facts/v3/${kind}/${lg}/${id}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit.json();
  const f = kind === 'tv' ? ((await keptTv(env, id)) || await tvFacts(id, getJSON)) : await ({ game: gameFacts, team: teamFacts, player: playerFacts })[kind](lg, id, getJSON);
  if (f) {
    const ttl = kind === 'game' ? (f.state === 'in' ? 30 : f.state === 'pre' ? 300 : 3600) : kind === 'tv' ? 600 : kind === 'team' ? 1800 : 21600;
    ctx.waitUntil(cache.put(key, new Response(JSON.stringify(f), { headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttl}` } })));
  }
  return f;
}

// A short tag of what the picture shows, so a changed score gets a new picture address (apps cache pictures by address).
const LOOK = 2; // bump when the pictures' design changes, so cached ones are redrawn
const tagOf = (s) => { s = `${LOOK}:${s}`; let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) | 0; return (h >>> 0).toString(36); };

class SetAttr { constructor(attr, value) { this.attr = attr; this.value = value; } element(el) { if (this.value != null) el.setAttribute(this.attr, this.value); } }
class SetText { constructor(value) { this.value = value; } element(el) { if (this.value != null) el.setInnerContent(this.value); } }

export async function appPage(req, env, ctx) {
  const url = new URL(req.url);
  const parts = partsOf(url.pathname);
  let f = null;
  try { f = await within(factsFor(parts, ctx, env), parts[0] === 'tv' ? 4000 : 2500); } catch { /* the page still opens, with the generic preview */ }
  const page = await env.ASSETS.fetch(new Request(`${url.origin}/`, { headers: { accept: 'text/html' } }));
  const canonical = HOME + url.pathname.replace(/\/+$/, '');
  const pic = f && f.kind !== 'screen' ? `${HOME}/og/${f.kind}/${f.lg}/${encodeURIComponent(f.id)}.png?v=${tagOf(f.key)}` : null;
  const title = f?.title || null;
  let rw = new HTMLRewriter()
    .on('link[rel="canonical"]', new SetAttr('href', canonical))
    .on('meta[property="og:url"]', new SetAttr('content', canonical));
  // Screens with nothing to search for stay out of search results.
  if (['welcome', 'settings', 'search'].includes(parts[0])) rw = rw.on('head', { element(el) { el.append('<meta name="robots" content="noindex">', { html: true }); } });
  if (title) {
    rw = rw.on('title', new SetText(f.kind === 'screen' ? title : `${title} · Fumblerooski`))
      .on('meta[property="og:title"]', new SetAttr('content', title))
      .on('meta[name="twitter:title"]', new SetAttr('content', title));
  }
  if (f?.description) {
    rw = rw.on('meta[name="description"]', new SetAttr('content', f.description))
      .on('meta[property="og:description"]', new SetAttr('content', f.description))
      .on('meta[name="twitter:description"]', new SetAttr('content', f.description));
  }
  if (pic) {
    rw = rw.on('meta[property="og:image"]', new SetAttr('content', pic))
      .on('meta[name="twitter:image"]', new SetAttr('content', pic))
      .on('meta[property="og:image:alt"]', new SetAttr('content', f.alt || title));
  }
  const out = rw.transform(page);
  const h = new Headers(out.headers);
  h.set('content-type', 'text/html; charset=utf-8');
  h.set('cache-control', 'no-cache');
  h.delete('etag'); h.delete('content-length');
  return new Response(req.method === 'HEAD' ? null : out.body, { status: 200, headers: h });
}

/* ---------- pictures ---------- */
let wasmReady = null;
const fonts = () => [fontDisplay, fontBold, fontText].map((b) => new Uint8Array(b));
const b64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
// A logo or headshot as a data address, shrunk by ESPN's image service first when it's one of theirs.
async function inlineImage(href, w, h) {
  if (!href) return '';
  let u = href;
  const m = /^https:\/\/a\.espncdn\.com(\/i\/.+\.png)$/i.exec(href);
  if (m) u = `https://a.espncdn.com/combiner/i?img=${encodeURIComponent(m[1])}&w=${w}&h=${h}`;
  try {
    const r = await fetch(u, { cf: { cacheTtl: 604800, cacheEverything: true } });
    if (!r.ok) return '';
    const type = (r.headers.get('content-type') || 'image/png').split(';')[0];
    if (!/^image\/(png|jpe?g|gif)$/.test(type)) return '';
    return `data:${type};base64,${b64(await r.arrayBuffer())}`;
  } catch { return ''; }
}

export async function previewImage(req, env, ctx) {
  const url = new URL(req.url);
  const m = /^\/og\/(game|team|player|tv|tvgrid)\/([a-z0-9]+)\/([^/]+)\.png$/.exec(url.pathname);
  if (!m) return new Response('Not found', { status: 404 });
  const cache = caches.default;
  const key = new Request(url.toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const [, kind, lg, rawId] = m;
  const id = decodeURIComponent(rawId);
  let f = null;
  try { f = await within(factsFor(kind === 'tv' || kind === 'tvgrid' ? ['tv', id] : [kind, lg, id], ctx, env), 6000); } catch { /* falls back below */ }
  if (!f?.pic) return env.ASSETS.fetch(new Request(`${url.origin}/og.png`));
  if (kind === 'tvgrid') {
    if (!f.grid) return env.ASSETS.fetch(new Request(`${url.origin}/og.png`));
    // ?lg=cfb,nfl: only those leagues (the person's shown leagues in the app)
    const only = (url.searchParams.get('lg') || '').split(',').filter(Boolean);
    const grid = only.length ? { ...f.grid, games: f.grid.games.filter((g) => only.includes(g.lg)) } : f.grid;
    // ?fav=cfb:194,nfl:30: the person's pinned teams, starred
    const favs = new Set((url.searchParams.get('fav') || '').split(',').filter(Boolean));
    return drawn(tvGridSvg(grid, Date.now(), favs), url, ctx, cache, key, 0);
  }
  const p = { ...f.pic };
  if (kind === 'game') {
    const [al, hl] = await Promise.all([inlineImage(p.away.logoUrl, 300, 300), inlineImage(p.home.logoUrl, 300, 300)]);
    p.away = { ...p.away, logo: al }; p.home = { ...p.home, logo: hl };
  } else if (kind === 'team') p.logo = await inlineImage(p.logoUrl, 400, 400);
  else if (kind === 'player') { [p.photo, p.logo] = await Promise.all([inlineImage(p.photoUrl, 580, 420), inlineImage(p.logoUrl, 120, 120)]); }
  const svg = kind === 'game' ? gameSvg(p) : kind === 'team' ? teamSvg(p) : kind === 'tv' ? tvSvg(p) : playerSvg(p);
  return drawn(svg, url, ctx, cache, key, 1200);
}

// SVG to PNG (at its own size, or scaled to a width), kept at the edge. A tagged address never changes what it shows;
// an untagged one is redrawn every few minutes.
async function drawn(svg, url, ctx, cache, key, width) {
  wasmReady = wasmReady || initWasm(resvgWasm).catch((e) => { wasmReady = null; throw e; });
  await wasmReady;
  const r = new Resvg(svg, { font: { fontBuffers: fonts(), loadSystemFonts: false, defaultFontFamily: 'RooskiText' }, ...(width ? { fitTo: { mode: 'width', value: width } } : {}) });
  const png = r.render().asPng();
  r.free?.();
  const res = new Response(png, { headers: { 'content-type': 'image/png', 'access-control-allow-origin': '*', 'cache-control': url.searchParams.get('v') ? 'public, max-age=604800, immutable' : 'public, max-age=300' } });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
