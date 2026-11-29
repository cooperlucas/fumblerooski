// Tournament brackets, built from the games themselves. ESPN has no bracket feed, but every playoff game carries a note
// ("Division III Championship - Second Round"). Group the games by round, then link each game to the earlier games its two
// teams came from. The only thing written by hand is each tournament's list of rounds (so rounds not played yet still show).

// reseed: rounds whose matchups are redrawn rather than following the bracket, so nothing is drawn into them until set.
// years: the NCAA's own bracket for a season, which the games alone can't show. order: one team (ESPN abbreviation) from
// each game of the widest round, top to bottom, with the two halves that meet in a semifinal stacked (the NCAA draws them
// mirrored: its left side, then its right). Later rounds pair off two by two from there. seeds: when ESPN doesn't send them.
// lg: league. div: the college division whose scoreboard holds the games. weeks: [seasontype, week] pairs to read.
// on: [month, day] to [month, day] (months 1-12) when the tournament shows up in lists; it can wrap past New Year.
const FB_WEEKS = [[2, 12], [2, 13], [2, 14], [2, 15], [2, 16], [2, 17], [3, 1]];
export const TOURNEYS = [
  { id: 'cfp', lg: 'cfb', div: 'fbs', group: '80', name: 'College Football Playoff', short: 'CFP',
    match: /^College Football Playoff/i, rounds: ['First Round', 'Quarterfinals', 'Semifinals', 'National Championship'], slots: [4, 4, 2, 1],
    weeks: [[3, 1]], on: [[12, 1], [1, 31]] },
  { id: 'fcs', lg: 'cfb', div: 'fcs', group: '81', name: 'FCS Playoffs', short: 'FCS',
    match: /^(NCAA\s+)?(FCS|Division\s+I)\s+(Football\s+)?Championship/i, rounds: ['First Round', 'Second Round', 'Quarterfinals', 'Semifinals', 'Championship'], slots: [8, 8, 4, 2, 1],
    weeks: FB_WEEKS, on: [[11, 20], [1, 20]],
    years: { 2026: { order: ['MTST', 'MER', 'SFA', 'LAM', 'TAR', 'SDAK', 'YSU', 'SDST'],
      seeds: { MTST: 1, TAR: 2, SDST: 3, LAM: 4, SFA: 5, YSU: 6, SDAK: 7, MER: 8, UND: 9, NAU: 10, TNTC: 11, LEH: 12, ILST: 13, WEB: 14, MONT: 15, MONM: 16 } } } },
  { id: 'd2', lg: 'cfb', div: 'd2', group: '57', name: 'D-II Playoffs', short: 'D-II',
    match: /^(NCAA\s+)?Division\s+II\s+(Football\s+)?Championship/i, rounds: ['First Round', 'Second Round', 'Quarterfinals', 'Semifinals', 'Championship'], slots: [16, 8, 4, 2, 1],
    reseed: [3], // the committee reseeds the four quarterfinal winners for the semifinals
    weeks: FB_WEEKS, on: [[11, 15], [12, 31]] },
  { id: 'd3', lg: 'cfb', div: 'd3', group: '58', name: 'D-III Playoffs', short: 'D-III',
    match: /^(NCAA\s+)?Division\s+III\s+(Football\s+)?Championship/i, rounds: ['First Round', 'Second Round', 'Third Round', 'Quarterfinals', 'Semifinals', 'Stagg Bowl'], slots: [8, 16, 8, 4, 2, 1],
    weeks: FB_WEEKS, on: [[11, 15], [12, 31]],
    years: { 2026: { order: ['UWW', 'MHB', 'DPU', 'STJM', 'WCIL', 'CNU', 'LINF', 'WTBG', 'NYCL', 'MMA', 'SPR', 'ENDC', 'BW', 'UTIC', 'UWP', 'HSU'] } } },
];
export const tourneyById = (id) => TOURNEYS.find((t) => t.id === id) || null;

