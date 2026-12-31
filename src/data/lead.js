// Score timelines and time leading, shared by the app (a game's Lead Tracker) and the worker (each team's share of
// game time spent ahead across a season). Facts only, no predictions.
const OT_LEN = { football: 10, basketball: 5, hockey: 5 };
// Minutes of game time elapsed at a play, or null if the clock cannot be read.
// up: the clock counts up from 0:00 (ESPN's NHL plays do; its live NHL game clock still counts down).
function elapsed(period, clock, L, up = false) {
  const c = String(clock ?? '').trim();
  if (L.sport === 'soccer') { const m = c.match(/(\d+)/); return m ? +m[1] : null; }
  if (!L.periodLen) return null;
  let left = null;
  let m = c.match(/^(\d+):(\d{2})/); if (m) left = +m[1] + +m[2] / 60;
  else if (/^\d+(\.\d+)?$/.test(c)) left = +c / 60; // last minute shows as seconds ("34.5")
  if (left == null) return null;
  const per = Math.max(1, period || 1), reg = L.periods, ot = OT_LEN[L.sport] || L.periodLen;
  const len = per <= reg ? L.periodLen : ot;
  const base = per <= reg ? (per - 1) * L.periodLen : reg * L.periodLen + (per - reg - 1) * ot;
  return base + Math.min(len, Math.max(0, up ? left : len - left));
}
// plays: [{ period, clock, away, home }] in game order. Falls back to period scores when plays are missing.
export function scoreSeries(game, plays, L) {
  const played = Math.max(L.periods || 0, game.home.lines.length, game.away.lines.length, game.period || 0);
  const ot = OT_LEN[L.sport] || L.periodLen || 0;
  let pts = [{ m: 0, a: 0, h: 0 }], pa = 0, ph = 0, timed = !!L.periodLen;
  for (const p of plays) {
    if (!Number.isFinite(p.away) || !Number.isFinite(p.home) || (p.away === pa && p.home === ph) || p.away < pa || p.home < ph) continue;
    const m = elapsed(p.period, p.clock, L, L.sport === 'hockey');
    if (m == null) timed = false;
    pts.push({ m, a: p.away, h: p.home }); pa = p.away; ph = p.home;
  }
  let bounds = [], total = null, coarse = false;
  const fa = parseInt(game.away.score, 10), fh = parseInt(game.home.score, 10);
  // A live game with points on the board but no scoring plays (small colleges send none) goes by the line score instead.
  const scored = (fa || 0) + (fh || 0) > 0;
  if (timed && (pts.length >= 2 || (game.state === "live" && !(scored && game.home.lines.length)))) {
    total = L.sport === 'soccer' ? Math.max(90, ...pts.map((p) => p.m)) : L.periods * L.periodLen + Math.max(0, played - L.periods) * ot;
    let last = 0;
    pts.forEach((p) => { p.m = Math.max(last, Math.min(total, p.m)); last = p.m; p.t = p.m / total; });
    const ends = L.sport === 'soccer' ? [45, total] : Array.from({ length: played }, (_, i) => (i < L.periods ? (i + 1) * L.periodLen : L.periods * L.periodLen + (i - L.periods + 1) * ot));
    bounds = ends.map((e) => e / total);
  } else if (game.home.lines.length >= (game.state === 'live' ? 1 : 2) && game.home.lines.length === game.away.lines.length) {
    // Line score only: the score at the end of each finished period. A live game's current period is still going,
    // so it ends at the current score at the current clock (below), on a full-length game axis.
    const live = game.state === 'live';
    const n = live ? Math.max(L.periods || 0, game.home.lines.length) : game.home.lines.length;
    const done = live ? game.home.lines.length - 1 : game.home.lines.length;
    let h = 0, a = 0;
    pts = [{ t: 0, a: 0, h: 0 }];
    game.home.lines.slice(0, done).forEach((v, i) => { h += +v || 0; a += +game.away.lines[i] || 0; pts.push({ t: (i + 1) / n, a, h, soft: true }); });
    bounds = Array.from({ length: n }, (_, i) => (i + 1) / n);
    if (live && L.periodLen && n === L.periods) total = L.periods * L.periodLen;
    coarse = true;
  } else return null;
  // End the lines at the final whistle, or at the current moment of a live game.
  const lastPt = pts[pts.length - 1];
  let end = game.state === 'final' ? 1 : lastPt.t;
  if (game.state === 'live' && total) { const now = elapsed(game.period, game.clock, L); if (now != null) end = Math.max(lastPt.t, Math.min(1, now / total)); }
  const endA = Number.isFinite(fa) ? Math.max(fa, lastPt.a) : lastPt.a, endH = Number.isFinite(fh) ? Math.max(fh, lastPt.h) : lastPt.h;
  if (end > lastPt.t || endA !== lastPt.a || endH !== lastPt.h) pts.push({ t: Math.max(end, lastPt.t), a: endA, h: endH });
  return { points: pts.map((p) => ({ t: p.t, a: p.a, h: p.h })), max: Math.max(1, endA, endH), bounds, periods: bounds.length, stepped: !pts.some((p) => p.soft), coarse, end: pts[pts.length - 1].t };
}

