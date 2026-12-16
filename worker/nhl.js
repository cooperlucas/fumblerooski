// The NHL's official three stars for a game. ESPN doesn't send them and the NHL's site doesn't answer browsers, so the
// app asks here: /api/nhl/stars?date=2026-12-15&away=NYR&home=NJ -> { stars: [{ star, name, team, line, pos, jersey }] }.
const NHL = 'https://api-web.nhle.com/v1';
const TO_NHL = { NJ: 'NJD', TB: 'TBL', SJ: 'SJS', LA: 'LAK', UTAH: 'UTA', MON: 'MTL', WAS: 'WSH', NAS: 'NSH', CLB: 'CBJ', VEG: 'VGK', VGS: 'VGK' };
const ab = (x) => TO_NHL[String(x || '').toUpperCase()] || String(x || '').toUpperCase();
const json = (b, status = 200, maxAge = 0) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store' } });

export async function nhlStars(url, ctx) {
  const date = url.searchParams.get('date') || '';
  const away = ab(url.searchParams.get('away')), home = ab(url.searchParams.get('home'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !away || !home) return json({ stars: [] }, 400);
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(url.toString(), { method: 'GET' });
  const hit = cache ? await cache.match(key) : null;
  if (hit) return hit;
  const get = async (u) => { const r = await fetch(u, { headers: { accept: 'application/json' } }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
  const day = await get(`${NHL}/score/${date}`);
  const g = (day.games || []).find((x) => x.awayTeam?.abbrev === away && x.homeTeam?.abbrev === home);
  if (!g) return json({ stars: [] }, 404, 300);
  const land = await get(`${NHL}/gamecenter/${g.id}/landing`);
  const stars = (land.summary?.threeStars || []).map((s) => {
    const goalie = s.position === 'G';
    const line = goalie
      ? [s.savePctg != null ? `${String(Number(s.savePctg).toFixed(3)).replace(/^0/, '')} SV%` : '', s.goalsAgainstAverage != null ? `${Number(s.goalsAgainstAverage).toFixed(2)} GAA` : ''].filter(Boolean).join(', ')
      : `${s.goals ?? 0} ${s.goals === 1 ? 'Goal' : 'Goals'}, ${s.assists ?? 0} ${s.assists === 1 ? 'Assist' : 'Assists'}`;
    return { star: s.star, name: s.name?.default || '', team: s.teamAbbrev?.default || s.teamAbbrev || '', pos: s.position || '', jersey: s.sweaterNo != null ? String(s.sweaterNo) : '', line };
  }).sort((a, b) => a.star - b.star);
  const done = /OFF|FINAL/i.test(String(g.gameState || ''));
  const res = json({ stars, away, home }, 200, stars.length === 3 && done ? 86400 : 120);
  if (cache && stars.length) { const put = cache.put(key, res.clone()); if (ctx?.waitUntil) ctx.waitUntil(put); else await put; }
  return res;
}