// Within one division's scoreboard, ESPN sometimes files a game under the wrong division's name ("Division III
// Championship - Quarterfinal" in the D-II feed), so any NCAA football championship round counts there.
const ANY_NCAA = /^(NCAA\s+)?(FCS|Division\s+I{1,3})\s+(Football\s+)?Championship/i;
export function roundOf(t, note) {
  const n = String(note || '').trim();
  if (!t.match.test(n) && !(t.id !== 'cfp' && ANY_NCAA.test(n))) return -1;
  const r = n.replace(t.match, '').replace(ANY_NCAA, '').toLowerCase();
  const last = t.rounds.length - 1;
  const want = /first/.test(r) ? 'first' : /second/.test(r) ? 'second' : /third/.test(r) ? 'third' : /quarter/.test(r) ? 'quarter' : /semi/.test(r) ? 'semi' : null;
  if (!want) return /consol|third place/.test(r) ? -1 : last; // no round word: the title game
  const i = t.rounds.findIndex((x) => x.toLowerCase().includes(want));
  return i;
}
// Which tournament a game belongs to, from its league and note (for links from game rows and pages).
export function tourneyFor(g) {
  if (!g?.note) return null;
  for (const t of TOURNEYS) if (t.lg === g.lg && t.match.test(String(g.note).trim()) && roundOf(t, g.note) >= 0) return t;
  return null;
}
// In its window this time of year? (For the lists of tournaments to offer.)
export function tourneyInSeason(t, now = new Date()) {
  const md = (m, d) => m * 100 + d, x = md(now.getMonth() + 1, now.getDate());
  const a = md(...t.on[0]), b = md(...t.on[1]);
  return a <= b ? x >= a && x <= b : x >= a || x <= b;
}

export const realTeam = (t) => !!(t && t.id && !/^(tbd|tba)$/i.test(String(t.abbr || '').trim()) && !/\b(tbd|tba)\b|winner of|loser of/i.test(String(t.name || '')));
export const winnerOf = (g) => {
  if (!g || g.state !== 'final') return null;
  const a = parseInt(g.away.score, 10), h = parseInt(g.home.score, 10);
  if (!Number.isFinite(a) || !Number.isFinite(h) || a === h) return g.away.winner ? g.away : g.home.winner ? g.home : null;
  return a > h ? g.away : g.home;
};