// How much of a game each side spent ahead, from scoreSeries: fractions of the game (ties count for nobody). Only for
// timelines built from plays (stepped), or from inning-by-inning line scores where that's all a sport has (baseball).
export function leadShare(series) {
  const pts = series?.points;
  if (!pts || pts.length < 2) return null;
  let a = 0, h = 0;
  for (let k = 0; k < pts.length - 1; k++) { const dt = pts[k + 1].t - pts[k].t; if (pts[k].a > pts[k].h) a += dt; else if (pts[k].h > pts[k].a) h += dt; }
  const span = pts[pts.length - 1].t - pts[0].t;
  return span > 0 ? { away: a / span, home: h / span } : null;
}

// Soccer sends no running score with its plays: rebuild one from the goals in keyEvents (own goals count for the other
// side; shootouts don't count at all). Same shape as other sports' plays.
export function soccerGoals(events, awayId, homeId) {
  let a = 0, h = 0;
  const out = [];
  for (const e of (events || []).filter((x) => x.scoringPlay && !x.shootout)) {
    let side = String(e.team?.id) === String(awayId) ? 'away' : String(e.team?.id) === String(homeId) ? 'home' : null;
    if (!side) continue;
    if (/own goal/i.test(e.type?.text || '')) side = side === 'away' ? 'home' : 'away';
    if (side === 'away') a++; else h++;
    out.push({ period: e.period, clock: e.clock, awayScore: a, homeScore: h });
  }
  return out;
}

// One finished game's share of time each side led, from its summary (or, for baseball, its scoreboard entry, whose
// inning-by-inning line score is all there is). Null when the game can't be timed (no plays to read).
export function gameLead(comp, d, L) {
  const cs = comp?.competitors || [];
  const away = cs.find((c) => c.homeAway === 'away'), home = cs.find((c) => c.homeAway === 'home');
  if (!away || !home) return null;
  const lines = (c) => (c.linescores || []).map((l) => Number(l.displayValue ?? l.value) || 0);
  const score = (c) => (typeof c.score === 'object' ? c.score?.displayValue ?? c.score?.value : c.score);
  const game = { state: 'final', period: Number(comp.status?.period) || 0, away: { id: String(away.id), score: score(away), lines: lines(away) }, home: { id: String(home.id), score: score(home), lines: lines(home) } };
  // Baseball: a home team that didn't need its last at-bat has one inning fewer on the line score (the "X").
  if (L.sport === 'baseball') while (game.home.lines.length < game.away.lines.length) game.home.lines.push(0);
  const fa = parseInt(game.away.score, 10), fh = parseInt(game.home.score, 10);
  let src = [];
  if (d) src = Array.isArray(d.plays) && d.plays.length ? d.plays : (d.scoringPlays || []).length ? d.scoringPlays : L.sport === 'soccer' ? soccerGoals(d.keyEvents, game.away.id, game.home.id) : [];
  // Scoreless: nobody led, start to finish.
  if (fa === 0 && fh === 0 && L.sport !== 'baseball') return { away: 0, home: 0, awayId: game.away.id, homeId: game.home.id };
  const timeline = src.map((p) => ({ period: p.period?.number ?? p.period ?? 0, clock: p.clock?.displayValue ?? p.clock ?? '', away: Number(p.awayScore), home: Number(p.homeScore) }));
  const s = scoreSeries(game, timeline, L);
  if (!s || (!s.stepped && L.sport !== 'baseball')) return null;
  const sh = leadShare(s);
  return sh ? { ...sh, awayId: game.away.id, homeId: game.home.id } : null;
}
