// Tournament brackets, built from the games themselves. ESPN has no bracket feed, but every playoff game carries a note
// ("Division III Championship - Second Round"). Group the games by round, then link each game to the earlier games its two
// teams came from. The only thing written by hand is each tournament's list of rounds (so rounds not played yet still show).

// reseed: rounds whose matchups are redrawn rather than following the bracket, so nothing is drawn into them until set.
// years: the NCAA's own bracket for a season, which the games alone can't show. order: one team (ESPN abbreviation) from
// each game of the widest round, top to bottom, with the two halves that meet in a semifinal stacked (the NCAA draws them
// mirrored: its left side, then its right). Later rounds pair off two by two from there. seeds: when ESPN doesn't send them.
// lg: league. div: the college division whose scoreboard holds the games. weeks: [seasontype, week] pairs to read.
// on: [month, day] to [month, day] (months 1-12) when the tournament shows up in lists; it can wrap past New Year.
// The other March tournaments (and anything not the NCAA's), so the NCAA bracket leaves them out.
const MADNESS_OTHER = /consolation|third place|3rd place|\bW?NIT\b|\bWBIT\b|\bWBI\b|\bCBI\b|\bCIT\b|\bCBC\b|crown|vegas|tip-?off|invitational|classic|showcase|conference|postseason/i;
// The region in an NCAA tournament note: "East Region", "SYRACUSE REGIONAL AT ...", "Regional 2 in Birmingham".
export function regionOf(note) {
  const n = String(note || '');
  const tc = (x) => x.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  let m = n.match(/Regional\s+(\d)\s+in\s+([A-Za-z .']+?)(?:\s+-|$)/i);
  if (m) return `${tc(m[2].trim())} ${m[1]}`;
  m = n.match(/(?:^|-\s*)([A-Za-z .']+?)\s+Regional\s+(\d)\b/i);
  if (m) return `${tc(m[1].trim())} ${m[2]}`;
  m = n.match(/(?:^|-\s*)([A-Za-z .']+?)\s+Region(?:al)?\b/i);
  return m && !/championship/i.test(m[1]) ? tc(m[1].trim()) : '';
}
// The other postseason tournaments' rounds: one ladder of names, and a note's place on it.
const POST_ROUNDS = ['Opening Round', 'First Round', 'Second Round', 'Third Round', 'Quarterfinals', 'Semifinals', 'Championship'];
function postRound(n) {
  return /opening round/i.test(n) ? 0 : /1st round|first round/i.test(n) ? 1 : /2nd round|second round/i.test(n) ? 2 : /3rd round|third round|super 16/i.test(n) ? 3
    : /quarter|great 8|great eight/i.test(n) ? 4 : /semi|fab 4|final four/i.test(n) ? 5 : /champ|final/i.test(n) ? 6 : -1;
}
const post = (id, lg, name, short, re, extra = {}) => ({ id, lg, name, short, fetch: 'madness', on: [[3, 14], [4, 10]], titleNote: re,
  pick: (n) => re.test(n) && !/consolation|third place|3rd place|5th place|7th place/i.test(n), match: re, rounds: POST_ROUNDS, slots: [0, 16, 8, 4, 4, 2, 1], roundOf: postRound, ...extra });
// The NCAA tournament's round from a note, in seasons whose notes say it the modern way (used while it's being played).
function madnessRound(n) {
  return /first four|opening round/i.test(n) ? 0 : /1st round|first round/i.test(n) ? 1 : /2nd round|second round/i.test(n) ? 2
    : /sweet 16|regional semifinal/i.test(n) ? 3 : /elite (8|eight)|regional final/i.test(n) ? 4 : /final four|national semifinal/i.test(n) ? 5 : /national championship/i.test(n) ? 6 : -1;
}
const FB_WEEKS = [[2, 12], [2, 13], [2, 14], [2, 15], [2, 16], [2, 17], [3, 1]];
export const TOURNEYS = [
  // seedFromRank: in these games ESPN's ranking number is the team's seed.
  { id: 'cfp', lg: 'cfb', div: 'fbs', group: '80', name: 'College Football Playoff', short: 'CFP', seedFromRank: true,
    match: /^College Football Playoff/i, rounds: ['First Round', 'Quarterfinals', 'Semifinals', 'National Championship'], slots: [4, 4, 2, 1],
    weeks: [[3, 1]], on: [[12, 1], [1, 31]],
    // Quarterfinals top to bottom: 1 and 4 meet in one semifinal, 3 and 2 in the other, so 1 and 2 sit at opposite ends.
    years: { 2026: { order: ['UGA', 'WAKE', 'ND', 'UTAH'],
      seeds: { UGA: 1, UTAH: 2, ND: 3, WAKE: 4, TEX: 5, TENN: 6, MIA: 7, BYU: 8, IU: 9, TTU: 10, IOWA: 11, BOIS: 12 } } } },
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
    years: { 2026: { order: ['UWW', 'MHB', 'DPU', 'STJM', 'WCIL', 'CNU', 'LINF', 'WTBG', 'NYCL', 'MMA', 'SPR', 'ENDC', 'BW', 'UTIC', 'UWP', 'HSU'] } },
    // ESPN files some of Alfred University's playoff games under Alfred State (which has never made the D-III playoffs).
    fix: { 3162: { id: '365', name: 'Alfred', full: 'Alfred Saxons', abbr: 'ALF', color: '#582C83', color2: '#FFC72C' } } },
  // MLS Cup Playoffs: a wild card per conference, a best-of-3 Round One, then single games. Seeds come from the conference
  // standings and the bracket is the standard seeded one, so nothing is entered by hand.
  { id: 'mls', lg: 'mls', name: 'MLS Cup Playoffs', short: 'MLS', fetch: 'days', seeded: ['Eastern', 'Western'],
    match: /conference playoffs|mls cup/i, rounds: ['Wild Card', 'Round One', 'Conf. Semifinals', 'Conf. Finals', 'MLS Cup'], slots: [2, 8, 4, 2, 1],
    series: { 1: 3 }, on: [[11, 9], [12, 31]],
    roundOf: (n) => (/wild card/i.test(n) ? 0 : /round one/i.test(n) ? 1 : /semifinal/i.test(n) ? 2 : /conference.*final/i.test(n) ? 3 : /mls cup/i.test(n) ? 4 : -1) },
  // The pro playoffs. ESPN's notes name the round only in recent seasons, so the bracket is worked out from the series
  // themselves (each team's series in order; a team with a bye starts a round later). names: rounds from the end back.
  { id: 'nfl', lg: 'nfl', name: 'NFL Playoffs', short: 'NFL', fetch: 'pro', on: [[1, 5], [2, 15]], seeded: ['AFC', 'NFC'],
    names: ['Wild Card', 'Divisional', 'Conference', 'Super Bowl'],
    match: /wild card|divisional|(afc|nfc|conference) championship|super bowl/i, rounds: ['Wild Card', 'Divisional', 'Conference', 'Super Bowl'], slots: [6, 4, 2, 1],
    roundOf: (n) => (/wild card/i.test(n) ? 0 : /divisional/i.test(n) ? 1 : /super bowl/i.test(n) ? 3 : /championship/i.test(n) ? 2 : -1) },
  { id: 'nba', lg: 'nba', name: 'NBA Playoffs', short: 'NBA', fetch: 'pro', on: [[4, 15], [6, 25]], seeded: ['East', 'West'],
    names: ['First Round', 'Conf. Semifinals', 'Conf. Finals', 'NBA Finals'],
    match: /^(?!.*(\bcup\b|in-season))(1st round|first round|semifinal|conf.*final|(east|west)(ern)? (conference )?finals?|nba finals)/i, rounds: ['First Round', 'Conf. Semifinals', 'Conf. Finals', 'NBA Finals'], slots: [8, 4, 2, 1],
    roundOf: (n) => (/1st round|first round/i.test(n) ? 0 : /semifinal/i.test(n) ? 1 : /nba finals/i.test(n) ? 3 : /final/i.test(n) ? 2 : -1) },
  // The NBA Cup's knockout rounds (December). Its games are regular-season games, picked out by their notes. Shown in its window below,
  // and as a past season the rest of the year. To change how long it is the default, change `on`.
  post('nbacup', 'nba', 'NBA Cup', 'Cup', /nba (cup|in-season tournament)/i, { on: [[12, 1], [12, 31]], span: { from: [12, 1], to: [12, 28], shift: -1, anyType: true, conf: true, ahead: 7 }, seeded: ['East', 'West'],
    pick: (n) => /nba (cup|in-season tournament)/i.test(n) && /quarter|semi|champ/i.test(n), slots: [0, 0, 0, 0, 4, 2, 1],
    titleNote: /champ/i }), // the title game is the one whose note says Championship (not just the last game played, which is a semifinal until Dec 11)
  { id: 'nhl', lg: 'nhl', name: 'Stanley Cup Playoffs', short: 'NHL', fetch: 'pro', on: [[4, 15], [6, 25]], seeded: ['East', 'West'],
    names: ['Qualifying Round', 'First Round', 'Second Round', 'Conf. Finals', 'Stanley Cup Final'],
    match: /1st round|2nd round|first round|second round|conf.*final|(east|west)(ern)? (conference )?final|stanley cup final/i, rounds: ['First Round', 'Second Round', 'Conf. Finals', 'Stanley Cup Final'], slots: [8, 4, 2, 1],
    roundOf: (n) => (/1st round|first round/i.test(n) ? 0 : /2nd round|second round/i.test(n) ? 1 : /stanley cup/i.test(n) ? 3 : /final/i.test(n) ? 2 : -1) },
  { id: 'mlb', lg: 'mlb', name: 'MLB Postseason', short: 'MLB', fetch: 'pro', on: [[9, 28], [11, 8]], seeded: ['American', 'National'],
    names: ['Wild Card', 'Division Series', 'LCS', 'World Series'],
    match: /\b(al|nl)(wc|ds|cs)\b|wild card|division series|championship series|world series/i, rounds: ['Wild Card', 'Division Series', 'LCS', 'World Series'], slots: [4, 4, 2, 1],
    roundOf: (n) => (/wc\b|wild card/i.test(n) ? 0 : /ds\b|division series/i.test(n) ? 1 : /cs\b|championship series/i.test(n) ? 2 : /world series/i.test(n) ? 3 : -1) },
  // March: the NCAA tournaments, the NIT and the WBIT. Built from the results (see knockoutRounds); pick: which games are
  // this tournament's, by note. names: rounds from the end back. regions: label the tree's quarters by region.
  { id: 'mm', lg: 'ncaam', name: "NCAA Tournament", short: 'NCAA', fetch: 'madness', on: [[3, 14], [4, 10]], seedFromRank: true, seeded: ['', '', '', ''],
    names: ['First Four', 'First Round', 'Second Round', 'Sweet 16', 'Elite Eight', 'Final Four', 'Championship'],
    pick: (n) => !MADNESS_OTHER.test(n), match: /^(ncaa )?men'?s basketball championship/i, rounds: ['First Four', 'First Round', 'Second Round', 'Sweet 16', 'Elite Eight', 'Final Four', 'Championship'], slots: [4, 32, 16, 8, 4, 2, 1],
    roundOf: madnessRound },
  { id: 'wmm', lg: 'ncaaw', name: "Women's NCAA Tournament", short: 'NCAA', fetch: 'madness', on: [[3, 14], [4, 10]], seedFromRank: true, seeded: ['', '', '', ''],
    names: ['First Four', 'First Round', 'Second Round', 'Sweet 16', 'Elite Eight', 'Final Four', 'Championship'],
    pick: (n) => !MADNESS_OTHER.test(n), match: /^(ncaa )?women'?s championship/i, rounds: ['First Four', 'First Round', 'Second Round', 'Sweet 16', 'Elite Eight', 'Final Four', 'Championship'], slots: [4, 32, 16, 8, 4, 2, 1],
    roundOf: madnessRound },
  // (Some old NIT games have no note: the results sort them out.)
  { id: 'nit', lg: 'ncaam', name: 'NIT', short: 'NIT', fetch: 'madness', on: [[3, 14], [4, 10]], seedFromRank: true, titleNote: /\bNIT\b/i,
    names: ['Opening Round', 'First Round', 'Second Round', 'Quarterfinals', 'Semifinals', 'Championship'],
    pick: (n) => !n.trim() || (/\bNIT\b/i.test(n) && !/women|tip-?off|season|consolation|third|3rd/i.test(n)), match: /^(mastercard\s+)?NIT\b/i, rounds: ['First Round', 'Second Round', 'Quarterfinals', 'Semifinals', 'Championship'], slots: [16, 8, 4, 2, 1],
    roundOf: (n) => (/1st round|first round/i.test(n) ? 0 : /2nd round|second round/i.test(n) ? 1 : /quarter/i.test(n) ? 2 : /semi/i.test(n) ? 3 : /champ|final/i.test(n) ? 4 : -1) },
  { id: 'wbit', lg: 'ncaaw', name: 'WBIT', short: 'WBIT', fetch: 'madness', on: [[3, 14], [4, 10]], seedFromRank: true,
    names: ['First Round', 'Second Round', 'Quarterfinals', 'Semifinals', 'Championship'],
    pick: (n) => /^WBIT/i.test(n), match: /^WBIT/i, rounds: ['First Round', 'Second Round', 'Quarterfinals', 'Semifinals', 'Championship'], slots: [16, 8, 4, 2, 1],
    roundOf: (n) => (/1st round|first round/i.test(n) ? 0 : /2nd round|second round/i.test(n) ? 1 : /quarter/i.test(n) ? 2 : /semi/i.test(n) ? 3 : /champ|final/i.test(n) ? 4 : -1) },
  // The rest of March: the College Basketball Crown, CBI and CIT; the WNIT and WBI.
  post('crown', 'ncaam', 'Crown', 'Crown', /crown/i),
  post('cbi', 'ncaam', 'CBI', 'CBI', /\bCBI\b|college basketball invitational/i),
  post('cit', 'ncaam', 'CIT', 'CIT', /\bCIT\b|collegeinsider/i),
  post('wnit', 'ncaaw', 'WNIT', 'WNIT', /\bWNIT\b|women'?s nit/i),
  post('wbi', 'ncaaw', 'WBI', 'WBI', /\bWBI\b/i),
];
export const tourneyById = (id) => TOURNEYS.find((t) => t.id === id) || null;

// The season a date belongs to, as each tournament names it: NBA and NHL by the year the playoffs end, MLB by its
// calendar year, football and MLS by the year the season starts.
export function seasonOf(t, d = new Date()) {
  const y = d.getFullYear(), m = d.getMonth() + 1;
  if (t.lg === 'nba' || t.lg === 'nhl' || t.lg === 'ncaam' || t.lg === 'ncaaw') return m >= 8 ? y + 1 : y;
  if (t.lg === 'mlb') return y;
  return m < 7 ? y - 1 : y;
}
// The season to open on: this one while it's on; otherwise the last one finished.
export function defaultSeason(t, now = new Date()) {
  if (LAST_YEAR[t.id]) return LAST_YEAR[t.id];
  if (tourneyInSeason(t, now)) return seasonOf(t, now);
  const [m, d] = t.on[1];
  let end = new Date(now.getFullYear(), m - 1, d);
  if (end > now) end = new Date(now.getFullYear() - 1, m - 1, d);
  return seasonOf(t, end);
}
// A single-elimination tournament's rounds, from the results. Finished: each game is one round further from the title
// than the next game its winner played (exact, whatever the notes say). Still going: the round from the note.
export function knockoutRounds(t, games, past) {
  const real = [...games].filter((g) => realTeam(g.away) && realTeam(g.home) && (!past || g.state === 'final'));
  // Two teams meeting more than once is a series (the old CBI's best-of-3 final): one unit for the tree.
  const pairs = new Map();
  for (const g of real) { const k = [g.away.id, g.home.id].sort().join(':'); if (!pairs.has(k)) pairs.set(k, []); pairs.get(k).push(g); }
  const list = [...pairs.values()].map((gs) => (gs.length > 1 ? asSeries(gs, gs.length <= 3 ? 3 : 5) : gs[0])).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const byTeam = new Map();
  for (const g of list) for (const tm of [g.away, g.home]) { if (!byTeam.has(tm.id)) byTeam.set(tm.id, []); byTeam.get(tm.id).push(g); }
  const nextOf = (g) => { const w = winnerOf(g); if (!w) return null; const l = byTeam.get(w.id) || []; return l[l.indexOf(g) + 1] || null; };
  const done = list.length && (past || list.every((g) => g.state === 'final'));
  const finalG = done ? [...list].reverse().find((g) => !nextOf(g) && (!t.titleNote || t.titleNote.test(String(g.note || '')))) : null;
  let names, roundIx, liveSlots = null;
  if (past && !finalG) return { t: { ...t, past: true, reseed: [], series: {} }, games: [] };
  if (finalG) {
    // Walk back from the title game: only games that lead to it count (another tournament's games never do).
    const dist = new Map([[finalG.id, 0]]);
    for (let pass = 0; pass < 10; pass++) for (const g of list) { if (dist.has(g.id)) continue; const n = nextOf(g); if (n && dist.has(n.id)) dist.set(g.id, dist.get(n.id) + 1); }
    const n = Math.max(...dist.values()) + 1;
    roundIx = (g) => (dist.has(g.id) ? n - 1 - dist.get(g.id) : -1);
    const counts = Array.from({ length: n }, (_, i) => list.filter((g) => roundIx(g) === i).length);
    if (t.names) {
      names = n <= t.names.length ? t.names.slice(-n) : [...Array.from({ length: n - t.names.length }, (_, i) => `Round ${i + 1}`), ...t.names];
      if (names[0] === 'First Four' && counts[0] === 1) names = ['Opening Round', ...names.slice(1)];
    } else {
      // Quarterfinals on, named from the end; the rounds before, from the start (an opening round when the first is short).
      const tail = ['Quarterfinals', 'Semifinals', 'Championship'].slice(-Math.min(n, 3));
      const open = n > 3 && counts[0] * 2 <= counts[1];
      const head = Array.from({ length: Math.max(0, n - 3) }, (_, i) => (open ? ['Opening Round', 'First Round', 'Second Round', 'Third Round', 'Fourth Round'] : ['First Round', 'Second Round', 'Third Round', 'Fourth Round', 'Fifth Round'])[i]);
      names = [...head, ...tail];
    }
    // When every round's notes agree on its name (in order), use those: a 16-team NIT goes First Round to Quarterfinals.
    const said = names.map((_, i) => { const k = new Set(list.filter((g) => roundIx(g) === i).map((g) => t.roundOf(String(g.note || '')))); return k.size === 1 ? [...k][0] : -1; });
    if (said.every((k, i) => k >= 0 && (!i || k > said[i - 1]))) names = said.map((k) => t.rounds[k]);
    // The last three by size, whatever the notes call them (the Crown's notes call its quarterfinals the 2nd round).
    if (!t.names) [[1, 'Championship'], [2, 'Semifinals'], [4, 'Quarterfinals']].forEach(([c, nm], j) => { const i = n - 1 - j; if (i >= 0 && counts[i] === c && !names.slice(0, i).includes(nm)) names[i] = nm; });
  } else if (t.names) {
    names = t.rounds;
    roundIx = (g) => t.roundOf(String(g.note || ''));
  } else {
    // Still going: the rounds played or set so far, then the rest by halving down to the title game.
    const k0 = (g) => t.roundOf(String(g.note || ''));
    const have = [...new Set(list.map(k0).filter((k) => k >= 0))].sort((a, b) => a - b);
    names = have.map((k) => t.rounds[k]);
    liveSlots = [];
    have.forEach((k, i) => { const n = list.filter((g) => k0(g) === k).length; liveSlots.push(i ? Math.max(n, Math.ceil(liveSlots[i - 1] / 2)) : n); });
    let c = liveSlots[liveSlots.length - 1] || 0, k = have[have.length - 1] ?? 0;
    while (c > 1 && names[names.length - 1] !== 'Championship') {
      c = Math.ceil(c / 2); k++;
      const nm = c === 1 ? 'Championship' : c === 2 ? 'Semifinals' : c === 4 ? 'Quarterfinals' : t.rounds[Math.min(k, 3)];
      names.push(nm); liveSlots.push(c);
    }
    roundIx = (g) => (k0(g) >= 0 ? names.indexOf(t.rounds[k0(g)]) : -1);
  }
  const series = {};
  const out = list.filter((g) => roundIx(g) >= 0).flatMap((u) => {
    if (u.series) series[roundIx(u)] = u.series.bestOf;
    return (u.series ? u.series.games : [u]).map((g) => ({ ...g, seriesNote: g.note, note: names[roundIx(u)] }));
  });
  const slots = finalG ? names.map((_, i) => list.filter((g) => roundIx(g) === i).length) : liveSlots || t.slots;
  return { t: { ...t, rounds: names, slots, match: /./, roundOf: (nm) => names.indexOf(nm), past: !!finalG, reseed: [], series }, games: out };
}
// The series in a set of pro playoff games, each given its round: from the note when ESPN names it, otherwise from the
// order the teams played (a series comes one round after the latest series either team had already played).
export function proRounds(t, games) {
  const pairs = new Map();
  for (const g of [...games].sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    if (!realTeam(g.away) || !realTeam(g.home) || /round robin/i.test(g.note || '')) continue;
    const k = [g.away.id, g.home.id].sort().join(':');
    if (!pairs.has(k)) pairs.set(k, { teams: [g.away.id, g.home.id], games: [], start: g.date });
    pairs.get(k).games.push(g);
  }
  const series = [...pairs.values()].sort((a, b) => String(a.start).localeCompare(String(b.start)));
  // Rounds come in waves: take the series a day at a time, and start a new round the day any of them involves a team
  // already playing in this one. (Two teams with byes meeting still land in the right round, the one that day opened.)
  const days = new Map();
  // (By the day in US time: a late game is the next day in UTC.)
  const dayOf = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? new Date(ms - 6 * 3600e3).toISOString().slice(0, 10) : String(iso).slice(0, 10); };
  for (const sr of series) { const d = dayOf(sr.start); if (!days.has(d)) days.set(d, []); days.get(d).push(sr); }
  let wave = 0, inWave = new Set();
  for (const [, list] of [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (list.some((sr) => sr.teams.some((id) => inWave.has(id)))) { wave++; inWave = new Set(); }
    for (const sr of list) { sr.depth = wave; sr.teams.forEach((id) => inWave.add(id)); }
  }
  // When ESPN's notes name the round for every series, they win (byes can fool the waves: two teams with byes can open
  // the next round before the wild card winners do).
  const noted = series.map((sr) => Math.max(-1, ...sr.games.map((g) => t.roundOf(String(g.note || '')))));
  if (series.length && noted.every((r) => r >= 0)) {
    const used = [...new Set(noted)].sort((a, b) => a - b);
    series.forEach((sr, i) => { sr.depth = used.indexOf(noted[i]); });
    const names0 = used.map((r) => t.rounds[r]);
    return finish(t, series, names0);
  }
  const n = Math.max(0, ...series.map((x) => x.depth + 1));
  const names = n <= t.names.length ? t.names.slice(-n) : [...Array.from({ length: n - t.names.length }, (_, i) => `Round ${i + 1}`), ...t.names];
  return finish(t, series, names);
}
function finish(t, series, names) {
  const bestOf = {};
  names.forEach((_, i) => {
    const wins = series.filter((x) => x.depth === i).map((x) => { const w = new Map(); x.games.forEach((g) => { const v = winnerOf(g); if (v) w.set(v.id, (w.get(v.id) || 0) + 1); }); return Math.max(0, ...w.values()); });
    const most = Math.max(0, ...wins), games1 = series.filter((x) => x.depth === i).every((x) => x.games.length === 1);
    if (!games1 && most > 1) bestOf[i] = most * 2 - 1;
  });
  const out = series.flatMap((x) => x.games.map((g) => ({ ...g, seriesNote: g.note, note: names[x.depth] })));
  return { t: { ...t, rounds: names, slots: names.map((_, i) => series.filter((x) => x.depth === i).length), series: bestOf, match: /./, roundOf: (nm) => names.indexOf(nm), past: true, reseed: [] }, games: out };
}

/* ---------- Past seasons ---------- */
// The first season ESPN has each tournament's games for.
export const FIRST_YEAR = { cfp: 2014, fcs: 2008, d2: 2011, d3: 2011, mls: 2003, nfl: 2002, nba: 2002, nbacup: 2024, nhl: 2003, mlb: 2002, mm: 2002, wmm: 2002, nit: 2004, wbit: 2024, crown: 2025, cbi: 2008, cit: 2009, wnit: 2003, wbi: 2010 };
// Tournaments that have stopped: their last season.
export const LAST_YEAR = { cit: 2019, wbi: 2023 };
// The four-team CFP's semifinals were bowl games, and ESPN's notes only give the bowl's name.
const CFP_SEMIS = { 2014: ['Rose', 'Sugar'], 2015: ['Orange', 'Cotton'], 2016: ['Peach', 'Fiesta'], 2017: ['Rose', 'Sugar'], 2018: ['Orange', 'Cotton'],
  2019: ['Peach', 'Fiesta'], 2020: ['Rose', 'Sugar'], 2021: ['Orange', 'Cotton'], 2022: ['Peach', 'Fiesta'], 2023: ['Rose', 'Sugar'] };
// The committee's seeds in the four-team years (ESPN's games don't carry them).
const CFP_SEEDS = {
  2014: { ALA: 1, ORE: 2, FSU: 3, OSU: 4 }, 2015: { CLEM: 1, ALA: 2, MSU: 3, OKLA: 4 }, 2016: { ALA: 1, CLEM: 2, OSU: 3, WASH: 4 },
  2017: { CLEM: 1, OKLA: 2, UGA: 3, ALA: 4 }, 2018: { ALA: 1, CLEM: 2, ND: 3, OKLA: 4 }, 2019: { LSU: 1, OSU: 2, CLEM: 3, OKLA: 4 },
  2020: { ALA: 1, CLEM: 2, OSU: 3, ND: 4 }, 2021: { ALA: 1, MICH: 2, UGA: 3, CIN: 4 }, 2022: { UGA: 1, MICH: 2, TCU: 3, OSU: 4 },
  2023: { MICH: 1, WASH: 2, TEX: 3, ALA: 4 },
};
// A tournament as it was played in a past season. Every game is in, so the bracket comes straight from who advanced:
// rounds that season didn't have drop out, each round is as wide as its games, and nothing is reseeded or guessed.
export function forSeason(t, year) {
  if (!t || !year) return t;
  const p = { ...t, past: true, season: Number(year), reseed: [], years: {} };
  if (t.id === 'cfp' && year < 2024) {
    const champ = /(CFP|College Football Playoff).*National Championship/i;
    const semi = new RegExp(`\\b(${(CFP_SEMIS[year] || ['none']).join('|')}) Bowl`, 'i');
    Object.assign(p, { rounds: ['Semifinals', 'National Championship'], slots: [2, 1], years: { [year]: { seeds: CFP_SEEDS[year] || {} } },
      match: new RegExp(`${champ.source}|${semi.source}`, 'i'), roundOf: (n) => (champ.test(n) ? 1 : semi.test(n) ? 0 : -1) });
  }
  if (t.id === 'fcs') p.match = /^(NCAA\s+)?(FCS|Divis?ion\s+I)\s+(Football\s+)?Championship/i; // 2008's notes say "DIVISON"
  if (t.id === 'mls') {
    // Formats over the years: knockout rounds and play-ins, two-legged conference semis and finals (to 2018), best-of-3 Round One (2023 on).
    Object.assign(p, { match: /knockout|wild card|play.?in|round one|first round|semi|final|mls cup/i, series: year >= 2023 ? t.series : {}, aggregate: year < 2019, seeded: null,
      roundOf: (n) => { const x = String(n).trim(); return /preseason|regular/i.test(x) ? -1 : /knockout|wild card|play.?in/i.test(x) ? 0 : /round one|first round/i.test(x) ? 1
        : /semi/i.test(x) ? 2 : /mls cup|^final$/i.test(x) ? 4 : /final/i.test(x) ? 3 : -1; } });
  }
  return p;
}
// A two-legged tie as one box: goals added up over both legs (a level tie goes to whoever won the deciding leg, on penalties).
function asAggregate(legs) {
  const list = [...legs].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const g0 = list[list.length - 1];
  const sum = (id) => list.reduce((n, g) => n + (Number(g.away.id === id ? g.away.score : g.home.id === id ? g.home.score : 0) || 0), 0);
  const done = list.every((g) => g.state === 'final');
  const a = sum(g0.away.id), h = sum(g0.home.id);
  const lastW = winnerOf(g0);
  const win = (id) => done && (a !== h ? (id === g0.away.id ? a > h : h > a) : lastW?.id === id);
  return { ...g0, id: 'a' + g0.id, legs: list.length, state: done ? 'final' : list.some((g) => g.state === 'live') ? 'live' : 'pre', open: g0.id,
    away: { ...g0.away, score: String(a), winner: win(g0.away.id) }, home: { ...g0.home, score: String(h), winner: win(g0.home.id) } };
}

// Within one division's scoreboard, ESPN sometimes files a game under the wrong division's name ("Division III
// Championship - Quarterfinal" in the D-II feed), so any NCAA football championship round counts there.
const ANY_NCAA = /^(NCAA\s+)?(FCS|Division\s+I{1,3})\s+(Football\s+)?Championship/i;
export function roundOf(t, note) {
  const n = String(note || '').trim();
  if (t.roundOf) return t.match.test(n) ? t.roundOf(n) : -1;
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
  if (LAST_YEAR[t.id]) return false;
  const md = (m, d) => m * 100 + d, x = md(now.getMonth() + 1, now.getDate());
  const a = md(...t.on[0]), b = md(...t.on[1]);
  return a <= b ? x >= a && x <= b : x >= a || x <= b;
}

// Seed order down a standard bracket of n slots: 8 -> [1, 8, 4, 5, 2, 7, 3, 6].
export function seedOrder(n) {
  let o = [1];
  while (o.length < n) { const m = o.length * 2 + 1; o = o.flatMap((x) => [x, m - x]); }
  return o;
}
// A best-of series as one bracket box: wins as the score, live while a game is on, final once someone clinches.
function asSeries(games, bestOf) {
  // (A game the series no longer needs can come through as "final" 0-0 with no winner: leave it out.)
  const list = [...games].filter((g) => !(g.state === 'final' && !winnerOf(g) && +g.away.score === 0 && +g.home.score === 0 && Date.parse(g.date) > Date.now() - 3 * 3600000))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (!list.length) list.push(...games);
  const g0 = list[0], need = Math.ceil(bestOf / 2);
  const wins = new Map([[g0.away.id, 0], [g0.home.id, 0]]);
  for (const g of list) { const w = winnerOf(g); if (w && wins.has(w.id)) wins.set(w.id, wins.get(w.id) + 1); }
  const done = [...wins.values()].some((n) => n >= need);
  const live = list.find((g) => g.state === 'live');
  const next = list.find((g) => g.state === 'pre');
  const side = (t) => ({ ...t, score: String(wins.get(t.id)), winner: wins.get(t.id) >= need });
  // The first game's host is the higher seed (it hosts game 1 and a game 3): keep it as home.
  return { ...g0, id: 's' + g0.id, series: { bestOf, games: list.filter((g) => !(done && g.state === 'pre')) },
    state: done ? 'final' : live ? 'live' : 'pre', statusText: live ? live.statusText : g0.statusText,
    date: (live || next || list[list.length - 1]).date, open: (live || next || list[list.length - 1]).id,
    away: side(g0.away), home: side(g0.home), tbd: false };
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
export function buildBracket(t, games, extra) {
  let rounds = t.rounds.map((name, i) => ({ name, i, slots: t.slots?.[i] || 0, games: [] }));
  const seen = new Set();
  for (const g0 of games) {
    if (!g0?.id || seen.has(g0.id)) continue;
    const fixT = (tm) => (tm && t.fix?.[tm.id] ? { ...tm, ...t.fix[tm.id] } : tm);
    const g = t.fix ? { ...g0, away: fixT(g0.away), home: fixT(g0.home) } : g0;
    const r = roundOf(t, g.note);
    if (r < 0 || !rounds[r]) continue;
    seen.add(g.id);
    rounds[r].games.push({ ...g, round: r, from: { away: null, home: null }, next: null, bye: { away: false, home: false } });
  }
  if (t.aggregate) for (const r of rounds) {
    const by = new Map();
    for (const g of r.games) { const k = [g.away.id, g.home.id].sort().join(':'); if (!by.has(k)) by.set(k, []); by.get(k).push(g); }
    r.games = [...by.values()].map((gs) => (gs.length > 1 ? { ...asAggregate(gs), round: r.i, from: { away: null, home: null }, next: null, bye: { away: false, home: false } } : gs[0]));
  }
  for (const [ri, bestOf] of Object.entries(t.series || {})) {
    const r = rounds[ri], by = new Map();
    for (const g of r.games) { const k = [g.away.id, g.home.id].sort().join(':'); if (!by.has(k)) by.set(k, []); by.get(k).push(g); }
    r.games = [...by.values()].map((gs) => ({ ...asSeries(gs, bestOf), round: r.i, from: { away: null, home: null }, next: null, bye: { away: false, home: false } }));
  }
  // A past season: keep only the rounds it had, each as wide as its games.
  if (t.past) {
    rounds = rounds.filter((r) => r.games.length);
    rounds.forEach((r, i) => { r.i = i; r.slots = r.games.length; r.games.forEach((g) => { g.round = i; }); });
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
  let key = t.years?.[season] || null;
  if (t.seeded && extra?.seeds) {
    // Standard seeded bracket per group (conference): the widest round's games in seed order, group after group.
    const S0 = rounds.map((r) => Math.max(r.slots, r.games.length)); let sp = 0; S0.forEach((n, i) => { if (n === Math.max(...S0)) sp = i; });
    const per = Math.max(1, Math.round(S0[sp] / t.seeded.length));
    const tops = seedOrder(per * 2).filter((_, k) => k % 2 === 0); // the higher seed of each pair, top to bottom
    const order = [];
    for (const grp of t.seeded) for (const sd of tops) { const hit = Object.entries(extra.seeds).find(([, v]) => v.group === grp && v.seed === sd); if (hit) order.push(hit[0]); }
    key = { order, seeds: Object.fromEntries(Object.entries(extra.seeds).map(([a, v]) => [a, v.seed])) };
  }
  if (extra?.order) key = { ...(key || {}), order: extra.order };
  if (t.seedFromRank) for (const r of rounds) for (const g of r.games) for (const tm of [g.away, g.home]) if (realTeam(tm) && !tm.seed && Number(tm.rank) > 0 && Number(tm.rank) < 99) tm.seed = Number(tm.rank);
  if (extra?.plainSeeds) for (const r of rounds) for (const g of r.games) for (const tm of [g.away, g.home]) if (realTeam(tm) && !tm.seed && extra.plainSeeds[tm.abbr]) tm.seed = extra.plainSeeds[tm.abbr];
  if (key?.seeds) for (const r of rounds) for (const g of r.games) for (const tm of [g.away, g.home]) if (!tm.seed && key.seeds[tm.abbr]) tm.seed = key.seeds[tm.abbr];
  // The 12-team CFP with no bracket of ours for the season: 1, 4, 3, 2 top to bottom, so the top two seeds are at opposite ends.
  if (t.id === 'cfp' && !key?.order && rounds.length >= 4) {
    const bySeed = {};
    for (const r of rounds) for (const g of r.games) for (const tm of [g.away, g.home]) if (realTeam(tm) && Number(tm.seed) >= 1 && Number(tm.seed) <= 4) bySeed[Number(tm.seed)] = tm.abbr;
    if ([1, 2, 3, 4].every((n) => bySeed[n])) key = { ...(key || {}), order: [bySeed[1], bySeed[4], bySeed[3], bySeed[2]] };
  }
  // Byes into a round as wide as the one before (the CFP's top four): before the first round is played, a bye seed's open
  // slot is fed by the game whose better seed adds up with it to one more than twice the round's games (1 v 8/9, 4 v 5/12).
  if (key?.seeds) for (const r of rounds) {
    const prev = rounds[r.i - 1];
    if (!prev || prev.games.length !== r.games.length || !r.games.length) continue;
    const best = (g) => Math.min(...[g.away, g.home].map((tm) => (realTeam(tm) && Number(tm.seed) > 0 ? Number(tm.seed) : 999)));
    for (const g of r.games) {
      const bye = ['away', 'home'].find((sd) => realTeam(g[sd]) && Number(g[sd].seed) > 0 && g.bye[sd]);
      const open = ['away', 'home'].find((sd) => !realTeam(g[sd]) && !g.from[sd]);
      if (!bye || !open) continue;
      const f = prev.games.find((x) => !x.next && best(x) === 2 * r.games.length + 1 - Number(g[bye].seed));
      if (f) { g.from[open] = f.id; f.next = { id: g.id, side: open }; }
    }
  }
  // One rule for every matchup: the better seed on top (a seeded team over an unseeded one). No seeds: home stays on the bottom.
  const sdOf = (tm) => (realTeam(tm) && Number(tm.seed) > 0 ? Number(tm.seed) : 999);
  for (const r of rounds) for (const g of r.games) {
    if (sdOf(g.home) >= sdOf(g.away)) continue;
    [g.away, g.home] = [g.home, g.away];
    g.from = { away: g.from.home, home: g.from.away };
    g.bye = { away: g.bye.home, home: g.bye.away };
    for (const sd of ['away', 'home']) { const f = byId.get(g.from[sd]); if (f?.next) f.next.side = sd; }
  }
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
      // A round half as wide as the one before: each game goes in the slot under the pair it comes from (game 3 feeds slot
      // 1), so a set game doesn't jump ahead of an unset one above it; unset games fill the open slots in date order.
      const prev = rounds[i - 1].games.length, cur = rounds[i].games;
      if (cur.length === Math.ceil(prev / 2) && cur.some((g) => p(g) < 999)) {
        const slot = new Array(cur.length).fill(null), rest = [];
        for (const g of cur) { const k = p(g) < 999 ? Math.floor(p(g) / 2) : -1; if (k >= 0 && k < slot.length && !slot[k]) slot[k] = g; else rest.push(g); }
        rest.sort(byDate);
        rounds[i].games = slot.map((g) => g || rest.shift()).concat(rest);
      }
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
  // NFL: each conference top to bottom by its best seed, so the 1 seed's game leads (AFC, then NFC). The NFL reseeds after the wild
  // card round (the 1 seed gets the lowest seed left), so the wild card games line up behind whichever game their winners went to,
  // never a fixed bracket.
  if (t.lg === 'nfl' && extra?.groups && t.seeded) {
    const conf = (g) => { for (const tm of [g.away, g.home]) { const k = tm && extra.groups[tm.abbr]; if (k) return t.seeded.indexOf(k); } return 9; };
    const best = (g) => Math.min(...[g.away, g.home].map((tm) => (tm && Number(tm.seed) > 0 ? Number(tm.seed) : 99)));
    const bySeed = (a, b) => conf(a) - conf(b) || best(a) - best(b) || byDate(a, b);
    rounds.forEach((r) => { if (r.i >= 1) r.games.sort(bySeed); });
    if (rounds[1]?.games.some((g) => realTeam(g.away) || realTeam(g.home))) {
      const out = [], took = new Set();
      for (const n of rounds[1].games) for (const side of ['away', 'home']) { const f = byId.get(n.from[side]); if (f && f.round === 0 && !took.has(f.id)) { out.push(f); took.add(f.id); } }
      rounds[0].games = [...out, ...rounds[0].games.filter((g) => !took.has(g.id)).sort(bySeed)];
    } else rounds[0]?.games.sort(bySeed);
  }
  // The round to open on: the first with a game not finished; else the last one played (a past season opens at its start).
  let current = t.past ? 0 : rounds.findIndex((r) => r.games.some((g) => g.state !== 'final'));
  if (current < 0) for (const r of rounds) if (r.games.length) current = r.i;
  if (current < 0) current = 0;
  const fin = rounds[rounds.length - 1]?.games[0];
  const champion = fin && fin.state === 'final' ? winnerOf(fin) : null;
  // Every team still in it, or out, and the last round each reached.
  const teams = new Map();
  for (const r of rounds) for (const g of r.games) for (const side of ['away', 'home']) {
    const tm = g[side];
    if (!realTeam(tm)) continue;
    const w = winnerOf(g);
    teams.set(tm.id, { team: tm, round: r.i, out: !!(w && w.id !== tm.id), game: g.id });
  }
  return { t, rounds, current, champion, groups: extra?.groups || null, teams: [...teams.values()].sort((a, b) => String(a.team.name).localeCompare(String(b.team.name))) };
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