// games: normalized scoreboard games (any order, duplicates fine). Returns rounds in bracket order, with links:
// game.from = { away, home } (the earlier game each team came from, by id, or null), game.next = { id, side }.
export function buildBracket(t, games) {
  const rounds = t.rounds.map((name, i) => ({ name, i, slots: t.slots?.[i] || 0, games: [] }));
  const seen = new Set();
  for (const g of games) {
    if (!g?.id || seen.has(g.id)) continue;
    const r = roundOf(t, g.note);
    if (r < 0 || !rounds[r]) continue;
    seen.add(g.id);
    rounds[r].games.push({ ...g, round: r, from: { away: null, home: null }, next: null, bye: { away: false, home: false } });
  }
  const byId = new Map(rounds.flatMap((r) => r.games.map((g) => [g.id, g])));
  const byDate = (a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id));
  // Link each game to the latest earlier game its team played in.
  for (const r of rounds) {
    for (const g of r.games) {
      for (const side of ['away', 'home']) {
        const tm = g[side];
        if (!realTeam(tm)) continue;
        let src = null;
        for (let k = r.i - 1; k >= 0 && !src; k--) src = rounds[k].games.find((x) => x.away.id === tm.id || x.home.id === tm.id) || null;
        if (src) { g.from[side] = src.id; src.next = { id: g.id, side }; }
        else if (r.i > 0 && rounds.slice(0, r.i).some((x) => x.games.length)) g.bye[side] = true; // started in a later round
      }
    }
  }
  // A slot still "TBD" (its game not played yet) can't be matched by team. When a round has exactly one open slot and the
  // round before has exactly one game going nowhere, that game feeds that slot.
  for (const r of rounds) {
    if (!r.i) continue;
    const open = r.games.flatMap((g) => ['away', 'home'].filter((sd) => !realTeam(g[sd]) && !g.from[sd]).map((sd) => ({ g, sd })));
    const loose = rounds[r.i - 1].games.filter((g) => !g.next);
    if (open.length === 1 && loose.length === 1) { open[0].g.from[open[0].sd] = loose[0].id; loose[0].next = { id: open[0].g.id, side: open[0].sd }; }
  }
  // The NCAA's bracket for this season, when we have it: seeds, and the true order of the widest round.
  const first = rounds.flatMap((r) => r.games).map((g) => new Date(g.date)).filter((d) => !isNaN(d)).sort((a, b) => a - b)[0];
  const season = first ? first.getFullYear() - (first.getMonth() < 6 ? 1 : 0) : null;
  const key = t.years?.[season] || null;
  if (key?.seeds) for (const r of rounds) for (const g of r.games) for (const tm of [g.away, g.home]) if (!tm.seed && key.seeds[tm.abbr]) tm.seed = key.seeds[tm.abbr];
  const S = rounds.map((r) => Math.max(r.slots, r.games.length));
  let spine = 0; S.forEach((n, i) => { if (n === Math.max(...S)) spine = i; });
  if (key?.order) {
    const at = (g) => { const i = key.order.findIndex((a) => a === g.away.abbr || a === g.home.abbr); return i < 0 ? 999 : i; };
    rounds[spine].games.sort((a, b) => at(a) - at(b) || byDate(a, b));
    // Later rounds: in the order of the games that feed them (unset ones keep their place after).
    for (let i = spine + 1; i < rounds.length; i++) {
      const pos = new Map(rounds[i - 1].games.map((g, k) => [g.id, k]));
      const p = (g) => Math.min(...['away', 'home'].map((sd) => (g.from[sd] && pos.has(g.from[sd]) ? pos.get(g.from[sd]) : 999)));
      rounds[i].games.sort((a, b) => p(a) - p(b) || byDate(a, b));
    }
    for (let k = spine - 1; k >= 0; k--) {
      const out = [], took = new Set();
      for (const n of rounds[k + 1].games) for (const sd of ['away', 'home']) { const f = byId.get(n.from[sd]); if (f && f.round === k && !took.has(f.id)) { out.push(f); took.add(f.id); } }
      rounds[k].games = [...out, ...rounds[k].games.filter((g) => !took.has(g.id)).sort(byDate)];
    }
  }
  // Order: the latest round with real matchups by date, then each round before it in the order of the games it feeds,
  // so a pair of games sits next to the game their winners meet in.
  let K = -1;
  rounds.forEach((r) => { if (r.games.some((g) => realTeam(g.away) || realTeam(g.home))) K = r.i; });
  if (key?.order) K = -1; // already ordered from the NCAA's bracket
  rounds.forEach((r) => { if (K >= 0 && r.i >= K) r.games.sort(byDate); });
  for (let k = K - 1; k >= 0; k--) {
    const out = [], took = new Set();
    for (const n of rounds[k + 1].games) {
      for (const side of ['away', 'home']) {
        const f = byId.get(n.from[side]);
        if (f && f.round === k && !took.has(f.id)) { out.push(f); took.add(f.id); }
      }
    }
    rounds[k].games = [...out, ...rounds[k].games.filter((g) => !took.has(g.id)).sort(byDate)];
  }
  // The round to open on: the first with a game not finished; else the last one played.
  let current = rounds.findIndex((r) => r.games.some((g) => g.state !== 'final'));
  if (current < 0) for (const r of rounds) if (r.games.length) current = r.i;
  if (current < 0) current = 0;
  const fin = rounds[rounds.length - 1].games[0];
  const champion = fin && fin.state === 'final' ? winnerOf(fin) : null;
  // Every team still in it, or out, and the last round each reached.
  const teams = new Map();
  for (const r of rounds) for (const g of r.games) for (const side of ['away', 'home']) {
    const tm = g[side];
    if (!realTeam(tm)) continue;
    const w = winnerOf(g);
    teams.set(tm.id, { team: tm, round: r.i, out: !!(w && w.id !== tm.id), game: g.id });
  }
  return { t, rounds, current, champion, teams: [...teams.values()].sort((a, b) => String(a.team.name).localeCompare(String(b.team.name))) };
}

// Every game id a team played in, for lighting up its path.
export function pathOf(b, teamId) {
  const ids = new Set();
  if (!teamId) return ids;
  for (const r of b.rounds) for (const g of r.games) if (g.away.id === teamId || g.home.id === teamId) ids.add(g.id);
  return ids;
}
// Where a finished game's winner goes next, once that game is set: "Next: at UWW".
export function nextLine(b, g) {
  const w = winnerOf(g);
  if (!w || !g.next) return '';
  const n = b.rounds.flatMap((r) => r.games).find((x) => x.id === g.next.id);
  if (!n) return '';
  const home = n.home.id === w.id, opp = home ? n.away : n.home;
  if (!realTeam(opp)) return '';
  const where = `${home ? 'vs' : 'at'} ${opp.abbr || opp.name}`;
  return n.state === 'final' ? '' : `Next: ${where}`;
}
