// The only file that knows what the scores feed looks like.
// Everything else in the app reads the plain shapes this file returns (Game, Team, Standings...),
// so swapping in a licensed feed later means rewriting this one adapter, not the screens.
//
// Feed: ESPN's public site API. It is unofficial and its terms do not cover commercial use,
// so treat it as private-beta only.

import { tourneyById, buildBracket, forSeason, proRounds, seasonOf, knockoutRounds, regionOf } from './bracket.js';
import { tallyDrives } from './redzone.js';
import { LEAGUE, LEAGUES } from './leagues.js';
import { scrub, cleanText } from './guard.js';
import { COLLEGE_COLORS, PRO_COLORS } from './teamColors.js';

const SITE = 'https://site.api.espn.com/apis/site/v2/sports';
const V2 = 'https://site.api.espn.com/apis/v2/sports';
const COMMON = 'https://site.web.api.espn.com/apis/common/v3/sports'; // player pages
const SEARCH = 'https://site.web.api.espn.com/apis/common/v3/search';

export class FeedError extends Error {
  constructor(message, status) { super(message); this.name = 'FeedError'; this.status = status; }
}

let fetcher = async (url) => {
  let res;
  try { res = await fetch(url, { headers: { accept: 'application/json' } }); }
  catch (e) { throw new FeedError('Could not reach the scores feed. Check your connection.', 0); } // offline, or the browser blocked the request
  if (!res.ok) throw new FeedError(`The scores feed answered with an error (${res.status}).`, res.status);
  return res.json();
};
// Demo mode and tests swap the network for fixtures here.
export function setFetcher(fn) { fetcher = fn; }

function url(base, lg, path, params) {
  const L = LEAGUE[lg];
  if (!L) throw new FeedError(`Unknown league: ${lg}`, 0);
  const q = new URLSearchParams(params || {}).toString();
  return `${base}/${L.sport}/${L.slug}${path}${q ? '?' + q : ''}`;
}
// Two screens asking for the same thing at once (the ticker and the page, say) share one download, and an answer stays
// good for a few seconds (the feed itself only changes about every 10).
const recent = new Map(); // url -> { at, p }
const get = (u) => {
  const hit = recent.get(u);
  if (hit && Date.now() - hit.at < 5000) return hit.p;
  const p = fetcher(u).then(scrub);
  recent.set(u, { at: Date.now(), p });
  p.catch(() => recent.delete(u));
  if (recent.size > 200) { const cut = Date.now() - 5000; for (const [k, v] of recent) if (v.at < cut) recent.delete(k); }
  return p;
};

/* ---------- small helpers ---------- */
const hexOk = (h) => /^[0-9a-f]{6}$/i.test(String(h || ''));
const lum = (h) => {
  const n = parseInt(h, 16), c = [n >> 16 & 255, n >> 8 & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
// No known color (mostly small colleges the feed barely describes): a plain slate chip, not a made-up team color.
// Kept as an hsl() string on purpose: anything not starting with # reads as "stand-in" to the color lookups.
function hashColor() { return 'hsl(226 20% 36%)'; }
// A team chip needs a color that shows up on a navy screen with white letters.
export function teamColor(color, alt, seed) {
  const a = hexOk(color) ? color : null, b = hexOk(alt) ? alt : null;
  const usable = (h) => h && lum(h) > 0.012 && lum(h) < 0.7; // silver and gold are fine (chips switch to dark letters); near-white is not
  if (usable(a)) return '#' + a.toUpperCase();
  if (usable(b)) return '#' + b.toUpperCase();
  if (a && lum(a) <= 0.012) return '#2B3352'; // near-black team color: lift it off the background
  return hashColor(seed || 'team');
}

// Standings and a few other reads leave team colors out, so remember every real color we see
// (scoreboards, team lists, game pages) and fill the gaps from that. Kept on the device between visits.
const book = new Map(); // 'lg:id' -> [color, alt]
let bookLoaded = false, bookTimer = null;
const hasStore = () => typeof localStorage !== 'undefined';
function loadBook() {
  if (bookLoaded) return; bookLoaded = true;
  if (!hasStore()) return;
  try { const o = JSON.parse(localStorage.getItem('fr.colors.v1') || '{}'); for (const k of Object.keys(o)) if (!book.has(k)) book.set(k, o[k]); } catch { /* carry on without it */ }
}
// Screens listen here so chips repaint the moment a real color is learned, whichever screen asked for it.
const colorSubs = new Set(); let colorPing = null;
export function onColors(fn) { colorSubs.add(fn); return () => colorSubs.delete(fn); }
function learn(key, color, alt) {
  const old = book.get(key);
  if (old && old[0] === color && old[1] === alt) return;
  book.set(key, [color, alt]);
  if (colorSubs.size && !colorPing) colorPing = setTimeout(() => { colorPing = null; colorSubs.forEach((f) => f()); }, 60);
  if (!hasStore() || bookTimer) return;
  bookTimer = setTimeout(() => { bookTimer = null; try { localStorage.setItem('fr.colors.v1', JSON.stringify(Object.fromEntries(book))); } catch { /* full or private mode */ } }, 800);
}
// A school has the same id in every college sport, so a color learned in one covers the others.
const COLLEGE = LEAGUES.filter((l) => l.college).map((l) => l.id);
// Colors that ship with the app: the fallback when the feed has not told us a team's colors yet.
function builtIn(lg, id, abbr) {
  const v = LEAGUE[lg]?.college ? COLLEGE_COLORS[id] : (PRO_COLORS[lg]?.[id] || PRO_COLORS[lg]?.[String(abbr || '').toUpperCase()]);
  return v ? [v.slice(0, 6), v.length >= 12 ? v.slice(6, 12) : null] : null;
}
// The feed fills in plain black (000000, with black or white as the second color) for many small colleges that it has
// no colors for. That isn't a color: never let it stand over a real one that ships with the app.
const dark = (h) => { const x = String(h || '').replace('#', ''); return hexOk(x) && lum(x) <= 0.012; };
const pale = (h) => { const x = String(h || '').replace('#', ''); return hexOk(x) && lum(x) >= 0.7; };
// Also any pair that can't make a chip at all: white and black (Bowie State), a yellow too pale to show (Randolph-Macon).
const blank = (c, a) => (dark(c) || pale(c)) && (!a || dark(a) || pale(a));
function bookGet(lg, id, abbr) {
  loadBook();
  let k = book.get(`${lg}:${id}`);
  if (!k && LEAGUE[lg]?.college) for (const o of COLLEGE) { k = book.get(`${o}:${id}`); if (k) break; }
  const b = builtIn(lg, id, abbr);
  if (k && blank(k[0], k[1]) && b && !blank(b[0], b[1])) return b;
  return k || b;
}
const knowsColor = (t, lg) => hexOk(t?.color) || !!bookGet(lg, t?.id, t?.abbreviation);
// Teams saved earlier (search index, pinned teams) may carry a stand-in color: use the real one once we know it.
export function liveColor(team) {
  if (!team || /^#/.test(team.color || '')) return team?.color;
  const k = team.id && team.lg ? bookGet(team.lg, team.id, team.abbr) : null;
  return k ? teamColor(k[0], k[1], team.name) : team.color;
}
// Look up real colors for teams still showing a stand-in (a few team reads, remembered for good). True if any were learned.
const colorBusy = new Set(), colorFails = new Map();
export async function ensureColors(teams, cap = 12, pool = 2) {
  const need = [];
  for (const t of teams || []) {
    const key = `${t?.lg}:${t?.id}`;
    if (!t?.id || !LEAGUE[t.lg] || /^#/.test(t.color || '') || bookGet(t.lg, t.id, t.abbr) || colorBusy.has(key) || (colorFails.get(key) || 0) >= 2) continue;
    colorBusy.add(key); need.push([key, t]);
    if (need.length >= cap) break;
  }
  if (!need.length) return false;
  let next = 0, got = false;
  const worker = async () => {
    while (next < need.length) {
      const [key, t] = need[next++];
      try {
        const d = await get(url(SITE, t.lg, `/teams/${encodeURIComponent(t.id)}`));
        normTeam(d.team?.id ? d.team : { ...(d.team || {}), id: t.id }, t.lg);
        if (bookGet(t.lg, t.id, t.abbr)) got = true; else colorFails.set(key, 2); // the feed has no color for this team
      } catch { colorFails.set(key, (colorFails.get(key) || 0) + 1); } // a failed read gets one more try later
      colorBusy.delete(key);
    }
  };
  await Promise.all(Array.from({ length: Math.min(pool, need.length) }, worker));
  return got;
}

// The second color. When the chip had to use the alternate (primary is black or white), the primary is the second.
function second(color, alt) {
  const a = hexOk(color) ? '#' + String(color).toUpperCase() : null, b = hexOk(alt) ? '#' + String(alt).toUpperCase() : null;
  return a && b && teamColor(color, alt, 'x') === b ? a : b;
}
// Teams whose feed colors are not what they wear. [primary, secondary]
const COLOR_FIX = { 'nba:24': ['c4ced4', '000000'] }; // Spurs: silver and black

export function normTeam(t, lg) {
  t = t || {};
  if (t.id != null && COLOR_FIX[`${lg}:${t.id}`]) { const [c, a] = COLOR_FIX[`${lg}:${t.id}`]; t = { ...t, color: c, alternateColor: a }; }
  if (t.id != null) {
    const key = `${lg}:${t.id}`;
    if (hexOk(t.color) && !blank(t.color, t.alternateColor)) learn(key, String(t.color), hexOk(t.alternateColor) ? String(t.alternateColor) : null);
    else { const k = bookGet(lg, t.id, t.abbreviation); if (k) t = { ...t, color: k[0], alternateColor: k[1] }; }
  }
  // Game pages do not send the short name, so build it: schools go by place ("Virginia Tech"), pros by nickname ("Bills").
  const name = t.shortDisplayName || (LEAGUE[lg]?.college ? t.location : t.name) || t.displayName || t.name || t.location || 'TBD';
  const abbr = String(t.abbreviation || name).toUpperCase().slice(0, 4);
  return {
    id: String(t.id ?? ''), lg,
    name, full: t.displayName || name, abbr,
    color: teamColor(t.color, t.alternateColor, (t.displayName || name) + lg),
    color2: second(t.color, t.alternateColor),
  };
}

const scoreOf = (c) => {
  const s = c?.score;
  if (s == null) return '';
  if (typeof s === 'object') return String(s.displayValue ?? s.value ?? '');
  return String(s);
};
const recordOf = (c) => {
  const r = c?.records?.[0] || (Array.isArray(c?.record) ? c.record[0] : null);
  return r ? String(r.summary || r.displayValue || '') : (typeof c?.record === 'string' ? c.record : '');
};

function normSide(c, lg) {
  const rank = Number(c?.curatedRank?.current ?? c?.rank) || null; // the game page's header calls it rank
  return {
    ...normTeam(c?.team, lg),
    score: scoreOf(c),
    record: recordOf(c),
    winner: c?.winner === true,
    rank: rank && rank <= 25 ? rank : null,
    lines: (c?.linescores || []).map((l) => String(l.displayValue ?? l.value ?? '')),
  };
}

const OFF = /POSTPONED|CANCEL|SUSPENDED|DELAYED|FORFEIT|ABANDONED/;

// One game, the same shape no matter which endpoint it came from.
// Where to watch. The scoreboard has geoBroadcasts and the game summary has the same shape under broadcasts;
// older payloads use { market, names }. National TV comes first, then national streaming, then each team's local channel.
// Men's college hoops plays halves: "18:40 - 1st" reads "18:40 - 1H".
const halves0 = (lg, t) => (LEAGUE[lg]?.periods === 2 && LEAGUE[lg]?.sport === 'basketball' ? t.replace(/\b1st( Half)?\b/i, '1H').replace(/\b2nd( Half)?\b/i, '2H') : t);
// Breaks read the way a broadcast calls them: the end of the 2nd quarter (or 1st half) is Halftime,
// the end of a hockey period is an intermission.
// How long a league's halftime or intermission usually runs, in minutes. TV can stretch it, so this is a target.
export const BREAK_MIN = { nfl: 13.5, cfb: 20, nba: 15, wnba: 15, ncaam: 15, ncaaw: 15, nhl: 18, epl: 15, mls: 15 };
// The break this game is in right now, and when play should be back: { name, until } or null.
export function breakClock(lg, game, lastWall) {
  if (!game || game.state !== 'live' || !lastWall) return null;
  const t = String(game.statusText || '');
  const name = /halftime/i.test(t) ? 'Halftime' : /intermission/i.test(t) ? t : null;
  const min = BREAK_MIN[lg];
  if (!name || !min) return null;
  const next = /halftime/i.test(t) ? (LEAGUE[lg]?.sport === 'hockey' ? '' : '2nd half') : /1st/i.test(t) ? '2nd period' : /2nd/i.test(t) ? '3rd period' : 'Play';
  return { name, next: next || 'Play', until: lastWall + min * 60000 };
}
export function breakName(lg, t) {
  const L = LEAGUE[lg] || {};
  if (/^end of (the )?(2nd( quarter)?|q2)$/i.test(t) && L.periods === 4) return 'Halftime';
  if (/^end of (the )?1st half$|^end of 1h$/i.test(t) && L.periods === 2 && L.sport === 'basketball') return 'Halftime';
  const hk = /^end of (the )?(1st|2nd)( period)?$/i.exec(t);
  if (hk && L.sport === 'hockey') return `${hk[2]} Intermission`;
  return t;
}
const halves = (lg, t) => halves0(lg, breakName(lg, t));
export function normTv(comp) {
  const list = [];
  for (const b of (comp?.geoBroadcasts?.length ? comp.geoBroadcasts : comp?.broadcasts) || []) {
    if (b?.media && /radio/i.test(String(b.type?.shortName || ''))) continue; // TV and streaming only
    if (b?.media) list.push({ name: b.media.shortName || b.media.name, market: String(b.market?.type || b.market || '').toLowerCase(), stream: /stream/i.test(String(b.type?.shortName || '')) });
    else for (const n of b?.names || []) list.push({ name: n, market: String(b?.market || '').toLowerCase(), stream: false });
  }
  const clean = list.map((x) => ({ ...x, name: cleanText(x.name || '') })).filter((x) => x.name);
  const pick = (m, stream) => [...new Set(clean.filter((x) => x.market === m && x.stream === stream).map((x) => x.name))];
  const national = [...pick('national', false), ...pick('national', true)];
  return { national, home: pick('home', false), away: pick('away', false) };
}

// Red zone = the team with the ball is inside the other side's 20. The feed's own flag sometimes lingers
// after a change of possession (Akron at its own 16 flagged red), so read the spot when it is there.
function redZoneOf(comp) {
  const st = comp.situation || {};
  const m = /^(\S+)\s+(\d+)$/.exec(cleanText(st.possessionText || ''));
  const has = (comp.competitors || []).find((c) => String(c.team?.id) === String(st.possession ?? ''));
  if (m && has?.team?.abbreviation) return m[1].toUpperCase() !== String(has.team.abbreviation).toUpperCase() && +m[2] <= 20;
  return st.isRedZone === true;
}
// Timeouts left in a live game, per side: { left, total } or null. The game feed's header carries remaining and used on each
// team; football's scoreboard carries only what's left in its situation. Dots: the league's allowance, filled for each left.
const TIMEOUTS = { football: 3, nba: 7, wnba: 4, ncaam: 4, ncaaw: 4, hockey: 1 };
function timeoutsOf(comp, c, side, lg) {
  if (comp.timeoutsAvailable === false) return null; // college hoops: the feed says it doesn't track them (and sends 0s)
  const left = Number(c.timeoutsRemaining ?? comp.situation?.[`${side}Timeouts`]);
  if (!Number.isFinite(left) || left < 0) return null;
  const L = LEAGUE[lg] || {};
  const dflt = TIMEOUTS[lg] ?? TIMEOUTS[L.sport] ?? left;
  // Always the league's full allowance (NBA 7, like ESPN shows), never used + left: the feed's used count resets by half or period.
  return { left, total: Math.max(left, dflt) };
}
export function normEvent(ev, lg) {
  const comp = ev?.competitions?.[0] || ev || {};
  const cs = comp.competitors || [];
  const homeC = cs.find((c) => c.homeAway === 'home') || cs[1] || {};
  const awayC = cs.find((c) => c.homeAway === 'away') || cs[0] || {};
  const st = comp.status || ev?.status || {};
  const type = st.type || {};
  let state = type.state === 'in' ? 'live' : type.state === 'post' ? 'final' : 'pre';
  if (OFF.test(String(type.name || ''))) state = 'off';
  // An "if necessary" playoff game that wasn't needed: the feed keeps it as Canceled once the series is decided. It never existed.
  const ghost = /CANCEL/.test(String(type.name || '')) && !!(comp.series?.completed || /win|won|wins/i.test(String(comp.series?.summary || '')) || /if necessary/i.test(String(comp.notes?.[0]?.headline || '')));
  const date = comp.date || ev?.date || null;
  return playoffSeeds({
    id: String(ev?.id ?? comp.id ?? ''), lg, date, state, ghost,
    // Short label from the feed ("Final/OT", "4:12 - 3rd", "Halftime"). Screens format kickoff times themselves.
    statusText: halves(lg, cleanText(type.shortDetail || type.detail || type.description || '')),
    // The feed gives undecided kickoff times a placeholder clock time; flag them so screens say TBD.
    tbd: state === 'pre' && (comp.timeValid === false || ev?.timeValid === false || /\bTBD\b/i.test(String(type.shortDetail || type.detail || ''))),
    period: st.period || 0,
    clock: st.displayClock || '',
    home: normSide(homeC, lg),
    away: normSide(awayC, lg),
    note: cleanText(comp.notes?.[0]?.headline || ''),
    tv: normTv(comp),
    neutral: comp.neutralSite === true,
    // Live football: which team has the ball, and whether they are inside the 20.
    poss: state === 'live' && LEAGUE[lg]?.sport === 'football' ? String(comp.situation?.possession ?? '') : '',
    redZone: state === 'live' && redZoneOf(comp),
    // Down, distance and ball spot ("2nd & 7", "AKR 41"). Blank between plays like kickoffs and extra points.
    down: state === 'live' && LEAGUE[lg]?.sport === 'football' && Number(comp.situation?.down) > 0 ? cleanText(comp.situation?.shortDownDistanceText || '') : '',
    spot: state === 'live' && LEAGUE[lg]?.sport === 'football' && Number(comp.situation?.down) > 0 ? cleanText(comp.situation?.possessionText || '') : '',
    timeouts: state === 'live' ? { away: timeoutsOf(comp, awayC, 'away', lg), home: timeoutsOf(comp, homeC, 'home', lg) } : null,
  });
}
// In the FCS, D-II and D-III playoffs the feed's "rank" is the team's playoff seed (D-II: its seed in its region), not a
// poll rank. Keep it as the seed (the bracket shows it) and let the division's poll fill the rank.
const NCAA_PLAYOFF = /^(NCAA\s+)?(FCS|Division\s+I{1,3})\s+(Football\s+)?Championship/i;
export function playoffSeeds(g) {
  if (g.lg !== 'cfb' || !NCAA_PLAYOFF.test(String(g.note || '').trim())) return g;
  for (const t of [g.away, g.home]) if (t && t.seed === undefined) { t.seed = t.rank || null; t.rank = null; }
  return g;
}

/* ---------- scoreboard ---------- */
// day: 'YYYYMMDD' or undefined for the feed's current slate.
// day: 'YYYYMMDD'. week: { week, type, year } for football's week-by-week slates.
// FCS, D-II and D-III coaches polls for one football week, as one team id → rank map (a team is only in its own division's poll).
// ESPN's scoreboard and game feeds never tag these ranks, so they get filled in from here. Cached per season and week.
const divPollCache = new Map();
// Saved on the device too: a week's poll never changes once the next one is out, so after the first look it's instant.
const stash = { get(k) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or private: fine */ } } };
// One week's poll: { date, ranks: Map(teamId → rank) }.
function weekPoll(season, week, pid) {
  const key = `${season}:${week}:${pid}`;
  if (!divPollCache.has(key)) {
    const saved = stash.get(`fr.poll2.${key}`);
    if (saved) { divPollCache.set(key, Promise.resolve({ date: saved.date, ranks: new Map(saved.ranks) })); return divPollCache.get(key); }
    divPollCache.set(key, get(`https://sports.core.api.espn.com/v2/sports/football/leagues/college-football/seasons/${season}/types/2/weeks/${week}/rankings/${pid}`)
      .then((r) => {
        const ranks = new Map((r.ranks || []).map((x) => [String(x.team?.$ref || '').split('/teams/')[1]?.split('?')[0], Number(x.current)]).filter(([id, n]) => id && n <= 25));
        const out = { date: Date.parse(r.date || '') || null, ranks };
        // Keep it once it's settled: an older week, or this week's once its games are a few days past.
        if (ranks.size && out.date && Date.now() - out.date > 8 * 864e5) stash.set(`fr.poll2.${key}`, { date: out.date, ranks: [...ranks] });
        return out;
      })
      .catch(() => ({ date: null, ranks: new Map() }))); // that poll is not out for this week
  }
  return divPollCache.get(key);
}
// The poll a game was played under: the latest one released before kickoff. ESPN's poll week numbers don't always line up
// with its game weeks (in 2017 the "week 7" poll came out two days after week 7's games), so go by date, not by number.
async function pollBefore(season, week, pid, gameDate) {
  const t = Date.parse(gameDate || '');
  const cands = (await Promise.all([week - 1, week, week + 1].filter((w) => w >= 1).map((w) => weekPoll(season, w, pid)))).filter((p) => p.ranks.size && p.date);
  if (!Number.isFinite(t)) return cands.find((p) => p) ? cands[Math.min(1, cands.length - 1)].ranks : new Map();
  const before = cands.filter((p) => p.date <= t).sort((x, y) => y.date - x.date);
  if (before[0]) return before[0].ranks;
  // Playoff games come after the last poll (the final one is out before the bracket), so look further back.
  for (let w = week - 2; w >= Math.max(1, week - 6); w--) {
    const pl = await weekPoll(season, w, pid);
    if (pl.ranks.size && pl.date && pl.date <= t) return pl.ranks;
  }
  return new Map();
}
export async function divisionRanks(season, week, gameDate) {
  if (!season || !week) return new Map();
  const maps = await Promise.all([20, 11, 12].map((pid) => pollBefore(season, week, pid, gameDate)));
  return new Map(maps.flatMap((m) => [...m]));
}
const POLL_NAME = { 20: 'FCS Coaches Poll', 11: 'D-II Coaches Poll', 12: 'D-III Coaches Poll' };
// Ranks for a below-FBS team's schedule: { byGame: { gameId: { teamId: rank } }, own, note }. Loaded after the schedule shows.
export async function getSchedulePollRanks(lg, info) {
  if (!info) return null;
  let pid = info.pollId;
  if (!pid) { // ESPN did not say which division: find the team in the division standings (slow, so only then)
    pid = stash.get(`fr.div.${info.teamId}`);
    if (!pid) {
      try { const me = (await getDivisionTeams(lg)).find((x) => String(x.id) === info.teamId); pid = { FCS: 20, 'D-II': 11, 'D-III': 12 }[me?.div] || null; } catch { /* unknown */ }
      if (pid) stash.set(`fr.div.${info.teamId}`, pid); // a school's division rarely changes
    }
  }
  if (!pid) return null;
  const games = Object.entries(info.weeks).filter(([, w]) => w);
  const byGame = {};
  let got = 0;
  await Promise.all(games.map(async ([gid, w]) => {
    const pl = await pollBefore(info.season, w, pid, info.dates?.[gid]);
    if (pl.size) { byGame[gid] = Object.fromEntries(pl); got++; }
  }));
  // This team's own rank: the newest poll out now.
  const maxW = Math.max(0, ...games.map(([, w]) => w));
  const own = maxW ? (await pollBefore(info.season, maxW, pid, new Date().toISOString())).get(info.teamId) || null : null;
  return { byGame, own, note: { name: POLL_NAME[pid], weeks: got, asked: games.length } };
}
// FBS team ids, so a division-poll rank never sits beside an AP rank (an FCS #18 at FBS #24 reads like one poll).
let fbsMemo = null;
function fbsIds() {
  if (!fbsMemo) {
    const saved = stash.get('fr.fbsids');
    fbsMemo = saved && Date.now() - saved.at < 30 * 864e5 ? Promise.resolve(new Set(saved.ids))
      : get(`https://sports.core.api.espn.com/v2/sports/football/leagues/college-football/seasons/${new Date().getFullYear() - (new Date().getMonth() < 6 ? 1 : 0)}/types/2/groups/80/teams?limit=300`).then((d) => {
        const ids = (d.items || []).map((x) => String(x.$ref || '').split('/teams/')[1]?.split('?')[0]).filter(Boolean);
        if (ids.length > 100) stash.set('fr.fbsids', { at: Date.now(), ids });
        return new Set(ids);
      }).catch(() => null);
  }
  return fbsMemo;
}
// Fill in division-poll ranks on games between two teams below FBS.
async function addDivisionRanks(games, season, week) {
  const ranked = (r) => !!r && r <= 25; // (a blank rank must not pass as ranked: null <= 25 is true)
  if (!games.some((g) => !ranked(g.away.rank) || !ranked(g.home.rank))) return;
  // The week's earliest kickoff decides which poll was out (all of a week's games come after its poll).
  const first = games.map((g) => g.date).filter(Boolean).sort()[0];
  const [ranks, fbs] = await Promise.all([divisionRanks(season, week, first), fbsIds()]);
  if (!fbs) return; // can't tell who's FBS: leave the feed's ranks alone
  for (const g of games) {
    if (fbs.has(String(g.away.id)) || fbs.has(String(g.home.id))) continue;
    for (const sd of [g.away, g.home]) if (!ranked(sd.rank) && ranks.get(String(sd.id))) sd.rank = ranks.get(String(sd.id));
  }
}
// A football league's week for Headliners: wantDone asks for the latest week that has been played (results), otherwise
// the week with games still to come. ESPN's default week flips on its own schedule, so step one week either way when needed.
export async function getFootballSlate(lg, wantDone) {
  const sb = await getScoreboard(lg);
  const cur = sb.current || {};
  const all = sb.games;
  const allPre = all.length && all.every((g) => g.state === 'pre');
  const allDone = all.length && all.every((g) => g.state === 'final' || g.state === 'off');
  const i = (sb.weeks || []).findIndex((w) => w.week === cur.week && w.type === cur.type);
  const step = async (d) => { const w = i >= 0 ? sb.weeks[i + d] : null; return w ? getScoreboard(lg, null, { week: w.week, type: w.type, year: sb.year || undefined }) : null; };
  if (wantDone && allPre) return (await step(-1)) || sb;
  if (!wantDone && allDone) return (await step(1)) || sb;
  return sb;
}
// ESPN's list of days with games this season (regular season and postseason as scheduled so far), as 'YYYY-MM-DD'.
const gameDaysMemo = new Map();
function gameDays(lg) {
  const L = LEAGUE[lg];
  const hit = gameDaysMemo.get(lg);
  if (hit && Date.now() - hit.at < 3600000) return hit.p; // a new postseason day can turn up: re-read hourly
  const p = get(`https://sports.core.api.espn.com/v2/sports/${L.sport}/leagues/${L.slug}/calendar/ondays`)
    .then((d) => [...new Set((d?.eventDate?.dates || []).map((x) => String(x).slice(0, 10)))].sort());
  gameDaysMemo.set(lg, { p, at: Date.now() });
  p.catch(() => gameDaysMemo.delete(lg));
  return p;
}
// UFC: one ESPN "event" is a whole card with a competition per bout. Each bout becomes a game, with the fighters standing in
// for the teams, so the score rows, the ticker and the day views need nothing special. Prelims come first in the feed; the
// main event is last, and we flip it so the headliner sits on top.
const fightWord = (t) => {
  const m = /(?:winner|won by)\s+(.+)$/i.exec(t) || /^(?:unofficial |official )?(.*)$/i.exec(t);
  const w = cleanText(m?.[1] || '').replace(/\s*\(.*$/, '');
  return /^(kotko|ko|tko|ko\/tko)$/i.test(w) ? 'KO/TKO' : w; // the feed spells KO/TKO "Kotko"
};
// The red corner is listed first, the blue corner second.
export const CORNER = { red: '#E8423F', blue: '#3D7FE6' };
function fighter(c, lg, color) {
  const a = c?.athlete || {};
  const full = a.displayName || a.fullName || 'TBD';
  const last = String(full).trim().split(/\s+/).slice(-1)[0] || full;
  return {
    id: String(c?.id ?? ''), lg, name: a.shortName || full, full,
    abbr: last.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().slice(0, 4),
    color, color2: null,
    flag: flagEmoji((/countries\/\d+\/(\w+)\./.exec(a.flag?.href || '') || [])[1]), country: a.flag?.alt || '',
    score: '', record: (c?.records || []).find((r) => r.name === 'overall')?.summary || c?.records?.[0]?.summary || '',
    winner: c?.winner === true, rank: null, lines: [],
  };
}
export function normBouts(ev, lg) {
  const comps = ev?.competitions || [];
  const out = comps.map((comp, i) => {
    const cs = [...(comp.competitors || [])].sort((x, y) => (x.order || 0) - (y.order || 0));
    const st = comp.status || {}, type = st.type || {};
    let state = type.state === 'in' ? 'live' : type.state === 'post' ? 'final' : 'pre';
    if (OFF.test(String(type.name || ''))) state = 'off';
    const det = (comp.details || []).map((d) => String(d.type?.text || ''));
    const res = det.find((t) => /winner|draw|no contest/i.test(t)) || '';
    let method = /draw/i.test(res) ? 'Draw' : /no contest/i.test(res) ? 'No contest' : fightWord(res);
    if (state === 'final' && !method && st.result?.displayName) method = cleanText(st.result.displayName);
    const rounds = Number(comp.format?.regulation?.periods) || 3;
    const place = comps.length - 1 - i; // 0 = main event
    const tag = place === 0 ? 'Main Event' : place === 1 ? 'Co-Main' : '';
    const weight = String(comp.type?.text || comp.type?.abbreviation || '').replace(/^W\s+/, "Women's ");
    const rd = st.period ? `R${st.period}` : '';
    // Short enough for a score row: "Decision", "KO/TKO R2", "Sub R1". The exact time is on the fight page.
    const when = state === 'final' ? (/decision/i.test(method) ? 'Decision' : [/submission/i.test(method) ? 'Sub' : method, method ? rd : ''].filter(Boolean).join(' ')) : '';
    const away = fighter(cs[0], lg, CORNER.red), home = fighter(cs[1], lg, CORNER.blue);
    if (state === 'final') { if (away.winner) away.score = 'W'; if (home.winner) home.score = 'W'; }
    return {
      id: `${ev.id}-${comp.id}`, lg, date: comp.date || ev.date || null, state,
      statusText: state === 'final' ? 'Final' : state === 'live' ? [rd, st.displayClock].filter(Boolean).join(' ') || 'Live' : cleanText(type.shortDetail || type.description || ''),
      tbd: state === 'pre' && comp.timeValid === false,
      period: st.period || 0, clock: st.displayClock || '', home, away,
      note: [tag, weight].filter(Boolean).join(' · '), tv: normTv(comp), neutral: true, timeouts: null,
      fight: { how: when, event: evName(ev.name), shortName: evName(ev.shortName), evId: String(ev.id), boutId: String(comp.id), weight, rounds, method, place, total: comps.length, venue: comp.venue?.fullName || ev.venues?.[0]?.fullName || '', city: [comp.venue?.address?.city || ev.venues?.[0]?.address?.city, comp.venue?.address?.state || comp.venue?.address?.country || ev.venues?.[0]?.address?.country].filter(Boolean).join(', ') },
    };
  }).filter((g) => g.away.id && g.home.id);
  return out.reverse();
}
async function fightBoard(lg, day) {
  const L = LEAGUE[lg];
  const data = await get(url(SITE, lg, '/scoreboard', day ? { dates: day } : {}));
  const games = (data.events || []).flatMap((e) => normBouts(e, lg));
  let dates = null;
  try { dates = await gameDays(lg); } catch { /* the calendar below */ }
  if (!dates?.length) dates = (data.leagues?.[0]?.calendar || []).map((x) => String(x.startDate || x).slice(0, 10)).filter((d) => /^\d{4}-/.test(d));
  const feedDay = data.day?.date || null;
  if (feedDay && !day && games.length && !dates.includes(feedDay)) dates = [...dates, feedDay].sort();
  const yr = Number(data.season?.year || data.leagues?.[0]?.season?.year) || null;
  return { lg, games, season: data.leagues?.[0]?.season?.type?.name || '', year: yr, weeks: null, dates, current: { day: feedDay } };
}
// Country flags as emoji. ESPN codes countries the Olympic way (BRA, CHI, NGR); emoji flags want ISO letters.
const IOC = { BRA: 'BR', USA: 'US', CHI: 'CL', NGR: 'NG', RUS: 'RU', KGZ: 'KG', MEX: 'MX', CAN: 'CA', ENG: 'GB', GBR: 'GB', SCO: 'GB', WAL: 'GB', NIR: 'GB', IRL: 'IE', AUS: 'AU', NZL: 'NZ', POL: 'PL', CHN: 'CN', JPN: 'JP', KOR: 'KR', KAZ: 'KZ', UZB: 'UZ', TJK: 'TJ', TKM: 'TM', GEO: 'GE', ARM: 'AM', AZE: 'AZ', UKR: 'UA', BLR: 'BY', MDA: 'MD', ROU: 'RO', BUL: 'BG', SRB: 'RS', CRO: 'HR', BIH: 'BA', SLO: 'SI', CZE: 'CZ', SVK: 'SK', GER: 'DE', FRA: 'FR', ESP: 'ES', POR: 'PT', ITA: 'IT', NED: 'NL', BEL: 'BE', SUI: 'CH', AUT: 'AT', SWE: 'SE', NOR: 'NO', DEN: 'DK', FIN: 'FI', ISL: 'IS', LTU: 'LT', LAT: 'LV', EST: 'EE', TUR: 'TR', IRI: 'IR', IRN: 'IR', IRQ: 'IQ', ISR: 'IL', KSA: 'SA', UAE: 'AE', EGY: 'EG', MAR: 'MA', ALG: 'DZ', TUN: 'TN', RSA: 'ZA', CMR: 'CM', COD: 'CD', CGO: 'CG', GHA: 'GH', SEN: 'SN', ANG: 'AO', ARG: 'AR', PER: 'PE', COL: 'CO', VEN: 'VE', ECU: 'EC', URU: 'UY', PAR: 'PY', BOL: 'BO', CUB: 'CU', DOM: 'DO', PUR: 'PR', JAM: 'JM', HAI: 'HT', PAN: 'PA', CRC: 'CR', GUA: 'GT', HON: 'HN', ESA: 'SV', NCA: 'NI', PHI: 'PH', THA: 'TH', VIE: 'VN', INA: 'ID', MAS: 'MY', SGP: 'SG', IND: 'IN', PAK: 'PK', AFG: 'AF', MGL: 'MN', TPE: 'TW', HKG: 'HK', GRE: 'GR', CYP: 'CY', ALB: 'AL', MKD: 'MK', MNE: 'ME', HUN: 'HU', LUX: 'LU', NIG: 'NE', ZIM: 'ZW', KEN: 'KE', ETH: 'ET', UGA: 'UG', SUR: 'SR', GUY: 'GY', TTO: 'TT', BAH: 'BS', FIJ: 'FJ', SAM: 'WS', TGA: 'TO', KOS: 'XK', LBN: 'LB', JOR: 'JO', SYR: 'SY', BRN: 'BH', QAT: 'QA', KUW: 'KW' };
export const flagEmoji = (code) => { const iso = IOC[String(code || '').toUpperCase()]; return iso ? String.fromCodePoint(...[...iso].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : ''; };
const fighterMemo = new Map(); // id -> { at, p }
const https = (u) => String(u || '').replace(/^http:/, 'https:');
// One fighter's tale of the tape: body, home country, gym, how they win, and their career striking and grappling rates.
// One bout from a fighter's event log, from their side: opponent, result, how it ended, and the card. Null if it won't load.
async function boutRow(it, id) {
  try {
    const c = await get(https(it.competition.$ref));
    const me = (c.competitors || []).find((k) => String(k.id) === String(id));
    const op = (c.competitors || []).find((k) => String(k.id) !== String(id));
    const [oa, st, ev] = await Promise.all([
      op?.athlete?.$ref ? get(https(op.athlete.$ref)).catch(() => ({})) : {},
      c.status?.$ref ? get(https(c.status.$ref)).catch(() => ({})) : {},
      it.event?.$ref ? get(https(it.event.$ref)).catch(() => ({})) : {},
    ]);
    const full = oa.displayName || oa.fullName || 'Opponent';
    const last = String(full).trim().split(/\s+/).slice(-1)[0];
    const res = st.result || {};
    const dec = /decision/i.test(res.name || '');
    // Short enough for the row: "Sub R2", "S Dec", "KO R1". The detail in parentheses (Anaconda Choke) goes on the line under.
    const raw = cleanText(res.shortDisplayName || res.displayName || '');
    const detail = (/\(([^)]+)\)/.exec(raw) || [])[1] || '';
    const base = raw.replace(/\s*\(.*\)\s*/, '').trim();
    const how = /submission/i.test(base) ? 'Sub' : /split/i.test(base) ? 'S Dec' : /majority/i.test(base) ? 'M Dec' : /unanimous/i.test(base) ? 'U Dec' : /^decision$/i.test(base) ? 'Dec' : /^ko\/tko$|^kotko$/i.test(base) ? 'KO/TKO' : base;
    const evId = (/events\/(\d+)/.exec(it.event.$ref) || [])[1];
    return {
      id: /\/leagues\/ufc\//.test(it.event.$ref) && evId ? `${evId}-${c.id}` : '', date: c.date || null,
      opp: { id: String(op?.id || ''), name: full, full, abbr: last.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().slice(0, 4), color: teamColor(null, null, full + 'ufc') },
      upcoming: !!it.upcoming,
      result: it.upcoming ? '' : me?.winner === true ? 'W' : op?.winner === true ? 'L' : 'D',
      how: [how, how && !dec && st.period ? `R${st.period}` : ''].filter(Boolean).join(' '),
      event: evName(ev.shortName || ev.name), detail: detail && !/^(punches?|strikes?)$/i.test(detail) ? detail : '',
    };
  } catch { return null; }
}
// Every fight on record, newest first, in batches: onBatch(rowsSoFar) after each batch so a page can fill in as it goes.
const historyMemo = new Map(); // id -> { at, rows, done }
export async function getFightHistory(id, onBatch) {
  const hit = historyMemo.get(id);
  if (hit?.done && Date.now() - hit.at < 1800000) { onBatch?.(hit.rows); return hit.rows; }
  const log = await get(`https://sports.core.api.espn.com/v2/sports/mma/athletes/${id}/eventlog?limit=200`);
  const items = (log.events?.items || []).filter((it) => it.played && it.competition?.$ref);
  const rows = [];
  for (let i = 0; i < items.length; i += 8) {
    rows.push(...(await Promise.all(items.slice(i, i + 8).map((it) => boutRow(it, id)))).filter(Boolean));
    onBatch?.([...rows]);
  }
  historyMemo.set(id, { at: Date.now(), rows, done: true });
  return rows;
}
// n: how many past fights to look up (5 for a matchup preview, more for the fighter's own page, which also gets the next fight).
export function getFighter(id, n = 5, withNext = false) {
  const key = `${id}:${n}:${withNext ? 1 : 0}`;
  const hit = fighterMemo.get(key);
  if (hit && Date.now() - hit.at < 600000) return hit.p;
  const p = (async () => {
    const [a, st, log] = await Promise.allSettled([
      get(`${COMMON}/mma/ufc/athletes/${id}`),
      get(`https://sports.core.api.espn.com/v2/sports/mma/athletes/${id}/statistics`),
      get(`https://sports.core.api.espn.com/v2/sports/mma/athletes/${id}/eventlog`),
    ]);
    const x = a.status === 'fulfilled' ? a.value.athlete || {} : {};
    const sum = Object.fromEntries((x.statsSummary?.statistics || []).map((v) => [v.name, String(v.displayValue || '')]));
    const first = (v) => parseInt(String(v || '').split('-')[0], 10);
    const wins = first(sum['wins-losses-draws']), tko = first(sum['tkos-tkoLosses']), sub = first(sum['submissions-submissionLosses']);
    const winBy = wins > 0 && Number.isFinite(tko) && Number.isFinite(sub) ? { ko: tko / wins, sub: sub / wins, dec: Math.max(0, wins - tko - sub) / wins } : null;
    // Counts of each way they've won and lost: "10-5" is 10 (T)KO wins and 5 (T)KO losses.
    const second = (v) => parseInt(String(v || '').split('-')[1], 10);
    const losses = second(sum['wins-losses-draws']);
    const tkoL = second(sum['tkos-tkoLosses']), subL = second(sum['submissions-submissionLosses']);
    const methods = Number.isFinite(wins) && Number.isFinite(tko) && Number.isFinite(sub) ? {
      wins: { ko: tko, sub, dec: Math.max(0, wins - tko - sub), all: wins },
      losses: Number.isFinite(losses) && Number.isFinite(tkoL) && Number.isFinite(subL) ? { ko: tkoL, sub: subL, dec: Math.max(0, losses - tkoL - subL), all: losses } : null,
    } : null;
    const g = Object.fromEntries((st.status === 'fulfilled' ? st.value.splits?.categories || [] : []).flatMap((c) => c.stats || []).map((v) => [v.name, Number(v.value)]));
    const num = (k) => (Number.isFinite(g[k]) ? g[k] : null);
    // Last five fights, newest first: opponent, result, how it ended, and the card.
    let last5 = [];
    try {
      const items = log.status === 'fulfilled' ? log.value.events?.items || [] : [];
      const done = items.filter((it) => it.played && it.competition?.$ref).slice(0, n);
      if (withNext) { const nx = items.find((it) => !it.played && it.competition?.$ref); if (nx) done.unshift({ ...nx, upcoming: true }); }
      last5 = (await Promise.all(done.map((it) => boutRow(it, id)))).filter(Boolean);
    } catch { /* no history */ }
    const next = last5[0]?.upcoming ? last5.shift() : null;
    const last = last5[0] ? ({ W: 'Win', L: 'Loss', D: 'Draw' })[last5[0].result] : null;
    const code = x.citizenshipCountry?.abbreviation || '';
    return {
      id: String(id), nick: cleanText(x.nickname || ''), age: x.age || null, full: x.displayName || x.fullName || '', weightClass: x.weightClass?.text || '', next, methods,
      height: x.displayHeight || '', weight: x.displayWeight || '', reach: x.displayReach || '', stance: x.stance?.text || '', style: cleanText(x.displayFightingStyle || ''),
      gym: cleanText(x.association?.name || ''), country: x.citizenship || x.flag?.alt || '', flag: flagEmoji(code),
      record: sum['wins-losses-draws'] || '', winBy, last, last5,
      slpm: num('strikeLPM'), sacc: num('strikeAccuracy'), td: num('takedownAvg'), tdacc: num('takedownAccuracy'), subavg: num('submissionAvg'),
    };
  })();
  fighterMemo.set(key, { at: Date.now(), p });
  p.catch(() => fighterMemo.delete(key));
  return p;
}
// One card's raw event from the scoreboard. The scoreboard ignores an event id, so read the card's day (or the day before:
// late cards start after midnight in UTC). start: the card's start time, when the caller already knows it.
async function cardEvent(evId, start) {
  let t = Date.parse(start || '');
  if (!Number.isFinite(t)) {
    const core = await get(`https://sports.core.api.espn.com/v2/sports/mma/leagues/ufc/events/${evId}`);
    t = Date.parse(core.date || '');
  }
  if (!Number.isFinite(t)) throw new FeedError('That card is not in the feed.', 404);
  const dayOf = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`; };
  for (const ms of [t, t - 864e5, t + 864e5]) {
    const data = await get(url(SITE, 'ufc', '/scoreboard', { dates: dayOf(ms) }));
    const ev = (data.events || []).find((e) => String(e.id) === String(evId));
    if (ev) return ev;
  }
  throw new FeedError('That card is not in the feed.', 404);
}
// This year's UFC cards, in order: { id, name, short, start, end }.
// Card names as we show them: "Dana White's Contender Series" is just "Contender Series".
export const evName = (t) => cleanText(t || '').replace(/^Dana White['’]s\s+/i, '');
const calEvents = (cal) => cal.map((c) => {
  const name = evName(c.label);
  const head = name.split(':')[0].trim();
  return { id: (/events\/(\d+)/.exec(c.event?.$ref || '') || [])[1], name, short: /fight night/i.test(head) ? 'Fight Night' : head.replace(/^UFC\s*/i, 'UFC '), start: c.startDate || null, end: c.endDate || null };
});
const byStart = (list) => { const seen = new Set(); return list.filter((e) => e.id && !seen.has(e.id) && seen.add(e.id)).sort((a, b) => String(a.start).localeCompare(String(b.start))); };
// UFC cards in order: { id, name, short, start, end }. No year: this season and next. A year: that season's cards.
export async function getFightEvents(year) {
  if (year) return byStart(calEvents((await get(url(SITE, 'ufc', '/scoreboard', { dates: String(year) }))).leagues?.[0]?.calendar || []));
  const data = await get(url(SITE, 'ufc', '/scoreboard'));
  const yr = Number(data.season?.year || data.leagues?.[0]?.season?.year) || new Date().getFullYear();
  // Last season's cards too (ESPN rolls the UFC season over as soon as its last card is done) and next season's.
  const other = await Promise.all([yr - 1, yr + 1].map((y) => get(url(SITE, 'ufc', '/scoreboard', { dates: String(y) })).then((d) => d.leagues?.[0]?.calendar || [], () => [])));
  return byStart(calEvents([...other[0], ...(data.leagues?.[0]?.calendar || []), ...other[1]]));
}
// One whole card: every bout, main event first.
export async function getFightCard(evId, start) {
  const ev = await cardEvent(evId, start);
  const bouts = normBouts(ev, 'ufc');
  return { id: String(evId), name: evName(ev.name), short: evName(ev.shortName), date: ev.date || null, venue: bouts[0]?.fight.venue || '', city: bouts[0]?.fight.city || '', tv: bouts.find((b) => b.tv?.national?.length)?.tv.national[0] || '', games: bouts };
}
export async function getFight(id) {
  const [evId, boutId] = String(id).split('-');
  const ev = await cardEvent(evId);
  const bouts = normBouts(ev, 'ufc');
  const game = bouts.find((g) => g.fight.boutId === boutId);
  if (!game) throw new FeedError('That fight is not on the card.', 404);
  // Judges' cards, when the feed has them: one score per round per fighter.
  const raw = (ev.competitions || []).find((c) => String(c.id) === boutId);
  // In corner order (red, then blue), to match the sides of the page; the feed doesn't keep that order.
  const corner = [game.away.id, game.home.id];
  const cards = [...(raw?.competitors || [])].sort((x, y) => corner.indexOf(String(x.id)) - corner.indexOf(String(y.id))).map((c) => ({ id: String(c.id), total: c.linescores?.[0]?.displayValue || '', rounds: (c.linescores?.[0]?.linescores || []).map((x) => String(x.displayValue)) }));
  // The fight's own numbers, once it has started: strikes, takedowns, control. The feed only has them for the whole fight.
  let stats = null;
  if (game.state !== 'pre') {
    const one = async (aid) => {
      const r = await get(`https://sports.core.api.espn.com/v2/sports/mma/leagues/ufc/events/${evId}/competitions/${boutId}/competitors/${aid}/statistics`);
      const v = Object.fromEntries((r.splits?.categories || []).flatMap((c) => c.stats || []).map((x) => [x.name, x]));
      const n = (k) => Number(v[k]?.value) || 0;
      const sum = (ks) => ks.reduce((t, k) => t + n(k), 0);
      const secs = String(v.timeInControl?.displayValue || '0:00').split(':').reduce((t, x) => t * 60 + (parseInt(x, 10) || 0), 0);
      return {
        kd: n('knockDowns'), sig: [n('sigStrikesLanded'), n('sigStrikesAttempted')], tot: [n('totalStrikesLanded'), n('totalStrikesAttempted')],
        td: [n('takedownsLanded'), n('takedownsAttempted')], sub: n('submissions'), rev: n('reversals'), ctrl: secs, ctrlTxt: v.timeInControl?.displayValue || '0:00',
        head: sum(['sigDistanceHeadStrikesLanded', 'sigClinchHeadStrikesLanded', 'sigGroundHeadStrikesLanded']),
        body: sum(['sigDistanceBodyStrikesLanded', 'sigClinchBodyStrikesLanded', 'sigGroundBodyStrikesLanded']),
        leg: sum(['sigDistanceLegStrikesLanded', 'sigClinchLegStrikesLanded', 'sigGroundLegStrikesLanded']),
        dist: sum(['sigDistanceHeadStrikesLanded', 'sigDistanceBodyStrikesLanded', 'sigDistanceLegStrikesLanded']),
        clinch: sum(['sigClinchHeadStrikesLanded', 'sigClinchBodyStrikesLanded', 'sigClinchLegStrikesLanded']),
        ground: sum(['sigGroundHeadStrikesLanded', 'sigGroundBodyStrikesLanded', 'sigGroundLegStrikesLanded']),
      };
    };
    try { const [x, y] = await Promise.all([one(game.away.id), one(game.home.id)]); if (x.tot[1] + y.tot[1] + x.td[1] + y.td[1] > 0) stats = [x, y]; } catch { /* no stats yet */ }
  }
  return { game, card: bouts, cards, stats, event: { id: evId, name: evName(ev.name), date: ev.date || null } };
}
// div: a college division other than the top one (college football: 'fcs', 'd2', 'd3'), whose own scoreboard to read.
export async function getScoreboard(lg, day, week, div) {
  const L = LEAGUE[lg];
  if (L.fight) return fightBoard(lg, day);
  const wk = week ? { week: String(week.week), seasontype: String(week.type), ...(week.year ? { dates: String(week.year) } : {}) } : {};
  const dg = div ? (DIVISIONS[lg] || []).find((d) => d.id === div)?.groups?.[0] : null;
  const data = await get(url(SITE, lg, '/scoreboard', { ...(L.params || {}), ...(dg ? { groups: dg } : {}), ...(day ? { dates: day } : {}), ...wk }));
  const games = (data.events || []).map((e) => normEvent(e, lg)).filter((g) => g.id && g.home.id && g.away.id && !g.ghost);
  const Lg = data.leagues?.[0] || {};
  const cal = Lg.calendar || [];
  // Football's calendar is weeks; everyone else's is the list of dates that have games (used for the calendar dots).
  const weeks = Lg.calendarType === 'list' ? cal.flatMap((t) => (t.entries || []).map((e) => ({ week: Number(e.value), type: Number(t.value), label: cleanText(e.label || ''), detail: cleanText(e.detail || ''), start: e.startDate, end: e.endDate })))
    .filter((w) => w.week && w.type !== 4 && (w.type !== 1 || L.sport === 'football' && !L.college)) : null;
  // The days that have games, for the calendar's dots. The scoreboard's own calendar can't be trusted for that (MLB's lists
  // two dozen days all season, then every day into November once it's over), so ask ESPN's list of days with games.
  let dates = Lg.calendarType === 'day' ? cal.map((x) => String(x).slice(0, 10)) : null;
  if (dates) { try { const on = await gameDays(lg); if (on.length) dates = on; } catch { /* keep the scoreboard's list */ } }
  const feedDay = data.day?.date || null;
  if (dates && feedDay && !day && (data.events || []).length && !dates.includes(feedDay)) dates = [...dates, feedDay].sort();
  if (lg === 'cfb' && Number(data.season?.type) === 2) { try { await addDivisionRanks(games, Number(data.season?.year), Number(data.week?.number)); } catch { /* ranks stay as the feed had them */ } }
  return {
    lg, games, season: Lg.season?.type?.name || '',
    year: Number(data.season?.year || Lg.season?.year) || null,
    weeks, dates,
    current: weeks ? { week: Number(data.week?.number) || null, type: Number(data.season?.type) || null } : { day: data.day?.date || null },
  };
}

// A pro tournament played on scattered days (MLS): read each playoff day once (finished days are kept), tag each game with
// its round from the feed's season label, and seed teams from the conference standings.
const bracketDays = new Map(); // 'lg:YYYYMMDD' -> { at, games }
async function dayBracket(t) {
  const now = new Date(), y = now.getFullYear() - (now.getMonth() < 6 ? 1 : 0);
  const from = `${y}${String(t.on[0][0]).padStart(2, '0')}${String(t.on[0][1]).padStart(2, '0')}`;
  const today = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  let days = [];
  try { days = (await gameDays(t.lg)).map((d) => d.replace(/-/g, '')).filter((d) => d >= from); } catch { /* today only */ }
  if (!days.includes(today)) days.push(today);
  const L = LEAGUE[t.lg];
  const read = async (d) => {
    const k = `${t.lg}:${d}`, hit = bracketDays.get(k);
    const settled = d < today && hit && hit.games.every((g) => g.state !== 'live');
    if (hit && (settled || Date.now() - hit.at < 20000)) return hit.games;
    const data = await get(url(SITE, t.lg, '/scoreboard', { ...(L.params || {}), dates: d }));
    const games = (data.events || []).map((e) => {
      const g = normEvent(e, t.lg);
      const label = String(e.season?.slug || '').replace(/-{2,}/g, ' - ').replace(/-/g, ' ');
      return { ...g, seriesNote: g.note, note: label };
    }).filter((g) => g.id && !g.ghost && t.match.test(g.note));
    bracketDays.set(k, { at: Date.now(), games });
    return games;
  };
  const res = await Promise.allSettled(days.map(read));
  if (res.every((r) => r.status === 'rejected')) throw res[0].reason;
  const games = res.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  // Seeds: each team's place in its conference table, among the conferences named in t.seeded.
  const seeds = {};
  try {
    const st = await get(url(V2, t.lg, '/standings'));
    for (const c of st.children || []) {
      const grp = t.seeded.find((x) => new RegExp(x, 'i').test(c.name || ''));
      if (!grp) continue;
      for (const e of c.standings?.entries || []) {
        const n = Number((e.stats || []).find((x) => x.name === 'playoffSeed' || x.name === 'rank')?.value);
        if (e.team?.abbreviation && n) seeds[e.team.abbreviation] = { seed: n, group: grp };
      }
    }
  } catch { /* no seeds: the bracket still links by team */ }
  return buildBracket(t, games, { seeds });
}

// Pro playoffs for a season. NFL: the playoff weeks of that season's scoreboard. NBA, NHL, MLB: every team's postseason
// schedule (the scoreboards only go a day at a time). Seeds from that season's standings.
async function proBracket(t, season) {
  const L = LEAGUE[t.lg];
  let games = [];
  if (t.lg === 'nfl') {
    const res = await Promise.allSettled([1, 2, 3, 4, 5].map((w) => get(url(SITE, t.lg, '/scoreboard', { seasontype: '3', week: String(w), dates: String(season) }))));
    games = res.flatMap((r) => (r.status === 'fulfilled' ? r.value.events || [] : [])).map((e) => normEvent(e, t.lg));
  } else {
    // Today's teams, plus that season's (a franchise that's since moved or folded has its own id).
    const ids = new Set((await listTeams(t.lg)).map((tm) => String(tm.id)));
    try {
      const st0 = await get(url(V2, t.lg, '/standings', { season: String(season) }));
      const walk0 = (n) => { for (const e of n.standings?.entries || []) if (e.team?.id) ids.add(String(e.team.id)); (n.children || []).forEach(walk0); };
      walk0(st0);
    } catch { /* today's teams */ }
    const teams = [...ids].map((id) => ({ id }));
    const res = await Promise.allSettled(teams.map((tm) => get(url(SITE, t.lg, `/teams/${encodeURIComponent(tm.id)}/schedule`, { season: String(season), seasontype: '3' }))));
    const seen = new Set();
    for (const r of res) if (r.status === 'fulfilled') for (const e of r.value.events || []) { const g = normEvent(e, t.lg); if (g.id && !seen.has(g.id)) { seen.add(g.id); games.push(g); } }
  }
  games = games.filter((g) => g.id && !g.ghost && !/pro bowl|all-?star/i.test(g.note || '') && !/^(afc|nfc)$/i.test(g.away.abbr || ''));
  // Seeds, and each team's conference (league) for labeling the bracket's halves.
  const seeds = {}, groups = {}, recs = {};
  try {
    const st = await get(url(V2, t.lg, '/standings', { season: String(season) }));
    const walk = (n, grp) => {
      for (const e of n.standings?.entries || []) {
        const v = Number((e.stats || []).find((x) => x.name === 'playoffSeed')?.value);
        if (e.team?.abbreviation) { if (v > 0) seeds[e.team.abbreviation] = v; if (grp) groups[e.team.abbreviation] = grp; const sv = (k) => Number((e.stats || []).find((x) => x.name === k)?.value); recs[e.team.abbreviation] = { pct: sv('winPercent') || 0, pd: sv('pointDifferential') || 0 }; }
      }
      (n.children || []).forEach((c) => walk(c, grp || t.seeded.find((x) => new RegExp(`\\b${x}`, 'i').test(c.name || '') || new RegExp(`^${x}`, 'i').test(c.abbreviation || ''))));
    };
    walk(st, null);
  } catch { /* no seeds */ }
  if (t.lg === 'nfl') nflSeeds(games, seeds, groups, recs);
  const pr = proRounds(t, games);
  return buildBracket(pr.t, pr.games, { plainSeeds: seeds, groups });
}
// Older NFL standings carry a division finish where the playoff seed belongs (a 2 for the Saints, a 1 for the Panthers). When the seeds the
// feed gave don't run 1..N in each conference, work them out from the games: the teams that had a bye or hosted a wild-card game won
// their divisions (seeded 1-4 by record, then point differential), the wild-card visitors take what's left, again by record.
function nflSeeds(games, seeds, groups, recs) {
  const wc = games.filter((g) => /wild card/i.test(g.note || '') && g.away?.abbr && g.home?.abbr);
  const div = games.filter((g) => /divisional/i.test(g.note || '') && g.away?.abbr && g.home?.abbr);
  if (!wc.length || !div.length) return;
  const confs = new Set(Object.values(groups));
  const next = {};
  let ok = true;
  for (const cf of confs) {
    const inWc = wc.filter((g) => groups[g.home.abbr] === cf), inDiv = div.filter((g) => groups[g.home.abbr] === cf);
    const wcTeams = new Set(inWc.flatMap((g) => [g.home.abbr, g.away.abbr]));
    const byes = [...new Set(inDiv.flatMap((g) => [g.home.abbr, g.away.abbr]))].filter((a) => !wcTeams.has(a));
    const winners = [...byes, ...inWc.map((g) => g.home.abbr)], wilds = inWc.map((g) => g.away.abbr);
    const key = (a) => (recs[a]?.pct || 0) * 1e6 + (recs[a]?.pd || 0);
    const order = [...winners.sort((a, b) => key(b) - key(a)), ...wilds.sort((a, b) => key(b) - key(a))];
    const have = order.map((a) => seeds[a]);
    if (new Set(have).size === order.length && have.every((v) => v >= 1 && v <= order.length)) continue; // the feed's own seeds already are 1..N in this conference: keep them
    if (order.length < 4) { ok = false; break; }
    order.forEach((a, i) => { next[a] = i + 1; });
  }
  if (ok) Object.assign(seeds, next);
}
// March: every postseason game from mid-March into April, a day at a time (one read per league and day serves the NCAA
// tournament and the NIT or WBIT alike; days already played are kept). Then this tournament's games by note, rounds
// from the results, regions from the notes.
const madDays = new Map(); // 'lg:YYYYMMDD' -> { at, games }
async function madnessBracket(t, season, past) {
  const now = new Date();
  const ymd = (x) => `${x.getUTCFullYear()}${String(x.getUTCMonth() + 1).padStart(2, '0')}${String(x.getUTCDate()).padStart(2, '0')}`;
  const today = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const days = [];
  const sp = t.span; // a tournament that isn't March's: its own stretch of days, and whether its games are regular-season ones (the NBA Cup)
  const lim = sp?.ahead && !past ? ymd(new Date(now.getTime() + sp.ahead * 864e5)) : today; // the NBA Cup also reads the week ahead, so the title game shows its matchup before it's played
  const [fm, fd] = sp ? sp.from : [3, 10], [tm, td] = sp ? sp.to : [4, 10], y0 = season + (sp?.shift || 0);
  for (let x = new Date(Date.UTC(y0, fm - 1, fd)); x <= new Date(Date.UTC(y0, tm - 1, td)); x = new Date(x.getTime() + 864e5)) { const d = ymd(x); if (d <= lim) days.push(d); }
  const L = LEAGUE[t.lg];
  const read = async (d) => {
    const k = `${t.lg}:${sp ? t.id + ':' : ''}${d}`, hit = madDays.get(k);
    const settled = d < today && hit && hit.games.every((g) => g.state !== 'live');
    if (hit && (settled || Date.now() - hit.at < 20000)) return hit.games;
    const data = await get(url(SITE, t.lg, '/scoreboard', { ...(L.params || {}), dates: d }));
    const games = (data.events || []).filter((e) => sp?.anyType || Number(e.season?.type) === 3).map((e) => normEvent(e, t.lg)).filter((g) => g.id && !g.ghost);
    madDays.set(k, { at: Date.now(), games });
    return games;
  };
  const queue = [...days], got = [];
  let fails = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let d = queue.shift(); d; d = queue.shift()) { try { got.push(...(await read(d))); } catch { fails++; } }
  }));
  if (days.length && fails === days.length) throw new FeedError('Could not reach the scores feed.', 503);
  const mine = got.filter((g) => t.pick(String(g.note || '')));
  const kr = knockoutRounds(t, mine, past);
  // Regions: each team's region from its own games' notes (the later rounds say it best).
  let groups = null;
  if (t.seeded) {
    groups = {};
    // The regional rounds name the region best (some years' early-round notes name the site instead).
    const late = kr.games.filter((g) => /sweet|elite/i.test(g.note));
    for (const g of late.length ? late : kr.games) { const r = regionOf(g.seriesNote); if (r) for (const tm of [g.away, g.home]) if (tm.abbr) groups[tm.abbr] = r; }
    // Then back through the earlier rounds: whoever a team played is from its region too.
    const back = [...kr.games].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    for (let pass = 0; pass < 3; pass++) for (const g of back) { const r = groups[g.away.abbr] || groups[g.home.abbr]; if (r && !/final four|championship/i.test(g.note)) for (const tm of [g.away, g.home]) if (tm.abbr && !groups[tm.abbr]) groups[tm.abbr] = r; }
  }
  // The bracket's order: regions as the Final Four pairs them, and each region in seed order (1-16, 8-9, 5-12, 4-13, ...).
  let order = null;
  if (groups) {
    const regs = [];
    for (const g of kr.games.filter((x) => /final four/i.test(x.note))) for (const tm of [g.away, g.home]) { const r = groups[tm.abbr]; if (r && !regs.includes(r)) regs.push(r); }
    for (const r of Object.values(groups)) if (!regs.includes(r)) regs.push(r);
    const seedOf = new Map();
    for (const g of kr.games) for (const tm of [g.away, g.home]) { const n = Number(tm.rank); if (tm.abbr && n > 0 && n <= 16) seedOf.set(tm.abbr, n); }
    if (seedOf.size >= 48) {
      order = [];
      const seq = [1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15];
      for (const r of regs) for (const sd of seq) for (const [abbr, n] of seedOf) if (n === sd && groups[abbr] === r) order.push(abbr);
    }
  }
  // The NBA Cup's quarterfinals are inside each conference (East side, then West), so the semifinals pair up right.
  if (t.span?.conf) {
    try {
      const st = await get(url(V2, t.lg, '/standings', { season: String(season) }));
      const conf = {};
      for (const c of st.children || []) { const k = /east/i.test(c.name || '') ? 0 : /west/i.test(c.name || '') ? 1 : -1; for (const e of c.standings?.entries || []) if (k >= 0 && e.team?.abbreviation) conf[e.team.abbreviation] = k; }
      groups = Object.fromEntries(Object.entries(conf).map(([ab, k]) => [ab, k ? 'West' : 'East']));
      const first = kr.games.filter((g) => g.note === kr.t.rounds[0]).sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const ord = [0, 1].flatMap((k) => first.filter((g) => conf[g.away.abbr] === k || conf[g.home.abbr] === k).map((g) => g.away.abbr));
      if (first.length && ord.length === first.length) order = ord;
    } catch { /* by date */ }
  }
  return buildBracket(kr.t, kr.games, { groups, order });
}
// A past season of a day-by-day tournament (MLS): its game days from that season's calendar, October on.
async function pastDayBracket(t, season) {
  const cal = await get(url(SITE, t.lg, '/scoreboard', { ...(LEAGUE[t.lg].params || {}), dates: String(season) }));
  const days = (cal.leagues?.[0]?.calendar || []).map((d) => String(d).slice(0, 10).replace(/-/g, ''))
    .filter((d) => d >= `${season}1001` && d <= `${season + 1}0131`);
  const queue = [...days], games = [];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      try {
        const data = await get(url(SITE, t.lg, '/scoreboard', { ...(LEAGUE[t.lg].params || {}), dates: d }));
        for (const e of data.events || []) {
          const g = normEvent(e, t.lg);
          const label = String(e.season?.slug || '').replace(/-{2,}/g, ' - ').replace(/-/g, ' ');
          if (g.id && !g.ghost && t.roundOf(label) >= 0) games.push({ ...g, seriesNote: g.note, note: label });
        }
      } catch { /* skip that day */ }
    }
  }));
  // Seeds from that season's conference tables.
  const seeds = {};
  try {
    const st = await get(url(V2, t.lg, '/standings', { season: String(season) }));
    for (const c of st.children || []) for (const e of c.standings?.entries || []) {
      const n = Number((e.stats || []).find((x) => x.name === 'playoffSeed' || x.name === 'rank')?.value);
      if (e.team?.abbreviation && n) seeds[e.team.abbreviation] = n;
    }
  } catch { /* no seeds */ }
  return buildBracket(t, games, { plainSeeds: seeds });
}
// A tournament's games, read week by week from its division's scoreboard, then built into a bracket (see bracket.js).
// season: a past year (the season it started in) or none for the one going on.
export async function getBracket(id, season) {
  const t = forSeason(tourneyById(id), season);
  if (!t) throw new FeedError('No such tournament.', 404);
  if (t.fetch === 'days') return season ? pastDayBracket(t, season) : dayBracket(t);
  if (t.fetch === 'pro') return proBracket(t, season || seasonOf(t));
  if (t.fetch === 'madness') return madnessBracket(t, season || seasonOf(t), !!season);
  // A past season reads a week further each way (playoff calendars moved around over the years).
  const weeks = season ? [[2, 10], [2, 11], ...t.weeks.filter(([ty, w]) => !(ty === 2 && w < 12))] : t.weeks;
  const res = await Promise.allSettled(weeks.map(([type, week]) => get(url(SITE, t.lg, '/scoreboard', { ...(LEAGUE[t.lg].params || {}), groups: t.group, seasontype: String(type), week: String(week), limit: '300', ...(season ? { dates: String(season) } : {}) }))));
  if (res.every((r) => r.status === 'rejected')) throw res[0].reason;
  const games = res.flatMap((r) => (r.status === 'fulfilled' ? r.value.events || [] : [])).map((e) => normEvent(e, t.lg)).filter((g) => g.id && !g.ghost);
  const out = buildBracket(t, games);
  if (t.id === 'cfp' && !season) { try { await fillCfp(out); } catch { /* the empty bracket still shows */ } }
  return out;
}

// The CFP field is announced before ESPN names the teams in its first-round games: until it does, fill the bracket from the committee's
// seedings (straight 1-12, byes for 1-4, no reseeding). Real teams in ESPN's games take over by themselves.
async function fillCfp(b) {
  const r1 = b.rounds[0]?.games || [];
  if (r1.length !== 4 || b.rounds.length !== 4 || r1.some((g) => Number(g.away.id) > 0 || Number(g.home.id) > 0)) return;
  const poll = (await getRankings('cfb')).polls.find((p) => /playoff|cfp/i.test(p.name + p.full + p.type));
  const top = (poll?.ranks || []).filter((r) => r.rank >= 1 && r.rank <= 12);
  if (top.length < 12 || new Set(top.map((r) => r.rank)).size < 12) return;
  const by = new Map(top.map((r) => [r.rank, { ...r.team, score: '0', record: r.record || '', winner: false, rank: r.rank, seed: r.rank, lines: [] }]));
  const tm = (n) => ({ ...by.get(n) });
  const R1 = [[8, 9], [5, 12], [7, 10], [6, 11]]; // each feeds the quarterfinal below it: 1, 4, 2, 3
  const QF = [1, 4, 2, 3];
  const r1g = [...r1].sort((x, y) => String(x.date).localeCompare(String(y.date)));
  const qf = [...b.rounds[1].games].sort((x, y) => String(x.date).localeCompare(String(y.date)));
  const sf = b.rounds[2].games, fin = b.rounds[3].games;
  const link = (from, sd, to) => { to.from[sd] = from.id; from.next = { id: to.id, side: sd }; };
  r1g.forEach((g, i) => {
    g.away = tm(R1[i][0]); g.home = tm(R1[i][1]);
    g.tbd = true; g.dayTbd = true; g.statusText = 'Dec 18-19';
  });
  qf.forEach((g, i) => {
    g.away = tm(QF[i]); g.bye = { away: true, home: false };
    g.tbd = true; g.dayTbd = true;
    link(r1g[i], 'home', g);
  });
  sf.forEach((g, i) => { link(qf[i * 2], 'away', g); link(qf[i * 2 + 1], 'home', g); });
  if (fin[0] && sf.length === 2) { link(sf[0], 'away', fin[0]); link(sf[1], 'home', fin[0]); }
  b.rounds[0].games = r1g; b.rounds[1].games = qf;
  const teams = new Map();
  for (const r of b.rounds) for (const g of r.games) for (const x of [g.away, g.home]) if (Number(x.id) > 0 && !teams.has(x.id)) teams.set(x.id, { team: x, round: r.i, out: false, game: g.id });
  b.teams = [...teams.values()].sort((x, y) => String(x.team.name).localeCompare(String(y.team.name)));
}

// One team's games from its schedule, shaped like scoreboard games. For pinned small-college teams (D-II, D-III, FCS)
// that the main scoreboards leave out.
export async function getTeamGames(lg, id) {
  const d = await get(url(SITE, lg, `/teams/${encodeURIComponent(id)}/schedule`));
  return (d.events || []).map((e) => normEvent(e, lg)).filter((g) => g.id && g.home.id && g.away.id && !g.ghost);
}

/* ---------- NBA Cup: group standings, worked out from the schedule (the feed has no Cup table) ---------- */
// rankCupGroup: order one group's teams by the Cup's own tiebreakers: record, then head-to-head among the
// tied teams, then point differential, then points scored. games: finished group games among these teams.
export function rankCupGroup(ids, games) {
  const row = (id) => {
    let w = 0, l = 0, pf = 0, pa = 0;
    games.forEach((g) => {
      const me = g.away.id === id ? g.away : g.home.id === id ? g.home : null;
      if (!me) return;
      const them = me === g.away ? g.home : g.away;
      const a = Number(me.score), b = Number(them.score);
      pf += a; pa += b; if (a > b) w++; else l++;
    });
    return { id, w, l, pf, pa, pd: pf - pa };
  };
  const rows = ids.map(row);
  const pct = (r) => (r.w + r.l ? r.w / (r.w + r.l) : 0);
  const h2h = (id, tied) => games.filter((g) => tied.includes(g.away.id) && tied.includes(g.home.id) && (g.away.id === id || g.home.id === id))
    .filter((g) => { const me = g.away.id === id ? g.away : g.home, them = me === g.away ? g.home : g.away; return Number(me.score) > Number(them.score); }).length;
  // Record means winning percentage (teams can have played different numbers of games mid-way through).
  const byPct = new Map();
  rows.forEach((r) => { const k = pct(r).toFixed(4); byPct.set(k, [...(byPct.get(k) || []), r]); });
  return [...byPct.keys()].sort((a, b) => b - a).flatMap((k) => {
    const tied = byPct.get(k), ids2 = tied.map((r) => r.id);
    // Mid-way through, the same percentage can mean different records: 2-0 goes above 1-0 (and 0-1 above 0-2) before the tiebreakers.
    return tied.length < 2 ? tied : [...tied].sort((a, b) => (b.w - b.l) - (a.w - a.l) || h2h(b.id, ids2) - h2h(a.id, ids2) || b.pd - a.pd || b.pf - a.pf);
  });
}
// Official NBA Cup groups by year (from the NBA's announcement); keys are conference + letter.
const CUP_GROUPS = {
  2026: {
    EastA: ['DET', 'TOR', 'ORL', 'MIL', 'BKN'], EastB: ['NY', 'CLE', 'PHI', 'MIA', 'IND'], EastC: ['BOS', 'ATL', 'CHA', 'CHI', 'WSH'],
    WestA: ['DEN', 'HOU', 'PHX', 'DAL', 'UTAH'], WestB: ['OKC', 'MIN', 'LAC', 'NO', 'MEM'], WestC: ['SA', 'LAL', 'POR', 'GS', 'SAC'],
  },
};
// The whole Cup group stage: six groups of five, from the season's group games. Null when there are none.
export async function getNbaCup() {
  const lg = 'nba';
  const sb = await getScoreboard(lg);
  const dates = (sb.dates || []).filter(Boolean);
  if (!dates.length) return null;
  const y0 = Number(dates[0].slice(0, 4));
  const inWindow = dates.filter((d) => { const [y, m, dd] = d.split('-').map(Number); return y === y0 && (m === 10 || m === 11 || (m === 12 && dd <= 3)); });
  const dow = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
  const games = new Map();
  const scan = async (list) => {
    const queue = [...list];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let d = queue.shift(); d; d = queue.shift()) {
        try { (await getScoreboard(lg, d.replace(/-/g, ''))).games.filter((g) => /nba cup.*group/i.test(g.note || '')).forEach((g) => games.set(g.id, g)); } catch { /* skip that night */ }
      }
    }));
  };
  // Group games are on Tuesday, Wednesday and Friday nights; look there first, then the other nights if any are missing.
  const likely = inWindow.filter((d) => [2, 3, 5].includes(dow(d)));
  await scan(likely);
  if (games.size && games.size < 60) await scan(inWindow.filter((d) => !likely.includes(d)));
  if (!games.size) return null;
  const list = [...games.values()];
  // Groups: teams joined by a group game end up together.
  const parent = new Map();
  const find = (x) => { while (parent.get(x) !== x) x = parent.get(x); return x; };
  const add = (x) => { if (!parent.has(x)) parent.set(x, x); };
  list.forEach((g) => { add(g.away.id); add(g.home.id); parent.set(find(g.away.id), find(g.home.id)); });
  const groups = new Map();
  for (const id of parent.keys()) groups.set(find(id), [...(groups.get(find(id)) || []), id]);
  const teamOf = new Map(list.flatMap((g) => [[g.away.id, g.away], [g.home.id, g.home]]));
  let confOf = new Map();
  try { (await getStandings(lg)).groups.forEach((gr) => gr.rows.forEach((r) => confOf.set(r.team.id, /east/i.test(gr.name) ? 'East' : /west/i.test(gr.name) ? 'West' : ''))); } catch { confOf = new Map(); }
  const done = list.filter((g) => g.state === 'final');
  const out = [...groups.values()].map((ids) => {
    const ranked = rankCupGroup(ids, done.filter((g) => ids.includes(g.away.id) && ids.includes(g.home.id)));
    const conf = confOf.get(ids[0]) || '';
    return { conf, ids, rows: ranked.map((r) => ({ ...r, team: teamOf.get(r.id) })) };
  });
  // Stable order: East then West, groups by their alphabetically first team.
  const first = (g) => [...g.rows.map((r) => r.team.name)].sort()[0];
  out.sort((a, b) => (a.conf === b.conf ? first(a).localeCompare(first(b)) : a.conf === 'East' ? -1 : 1));
  // The official group letters (the feed does not carry them), by Cup year. A year not listed gets numbers instead.
  const letters = CUP_GROUPS[y0];
  const letterOf = (g) => { const abbrs = new Set(g.rows.map((r) => String(r.team.abbr).toUpperCase())); return letters ? Object.keys(letters).find((k) => letters[k].some((a) => abbrs.has(a))) : null; };
  out.forEach((g) => { g.letter = letterOf(g); });
  if (out.every((g) => g.letter)) out.sort((a, b) => (a.conf === b.conf ? a.letter.localeCompare(b.letter) : a.conf === 'East' ? -1 : 1));
  const n = {};
  out.forEach((g) => { n[g.conf] = (n[g.conf] || 0) + 1; g.name = `${g.conf ? g.conf + ' · ' : ''}Group ${g.letter ? g.letter.slice(-1) : n[g.conf]}`; });
  // Who is in line for the knockout round: each group's leader, plus the best second-place team in each conference.
  out.forEach((g) => { if (g.rows[0]?.w + g.rows[0]?.l > 0) g.rows[0].tag = 'lead'; });
  ['East', 'West'].forEach((c) => {
    const seconds = out.filter((g) => g.conf === c && g.rows[1] && g.rows[1].w + g.rows[1].l > 0).map((g) => g.rows[1]);
    seconds.sort((a, b) => b.w / (b.w + b.l) - a.w / (a.w + a.l) || (b.w - b.l) - (a.w - a.l) || b.pd - a.pd || b.pf - a.pf);
    if (seconds[0]) seconds[0].tag = 'wild';
    // The group winners are seeded 1-3 in their conference (the wild card is the 4 seed): record, point differential, points.
    const leaders = out.filter((g) => g.conf === c && g.rows[0]?.tag === 'lead').map((g) => g.rows[0]);
    leaders.sort((a, b) => b.w / (b.w + b.l) - a.w / (a.w + a.l) || (b.w - b.l) - (a.w - a.l) || b.pd - a.pd || b.pf - a.pf);
    leaders.forEach((r, i) => { r.seed = i + 1; });
  });
  const last = list.map((g) => String(g.date)).sort().pop();
  return { groups: out, played: done.length, total: list.length, last };
}

/* ---------- standings ---------- */
const stat = (entry, ...names) => {
  for (const n of names) {
    const s = (entry.stats || []).find((x) => x.name === n || x.type === n || x.abbreviation === n);
    if (s) return String(s.displayValue ?? s.summary ?? s.value ?? '');
  }
  return '';
};
// Hockey records come as "13-4-1, 27 PTS"; points have their own column, so keep just the record.
const recOnly = (r) => String(r || '').replace(/,\s*-?\d+\s*pts?$/i, '');
function overallOf(entry) {
  const o = recOnly(stat(entry, 'overall', 'total'));
  if (o) return o;
  const w = stat(entry, 'wins'), l = stat(entry, 'losses');
  if (!w && !l) return '';
  const t = stat(entry, 'ties', 'otLosses', 'draws');
  return [w || '0', l || '0', ...(t && t !== '0' ? [t] : [])].join('-');
}
// Games back and streak for every league whose feed has them (a table with no games-back data drops the column).
function gbOf(entry) {
  const v = String(stat(entry, 'gamesBehind') ?? '').trim();
  return v === '0' || v === '0.0' ? '-' : v;
}
const streakOf = (entry) => String(stat(entry, 'streak') ?? '').trim();
// Which extra columns a table shows: GB when anyone is games back; STRK only where there's no GB and the second column isn't the streak.
function extraCols(group) {
  const rows = group.rows;
  group.gb = group.col2Label !== 'PTS' && rows.some((r) => r.gb && r.gb !== '-'); // points leagues (NHL) don't rank by games back
  if (group.gb) rows.forEach((r) => { if (!r.gb) r.gb = '-'; });
  group.strk = !group.gb && group.col2Label !== 'STREAK' && rows.some((r) => r.streak && r.streak !== '0'); // three numbers at most: GB wins
  return group;
}
function col2Of(entry, L) {
  if (L.sport === 'hockey' || L.sport === 'soccer') return ['PTS', stat(entry, 'points')];
  if (L.college) {
    // Conference record ("5-1"). Other stats mention "conference" too (games behind), so insist on a W-L value.
    const val = (x) => String(x.displayValue ?? x.summary ?? '');
    const isRec = (x) => /^\d+-\d+(-\d+)?$/.test(val(x));
    const all = entry.stats || [];
    const conf = all.find((x) => /^vs\.?\s*conf/i.test(x.name || x.type || '') && isRec(x))
      || all.find((x) => [x.name, x.displayName, x.type, x.shortDisplayName, x.abbreviation].some((n) => /conf/i.test(n || '')) && isRec(x));
    return ['CONF', conf ? val(conf) : ''];
  }
  return ['STREAK', stat(entry, 'streak')];
}
// Short names for standings headers: "American Football Conference" does not fit on a phone.
const GROUP_SHORT = {
  'american football conference': 'AFC', 'national football conference': 'NFC',
  'american league': 'AL', 'national league': 'NL',
  'atlantic coast conference': 'ACC', 'southeastern conference': 'SEC', 'mid-american conference': 'MAC',
  'american athletic conference': 'American', 'conference usa': 'CUSA', 'fbs independents': 'Independents',
  'eastern conference': 'East', 'western conference': 'West',
};
export function shortGroup(name) {
  const n = String(name || '').trim();
  const hit = GROUP_SHORT[n.toLowerCase()];
  if (hit) return hit;
  return n.replace(/^American Football Conference/i, 'AFC').replace(/^National Football Conference/i, 'NFC')
    .replace(/^American League/i, 'AL').replace(/^National League/i, 'NL')
    .replace(/\s+(Conference|Division)$/i, '');
}

function standingGroups(data, lg) {
  const L = LEAGUE[lg];
  const groups = [];
  // College conferences sometimes come split (SEC East / West, MAC East / West): fold those into one conference table.
  const all = (node) => [...(node.standings?.entries || []), ...(node.children || []).flatMap(all)];
  // The feed lists college teams by overall record; their conference finish is the "playoffSeed" stat.
  // Soccer tables come in no particular order and carry the place as "rank" instead.
  const seedOf = (e) => Number((e.stats || []).find((x) => x.type === 'playoffseed' || (x.name === 'playoffSeed' && !String(x.type || '').includes('_')) || (L.sport === 'soccer' && x.name === 'rank'))?.value ?? NaN);
  const recPct = (r) => { const [w = 0, l = 0, t = 0] = String(r || '').split('-').map(Number); const g = w + l + t; return g ? (w + t / 2) / g : -1; };
  const bySeed = (a, b) => (Number.isFinite(a.seed) && Number.isFinite(b.seed) ? a.seed - b.seed : 0) || recPct(b.col2) - recPct(a.col2) || recPct(b.overall) - recPct(a.overall);
  const walk = (node, depth = 0) => {
    if (!node || typeof node !== 'object') return;
    if (L.college && depth === 1 && !node.standings?.entries?.length && (node.children || []).some((c) => c.standings?.entries?.length)) {
      // Keep the divisions as sections inside the one conference table (East first, then West, as the feed orders them).
      const full = node.name || node.abbreviation || L.name;
      const confName = shortGroup(full);
      const subs = (node.children || []).filter((c) => c.standings?.entries?.length).map((c) => ({
        name: shortGroup(String(c.name || c.abbreviation || '')).replace(new RegExp('^' + confName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*[-–]\\s*', 'i'), '').replace(/^.*\s[-–]\s/, ''),
        rows: all(c).map((e) => { const [, v] = col2Of(e, L); return { team: normTeam(e.team, lg), overall: overallOf(e), col2: v, gb: gbOf(e), streak: streakOf(e), seed: seedOf(e) }; })
          .sort(bySeed),
      }));
      const rows = subs.flatMap((x) => x.rows);
      if (rows.length) groups.push(extraCols({ name: confName, full, col2Label: 'CONF', rows, subs }));
      return;
    }
    const entries = node.standings?.entries;
    if (Array.isArray(entries) && entries.length) {
      let label = 'REC';
      const rows = entries.map((e) => {
        const [lab, v] = col2Of(e, L); label = lab;
        return { team: normTeam(e.team, lg), overall: overallOf(e), col2: v, gb: gbOf(e), streak: streakOf(e), seed: seedOf(e) };
      });
      // College always; pros when every team has a seed (the NBA feed sometimes lists a division worst to first).
      if (L.college || rows.every((r) => Number.isFinite(r.seed))) rows.sort(bySeed);
      const full = node.name || node.abbreviation || L.name;
      groups.push(extraCols({ name: shortGroup(full), full, col2Label: label, rows }));
    }
    (node.children || []).forEach((c) => walk(c, depth + 1));
  };
  walk(data);
  return groups;
}
const entryTeams = (node, out = []) => {
  if (!node || typeof node !== 'object') return out;
  (node.standings?.entries || []).forEach((e) => out.push(e.team));
  (node.children || []).forEach((c) => entryTeams(c, out));
  return out;
};
// Pro leagues come grouped by conference; asking one level deeper gives divisions. Offer both when both exist.
// College divisions. The first is the default view. Group ids are the feed's; where unsure, several are tried in turn.
export const DIVISIONS = {
  cfb: [{ id: 'fbs', label: 'FBS', groups: [] }, { id: 'fcs', label: 'FCS', groups: ['81'] }, { id: 'd2', label: 'D-II', groups: ['57'] }, { id: 'd3', label: 'D-III', groups: ['58'] }],
  // College hoops: the feed only has Division I standings (checked live), so no dropdown there.
};
// Divisions whose teams the feed covers in full (rosters, player pages).
export const FULL_DIVISIONS = { cfb: ['fbs', 'fcs'], ncaam: ['d1'], ncaaw: ['d1'] };
const groupWorks = new Map(); // 'lg:div' -> the group id that answered
async function divisionRead(lg, div, season) {
  const d = (DIVISIONS[lg] || []).find((x) => x.id === div);
  const yr = season ? { season: String(season) } : {};
  if (!d || !d.groups.length) return get(url(V2, lg, '/standings', yr));
  const tries = groupWorks.has(`${lg}:${div}`) ? [groupWorks.get(`${lg}:${div}`)] : d.groups;
  for (const g of tries) {
    try {
      const data = await get(url(V2, lg, '/standings', { group: g, ...yr }));
      if (entryTeams(data).length) { groupWorks.set(`${lg}:${div}`, g); return data; }
    } catch { /* try the next id */ }
  }
  return { children: [] }; // the feed has no standings for this division
}
// season: the feed's season year (basketball and hockey count the year a season ends: 2027 = 2026-27). Empty = current.
export async function getStandings(lg, div, season) {
  const L = LEAGUE[lg];
  const yr = season ? { season: String(season) } : {};
  const [conf, div3] = await Promise.allSettled([
    L.college ? divisionRead(lg, div, season) : get(url(V2, lg, '/standings', yr)),
    L.college ? Promise.reject(new Error('skip')) : get(url(V2, lg, '/standings', { level: '3', ...yr })),
  ]);
  if (conf.status !== 'fulfilled') throw conf.reason;
  // Standings rows usually carry no team colors: pull the team list once so the chips are the real colors.
  if (entryTeams(conf.value).some((t) => !knowsColor(t, lg))) { try { await listTeams(lg); } catch { /* chips fall back */ } }
  const groups = standingGroups(conf.value, lg);
  const divisions = div3.status === 'fulfilled' ? standingGroups(div3.value, lg) : [];
  // NFL and NHL conference tables: how each team is in the playoffs right now. NFL: the 4 division leaders (E/N/S/W) and
  // 3 wild cards. NHL: the top 3 in each division (A1, M2, C3...) and 2 wild cards. Read off the conference order (seed).
  const PO = { nfl: { per: 1, wc: 3 }, nhl: { per: 3, wc: 2 } }[lg];
  if (PO && divisions.length) {
    const divOf = new Map(divisions.flatMap((d) => { const m = /\b(East|North|South|West|Atlantic|Metropolitan|Central|Pacific)\b/i.exec(d.full || d.name); return m ? d.rows.map((r) => [r.team.id, m[1]]) : []; }));
    const yrN = Number(conf.value.children?.[0]?.standings?.season || conf.value.season?.year) || 0;
    const wcN = lg === 'nfl' && yrN && yrN < 2020 ? 2 : PO.wc; // the NFL took 7 teams a conference in 2020; before that, 6
    const recP = (rec) => { const [w = 0, l = 0, t = 0] = String(rec || '').split('-').map(Number); const n = w + l + t; return n ? (w + t / 2) / n : 0; };
    for (const g of groups) {
      // Old seasons carry a division finish where the seed belongs (several 1s, zeros for the rest). When the seeds aren't one run of
      // distinct numbers, seed from the table: division leaders (best record in each division) first, then the rest, each by record.
      if (lg === 'nfl' && g.rows.every((r) => Number.isFinite(r.seed) && divOf.has(r.team.id))) {
        const pos = g.rows.map((r) => r.seed).filter((v) => Number.isFinite(v) && v > 0);
        const valid = pos.length >= 6 && new Set(pos).size === pos.length && Math.max(...pos) === pos.length;
        if (!valid) {
          const lead = new Set();
          for (const d of divisions) { const mine = d.rows.filter((r) => g.rows.some((x) => x.team.id === r.team.id)); if (mine.length) lead.add([...mine].sort((a, b) => recP(b.overall) - recP(a.overall))[0].team.id); }
          const ranked = [...g.rows].sort((a, b) => (lead.has(b.team.id) - lead.has(a.team.id)) || recP(b.overall) - recP(a.overall));
          ranked.forEach((r, i) => { r.seed = i + 1; });
        }
      }
      if (!g.rows.every((r) => Number.isFinite(r.seed) && divOf.has(r.team.id))) continue;
      const placed = new Map();
      let wc = 0;
      for (const r of [...g.rows].sort((x, y) => x.seed - y.seed)) {
        const d = divOf.get(r.team.id), n = (placed.get(d) || 0) + 1;
        if (n <= PO.per) { placed.set(d, n); r.tag = { text: d[0].toUpperCase() + (PO.per > 1 ? n : ''), kind: 'div', title: PO.per > 1 ? `${n === 1 ? '1st' : n === 2 ? '2nd' : '3rd'} in the ${d}` : `Leads the ${d}` }; }
        else if (wc < wcN) { wc++; r.tag = { text: 'WC', kind: 'wc', title: 'Wild card spot' }; }
      }
      // NFL: list the conference by record (a 3-5 division leader sits where 3-5 belongs); the tags still show the seeds.
      // Ties keep seed order, which already has the tiebreakers in it.
      if (lg === 'nfl') {
        const pct = (rec) => { const [w = 0, l = 0, t = 0] = String(rec || '').split('-').map(Number); const n = w + l + t; return n ? (w + t / 2) / n : 0; };
        g.rows.sort((x, y) => pct(y.overall) - pct(x.overall) || x.seed - y.seed);
      }
    }
  }
  const views = divisions.length > groups.length
    ? [{ id: 'division', label: 'Division', groups: divisions }, { id: 'conference', label: groups.length > 1 ? 'Conference' : 'League', groups }]
    : [{ id: 'conference', label: 'Conference', groups }];
  // Seasons the feed keeps, newest first, for the year picker.
  const seasons = (conf.value.seasons || []).map((x) => ({ year: Number(x.year), label: String(x.seasonYears && L.sport !== 'football' && L.sport !== 'baseball' ? x.seasonYears : x.year) }))
    .filter((x) => x.year).sort((a, b) => b.year - a.year).slice(0, 15);
  return { lg, groups, views, seasons, season: Number(conf.value.children?.[0]?.standings?.season || conf.value.season?.year) || seasons[0]?.year || null };
}

/* ---------- teams ---------- */
// The feed's team list is flaky from browsers (the big-limit request can be refused), so try smaller asks,
// then fall back to the teams inside standings, which is a read we know works.
// The same data is served from a second address; some phones get the first one refused for this read.
const SITE_ALT = 'https://site.web.api.espn.com/apis/site/v2/sports';
let teamsParams = [[SITE, { limit: '1000' }], [SITE_ALT, { limit: '1000' }], [SITE_ALT, { limit: '400' }], [SITE, { limit: '400' }], [SITE_ALT, {}], [SITE, {}]];
const listMemo = new Map();
export function listTeams(lg) {
  if (!listMemo.has(lg)) {
    const p = (async () => {
      let lastErr = null;
      for (const params of teamsParams) {
        try {
          const [base, q] = params;
          const data = await get(url(base, lg, '/teams', q));
          const list = [...(data.sports?.[0]?.leagues?.[0]?.teams || data.teams || [])];
          // A smaller page size comes back exactly full and quietly drops the rest (400 of 763 college football teams,
          // Iowa among the missing). Keep asking for the next page until one comes back short.
          const asked = Number(q?.limit) || 50;
          const per = list.length >= asked ? asked : list.length && list.length % 50 === 0 ? list.length : asked; // a capped answer is a full page too
          for (let page = 2; list.length >= per * (page - 1) && page <= 6; page++) {
            const more = await get(url(base, lg, '/teams', { ...(q || {}), limit: String(per), page: String(page) }));
            const got = more.sports?.[0]?.leagues?.[0]?.teams || more.teams || [];
            if (!got.length) break;
            list.push(...got);
          }
          const seenT = new Set();
          const teams = list.map((x) => normTeam(x.team || x, lg)).filter((t) => t.id && !seenT.has(t.id) && seenT.add(t.id));
          if (teams.length) {
            teamsParams = [params, ...teamsParams.filter((q) => q !== params)]; // start with what worked next time
            teams.source = 'team list';
            return teams;
          }
        } catch (e) { lastErr = e; }
      }
      throw lastErr || new FeedError('The team list came back empty.', 0);
    })();
    listMemo.set(lg, p);
    p.catch(() => listMemo.delete(lg)); // a failed read can be retried later
  }
  return listMemo.get(lg);
}
// Every team in a college league's lower divisions, from their standings (the only list of them we can reach).
export async function getDivisionTeams(lg) {
  const out = [], seen = new Set();
  for (const d of (DIVISIONS[lg] || []).slice(1)) {
    try {
      (await getStandings(lg, d.id)).groups.forEach((g) => g.rows.forEach((r) => { if (r.team.id && !seen.has(r.team.id)) { seen.add(r.team.id); out.push({ ...r.team, div: d.label }); } }));
    } catch { /* that division stays unsearchable */ }
  }
  return out;
}
// A D-II or D-III team's conference, read from its division's standings. Saved on the device: it rarely changes.
export async function getTeamConference(lg, teamId, div) {
  const key = `fr.conf.${lg}.${teamId}`, saved = stash.get(key);
  if (saved && Date.now() - saved.at < 30 * 864e5) return saved.name;
  for (const d of div === 'd2' || div === 'd3' ? [div] : ['d3', 'd2']) {
    try {
      const g = (await getStandings(lg, d)).groups.find((x) => x.rows.some((r) => String(r.team.id) === String(teamId)));
      if (g) { const name = /^independent/i.test(g.name) ? 'Independent' : g.name; stash.set(key, { at: Date.now(), name }); return name; }
    } catch { /* try the next */ }
  }
  return null;
}
export async function getTeams(lg) {
  let lastErr = null;
  try { return await listTeams(lg); } catch (e) { lastErr = e; }
  try {
    const seen = new Set();
    const teams = (await getStandings(lg)).groups.flatMap((g) => g.rows.map((r) => r.team)).filter((t) => t.id && !seen.has(t.id) && seen.add(t.id));
    if (teams.length) { teams.source = 'standings'; return teams; }
  } catch (e) { lastErr = lastErr || e; }
  if (lastErr) throw lastErr;
  return [];
}

// season: the feed's season year (empty = current). Postseason games (bowls, playoffs, tournaments) are a separate read.
export async function getTeam(lg, id, season) {
  const yr = season ? { season: String(season) } : {};
  const tid = encodeURIComponent(id);
  const [info, sched, post] = await Promise.allSettled([
    get(url(SITE, lg, `/teams/${tid}`)),
    get(url(SITE, lg, `/teams/${tid}/schedule`, yr)),
    get(url(SITE, lg, `/teams/${tid}/schedule`, { ...yr, seasontype: '3' })),
  ]);
  if (info.status === 'rejected' && sched.status === 'rejected') throw info.reason;
  // Once a season is over, the feed's default schedule is its postseason, which is empty for a team that missed it
  // (the Mets in November). Ask for the regular season by name then.
  if (sched.status === 'fulfilled' && Number(sched.value.season?.type) === 3) {
    try { const reg = await get(url(SITE, lg, `/teams/${tid}/schedule`, { ...yr, seasontype: '2' })); if (reg.events?.length) sched.value = { ...reg, season: sched.value.season, requestedSeason: sched.value.requestedSeason }; } catch { /* keep what we have */ }
  }
  const t = info.status === 'fulfilled' ? (info.value.team || {}) : (sched.value.team || {});
  const record = t.record?.items?.[0]?.summary || t.recordSummary || '';
  // The team read has no poll rank, but its next game carries the ranking the feed shows on scoreboards.
  const me = (t.nextEvent?.[0]?.competitions?.[0]?.competitors || []).find((c) => String(c.team?.id ?? c.id) === String(t.id ?? id));
  const rankNow = Number(me?.curatedRank?.current ?? me?.rank) || null;
  const seen = new Set();
  const events = [...(sched.status === 'fulfilled' ? (sched.value.events || []) : []), ...(post.status === 'fulfilled' ? (post.value.events || []) : [])]
    .filter((e) => e?.id && !seen.has(e.id) && seen.add(e.id));
  const schedule = events.map((e) => normEvent(e, lg)).filter((g) => g.id && !g.ghost).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const current = Number(sched.status === 'fulfilled' && (sched.value.season?.year || sched.value.requestedSeason?.year)) || null;
  const shown = Number(sched.status === 'fulfilled' && sched.value.requestedSeason?.year) || current;
  // A past season: the team read only knows today's record, so count that season's from its finished games.
  let pastRecord = '';
  if (season && shown && season !== current) {
    let w = 0, l = 0, tie = 0;
    schedule.filter((g) => g.state === 'final').forEach((g) => {
      const mine = g.home.id === String(id) ? g.home : g.away, them = mine === g.home ? g.away : g.home;
      const a = Number(mine.score), b = Number(them.score);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return;
      if (a > b) w++; else if (a < b) l++; else tie++;
    });
    pastRecord = w + l + tie ? [w, l, ...(tie ? [tie] : [])].join('-') : '';
  }
  // Below FBS, ESPN's schedule never tags a ranked opponent, but it keeps each week's FCS, D-II and D-III coaches polls.
  // Those ranks load separately (getSchedulePollRanks) so the schedule itself shows right away; this is what they need.
  // Plainly FBS teams skip this. Anyone else gets it, even when the division code is one we don't know (the schedule's copy
  // of a D-III team says parent 99); the division then gets looked up.
  const DIV = { 81: 20, 57: 11, 58: 12 }; // division group → poll id
  const fbs = String(t.groups?.parent?.id || '') === '80' || String(t.groups?.id || '') === '80';
  const pollInfo = lg === 'cfb' && shown && !(rankNow && rankNow <= 25) && !fbs
    ? { teamId: String(t.id || id), season: shown, pollId: DIV[Number(t.groups?.parent?.id)] || DIV[Number(t.groups?.id)] || null,
        weeks: Object.fromEntries((sched.status === 'fulfilled' ? (sched.value.events || []) : []).map((e) => [String(e.id), Number(e.seasonType?.type || e.season?.type) === 3 ? null : Number(e.week?.number) || null])),
        dates: Object.fromEntries((sched.status === 'fulfilled' ? (sched.value.events || []) : []).map((e) => [String(e.id), e.date])) }
    : null;
  // "1st in Horizon" before a single league game is just alphabetical order. Hide the place until this team has
  // played a conference game (college; pros count every game toward the standings).
  let noConfYet = false;
  if (LEAGUE[lg]?.college && (!season || season === current) && /\bin\b/i.test(t.standingSummary || '') && t.groups?.isConference && t.groups?.id) {
    try {
      const st = await get(url(V2, lg, '/standings', { group: String(t.groups.id) }));
      const ents = st.standings?.entries || (st.children || []).flatMap((c) => c.standings?.entries || []);
      const me = ents.find((e) => String(e.team?.id) === String(t.id || id));
      const vc = me?.stats?.find((x) => x.type === 'vsconf');
      if (vc && /^0-0(-0)?$/.test(String(vc.displayValue || vc.summary || '').trim())) noConfYet = true;
    } catch { /* keep the feed's place */ }
  }
  return {
    team: normTeam(t.id ? t : { ...t, id }, lg),
    record: String((season && season !== current ? pastRecord : record) || ''),
    rank: !season || season === current ? (rankNow && rankNow <= 25 ? rankNow : null) : null,
    pollInfo,
    // D-II and D-III: ESPN files these under one "Div II/III" group, so the conference gets looked up (getTeamConference).
    lowerDiv: lg !== 'cfb' || fbs ? null : { 81: 'fcs', 57: 'd2', 58: 'd3' }[Number(t.groups?.parent?.id) || Number(t.groups?.id)] || (pollInfo ? '?' : null),
    // "20th in Div II/III" pools hundreds of schools and says little; keep it only for a top-25 spot.
    standing: (season && season !== current) || noConfYet ? '' : (() => { const v = cleanText(t.standingSummary || ''); const n = parseInt(v, 10); return /div(ision)?\.?\s*(ii|iii|2|3)\b/i.test(v) && !(n <= 25) ? '' : v; })(),
    schedule,
    scheduleMissing: sched.status === 'rejected',
    season: shown, currentSeason: current,
    confId: t.groups?.isConference && t.groups?.id ? String(t.groups.id) : null, // college: the conference (independents have none)
  };
}

// Where a team finished (or sits) in the group that matters for its league, for a season:
// NFL and MLB their division, NBA, WNBA and MLS their conference, NHL its division, other soccer the league table,
// college its conference (independents and D-II/III are skipped by the caller). Returns "1st in AFC South" or ''.
const PLACE_LEVEL = { nfl: '3', mlb: '3', nhl: '3' };
export async function getTeamPlace(lg, id, season, confId) {
  const L = LEAGUE[lg];
  if (!L) return '';
  if (L.college && !confId) return '';
  const q = { ...(season ? { season: String(season) } : {}), ...(L.college ? { group: String(confId) } : PLACE_LEVEL[lg] ? { level: PLACE_LEVEL[lg] } : {}) };
  const d = await get(url(V2, lg, '/standings', q));
  const leaves = (n) => (n?.standings?.entries?.length ? [n] : (n?.children || []).flatMap(leaves));
  const all = leaves(d);
  // College: the whole conference, even when the feed splits it into divisions (its seeds run conference-wide).
  let grp = L.college ? { name: d.name || all[0]?.name || '', entries: all.flatMap((c) => c.standings.entries) } : null;
  if (!grp) { const c = all.find((x) => x.standings.entries.some((e) => String(e.team?.id) === String(id))); if (c) grp = { name: c.name || '', short: c.abbreviation || '', entries: c.standings.entries }; }
  if (!grp || /independent/i.test(grp.name)) return '';
  const st = (e, n) => e.stats?.find((x) => x.name === n);
  const me = grp.entries.find((e) => String(e.team?.id) === String(id));
  if (!me) return '';
  // Nothing played yet (or no conference games yet in college): the order is just alphabetical, so say nothing.
  const gp = Number(st(me, 'gamesPlayed')?.value);
  if (gp === 0) return '';
  if (L.college) { const vc = st(me, 'vsconf') || me.stats?.find((x) => x.type === 'vsconf'); if (vc && /^0-0(-0)?$/.test(String(vc.displayValue || vc.summary || '').trim())) return ''; }
  // The feed's own order isn't the standings order: sort by seed, then table rank, then win percentage.
  const key = (e) => { const sd = Number(st(e, 'playoffSeed')?.value); if (sd > 0) return sd; const rk = Number(st(e, 'rank')?.value); if (rk > 0) return rk; return 1000 - (Number(st(e, 'winPercent')?.value) || 0) * 100; };
  const order = [...grp.entries].sort((a, b) => key(a) - key(b));
  const place = order.indexOf(me) + 1;
  const v = place % 100, ord = place + (v >= 11 && v <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][place % 10] || 'th');
  // What fans call the group.
  const n = grp.name.replace(/^\d{4}(-\d{2,4})?\s+/, '');
  const label = L.sport === 'soccer' && lg !== 'mls' ? L.name
    : /^(eastern|western) conference$/i.test(n) ? `the ${n.split(' ')[0].replace(/ern$/i, '')}`
    : /^(american|national) league (east|central|west)$/i.test(n) ? n.replace(/^american league/i, 'AL').replace(/^national league/i, 'NL')
    : lg === 'nhl' ? n.replace(/\s+division$/i, '')
    : n.replace(/\s+conference$/i, '');
  return `${ord} in ${label}`;
}

/* ---------- one team's season stats and leaders ---------- */
// The feed sends dozens of team stats per group; these are the ones worth a glance, per sport.
const TEAM_STATS = {
  football: [['Offense', [['passing', 'totalPointsPerGame', 'Pts/g'], ['passing', 'yardsPerGame', 'Yds/g'], ['passing', 'passingYardsPerGame', 'Pass yds/g'], ['rushing', 'rushingYardsPerGame', 'Rush yds/g'], ['passing', 'completionPct', 'Comp %'], ['rushing', 'yardsPerRushAttempt', 'Yds/rush'], ['passing', 'passingTouchdowns', 'Pass TD'], ['rushing', 'rushingTouchdowns', 'Rush TD']]],
    ['Defense', [['opp:passing', 'totalPointsPerGame', 'Pts/g'], ['opp:passing', 'yardsPerGame', 'Yds/g'], ['opp:passing', 'netPassingYardsPerGame', 'Pass yds/g'], ['opp:rushing', 'rushingYardsPerGame', 'Rush yds/g'],
      ['defensive', 'sacks', 'Sacks'], ['defensive', 'tacklesForLoss', 'TFL'], ['defensiveInterceptions', 'interceptions', 'INT'], ['general', 'fumblesRecovered', 'Fum rec']]],
    // Situational, both ways: how often they convert, and how often opponents convert against them.
    ['Situational Offense', [['miscellaneous', 'thirdDownConvPct', '3rd dn %'], ['miscellaneous', 'fourthDownConvPct', '4th dn %'], ['miscellaneous', 'redzoneTouchdownPct', 'RZ TD %'], ['miscellaneous', 'redzoneEfficiencyPct', 'Pts/trip']]],
    ['Situational Defense', [['opp:miscellaneous', 'thirdDownConvPct', '3rd dn %'], ['opp:miscellaneous', 'fourthDownConvPct', '4th dn %'], ['opp:miscellaneous', 'redzoneTouchdownPct', 'RZ TD %'], ['opp:miscellaneous', 'redzoneEfficiencyPct', 'Pts/trip']]],
    // Penalties are the whole team's (offense, defense and special teams), so they sit with turnovers, not with the offense.
    ['Turnovers & Penalties', [['miscellaneous', 'totalGiveaways', 'Giveaways'], ['miscellaneous', 'totalTakeaways', 'Takeaways'], ['miscellaneous', 'turnOverDifferential', 'TO margin'], ['miscellaneous', 'totalPenalties', 'Penalties'], ['miscellaneous', 'totalPenaltyYards', 'Pen yds']]]],
  basketball: [['Offense', [['offensive', 'avgPoints', 'PPG'], ['offensive', 'fieldGoalPct', 'FG %'], ['offensive', 'threePointFieldGoalPct', '3PT %'], ['offensive', 'freeThrowPct', 'FT %'], ['offensive', 'avgAssists', 'APG'], ['offensive', 'avgTurnovers', 'TOPG']]],
    ['Defense & boards', [['general', 'avgRebounds', 'RPG'], ['defensive', 'avgSteals', 'SPG'], ['defensive', 'avgBlocks', 'BPG']]]],
  hockey: [['Offense', [['offensive', 'goals', 'Goals'], ['offensive', 'assists', 'Assists'], ['offensive', 'shootingPct', 'Shooting %'], ['offensive', 'powerPlayGoals', 'PPG'], ['offensive', 'faceoffPercent', 'FO %']]],
    ['Goaltending', [['defensive', 'avgGoalsAgainst', 'GAA'], ['defensive', 'savePct', 'Save %'], ['defensive', 'saves', 'Saves'], ['penalties', 'penaltyMinutes', 'PIM']]]],
  baseball: [['Batting', [['batting', 'avg', 'AVG'], ['batting', 'OPS', 'OPS'], ['batting', 'homeRuns', 'HR'], ['batting', 'runs', 'Runs'], ['batting', 'stolenBases', 'SB']]],
    ['Pitching', [['pitching', 'ERA', 'ERA'], ['pitching', 'WHIP', 'WHIP'], ['pitching', 'strikeouts', 'K'], ['pitching', 'saves', 'SV'], ['fielding', 'errors', 'E']]]],
};
// A team's season stats from ESPN's core service, which ranks every stat against the league ({ name: { value, rank } }).
async function coreTeamStats(lg, id, season) {
  const L = LEAGUE[lg];
  const d = await get(`https://sports.core.api.espn.com/v2/sports/${L.sport}/leagues/${L.slug}/seasons/${season}/types/2/teams/${encodeURIComponent(id)}/statistics?lang=en&region=us`);
  const out = {};
  (d.splits?.categories || []).forEach((c) => (c.stats || []).forEach((x) => { const k = `${c.name}.${x.name}`; if (!(k in out)) out[k] = { value: x.value, display: String(x.displayValue ?? ''), rank: Number(x.rank) || 0 }; }));
  return out;
}
// NFL red zone for every team (the league table doesn't carry it): one read per team, so only when asked for.
export const RED_ZONE = [['SCORE%', 'Red zone scoring %', 'redzoneScoringPct'], ['TD%', 'Red zone touchdown %', 'redzoneTouchdownPct'], ['FG%', 'Red zone field goal %', 'redzoneFieldGoalPct', true]];
export async function getRedZone(lg, season, ids) {
  const rows = await Promise.all(ids.map(async (id) => { try { const c = await coreTeamStats(lg, id, season); return [id, RED_ZONE.map((x) => { const v = c[`miscellaneous.${x[2]}`]?.value; return v == null ? '' : String(Math.round(v * 10) / 10); })]; } catch { return [id, null]; } }));
  return Object.fromEntries(rows.filter((r) => r[1]));
}
// Red zone trips worked out from every drive of the season, both ways: a trip is a drive with a snap inside the opponent's
// 20. Points come from the score change over the drive. { off: {trips, td, scored, pts}, def: {...}, games }.
export async function getRedZoneTrips(lg, id, season) {
  const yr = season ? { season: String(season) } : {};
  const sched = await Promise.all(['2', '3'].map((st) => get(url(SITE, lg, `/teams/${encodeURIComponent(id)}/schedule`, { ...yr, seasontype: st })).catch(() => ({}))));
  const evs = [...new Map(sched.flatMap((d) => d.events || []).filter((e) => e.competitions?.[0]?.status?.type?.completed).map((e) => [e.id, e])).values()];
  const off = { trips: 0, td: 0, pts: 0 }, def = { trips: 0, td: 0, pts: 0 };
  let games = 0;
  for (let i = 0; i < evs.length; i += 6) {
    const sums = await Promise.all(evs.slice(i, i + 6).map((e) => get(url(SITE, lg, '/summary', { event: e.id })).catch(() => null)));
    for (const sm of sums) {
      const t = tallyDrives(sm);
      if (!t || !t[String(id)]) continue;
      games++;
      for (const [tid, v] of Object.entries(t)) { const box = tid === String(id) ? off : def; box.trips += v.trips; box.td += v.td; box.pts += v.pts; }
    }
  }
  return { off, def, games };
}
// Every FBS team's red zone numbers, worked out in the background by the worker: { teams: { id: { off, def, games } }, done, total }.
export async function getRedZoneLeague(season) {
  const r = await fetch(`/api/rz${season ? `?season=${season}` : ''}`, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new FeedError('No red zone table yet.', r.status);
  return r.json();
}
export async function getTeamStatsFor(lg, id, season) {
  const L = LEAGUE[lg];
  const yr = season ? { season: String(season) } : {};
  const [st, ro] = await Promise.allSettled([
    get(url(SITE, lg, `/teams/${encodeURIComponent(id)}/statistics`, yr)),
    getRoster(lg, id),
  ]);
  const cats = st.status === 'fulfilled' ? (st.value.results?.stats?.categories || []) : [];
  const opp = st.status === 'fulfilled' ? (st.value.results?.opponent || []) : [];
  const find = (c, n) => (c.startsWith('opp:') ? opp.find((x) => x.name === c.slice(4)) : cats.find((x) => x.name === c))?.stats?.find((x) => x.name === n);
  // Ranks: where this team sits in the league's table for the same season (college football: its own division's table).
  let table = null, scope = '';
  try {
    table = await getTeamStats(lg, season);
    if (!table.teams.some((t) => t.team.id === String(id)) && lg === 'cfb') { const f = await getTeamStats(lg, season, '81'); if (f.teams.some((t) => t.team.id === String(id))) { table = f; scope = 'FCS'; } }
    if (!table.teams.some((t) => t.team.id === String(id))) table = null;
    else scope = scope || (lg === 'cfb' ? 'FBS' : L.college ? 'Division I' : L.short);
  } catch { table = null; }
  // Where a stat lives in the table: [group, column]. The team page's own stat names mostly match the table's.
  const where = (c, n) => {
    if (!table) return null;
    if (c.startsWith('opp:')) {
      const dc = table.cats.find((x) => x.key === 'defense');
      let i = dc ? dc.ids.indexOf(`opp.${c.slice(4)}.${n}`) : -1;
      if (i < 0 && dc && n === 'netPassingYardsPerGame') i = dc.ids.indexOf('opp.passing.passingYardsPerGame');
      return i >= 0 ? [dc, i] : null;
    }
    if (n === 'turnOverDifferential') { const tc = table.cats.find((x) => x.key === 'turnovers'); const i = tc ? tc.labels.indexOf('TO +/-') : -1; if (i >= 0) return [tc, i]; }
    if (L.sport === 'football' && c === 'defensive' && n === 'sacks') return where('opp:passing', 'sacks');
    if (L.sport === 'football' && c === 'defensiveInterceptions') {
      const tc = table.cats.find((x) => x.key === 'turnovers'); const i = tc ? tc.labels.indexOf('INT') : -1;
      return i >= 0 ? [tc, i] : where('opp:passing', 'interceptions');
    }
    if (n === 'fumblesRecovered') { const tc = table.cats.find((x) => x.key === 'turnovers'); const i = tc ? tc.labels.indexOf('FR') : -1; if (i >= 0) return [tc, i]; }
    const own = table.cats.find((x) => x.key.toLowerCase() === c.toLowerCase());
    const i = own ? own.ids.indexOf(n) : -1;
    if (i >= 0) return [own, i];
    for (const x of table.cats) { const j = x.ids.indexOf(n); if (j >= 0) return [x, j]; }
    return null;
  };
  const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[,+%]/g, '')); return Number.isFinite(n) ? n : null; };
  const rankOf = (c, n) => {
    const w = where(c, n); if (!w) return null;
    const [g, i] = w, low = !!g.low?.[i];
    const me = num(table.teams.find((t) => t.team.id === String(id))?.stats[g.key]?.[i]);
    if (me == null) return null;
    const vals = table.teams.map((t) => num(t.stats[g.key]?.[i])).filter((v) => v != null);
    return { rank: 1 + vals.filter((v) => (low ? v < me : v > me)).length, cat: g.key, col: g.ids[i] };
  };
  // Stats the league table lacks (TFL, red zone) still get the core service's rank, just without a table to open.
  let core = {};
  try { if (season) core = await coreTeamStats(lg, id, season); } catch { core = {}; }
  const coreRank = (c, n) => (c.startsWith('opp:') ? 0 : core[`${c}.${n}`]?.rank || Object.entries(core).find(([k]) => k.endsWith('.' + n))?.[1]?.rank || 0);
  const groups = (TEAM_STATS[L.sport] || []).map(([title, list]) => ({
    title,
    items: list.map(([c, n, label]) => { const x = find(c, n); if (!x) return null; let r = rankOf(c, n);
      if (!r && table) { const cr = coreRank(c, n); if (cr > 0 && cr <= table.teams.length) r = { rank: cr, cat: lg === 'nfl' && n === 'redzoneScoringPct' ? 'redzone' : '', col: lg === 'nfl' && n === 'redzoneScoringPct' ? 'redzoneScoringPct' : '' }; }
      if (/^redzone/.test(n) && !Number(x.value) && !Number(x.displayValue)) return null; // college sends 0.00 here
      // The feed ranks the opponent side itself (fewest allowed first), where our table has no column for it.
      if (!r && c.startsWith('opp:') && Number(x.rank) > 0 && (!table || x.rank <= table.teams.length)) r = { rank: Number(x.rank) };
      // Red zone efficiency is points per trip as a share of 7: show it as points per trip.
      const value = n === 'redzoneEfficiencyPct' ? (Number(x.value) * 0.07).toFixed(2) : String(x.displayValue ?? '');
      return { label, value, rank: r?.rank || 0, cat: r?.cat || '', col: r?.col || '' }; }).filter((x) => x && x.value),
  })).filter((g) => g.items.length);
  // Team leaders live in the feed's core service; its athletes are links, so names come from the roster.
  const year = Number(season || st.value?.requestedSeason?.year || st.value?.season?.year) || null;
  const who = new Map();
  if (ro.status === 'fulfilled') ro.value.groups.forEach((g) => g.players.forEach((p) => who.set(p.id, p)));
  let leaders = [];
  if (year) {
    try {
      const d = await get(`https://sports.core.api.espn.com/v2/sports/${L.sport}/leagues/${L.slug}/seasons/${year}/types/2/teams/${encodeURIComponent(id)}/leaders?lang=en&region=us`);
      const skip = /leader$|rating|^PER$|minutes|fouls/i;
      // Players who have moved on are not on today's roster: look those few up one by one.
      const ids = [...new Set((d.categories || []).filter((c) => !skip.test(c.name)).flatMap((c) => (c.leaders || []).slice(0, 3).map((l) => /athletes\/(\d+)/.exec(String(l.athlete?.$ref || ''))?.[1]).filter(Boolean)))];
      await Promise.allSettled(ids.filter((x) => !who.has(x)).slice(0, 30).map(async (x) => {
        const a = (await get(url(COMMON, lg, `/athletes/${x}`))).athlete || {};
        if (a.displayName) who.set(x, { id: x, name: cleanText(a.displayName), pos: a.position?.abbreviation || '', jersey: a.jersey ? String(a.jersey) : '' });
      }));
      leaders = (d.categories || []).filter((c) => !skip.test(c.name)).map((c) => {
        const top = (c.leaders || []).slice(0, 3).map((l) => {
          const pid = /athletes\/(\d+)/.exec(String(l.athlete?.$ref || ''))?.[1] || '';
          const p = who.get(pid);
          const n = Number(l.value); const dv = String(l.displayValue || ''); const whole = /double|triple/i.test(c.name) && Number.isFinite(n); // counts, not averages
          const v = whole ? String(Math.round(n)) : /^-?[\d.,]+$/.test(dv) ? dv : Number.isFinite(n) ? (Number.isInteger(n) ? n.toLocaleString('en-US') : (Math.round(n * 10) / 10).toString()) : dv;
          return { id: pid, name: p?.name || '', pos: p?.pos || '', jersey: p?.jersey || '', value: v, detail: whole ? '' : cleanText(l.displayValue || '') };
        }).filter((x) => x.name);
        const title = cleanText(c.displayName || c.name).replace(/^Average\s+/i, '').replace(/^(Average )?3-Point Field Goals Made( Per Game)?$/i, '3-Pointers Made Per Game').replace(/Field Goal Percentage/i, 'FG %').replace(/Free Throw Percentage/i, 'FT %').replace(/^Double Double$/i, 'Double-doubles');
        return { key: c.name, title, rows: top };
      }).filter((c) => c.rows.length);
    } catch { /* stats only */ }
  }
  return { groups, leaders, ranks: table ? { of: table.teams.length, scope, season: table.season } : null };
}

// Every team's current overall record in a league, from the standings (all college divisions). id -> '8-1'
export async function getRecords(lg) {
  const divs = LEAGUE[lg]?.college ? (DIVISIONS[lg] || [{ id: undefined }]).map((d) => d.id) : [undefined];
  const out = {};
  const res = await Promise.allSettled(divs.map((d) => getStandings(lg, d)));
  res.forEach((r) => { if (r.status === 'fulfilled') r.value.groups.forEach((g) => g.rows.forEach((x) => { if (x.overall && !out[x.team.id]) out[x.team.id] = x.overall; })); });
  return out;
}

// Short team names (Minnesota, not Minnesota Timberwolves) by id, from the standings. Last-five lists only carry full names.
export async function getTeamNames(lg) {
  const out = {};
  try { (await getStandings(lg, DIVISIONS[lg]?.[0]?.id)).groups.forEach((g) => g.rows.forEach((r) => { out[r.team.id] = r.team.name; })); } catch { /* full names then */ }
  return out;
}

/* ---------- players ---------- */
const expOf = (a) => {
  const e = a?.experience;
  if (!e) return '';
  if (e.abbreviation) return String(e.abbreviation);
  if (e.displayValue) return String(e.displayValue);
  return e.years == null ? '' : e.years === 0 ? 'Rookie' : `${e.years} yr`;
};
function normPlayerLite(a, lg) {
  return {
    id: String(a?.id ?? ''), lg,
    name: cleanText(a?.displayName || a?.fullName || a?.shortName || ''),
    jersey: a?.jersey != null ? String(a.jersey) : '',
    pos: a?.position?.abbreviation || '',
    cls: expOf(a),
    ht: a?.displayHeight || '', wt: a?.displayWeight || '',
  };
}
const byJersey = (x, y) => (parseInt(x.jersey, 10) || 999) - (parseInt(y.jersey, 10) || 999) || x.name.localeCompare(y.name);
const GROUP_TITLE = { offense: 'Offense', defense: 'Defense', specialteam: 'Special Teams', specialteams: 'Special Teams', injuredreserveorout: 'Injured', practicesquad: 'Practice Squad' };

// A team's roster. Football comes grouped (offense, defense, special teams); most other sports come as one list.
// Football positions sorted into the usual three units, for past rosters (which come as one list).
const UNIT = (pos) => (/^(QB|RB|FB|HB|WR|TE|OL|OT|OG|G|T|C|OC|IOL)$/i.test(pos) ? 'offense' : /^(K|PK|P|LS|KR|PR)$/i.test(pos) ? 'specialteams' : pos ? 'defense' : 'other');
// A past season's roster. ESPN's roster feed only knows the current season, but its stats feed keeps each season's
// list of players (as links), so read that and fetch the players a batch at a time.
async function pastRoster(lg, teamId, season) {
  const L = LEAGUE[lg];
  const base = `https://sports.core.api.espn.com/v2/sports/${L.sport}/leagues/${L.slug}/seasons/${season}`;
  const list = await get(`${base}/teams/${encodeURIComponent(teamId)}/athletes?limit=400&lang=en&region=us`);
  const refs = (list.items || []).map((x) => String(x.$ref || '').replace(/^http:/, 'https:')).filter(Boolean);
  const out = [];
  for (let i = 0; i < refs.length; i += 60) {
    const got = await Promise.allSettled(refs.slice(i, i + 60).map((r) => get(r)));
    got.forEach((g) => { if (g.status === 'fulfilled') out.push(g.value); });
  }
  const players = out.map((a) => normPlayerLite(a, lg)).filter((p) => p.id && p.name);
  if (L.sport !== 'football') return [{ position: 'Roster', items: players }];
  const by = {};
  for (const p of players) (by[UNIT(p.pos)] ||= []).push(p);
  return ['offense', 'defense', 'specialteams', 'other'].filter((k) => by[k]).map((k) => ({ position: k, items: by[k] }));
}
export async function getRoster(lg, teamId, season) {
  if (season) {
    const groups = (await pastRoster(lg, teamId, season)).map((g) => ({ title: GROUP_TITLE[g.position] || 'Roster', players: g.items.sort(byJersey) })).filter((g) => g.players.length);
    return { lg, teamId: String(teamId), groups, season };
  }
  const data = await get(url(SITE, lg, `/teams/${encodeURIComponent(teamId)}/roster`));
  const raw = data.athletes || [];
  const grouped = raw.length && Array.isArray(raw[0]?.items);
  const groups = (grouped ? raw : [{ position: 'Roster', items: raw }]).map((g) => {
    const key = String(g.position || g.name || 'Roster');
    return {
      title: GROUP_TITLE[key.toLowerCase().replace(/[^a-z]/g, '')] || key.replace(/^./, (c) => c.toUpperCase()),
      players: (g.items || []).map((a) => normPlayerLite(a, lg)).filter((p) => p.id && p.name).sort(byJersey),
    };
  }).filter((g) => g.players.length);
  return { lg, teamId: String(teamId), groups };
}

// Table titles sit in a narrow first column: "Season Averages" -> "Averages", "2026 Regular Season" -> "2026".
const shortTitle = (t) => cleanText(t).replace(/^(Season|Career)\s+/i, '').replace(/\s+(Regular\s+)?Season$/i, '').replace(/^Misc(ellaneous)?\s+Totals$/i, 'Misc').replace(/^Regular Season$/i, 'Season');
function normGamelog(d) {
  const labels = (d?.labels || []).map((l) => cleanText(l));
  const evs = d?.events || {};
  const spans = (d?.categories || []).filter((c) => c.count).map((c) => ({ title: cleanText(c.displayName || c.name || ''), count: c.count }));
  const seasons = (d?.seasonTypes || []).map((st) => {
    const rows = [];
    (st.categories || []).forEach((c) => (c.events || []).forEach((e) => {
      const ev = evs[e.eventId] || {};
      rows.push({
        id: String(e.eventId ?? ''), date: ev.gameDate || null,
        opp: ev.opponent?.abbreviation || ev.opponent?.displayName || '', at: ev.atVs || '',
        result: ev.gameResult || '', score: cleanText(ev.score || ''),
        stats: (e.stats || []).map((v) => String(v ?? '')),
      });
    }));
    const tot = st.summary?.stats?.find((x) => Array.isArray(x.stats))?.stats;
    return { title: shortTitle(st.displayName || ''), rows, totals: tot ? tot.map((v) => String(v ?? '')) : null };
  }).filter((x) => x.rows.length);
  // The seasons the feed can show this player's games for, newest first (its own season filter).
  const f = (d?.filters || []).find((x) => x.name === 'season');
  const years = (f?.options || []).map((o) => ({ value: String(o.value), label: cleanText(o.displayValue || String(o.value)) }));
  const out = { labels, spans: spans.reduce((n, x) => n + x.count, 0) === labels.length ? spans : [], seasons, years, year: f?.value ? String(f.value) : '' };
  return scoringFirst(trimKicking(out, (d?.names || []).map(String)));
}
// Basketball: points and plus-minus come right after the shooting, before rebounds, so the line reads FG, 3PT, FT, PTS.
function scoringFirst(g) {
  const L = g.labels, reb = L.indexOf('REB'), move = ['PTS', '+/-'].map((l) => L.indexOf(l)).filter((i) => i > reb);
  if (reb < 0 || !move.length || g.spans.length) return g;
  const order = [...L.keys()].filter((i) => i < reb && !move.includes(i)).concat(move, [...L.keys()].filter((i) => i >= reb && !move.includes(i)));
  const pick = (arr) => order.map((i) => arr[i] ?? '');
  return { ...g, labels: pick(L), seasons: g.seasons.map((st) => ({ ...st, rows: st.rows.map((r) => ({ ...r, stats: pick(r.stats) })), totals: st.totals ? pick(st.totals) : null })) };
}
// Kickers: the feed never fills the distance splits game by game (always 0-0, though the totals are real), and its first
// FG column is just the makes again. Keep FG made-tried first, then FG%, long, XP and points.
const SPAN_TITLE = { fieldgoals: 'Field Goals', pats: 'PATs' };
function trimKicking(g, names) {
  if (!names.includes('fieldGoalsMade-fieldGoalAttempts')) return g;
  const keep = names.map((n, i) => i).filter((i) => !/^fieldGoals$|^fieldGoalsMade\d/.test(names[i]));
  const fg = keep.find((i) => names[i] === 'fieldGoalsMade-fieldGoalAttempts');
  const order = [fg, ...keep.filter((i) => i !== fg && names[i] === 'fieldGoalPct'), ...keep.filter((i) => i !== fg && names[i] !== 'fieldGoalPct')];
  const pick = (arr) => order.map((i) => arr[i] ?? '');
  // Spans follow the columns: count what's left of each one.
  let at = 0;
  const spans = g.spans.map((sp) => { const from = at; at += sp.count; return { title: SPAN_TITLE[sp.title.toLowerCase()] || sp.title, count: order.filter((i) => i >= from && i < at).length }; }).filter((sp) => sp.count);
  return { ...g, labels: pick(g.labels).map((l) => l.trim()), spans, seasons: g.seasons.map((st) => ({ ...st, rows: st.rows.map((r) => ({ ...r, stats: pick(r.stats) })), totals: st.totals ? pick(st.totals) : null })) };
}
// One season of a player's game log.
export async function getGamelog(lg, id, season) {
  return normGamelog(await get(url(COMMON, lg, `/athletes/${encodeURIComponent(id)}/gamelog`, season ? { season: String(season) } : {})));
}
// Football's returning table runs punt returns and kick returns side by side with the same labels (ATT YDS TD ... ATT YDS TD).
// Name each run: [{ title: '', count: 1 } (games), { title: 'Punt', count: 5 }, { title: 'Kick', count: 5 }], or [] when there's only one kind.
function groupSpans(names) {
  const kind = (n) => (/punt/i.test(n) ? 'Punt' : /kick/i.test(n) ? 'Kick' : '');
  if (!names.some((n) => kind(n) === 'Punt') || !names.some((n) => kind(n) === 'Kick')) return [];
  const out = [];
  names.forEach((n) => { const t = kind(n), last = out[out.length - 1]; if (last && last.title === t) last.count++; else out.push({ title: t, count: 1 }); });
  return out;
}
function normCareer(d) {
  return (d?.categories || []).map((c) => ({
    key: String(c.name || ''), title: shortTitle(c.displayName || c.name || ''),
    // Returns: "RET" reads better than "ATT", and the kick side's "KRFC" is just a fair catch under its Kick header.
    labels: (c.labels || []).map((l) => cleanText(l)).map((l) => (/return/i.test(String(c.name || '')) ? (l === 'ATT' ? 'RET' : /^[KP]RFC$/.test(l) ? 'FC' : l) : l)),
    names: (c.names || []).map((n) => String(n || '')), // the feed's stat keys, matching the headline tiles' keys
    spans: /return/i.test(String(c.name || '')) ? groupSpans((c.names || []).map((n) => String(n || ''))) : [],
    rows: (c.statistics || []).map((x) => ({
      year: Number(x.season?.year) || 0,
      season: String(x.season?.displayName || x.season?.year || ''),
      teamId: String(x.teamId ?? x.team?.id ?? ''), teamSlug: String(x.teamSlug || ''),
      // A traded player's season comes as one row per team plus a combined row, which names no team: call that one TOT.
      team: /totals?$/i.test(String(x.teamSlug || '')) ? 'TOT' : String(x.team?.abbreviation || x.teamAbbreviation || '').toUpperCase(),
      stats: (x.stats || []).map((v) => String(v ?? '')),
    })).filter((r) => r.stats.length).sort((x, y) => x.year - y.year),
    totals: Array.isArray(c.totals) && c.totals.length ? c.totals.map((v) => String(v ?? '')) : null,
  })).filter((c) => c.rows.length && c.labels.length && !/misc/i.test(c.key + ' ' + c.title)); // the misc table is ejections, flagrants and ratings nobody asks for
}

// One team's name and colors by id (a player's old team). The league team list is blocked for browsers, this is not.
// (The site feed's single-team read sends no browser permission header, so phones can't use it; the core API's can.)
export async function getTeamLite(lg, id) {
  const L = LEAGUE[lg];
  try {
    const d = await get(`https://sports.core.api.espn.com/v2/sports/${L.sport}/leagues/${L.slug}/teams/${encodeURIComponent(id)}?lang=en&region=us`);
    if (d?.id) return normTeam(d, lg);
  } catch { /* try the site feed (works outside a browser) */ }
  const d = await get(url(SITE, lg, `/teams/${encodeURIComponent(id)}`));
  return d.team?.id ? normTeam(d.team, lg) : null;
}
// One player: who they are, this season, game by game, and the career. Any piece can be missing.
export async function getPlayer(lg, id) {
  const pid = encodeURIComponent(id);
  const [info, log, stats, core] = await Promise.allSettled([
    get(url(COMMON, lg, `/athletes/${pid}`)),
    get(url(COMMON, lg, `/athletes/${pid}/gamelog`)),
    get(url(COMMON, lg, `/athletes/${pid}/stats`)),
    get(`https://sports.core.api.espn.com/v2/sports/${LEAGUE[lg].sport}/leagues/${LEAGUE[lg].slug}/athletes/${pid}?lang=en&region=us`),
  ]);
  // The feed links a pro to his college page and back. { lg, id, kind: 'college' | 'pro' } when the other page is one we cover.
  let other = null;
  if (core.status === 'fulfilled') {
    const kind = core.value.collegeAthlete ? 'college' : core.value.proAthlete ? 'pro' : '';
    const m = /leagues\/([^/]+)\/athletes\/(\d+)/.exec(String(core.value[kind + 'Athlete']?.$ref || ''));
    const to = m && Object.values(LEAGUE).find((L) => L.slug === m[1]);
    if (to && to.id !== lg) other = { lg: to.id, id: m[2], kind };
  }
  if (info.status === 'rejected' && log.status === 'rejected' && stats.status === 'rejected') throw info.reason;
  const a = info.status === 'fulfilled' ? (info.value.athlete || info.value || {}) : {};
  // Name the team for each career season (a transfer's old school). The stats read may list its teams;
  // if not, the league's team list knows every id.
  // Football's scoring table only repeats the touchdowns already in passing, rushing and receiving: leave it out.
  const career = (stats.status === 'fulfilled' ? normCareer(stats.value) : []).filter((c) => !(LEAGUE[lg]?.sport === 'football' && /scoring/i.test(c.key + ' ' + c.title)));
  const need = career.flatMap((c) => c.rows).filter((r) => !r.team && r.teamId);
  if (need.length) {
    const known = new Map();
    const tv = stats.value.teams;
    (Array.isArray(tv) ? tv : Object.entries(tv || {}).map(([k, v]) => ({ id: k, ...v }))).forEach((t) => { if (t?.abbreviation) known.set(String(t.id), String(t.abbreviation).toUpperCase()); });
    if (need.some((r) => !known.has(r.teamId))) { try { (await listTeams(lg)).forEach((t) => { if (!known.has(t.id)) known.set(t.id, t.abbr); }); } catch { /* fall through to the slug */ } }
    need.forEach((r) => { r.team = known.get(r.teamId) || r.teamSlug.split('-')[0].slice(0, 8).toUpperCase(); });
  }
  // A college record can list a conference as the player's "team" ("American" for a Stephen F. Austin receiver). When the listed team
  // isn't a school we know, use the school on his latest stats row instead.
  let school = a.team?.id ? normTeam(a.team, lg) : null;
  // A real school comes with a mascot name and logos; a conference listed as the team ("American") has neither.
  const fake = a.team?.id && !a.team.name && !(a.team.logos || []).length;
  if (LEAGUE[lg]?.college && (fake || !school)) {
    const last = career.flatMap((c) => c.rows).filter((r) => r.teamId).sort((x, y) => y.year - x.year)[0];
    if (last && last.teamId !== school?.id) {
      // The stats read already carries his schools; else look the school up.
      const tv = stats.status === 'fulfilled' ? stats.value.teams : null;
      const hit = (Array.isArray(tv) ? tv : Object.values(tv || {})).find((t) => String(t?.id) === last.teamId);
      if (hit) school = normTeam(hit, lg);
      else { try { school = (await getTeamLite(lg, last.teamId)) || school; } catch { /* keep what the feed listed */ } }
    }
  }
  const sum = a.statsSummary || {};
  const born = a.displayBirthPlace || [a.birthPlace?.city, a.birthPlace?.state || a.birthPlace?.country].filter(Boolean).join(', ');
  return {
    player: {
      ...normPlayerLite({ ...a, id: a.id ?? id }, lg),
      posName: a.position?.displayName || '',
      team: school,
      from: cleanText(born || ''),
      status: cleanText(a.status?.name && a.status.type !== 'active' ? a.status.name : ''),
    },
    summary: {
      title: cleanText(sum.displayName || ''),
      // The feed ranks each headline stat against the league ("12th"); past 150th the tile says "150+", like ESPN.
      items: (sum.statistics || []).map((x) => {
        const rank = Number(x.rank) || Number(/(\d+)/.exec(String(x.rankDisplayValue || ''))?.[1]) || 0;
        return { key: String(x.name || ''), label: cleanText(x.abbreviation || x.shortDisplayName || x.displayName || ''), value: String(x.displayValue ?? ''), rank: rank > 0 ? rank : 0, tied: /^T/i.test(String(x.rankDisplayValue || '')) };
      }).filter((x) => x.label && x.value).slice(0, 4),
    },
    gamelog: log.status === 'fulfilled' ? normGamelog(log.value) : { labels: [], spans: [], seasons: [] },
    career, other,
    missing: { info: info.status === 'rejected', gamelog: log.status === 'rejected', career: stats.status === 'rejected' },
  };
}

// Plus-minus for one whole game from its summary, for feeds that do not send it (college hoops). { athleteId: n } or null.
export function plusMinusFromSummary(d) {
  const comp = d?.header?.competitions?.[0];
  const side = (k) => String((comp?.competitors || []).find((c) => c.homeAway === k)?.team?.id ?? (comp?.competitors || []).find((c) => c.homeAway === k)?.id ?? '');
  const awayId = side('away'), homeId = side('home');
  if (!awayId || !homeId) return null;
  return plusMinusFromPlays(d.plays, startersOf(d.boxscore, [awayId, homeId]), awayId, homeId);
}

// Plus-minus for hoops players. The player feeds leave it out, so pros get it from the core service (the season total,
// plus one small read per game for the game log). College works it out from each game's play-by-play.
export const hasPlusMinus = (lg) => LEAGUE[lg]?.sport === 'basketball';
export const signed = (n) => (n > 0 ? `+${n}` : String(n));
// A finished game's plus-minus never changes, so keep it on the phone: the next page from that game is instant.
const pmCache = {
  get(k) { try { const v = localStorage.getItem('fr.pm2.' + k); return v ? JSON.parse(v) : null; } catch { return null; } },
  set(k, v) { try { localStorage.setItem('fr.pm2.' + k, JSON.stringify(v)); } catch { /* storage full or blocked: just refetch next time */ } },
};
// One game's plus-minus from its play-by-play, plus who each player is: { pm: {id: n}, who: {id: [name, pos, jersey, teamId]} }.
async function gamePlusMinus(lg, eid) {
  const hit = pmCache.get(`${lg}.${eid}`);
  if (hit) return hit;
  const d = await get(url(SITE, lg, '/summary', { event: eid }));
  const pm = plusMinusFromSummary(d);
  if (!pm) return null;
  const who = {};
  (d.boxscore?.players || []).forEach((t) => (t.statistics?.[0]?.athletes || []).forEach((a) => {
    const x = a.athlete || {};
    if (x.id != null && !a.didNotPlay) who[String(x.id)] = [cleanText(x.displayName || x.shortName || ''), x.position?.abbreviation || '', x.jersey != null ? String(x.jersey) : '', String(t.team?.id ?? '')];
  }));
  const out = { pm, who };
  if (d.header?.competitions?.[0]?.status?.type?.completed) pmCache.set(`${lg}.${eid}`, out);
  return out;
}
// Run jobs a few at a time.
async function inBatches(list, n, fn) {
  const queue = [...list];
  await Promise.all(Array.from({ length: n }, async () => { for (let x = queue.shift(); x !== undefined; x = queue.shift()) { try { await fn(x); } catch { /* skip that one */ } } }));
}
// College: work it out from each game's play-by-play, for every game in this season's log.
async function collegePlusMinus(lg, id) {
  const pid = encodeURIComponent(id);
  const log = await get(url(COMMON, lg, `/athletes/${pid}/gamelog`));
  const ids = [...new Set((log.seasonTypes || []).flatMap((st) => (st.categories || []).flatMap((c) => (c.events || []).map((e) => String(e.eventId ?? '')))).filter(Boolean))];
  const games = {};
  await inBatches(ids, 6, async (eid) => { const g = await gamePlusMinus(lg, eid); if (g && g.who[String(id)]) games[eid] = g.pm[String(id)] ?? 0; });
  const vals = Object.values(games);
  return { year: null, total: vals.length ? vals.reduce((n, v) => n + v, 0) : null, games, n: vals.length };
}
// A team's plus-minus leaders for a season, per game, as a Team Leaders category. Players need half the team's games.
export async function getTeamPlusMinus(lg, teamId, season) {
  const L = LEAGUE[lg];
  const tid = String(teamId);
  const tally = new Map(); // id -> { total, gp, name, pos, jersey }
  let teamGames = 0;
  if (L.college) {
    const sched = await get(url(SITE, lg, `/teams/${encodeURIComponent(tid)}/schedule`, season ? { season: String(season) } : {}));
    const ids = (sched.events || []).filter((e) => e.competitions?.[0]?.status?.type?.completed).map((e) => String(e.id));
    await inBatches(ids, 6, async (eid) => {
      const g = await gamePlusMinus(lg, eid);
      if (!g) return;
      teamGames++;
      Object.entries(g.who).forEach(([pid, [name, pos, jersey, t]]) => {
        if (t !== tid) return;
        const r = tally.get(pid) || { total: 0, gp: 0, name, pos, jersey };
        r.total += g.pm[pid] ?? 0; r.gp++; tally.set(pid, r);
      });
    });
  } else {
    const base = `https://sports.core.api.espn.com/v2/sports/${L.sport}/leagues/${L.slug}`;
    const yr = Number(season) || null;
    if (!yr) return null;
    const roster = await getRoster(lg, tid);
    const players = roster.groups.flatMap((g) => g.players);
    await inBatches(players, 8, async (p) => {
      const d = await get(`${base}/seasons/${yr}/types/2/athletes/${encodeURIComponent(p.id)}/statistics?lang=en&region=us`);
      let pm = null, gp = 0;
      for (const c of d?.splits?.categories || []) for (const x of c.stats || []) { if (x.name === 'plusMinus') pm = Number(x.value); if (x.name === 'gamesPlayed') gp = Number(x.value) || gp; }
      if (Number.isFinite(pm) && gp) { tally.set(p.id, { total: pm, gp, name: p.name, pos: p.pos, jersey: p.jersey }); teamGames = Math.max(teamGames, gp); }
    });
  }
  const need = Math.max(1, Math.ceil(teamGames / 2));
  const rows = [...tally.entries()].filter(([, r]) => r.gp >= need && r.name).map(([pid, r]) => ({ id: pid, name: r.name, pos: r.pos, jersey: r.jersey, avg: r.total / r.gp, total: r.total }))
    .sort((a, b) => b.avg - a.avg || b.total - a.total).slice(0, 3)
    .map((r) => ({ id: r.id, name: r.name, pos: r.pos, jersey: r.jersey, value: signed(Math.round(r.avg * 10) / 10), detail: `${signed(r.total)} total` }));
  return rows.length ? { key: 'plusMinus', title: '+/- Per Game', rows } : null;
}
export async function getPlusMinus(lg, id) {
  const L = LEAGUE[lg];
  if (L.college) return collegePlusMinus(lg, id);
  const base = `https://sports.core.api.espn.com/v2/sports/${L.sport}/leagues/${L.slug}`;
  const pid = encodeURIComponent(id);
  const log = await get(`${base}/athletes/${pid}/eventlog?limit=200&lang=en&region=us`);
  const year = Number(/seasons\/(\d{4})/.exec(String(log.$ref || ''))?.[1]) || null;
  const items = (log.events?.items || []).filter((x) => x.played && x.statistics?.$ref);
  const pmOf = (d) => { for (const c of d?.splits?.categories || []) for (const x of c.stats || []) if (x.name === 'plusMinus') return Number(x.value); return null; };
  const games = {};
  // The season total and the games load side by side; a few games at a time, so a full season does not fire 80 reads at once.
  const totalP = year ? get(`${base}/seasons/${year}/types/2/athletes/${pid}/statistics?lang=en&region=us`).then(pmOf, () => null) : Promise.resolve(null);
  const queue = [...items];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let x = queue.shift(); x; x = queue.shift()) {
      try {
        const eid = /events\/(\d+)/.exec(String(x.event?.$ref || ''))?.[1];
        const v = pmOf(await get(String(x.statistics.$ref).replace(/^http:/, 'https:')));
        if (eid && Number.isFinite(v)) games[eid] = v;
      } catch { /* that game stays blank */ }
    }
  }));
  let total = await totalP;
  // No season read: add up the games instead.
  if (!Number.isFinite(total) && Object.keys(games).length) total = Object.values(games).reduce((n, v) => n + v, 0);
  return { year, total: Number.isFinite(total) ? total : null, games };
}

// Player search across every league the app covers. The feed's own search, asked as you type.
const LEAGUE_NUM = { 28: 'nfl', 23: 'cfb', 46: 'nba', 90: 'nhl', 10: 'mlb', 41: 'ncaam', 54: 'ncaaw', 59: 'wnba', 700: 'epl', 770: 'mls' };
// The feed's search only matches a partial last word when it is capitalized ("Bo N" finds Bo Nix, "bo n" finds nothing),
// so ask in title case, and as typed if that comes back empty.
const titleCase = (t) => t.replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
export async function searchPlayers(text) {
  const ask = async (t) => {
    const d = await get(`${SEARCH}?${new URLSearchParams({ query: t, limit: '25', type: 'player' })}`);
    return d.items || d.results?.flatMap((r) => r.contents || r.items || []) || [];
  };
  const tc = titleCase(text.trim());
  let items = await ask(tc);
  if (!items.length && tc !== text.trim()) items = await ask(text.trim());
  const out = [], seen = new Set();
  for (const it of items) {
    if (it.type && it.type !== 'player') continue;
    const slug = typeof it.league === 'string' ? it.league : it.league?.slug || it.defaultLeagueSlug || '';
    const num = /~l:(\d+)/.exec(String(it.uid || ''))?.[1];
    // Fighters come back with the MMA sport (s:3301) and no league; their pages live under UFC.
    const lg = LEAGUES.find((l) => l.slug === slug)?.id || LEAGUE_NUM[num] || (/^s:3301~/.test(String(it.uid || '')) ? 'ufc' : null);
    const id = String(it.id ?? /~a:(\d+)/.exec(String(it.uid || ''))?.[1] ?? '');
    if (!lg || !id || seen.has(lg + id)) continue;
    seen.add(lg + id);
    const rel = (it.teamRelationships || [])[0];
    const tm = rel?.core?.id ? normTeam(rel.core, lg) : null;
    out.push({ id, lg, name: cleanText(it.displayName || it.name || ''), team: lg === 'ufc' ? 'Fighter' : cleanText(rel?.displayName || rel?.core?.displayName || it.subtitle || it.description || ''),
      jersey: lg === 'ufc' ? cleanText(it.displayName || '').split(/\s+/).map((w) => w[0] || '').join('').slice(0, 2).toUpperCase() : String(it.jersey ?? '').replace(/[^\d]/g, '').slice(0, 2), color: lg === 'ufc' ? LEAGUE.ufc.color : tm?.color || '', pos: String(it.position?.abbreviation || it.position?.name || '').slice(0, 3) });
  }
  return out.filter((p) => p.name);
}

/* ---------- college polls ---------- */
// Polls in the order fans care about: the Playoff committee when it is out, then AP, then Coaches.
const POLL_ORDER = (p) => (/playoff|cfp/i.test(p.name + p.type) ? 0 : /\bap\b/i.test(p.name + ' ' + p.type) ? 1 : /coach|usa/i.test(p.name + p.type) ? 2 : 3);
// When a poll came out. The feed has used several field names for this, at the poll and at the top level.
const okDate = (v) => (v && !isNaN(new Date(v)) ? String(v) : null);
const releasedOf = (p, d) => okDate(p.date) || okDate(p.lastUpdated) || okDate(p.releaseDate) || okDate(p.occurrence?.date)
  || okDate(p.occurrence?.lastUpdated) || okDate(d?.date) || okDate(d?.lastUpdated) || null;
function normPolls(d, lg) {
  const team = (r) => normTeam({ ...(r.team || {}), id: r.team?.id ?? r.id }, lg);
  return (d?.rankings || []).map((p) => ({
    id: String(p.id ?? p.type ?? p.name ?? ''),
    name: cleanText(p.shortName || p.name || 'Poll'),
    full: cleanText(p.name || p.shortName || 'Poll'),
    type: String(p.type || ''),
    week: Number(p.occurrence?.number) || 0,
    released: releasedOf(p, d), // when this poll came out
    note: cleanText(p.occurrence?.displayValue || p.headline || ''),
    ranks: (p.ranks || []).map((r) => {
      const cur = Number(r.current), prev = Number(r.previous);
      return {
        rank: cur, team: team(r),
        record: String(r.recordSummary || r.team?.record || ''),
        points: Number(r.points) || 0, firstPlace: Number(r.firstPlaceVotes) || 0,
        move: !prev ? 'new' : prev === cur ? 0 : prev - cur, // positive = climbed
      };
    }).filter((r) => r.rank && r.team.id).sort((a, b) => a.rank - b.rank),
    others: (p.others || []).map((r) => ({ team: team(r), points: Number(r.points) || 0 })).filter((r) => r.team.id && r.points).sort((a, b) => b.points - a.points),
    dropped: (p.droppedOut || []).map((r) => team(r)).filter((t) => t.id),
  })).filter((p) => p.ranks.length);
}
const isPlayoff = (p) => /playoff|cfp/i.test(p.name + p.full + p.type);
// A division poll from the core feed (teams come as links there, so names come from that division's standings).
async function lastDivPoll(season, week, pid, div, name) {
  let r = null;
  for (let w = week; w >= Math.max(1, week - 6) && !r; w--) {
    try { const x = await get(`${CORE}/seasons/${season}/types/2/weeks/${w}/rankings/${pid}`); if ((x.ranks || []).length) r = x; } catch { /* not that week */ }
  }
  if (!r) return null;
  const teams = new Map();
  try { (await getStandings('cfb', div)).groups.forEach((g) => g.rows.forEach((x) => teams.set(String(x.team.id), x.team))); } catch { /* ids only */ }
  const idOf = (x) => String(x.team?.$ref || '').split('/teams/')[1]?.split('?')[0];
  const team = (id) => teams.get(id) || normTeam({ id, abbreviation: '', displayName: '' }, 'cfb');
  return {
    id: String(pid), name, full: cleanText(r.name || name), type: String(r.type || ''),
    week: Number(r.occurrence?.number) || 0, released: releasedOf(r, null), note: cleanText(r.occurrence?.displayValue || ''),
    ranks: (r.ranks || []).map((x) => {
      const cur = Number(x.current), prev = Number(x.previous), id = idOf(x);
      return { rank: cur, team: team(id), record: String(x.record?.summary || ''), points: Number(x.points) || 0, firstPlace: Number(x.firstPlaceVotes) || 0, move: !prev ? 'new' : prev === cur ? 0 : prev - cur };
    }).filter((x) => x.rank && x.team.id && teams.has(x.team.id)).sort((a, b) => a.rank - b.rank),
    others: (r.others || []).map((x) => ({ team: team(idOf(x)), points: Number(x.points) || 0 })).filter((x) => teams.has(x.team.id) && x.points).sort((a, b) => b.points - a.points),
    dropped: [],
  };
}
const CORE = 'https://sports.core.api.espn.com/v2/sports/football/leagues/college-football';
async function coreCfp(d, polls) {
  const week = Math.max(Number(d.latestWeek?.number) || 0, ...polls.map((p) => p.week));
  const now = new Date();
  const season = Number(d.latestSeason?.year || d.season?.year) || (now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear());
  if (!week) return null;
  let names = null;
  for (const w of [week + 1, week, week - 1, week - 2]) {
    if (w < 1) continue;
    let r;
    try { r = await get(`${CORE}/seasons/${season}/types/2/weeks/${w}/rankings/21?lang=en&region=us`); } catch { continue; }
    if (!Array.isArray(r?.ranks) || !r.ranks.length) continue;
    if (!names) {
      names = new Map();
      try { (await getStandings('cfb')).groups.forEach((g) => g.rows.forEach((x) => names.set(x.team.id, x.team))); } catch { /* ids only */ }
    }
    const idOf = (x) => String(x?.team?.id ?? /\/teams\/(\d+)/.exec(String(x?.team?.$ref || ''))?.[1] ?? '');
    const ranks = r.ranks.map((x) => {
      const id = idOf(x), known = names.get(id), cur = Number(x.current), prev = Number(x.previous);
      const team = known || normTeam({ id, displayName: `Team ${id}`, abbreviation: '' }, 'cfb');
      return { rank: cur, team, record: String(x.record?.summary || x.recordSummary || ''), points: 0, firstPlace: 0, move: !prev ? 'new' : prev === cur ? 0 : prev - cur };
    }).filter((x) => x.rank && x.team.id).sort((a, b) => a.rank - b.rank);
    if (!ranks.length) continue;
    return {
      id: '21', name: 'CFP Rankings', full: cleanText(r.name || 'College Football Playoff Rankings'), type: 'cfp',
      week: w, note: cleanText(r.occurrence?.displayValue || `Week ${w}`), released: releasedOf(r, null),
      ranks, others: [], dropped: [],
    };
  }
  return null;
}
export async function getRankings(lg) {
  const d = await get(url(SITE, lg, '/rankings'));
  const polls = normPolls(d, lg);
  // The site feed often leaves the committee's ranking out. The feed's core service keeps every week of it (poll 21),
  // with teams as links, so names come from the standings. Try this week, then the weeks before it.
  if (lg === 'cfb' && polls.length && !polls.some(isPlayoff)) {
    try { const cfp = await coreCfp(d, polls); if (cfp) polls.push(cfp); } catch { /* the polls still show */ }
  }
  // The D-II and D-III polls stop at the end of the regular season and then drop off the site feed: keep showing the last one.
  if (lg === 'cfb' && polls.length) {
    const week = Math.max(Number(d.latestWeek?.number) || 0, ...polls.map((p) => p.week));
    const now = new Date(), season = Number(d.latestSeason?.year || d.season?.year) || (now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear());
    const add = await Promise.all([[20, 'fcs', 'FCS Coaches Poll'], [11, 'd2', 'D-II Coaches Poll'], [12, 'd3', 'D-III Coaches Poll']].filter(([pid]) => !polls.some((p) => p.id === String(pid)))
      .map(([pid, div, name]) => lastDivPoll(season, week, pid, div, name).catch(() => null)));
    add.filter(Boolean).forEach((p) => polls.push(p));
  }
  polls.sort((a, b) => POLL_ORDER(a) - POLL_ORDER(b));
  return { lg, polls };
}

/* ---------- league stats: leaders and team tables ---------- */
// Deep lists for one leader category, from the feed's per-stat leaderboard (hundreds deep, checked live).
// Each leader category maps to [stat group, stat name, category the feed wants filled] (formats checked live). Percentages and goalie
// rates are left out on purpose: that board does not apply minimums, so a 1-for-1 shooter would lead.
const DEEP = {
  hockey: {
    goals: ['offensive', 'goals'], assists: ['offensive', 'assists'], points: ['offensive', 'points'], plusMinus: ['general', 'plusMinus'],
    penaltyMinutes: ['penalties', 'penaltyMinutes'], shutouts: ['defensive', 'shutouts'],
  },
  // Baseball: rate stats read the qualified list (the feed's default: 3.1 plate appearances or 1 inning per team game),
  // counting stats everyone (isqualified=false), so closers and part-timers count. [group, stat, category, 'asc' for lowest-first, all players]
  baseball: {
    avg: ['batting', 'avg', 'batting'], onBasePct: ['batting', 'onBasePct', 'batting'], slugAvg: ['batting', 'slugAvg', 'batting'], OPS: ['batting', 'OPS', 'batting'],
    homeRuns: ['batting', 'homeRuns', 'batting', 'desc', true], RBIs: ['batting', 'RBIs', 'batting', 'desc', true], runs: ['batting', 'runs', 'batting', 'desc', true],
    hits: ['batting', 'hits', 'batting', 'desc', true], stolenBases: ['batting', 'stolenBases', 'batting', 'desc', true],
    ERA: ['pitching', 'ERA', 'pitching', 'asc'], WHIP: ['pitching', 'WHIP', 'pitching', 'asc'],
    wins: ['pitching', 'wins', 'pitching', 'desc', true], strikeouts: ['pitching', 'strikeouts', 'pitching', 'desc', true], saves: ['pitching', 'saves', 'pitching', 'desc', true],
    holds: ['pitching', 'holds', 'pitching', 'desc', true], qualityStarts: ['pitching', 'qualityStarts', 'pitching', 'desc', true],
  },
  football: {
    passingYards: ['passing', 'passingYards', 'offense:passing'], passingTouchdowns: ['passing', 'passingTouchdowns', 'offense:passing'], quarterbackRating: ['passing', 'QBRating', 'offense:passing'],
    rushingYards: ['rushing', 'rushingYards', 'offense:rushing'], rushingTouchdowns: ['rushing', 'rushingTouchdowns', 'offense:rushing'],
    receivingYards: ['receiving', 'receivingYards', 'offense:receiving'], receptions: ['receiving', 'receptions', 'offense:receiving'], receivingTouchdowns: ['receiving', 'receivingTouchdowns', 'offense:receiving'],
    sacks: ['defensive', 'sacks', 'defense'], totalTackles: ['defensive', 'totalTackles', 'defense'], passesDefended: ['defensive', 'passesDefended', 'defense'],
    totalPoints: ['scoring', 'totalPoints', 'scoring'],
    // Boards the leaders page doesn't list, reachable from a player's rank tile (counting stats only: the feed's
    // average boards include tiny samples and wouldn't match the rank shown).
    rushingAttempts: ['rushing', 'rushingAttempts', 'offense:rushing'], soloTackles: ['defensive', 'soloTackles', 'defense'],
    tacklesForLoss: ['defensive', 'tacklesForLoss', 'defense'], fumblesForced: ['general', 'fumblesForced', 'defense'],
    // Kicking boards added to the leaders page (the feed has none): everyone, so a kicker with few tries still counts.
    fieldGoalsMade: ['kicking', 'fieldGoalsMade', 'specialTeams:kicking', 'desc', true], longFieldGoalMade: ['kicking', 'longFieldGoalMade', 'specialTeams:kicking', 'desc', true],
  },
  basketball: {
    pointsPerGame: ['offensive', 'avgPoints'], assistsPerGame: ['offensive', 'avgAssists'], reboundsPerGame: ['general', 'avgRebounds'],
    stealsPerGame: ['defensive', 'avgSteals'], blocksPerGame: ['defensive', 'avgBlocks'], '3PointsMadePerGame': ['offensive', 'avgThreePointFieldGoalsMade'],
    minutesPerGame: ['general', 'avgMinutes'], doubleDouble: ['general', 'doubleDouble'], points: ['offensive', 'points'], avgTurnovers: ['offensive', 'avgTurnovers'], foulsPerGame: ['general', 'avgFouls'],
  },
  hockey: {
    goals: ['offensive', 'goals'], assists: ['offensive', 'assists'], points: ['offensive', 'points'], plusMinus: ['general', 'plusMinus'],
    penaltyMinutes: ['penalties', 'penaltyMinutes'], wins: ['general', 'wins'], shutouts: ['defensive', 'shutouts'],
  },
};
// Average boards with the NFL's minimum (per TEAM game: 6.25 carries, 1.875 catches), so a tile's rank can be checked.
// The feed's own average lists let in players with a handful of tries, and its ranks don't match any cutoff.
export const QUALIFIED = {
  football: {
    yardsPerRushAttempt: { group: 'rushing', cat: 'offense:rushing', vol: 'rushingAttempts', per: 6.25, title: 'Yards Per Carry', min: 'MIN 6.25 CAR/G' },
    yardsPerReception: { group: 'receiving', cat: 'offense:receiving', vol: 'receptions', per: 1.875, title: 'Yards Per Catch', min: 'MIN 1.875 REC/G' },
    completionPct: { group: 'passing', cat: 'offense:passing', vol: 'passingAttempts', per: 14, title: 'Completion %', min: 'MIN 14 ATT/G' },
    yardsPerPassAttempt: { group: 'passing', cat: 'offense:passing', vol: 'passingAttempts', per: 14, title: 'Yards Per Pass', min: 'MIN 14 ATT/G' },
    // Picks thrown: fewest first, so a qualified passer with 0 is 1st and the most is last.
    interceptionsThrown: { group: 'passing', stat: 'interceptions', asc: true, cat: 'offense:passing', vol: 'passingAttempts', per: 14, title: 'Interceptions Thrown', min: 'MIN 14 ATT/G' },
    // The leaders card (the feed calls passer rating quarterbackRating) and the player tile both rank on this.
    quarterbackRating: { group: 'passing', stat: 'QBRating', cat: 'offense:passing', vol: 'passingAttempts', per: 14, title: 'Quarterback Rating', min: 'MIN 14 ATT/G' },
    adjQBR: { group: 'passing', cat: 'offense:passing', vol: 'passingAttempts', per: 14, title: 'QBR', min: 'MIN 14 ATT/G' },
    fieldGoalPct: { group: 'kicking', cat: 'specialTeams:kicking', vol: 'fieldGoalAttempts', per: 1, title: 'Field Goal %', min: 'MIN 1 FGA/G' },
    grossAvgPuntYards: { group: 'punting', cat: 'specialTeams:punting', vol: 'punts', per: 2.5, title: 'Punting Average', min: 'MIN 2.5 PUNTS/G' },
    netAvgPuntYards: { group: 'punting', cat: 'specialTeams:punting', vol: 'punts', per: 2.5, title: 'Net Punting Average', min: 'MIN 2.5 PUNTS/G' },
    yardsPerKickReturn: { group: 'returning', cat: 'specialTeams:returning', vol: 'kickReturns', per: 1.25, title: 'Kick Return Average', min: 'MIN 1.25 RET/G' },
    yardsPerPuntReturn: { group: 'returning', cat: 'specialTeams:returning', vol: 'puntReturns', per: 1.25, title: 'Punt Return Average', min: 'MIN 1.25 RET/G' },
  },
};
// Hoops, the NBA's rules per TEAM game: FG% 3.66 makes, FT% 1.52 makes, 3PT% 1 make; per-game averages need 70% of the
// team's games (rounded up). [category, value, makes column for percentages (else null), title, label]
const HOOPS_Q = {
  pointsPerGame: ['offensive', 'points', null, 'Points Per Game', 'MIN 70% OF GAMES'],
  reboundsPerGame: ['general', 'rebounds', null, 'Rebounds Per Game', 'MIN 70% OF GAMES'],
  assistsPerGame: ['offensive', 'assists', null, 'Assists Per Game', 'MIN 70% OF GAMES'],
  stealsPerGame: ['defensive', 'steals', null, 'Steals Per Game', 'MIN 70% OF GAMES'],
  blocksPerGame: ['defensive', 'blocks', null, 'Blocks Per Game', 'MIN 70% OF GAMES'],
  minutesPerGame: ['general', 'minutes', null, 'Minutes Per Game', 'MIN 70% OF GAMES'],
  '3PointsMadePerGame': ['offensive', 'threePointFieldGoalsMade', null, '3-Pointers Made Per Game', 'MIN 70% OF GAMES'],
  avgTurnovers: ['offensive', 'turnovers', null, 'Turnovers Per Game', 'MIN 70% OF GAMES'],
  foulsPerGame: ['general', 'fouls', null, 'Fouls Per Game', 'MIN 70% OF GAMES'],
  fieldGoalPercentage: ['offensive', 'fieldGoalsAttempted', 'fieldGoalsMade', 'Field Goal %', 'MIN 3.66 FGM/G', 3.66],
  '3PointPct': ['offensive', 'threePointFieldGoalsAttempted', 'threePointFieldGoalsMade', '3-Point %', 'MIN 1 3PM/G', 1],
  FreeThrowPct: ['offensive', 'freeThrowsAttempted', 'freeThrowsMade', 'Free Throw %', 'MIN 1.52 FTM/G', 1.52],
};
QUALIFIED.basketball = Object.fromEntries(Object.entries(HOOPS_Q).map(([k, v]) => [k, { hoops: v, title: v[3], min: v[4] }]));
export const qualifiedRule = (lg, key) => QUALIFIED[LEAGUE[lg]?.sport]?.[key] || null;
// Division I team ids for college hoops: the D-I standings plus the league's team list. Throws if neither answers, so a
// board is never built (and kept) with small-college players mixed in.
const d1P = new Map();
function d1Ids(lg) {
  if (!d1P.has(lg)) {
    d1P.set(lg, Promise.allSettled([getStandings(lg), listTeams(lg)]).then(([st, ts]) => {
      const ids = new Set();
      if (st.status === 'fulfilled') st.value.groups.forEach((g) => g.rows.forEach((r) => ids.add(String(r.team.id))));
      if (ts.status === 'fulfilled') ts.value.forEach((t) => ids.add(String(t.id)));
      if (ids.size < 200) throw new FeedError('Could not read the Division I team list.', 0);
      return ids;
    }).catch((e) => { d1P.delete(lg); throw e; }));
  }
  return d1P.get(lg);
}
// A past season for the full-list stat reads (regular season); nothing for the current one.
const seasonQ = (season) => (season ? { season: String(season), seasontype: '2' } : {});
// Every qualified hoops board from one read of the league's players (pros: everyone; college: the 2,000 busiest).
const hoopsP = new Map();
function hoopsBoards(lg, season) {
  const mk = `${lg}:${season || ''}`;
  if (!hoopsP.has(mk)) {
    const pages = LEAGUE[lg].college ? [1, 2, 3, 4] : [1];
    // College: the feed mixes in NAIA and small-college players, so keep Division I teams only.
    const d1 = LEAGUE[lg].college ? d1Ids(lg) : Promise.resolve(null);
    hoopsP.set(mk, Promise.all([d1, ...pages.map((pg) => get(url(COMMON, lg, '/statistics/byathlete', { sort: 'general.avgMinutes:desc', limit: '500', ...seasonQ(season), ...(pg > 1 ? { page: String(pg) } : {}) })).catch(() => null))]).then(([ids, ...ds]) => {
      const rows = ds.filter(Boolean).flatMap(byAthleteRows).filter((x) => !ids || ids.has(String(x.a.teamId ?? '')));
      const tg = new Map();
      rows.forEach((x) => { const t = String(x.a.teamId ?? ''), gp = x.at('general', 'gamesPlayed'); if (t && gp > (tg.get(t) || 0)) tg.set(t, gp); });
      const out = {};
      for (const [key, [cat, col, made, , , per]] of Object.entries(HOOPS_Q)) {
        out[key] = rows.map((x) => {
          const gp = x.at('general', 'gamesPlayed'), team = Math.max(tg.get(String(x.a.teamId ?? '')) || 0, gp || 0);
          const tot = x.at(cat, col), mk = made ? x.at(cat, made) : null;
          const ok = gp > 0 && (made ? mk >= per * team : gp >= Math.ceil(0.7 * team));
          const v = made ? (tot ? (100 * mk) / tot : NaN) : tot / gp;
          return { x, ok, v };
        }).filter((r) => r.ok && Number.isFinite(r.v) && r.x.a.displayName)
          .sort((p, q) => q.v - p.v)
          .map(({ x, v }) => ({
            value: v.toFixed(1),
            player: { id: String(x.a.id ?? ''), name: cleanText(x.a.displayName || ''), pos: x.a.position?.abbreviation || '' },
            team: x.a.teamId ? normTeam({ id: x.a.teamId, abbreviation: x.a.teamShortName, displayName: x.a.teamName, shortDisplayName: x.a.teamShortName }, lg) : null,
          }));
      }
      return out;
    }).catch((e) => { hoopsP.delete(mk); throw e; }));
  }
  return hoopsP.get(mk);
}
const nOf = (v) => Number(String(v ?? '').replace(/,/g, ''));
function byAthleteRows(d) {
  const names = (g) => (d.categories || []).find((c) => c.name === g)?.names || [];
  return (d.athletes || []).map((x) => ({ a: x.athlete || {}, at: (g, n) => nOf((x.categories || []).find((c) => c.name === g)?.totals?.[names(g).indexOf(n)]), raw: (g, n) => (x.categories || []).find((c) => c.name === g)?.totals?.[names(g).indexOf(n)] }));
}
// A team's games: the most any of its players has played. Read off the busiest rushers and passers (every team's
// QB and backs), so a kicker or returner who sat out some games still counts against all of his team's games.
const teamGamesP = new Map();
function teamGames(lg, season) {
  const mk = `${lg}:${season || ''}`;
  if (!teamGamesP.has(mk)) {
    const lim = LEAGUE[lg].college ? '400' : '200';
    teamGamesP.set(mk, Promise.allSettled([
      get(url(COMMON, lg, '/statistics/byathlete', { sort: 'rushing.rushingAttempts:desc', limit: lim, category: 'offense:rushing', ...seasonQ(season) })),
      get(url(COMMON, lg, '/statistics/byathlete', { sort: 'passing.passingAttempts:desc', limit: lim, category: 'offense:passing', ...seasonQ(season) })),
    ]).then((rs) => {
      const m = new Map();
      rs.filter((r) => r.status === 'fulfilled').forEach((r) => byAthleteRows(r.value).forEach((x) => { const t = String(x.a.teamId ?? ''), gp = x.at('general', 'gamesPlayed'); if (t && gp > (m.get(t) || 0)) m.set(t, gp); }));
      return m;
    }).then(async (m) => {
      // Pros, this season: a team's games are its record (W-L-T), since a team's busiest back can miss games and
      // that would shrink every minimum (a QB with 154 throws in 12 team games would pass 14 per game).
      if (!season && !LEAGUE[lg].college) {
        try { Object.entries(await getRecords(lg)).forEach(([id, rec]) => { const g = String(rec).split('-').reduce((a, n) => a + (parseInt(n, 10) || 0), 0); if (g > (m.get(String(id)) || 0)) m.set(String(id), g); }); } catch { /* the busiest player's games then */ }
      }
      return m;
    }).catch(() => { teamGamesP.delete(mk); return new Map(); }));
  }
  return teamGamesP.get(mk);
}
async function qualifiedBoard(lg, key, q, season) {
  // Everyone with real volume, then keep those over the minimum and sort by the stat.
  const [d, tgs] = await Promise.all([
    get(url(COMMON, lg, '/statistics/byathlete', { sort: `${q.group}.${q.vol}:desc`, limit: LEAGUE[lg].college ? '400' : '200', category: q.cat, ...seasonQ(season) })),
    teamGames(lg, season),
  ]);
  const stat = q.stat || key;
  return byAthleteRows(d).map((x) => ({ a: x.a, vol: x.at(q.group, q.vol), gp: x.at('general', 'gamesPlayed'), v: x.at(q.group, stat), shown: String(x.raw(q.group, stat) ?? '') }))
    .filter((r) => { const tg = Math.max(tgs.get(String(r.a.teamId ?? '')) || 0, r.gp || 0); return tg > 0 && r.vol >= q.per * tg && Number.isFinite(r.v) && r.a.displayName; })
    .sort((x, y) => (q.asc ? x.v - y.v : y.v - x.v))
    .map((r) => ({
      value: r.shown || String(r.v),
      player: { id: String(r.a.id ?? ''), name: cleanText(r.a.displayName || ''), pos: r.a.position?.abbreviation || '' },
      team: r.a.teamId ? normTeam({ id: r.a.teamId, abbreviation: r.a.teamShortName, displayName: r.a.teamName, shortDisplayName: r.a.teamShortName }, lg) : null,
    }));
}
const KICK_BOARDS = [['fieldGoalsMade', 'Field Goals Made', 'FGM'], ['longFieldGoalMade', 'Long Field Goal', 'LNG']];
export const EXTRA_BOARDS = { rushingAttempts: 'Rushing Attempts', soloTackles: 'Solo Tackles', tacklesForLoss: 'Tackles For Loss', fumblesForced: 'Forced Fumbles' };
export const canGoDeep = (lg, key) => !!DEEP[LEAGUE[lg]?.sport]?.[key] || !!qualifiedRule(lg, key);
export async function getDeepLeader(lg, key, season) {
  const q = qualifiedRule(lg, key);
  if (q?.hoops) return (await hoopsBoards(lg, season))[key] || null;
  if (q) return qualifiedBoard(lg, key, q, season);
  const m = DEEP[LEAGUE[lg]?.sport]?.[key];
  if (!m) return null;
  const [group, stat, cat, dir = 'desc', everyone = false] = m;
  const d = await get(url(COMMON, lg, '/statistics/byathlete', { sort: `${group}.${stat}:${dir}`, limit: LEAGUE[lg].college ? '300' : '150', ...(cat ? { category: cat } : {}), ...(everyone ? { isqualified: 'false' } : {}), ...seasonQ(season) }));
  const idx = (d.categories || []).find((c) => c.name === group)?.names?.indexOf(stat) ?? -1;
  if (idx < 0) return null;
  return (d.athletes || []).map((x) => {
    const a = x.athlete || {};
    const tot = (x.categories || []).find((c) => c.name === group)?.totals || [];
    const v = String(tot[idx] ?? '');
    const col = (n) => tot[(d.categories || []).find((c) => c.name === group)?.names?.indexOf(n) ?? -1];
    // Field goals made carry the tries and percentage beside them.
    const sub = stat === 'fieldGoalsMade' && col('fieldGoalAttempts') ? `${col('fieldGoalAttempts')} ATT · ${Math.round(Number(col('fieldGoalPct')))}%` : undefined;
    return {
      value: v, sub,
      player: { id: String(a.id ?? ''), name: cleanText(a.displayName || ''), pos: a.position?.abbreviation || '' },
      team: a.teamId ? normTeam({ id: a.teamId, abbreviation: a.teamShortName, displayName: a.teamName, shortDisplayName: a.teamShortName }, lg) : null,
    };
  }).filter((r) => r.value && r.value !== '-' && r.value !== '0' && r.player.name);
}

const SITE3 = 'https://site.api.espn.com/apis/site/v3/sports';
// Who leads the league in each stat. The feed has moved this around, so try each place it has lived.
// The feed's display text rounds half sacks away ("8" for 8.5), so trust the number when it has a fraction.
function leaderValue(l, key = '') {
  let shown = String(l.displayValue ?? l.value ?? '');
  const n = Number(l.value);
  // Baseball's feed now sends a whole stat line as the display ("179-567, 42 HR, ..."): build the number from the value.
  if (Number.isFinite(n) && !/^-?[\d,.]+%?$/.test(shown.trim())) {
    shown = Number.isInteger(n) ? String(n)
      : /^(avg|onBasePct|slugAvg|OPS|opponentAvg)$/i.test(key) ? n.toFixed(3).replace(/^0(?=\.)/, '')
        : /^(ERA|WHIP)$/i.test(key) ? n.toFixed(2) : n.toFixed(1);
  }
  if (/^\d+$/.test(shown) && Number.isFinite(n)) {
    if (!Number.isInteger(n)) return String(Math.round(n * 10) / 10);
    if (n >= 1000) return n.toLocaleString('en-US');
  }
  return shown;
}
// The feed's PER board is broken (all zeros in college, a copy of FG% in the NBA), so it is left out.
const LEADER_SKIP = /^(PER|opponentAvg)$/i; // OBA too: baseball's opponent-average board has no innings minimum (a 1-inning .000 leads)
// Plainer names than the feed's ("3 points field goal percentage").
const LEADER_TITLE = {
  fieldGoalPercentage: 'Field Goal %', FreeThrowPct: 'Free Throw %', '3PointPct': '3-Point %', '3PointsMadePerGame': '3-Pointers Made Per Game',
  doubleDouble: 'Double-Doubles', tripleDouble: 'Triple-Doubles', foulsPerGame: 'Fouls Per Game',
};
// Qualified shooting leaders. To count, a player needs the attempts per game below and at least half the games
// of the busiest player. Read from the per-player board sorted by minutes, which holds every rotation player.
// Leaders for a past season the leaders feed won't give (it errors for some leagues): built from the full stat lists.
const PAST_TITLES = {
  baseball: { avg: ['Batting Average', 'AVG'], homeRuns: ['Home Runs', 'HR'], RBIs: ['Runs Batted In', 'RBI'], runs: ['Runs', 'R'], OPS: ['On-Base-Plus-Slugging', 'OPS'],
    onBasePct: ['On Base Percentage', 'OBP'], slugAvg: ['Slugging Percentage', 'SLG'], hits: ['Hits', 'H'], stolenBases: ['Stolen Bases', 'SB'], ERA: ['Earned Run Average', 'ERA'],
    wins: ['Wins', 'W'], strikeouts: ['Strikeouts', 'K'], saves: ['Saves', 'SV'], WHIP: ['Walks Plus Hits Per Inning Pitched', 'WHIP'], qualityStarts: ['Quality Starts', 'QS'], holds: ['Holds', 'HLD'] },
  basketball: { pointsPerGame: 'PTS', reboundsPerGame: 'REB', assistsPerGame: 'AST', stealsPerGame: 'STL', blocksPerGame: 'BLK', fieldGoalPercentage: 'FG%',
    '3PointsMadePerGame': '3PM', '3PointPct': '3P%', FreeThrowPct: 'FT%', minutesPerGame: 'MIN', avgTurnovers: 'TO', foulsPerGame: 'PF' },
  hockey: { goals: ['Goals', 'G'], assists: ['Assists', 'A'], points: ['Points', 'PTS'], plusMinus: ['Plus/Minus', '+/-'], penaltyMinutes: ['Penalty Minutes', 'PIM'], shutouts: ['Shutouts', 'SO'] },
  football: { passingYards: ['Passing Yards', 'YDS'], passingTouchdowns: ['Passing Touchdowns', 'TD'], rushingYards: ['Rushing Yards', 'YDS'], rushingTouchdowns: ['Rushing Touchdowns', 'TD'],
    receivingYards: ['Receiving Yards', 'YDS'], receptions: ['Receptions', 'REC'], receivingTouchdowns: ['Receiving Touchdowns', 'TD'], sacks: ['Sacks', 'SACK'], totalTackles: ['Tackles', 'TOT'] },
};
async function pastLeaders(lg, season) {
  const sp = LEAGUE[lg]?.sport, list = PAST_TITLES[sp];
  if (!list) return [];
  const cats = await Promise.all(Object.entries(list).map(async ([key, t]) => {
    const [title, abbr] = Array.isArray(t) ? t : [qualifiedRule(lg, key)?.title || key, t];
    try { const rows = await getDeepLeader(lg, key, season); return rows?.length && rows.some((r) => Number(String(r.value).replace(/,/g, '')) !== 0) ? { key, title, abbr, rows } : null; } catch { return null; }
  }));
  return cats.filter(Boolean);
}
export async function getLeaders(lg, season) {
  const tries = [[SITE3, '/leaders'], [SITE, '/leaders'], [SITE, '/statistics']];
  let lastErr = null;
  for (const [base, path] of tries) {
    try {
      const d = await get(url(base, lg, path, seasonQ(season))); // no limit param: the feed errors on it (checked live)
      // A past season the feed doesn't have answers with this season's lists: don't pass those off as that year.
      const got = Number(d.requestedSeason?.year || d.season?.year || 0);
      if (season && got && got !== Number(season)) throw new FeedError('Wrong season', 0);
      const raw = d.leaders?.categories || d.categories || d.stats || d.leaders || [];
      const cats = (Array.isArray(raw) ? raw : []).filter((c) => !LEADER_SKIP.test(String(c.name || ''))).map((c) => ({
        key: String(c.name || c.abbreviation || c.displayName || ''),
        title: LEADER_TITLE[String(c.name || '')] || cleanText(c.displayName || c.shortDisplayName || c.name || ''),
        abbr: cleanText(c.abbreviation || c.shortDisplayName || ''),
        rows: (c.leaders || []).map((l) => {
          const a = l.athlete || null, t = l.team || a?.team || null;
          const n = Number(l.value), nm = String(c.name || '');
          // Some percentage boards come as fractions (0.778); show them like the rest (77.8).
          const pct = /pct|percent/i.test(nm) && Number.isFinite(n) && n <= 1 && /^-?\d*\.?\d+$/.test(String(l.displayValue ?? '').trim()) && Number(l.displayValue) <= 1;
          return {
            value: /double|triple/i.test(nm) && Number.isFinite(n) ? String(Math.round(n)) : pct ? (n * 100).toFixed(1) : leaderValue(l, nm),
            player: a ? { id: String(a.id ?? ''), name: cleanText(a.displayName || a.fullName || a.shortName || ''), pos: a.position?.abbreviation || '' } : null,
            team: t?.id ? normTeam(t, lg) : null,
          };
        }).filter((r) => r.value && (r.player?.name || r.team)),
      })).filter((c) => c.title && c.rows.length);
      // Kickoff yards is noise: drop it. Other special-teams lists go to the bottom.
      const niche = (c) => /punt|return|kick|field goal/i.test(c.title + ' ' + c.key);
      // Hoops: total points just repeats the points-per-game list, so it goes.
      const hoops = LEAGUE[lg]?.sport === 'basketball';
      const football = LEAGUE[lg]?.sport === 'football';
      // Football: interception return yards go; field goals made and long field goal join at the very bottom.
      const kept = cats.filter((c) => !/kickoff/i.test(c.title + ' ' + c.key) && !(hoops && c.key === 'points') && !(football && c.key === 'interceptionYards'));
      const kick = football ? (await Promise.all(KICK_BOARDS.map(async ([key, title, abbr]) => {
        try { const rows = await getDeepLeader(lg, key, season); return rows?.length ? { key, title, abbr, rows: rows.slice(0, 10) } : null; } catch { return null; }
      }))).filter(Boolean) : [];
      // Football: boards with a minimum (QB rating needs 14 pass attempts per team game) are rebuilt from qualified players,
      // since the feed's own list lets in a backup with a handful of throws.
      if (kept.length && football) {
        await Promise.all(kept.filter((c) => qualifiedRule(lg, c.key)).map(async (c) => {
          try { const rows = await getDeepLeader(lg, c.key, season); if (rows?.length && rows.some((r) => Number(String(r.value).replace(/,/g, '')) !== 0)) c.rows = rows.slice(0, 10); } catch { /* keep the feed's list */ }
        }));
      }
      if (kept.length && LEAGUE[lg]?.sport === 'basketball') {
        // Shooting percentages: the feed's board has no minimum, so a 1-for-1 shooter leads. Rebuild those lists from qualified shooters.
        try {
          const q = await hoopsBoards(lg, season);
          // Only a board with real numbers (an old season's lists can come back all zeros).
          kept.forEach((c) => { if (q[c.key]?.length && q[c.key].some((r) => Number(r.value) > 0)) c.rows = q[c.key]; });
        } catch { /* keep the feed's lists */ }
      }
      // A thin past season (one or two boards): fill in the rest from the full stat lists.
      if (season && kept.length < 5) {
        const more = (await pastLeaders(lg, season)).filter((c) => !kept.some((k) => k.key === c.key));
        kept.push(...more);
      }
      if (kept.length) return { lg, season: season || null, current: Number(d.currentSeason?.year || d.season?.year || 0) || null, cats: [...kept.filter((c) => !niche(c)), ...kept.filter(niche), ...kick] };
    } catch (e) { lastErr = e; }
  }
  if (season) {
    const cats = await pastLeaders(lg, season);
    if (cats.length) return { lg, season, current: null, cats };
  }
  if (lastErr) throw lastErr;
  return { lg, cats: [] };
}

// League plus-minus leaders, per game (pro hoops). The feed has no +/- board, so read each rotation player's season line:
// 15+ minutes a game and at least half the games of the busiest player. About 260 small reads, done 12 at a time.
export const hasLeaguePlusMinus = (lg) => hasPlusMinus(lg) && !LEAGUE[lg]?.college;
export async function getLeaguePlusMinus(lg) {
  if (!hasLeaguePlusMinus(lg)) return null;
  const L = LEAGUE[lg];
  const base = `https://sports.core.api.espn.com/v2/sports/${L.sport}/leagues/${L.slug}`;
  const [lgInfo, d] = await Promise.all([get(`${base}?lang=en&region=us`), get(url(COMMON, lg, '/statistics/byathlete', { sort: 'general.avgMinutes:desc', limit: '500' }))]);
  const yr = Number(lgInfo?.season?.year);
  if (!yr) return null;
  const gen = (d.categories || []).find((c) => c.name === 'general')?.names || [];
  const val = (x, n) => { const i = gen.indexOf(n); return i < 0 ? NaN : Number((x.categories || []).find((c) => c.name === 'general')?.totals?.[i]); };
  const athletes = d.athletes || [];
  const most = Math.max(0, ...athletes.map((x) => val(x, 'gamesPlayed')).filter(Number.isFinite));
  const pool = athletes.filter((x) => val(x, 'avgMinutes') >= 15 && val(x, 'gamesPlayed') >= Math.ceil(most / 2) && x.athlete?.id);
  const out = [];
  await inBatches(pool, 12, async (x) => {
    const a = x.athlete;
    const s = await get(`${base}/seasons/${yr}/types/2/athletes/${encodeURIComponent(a.id)}/statistics?lang=en&region=us`);
    let pm = null, gp = 0;
    for (const c of s?.splits?.categories || []) for (const st of c.stats || []) { if (st.name === 'plusMinus') pm = Number(st.value); if (st.name === 'gamesPlayed') gp = Number(st.value) || gp; }
    if (!Number.isFinite(pm) || !gp) return;
    out.push({
      avg: pm / gp, total: pm,
      player: { id: String(a.id), name: cleanText(a.displayName || ''), pos: a.position?.abbreviation || '' },
      team: a.teamId ? normTeam({ id: a.teamId, abbreviation: a.teamShortName, displayName: a.teamName, shortDisplayName: a.teamShortName }, lg) : null,
    });
  });
  const rows = out.filter((r) => r.player.name).sort((a, b) => b.avg - a.avg || b.total - a.total).slice(0, 100)
    .map((r) => ({ value: signed(Math.round(r.avg * 10) / 10), player: r.player, team: r.team }));
  return rows.length ? { key: 'plusMinus', title: '+/- Per Game', abbr: '+/-', rows } : null;
}

// Every team's season numbers, one table per stat group (passing, rushing, defense...).
// season: a year (regular season) or none for now. group: '81' for college football's FCS table (FBS by default).
export async function getTeamStats(lg, season, group) {
  const d = await get(url(COMMON, lg, '/statistics/byteam', { region: 'us', lang: 'en', contentorigin: 'espn', limit: '400',
    ...(season ? { season: String(season), seasontype: '2' } : {}), ...(group ? { conference: String(group) } : {}) }));
  const rawNames = Object.fromEntries((d.categories || []).map((c) => [String(c.name || ''), (c.names || []).map(String)]));
  // The feed sometimes names groups in lowercase ("general"): give them a capital.
  const cap = (t) => t.replace(/^[a-z]/, (ch) => ch.toUpperCase());
  const cats = (d.categories || []).map((c) => ({
    key: String(c.name || ''), title: cap(cleanText(c.displayName || c.name || '')),
    labels: (c.labels || c.names || []).map((l) => cleanText(l)),
    names: (c.displayNames || c.names || []).map((l) => cleanText(l)),
    ids: (c.names || []).map(String),
  })).filter((c) => c.key && c.labels.length);
  const teams = (d.teams || []).map((t) => {
    const stats = {}, opp = {};
    // What opponents did against them (splitId 900), by the feed's own stat names: that's the defense's story.
    (t.categories || []).forEach((c) => {
      if (String(c.splitId ?? '0') === '0') return;
      const v = c.totals || c.displayValues || c.values, names = rawNames[String(c.name || '')] || [];
      if (Array.isArray(v)) names.forEach((n, i) => { if (!(c.name + '.' + n in opp)) opp[c.name + '.' + n] = String(v[i] ?? ''); });
    });
    // Each group comes twice: the team's own numbers, then its opponents' (splitId 900, "Opponent General"). Only the
    // team's own belong here; taking the last one showed what teams allowed instead of what they did.
    (t.categories || []).forEach((c) => {
      if (String(c.splitId ?? '0') !== '0' || /^opponent/i.test(String(c.displayName || ''))) return;
      const v = c.totals || c.displayValues || c.values;
      if (Array.isArray(v)) stats[String(c.name || '')] = v.map((x) => { const t = String(x ?? ''); return /^-?\d+\.\d{3,}$/.test(t) ? String(Math.round(Number(t) * 10) / 10) : t; }); // raw numbers come with long tails, so trim them
    });
    return { team: normTeam(t.team || {}, lg), stats, opp };
  }).filter((t) => t.team.id);
  // The feed repeats columns (avgRebounds twice, rebounds and totalRebounds side by side) and labels a per-game average
  // the same as its total (both "REB"). Keep one of each and call the averages what fans do: RPG, PPG, APG.
  const PER_GAME = { REB: 'RPG', PTS: 'PPG', AST: 'APG', STL: 'SPG', BLK: 'BPG', TO: 'TOPG', OR: 'ORPG', DR: 'DRPG', PF: 'PF/G' };
  for (const c of cats) {
    const col = (i) => teams.map((t) => t.stats[c.key]?.[i] ?? '').join('|');
    const keep = [], seenName = new Set(), seenVals = new Map();
    // teamAssistTurnoverRatio counts only team turnovers (mostly 0.0): the real AST/TO sits next to it.
    c.labels.forEach((_, i) => {
      const n = c.ids[i] || c.names[i];
      if (seenName.has(n) || n === 'teamAssistTurnoverRatio') return;
      const vals = col(i);
      const twin = seenVals.get(vals);
      if (twin != null && c.labels[twin] === c.labels[i] && vals.replace(/\|/g, '')) return; // same label, same numbers: a duplicate under another name
      seenName.add(n); seenVals.set(vals, i); keep.push(i);
    });
    const avg = new Set(keep.filter((i) => /^avg[A-Z]/.test(c.ids[i] || '')));
    const labels = keep.map((i) => {
      const l = c.labels[i];
      if (!avg.has(i)) return l;
      const clash = keep.some((j) => j !== i && !avg.has(j) && c.labels[j] === l);
      return PER_GAME[l] || (clash ? `${l}/G` : l);
    });
    teams.forEach((t) => { const v = t.stats[c.key]; if (v) t.stats[c.key] = keep.map((i) => v[i] ?? ''); });
    c.labels = labels; c.names = keep.map((i) => c.names[i]); c.ids = keep.map((i) => c.ids[i]);
  }
  // College hoops: the feed mixes in small-college teams. Keep the league's own (Division I) list.
  if (LEAGUE[lg].college && LEAGUE[lg].sport === 'basketball') {
    try {
      const ids = await d1Ids(lg);
      const kept = teams.filter((t) => ids.has(String(t.team.id)));
      if (kept.length) teams.splice(0, teams.length, ...kept);
    } catch { /* keep them all */ }
  }
  // Plainer column names where the feed's are wrong (first downs labeled "CMP") or cryptic.
  const RELABEL = { firstDowns: '1ST D', firstDownsRushing: 'RUSH 1D', firstDownsPassing: 'PASS 1D', firstDownsPenalty: 'PEN 1D', fourthDownAttempts: '4THA',
    totalPenalties: 'PEN', totalPenaltyYards: 'PEN YDS', turnOverDifferential: 'TO +/-', totalTakeaways: 'TAKE', totalGiveaways: 'GIVE' };
  for (const c of cats) c.labels = c.labels.map((l, i) => RELABEL[c.ids[i]] || l);
  for (const c of cats) if (/^defensive\s*interceptions$/i.test(c.title)) c.title = 'Interceptions';
  // Football's "General" (games, fumbles) is a thin group: fold it into "Misc" (the feed's "Miscellaneous").
  const misc = cats.find((c) => c.key === 'miscellaneous'), gen = cats.find((c) => c.key === 'general');
  if (misc) misc.title = 'Misc';
  if (misc && gen) {
    const extra = gen.labels.map((_, i) => i).filter((i) => !misc.ids.includes(gen.ids[i]) && gen.ids[i] !== 'gamesPlayed');
    teams.forEach((t) => { const g = t.stats.general || []; t.stats.miscellaneous = [...(t.stats.miscellaneous || misc.labels.map(() => '')), ...extra.map((i) => g[i] ?? '')]; delete t.stats.general; });
    misc.labels = [...misc.labels, ...extra.map((i) => gen.labels[i])];
    misc.names = [...misc.names, ...extra.map((i) => gen.names[i])];
    misc.ids = [...misc.ids, ...extra.map((i) => gen.ids[i])];
    cats.splice(cats.indexOf(gen), 1);
  }
  // Misc reads in pairs fans expect: 3rd downs made, tried, %, then 4th downs, first downs, penalties.
  if (misc) {
    const want = ['thirdDownConvs', 'thirdDownAttempts', 'thirdDownConvPct', 'fourthDownConvs', 'fourthDownAttempts', 'fourthDownConvPct',
      'firstDowns', 'firstDownsRushing', 'firstDownsPassing', 'firstDownsPenalty', 'totalPenalties', 'totalPenaltyYards'];
    const idx = misc.ids.map((_, i) => i).sort((a, b) => {
      const pa = want.indexOf(misc.ids[a]), pb = want.indexOf(misc.ids[b]);
      return (pa < 0 ? 99 + a : pa) - (pb < 0 ? 99 + b : pb);
    });
    teams.forEach((t) => { const v = t.stats.miscellaneous; if (v) t.stats.miscellaneous = idx.map((i) => v[i] ?? ''); });
    misc.labels = idx.map((i) => misc.labels[i]); misc.names = idx.map((i) => misc.names[i]); misc.ids = idx.map((i) => misc.ids[i]);
  }
  // Football: one Turnovers group gathered from wherever the feed scatters it (takeaways and margin in Misc,
  // interceptions thrown under Passing, picks made in their own group, fumbles under General).
  if (LEAGUE[lg].sport === 'football') {
    const pick = (key, id) => { const c = cats.find((x) => x.key === key); const i = c ? c.ids.indexOf(id) : -1; return i < 0 ? null : (t) => t.stats[key]?.[i] ?? ''; };
    const fumbleCat = cats.find((c) => c.ids.includes('fumblesRecovered'))?.key;
    const cols = [
      ['TO +/-', 'Turnover margin', pick('miscellaneous', 'turnOverDifferential')],
      ['TAKE', 'Takeaways', pick('miscellaneous', 'totalTakeaways')],
      ['GIVE', 'Giveaways', pick('miscellaneous', 'totalGiveaways')],
      ['INT', 'Interceptions made', pick('defensiveinterceptions', 'interceptions')],
      ['FR', 'Fumbles recovered', fumbleCat && pick(fumbleCat, 'fumblesRecovered')],
      ['INT THR', 'Interceptions thrown', pick('passing', 'interceptions')],
      ['FUM LST', 'Fumbles lost', fumbleCat && pick(fumbleCat, 'fumblesLost')],
      ['FUM', 'Fumbles', pick('rushing', 'rushingFumbles')],
    ].filter((c) => c[2]);
    // No margin in the feed (college): work it out when all four pieces are there.
    const has = (l) => cols.some((c) => c[0] === l);
    if (!has('TO +/-') && ['INT', 'FR', 'INT THR', 'FUM LST'].every(has)) {
      const g = (l) => cols.find((c) => c[0] === l)[2];
      const m = (t) => { const v = (Number(g('INT')(t)) || 0) + (Number(g('FR')(t)) || 0) - (Number(g('INT THR')(t)) || 0) - (Number(g('FUM LST')(t)) || 0); return (v > 0 ? '+' : '') + v; };
      cols.unshift(['TO +/-', 'Turnover margin', m]);
    }
    if (has('FUM LST')) cols.splice(cols.findIndex((c) => c[0] === 'FUM'), 1);
    if (cols.length >= 2) {
      teams.forEach((t) => { t.stats.turnovers = cols.map((c) => String(c[2](t))); });
      const mi = cats.findIndex((c) => c.key === 'miscellaneous'), ri = cats.findIndex((c) => c.key === 'receiving');
      const at = mi >= 0 ? mi : ri >= 0 ? ri + 1 : cats.length;
      cats.splice(at, 0, { key: 'turnovers', title: 'Turnovers', labels: cols.map((c) => c[0]), names: cols.map((c) => c[1]), ids: cols.map((c) => c[1]) });
    }
    // Defense: what opponents scored and gained against each team. Fewer is better, except the sacks and picks it made.
    const D = [['PTS/G', 'Points allowed per game', 'passing.totalPointsPerGame'], ['YDS/G', 'Yards allowed per game', 'passing.yardsPerGame'],
      ['PASS/G', 'Pass yards allowed per game', teams.some((t) => t.opp['passing.netPassingYardsPerGame']) ? 'passing.netPassingYardsPerGame' : 'passing.passingYardsPerGame'], ['RUSH/G', 'Rush yards allowed per game', 'rushing.rushingYardsPerGame'],
      ['YDS/RUSH', 'Yards per rush allowed', 'rushing.yardsPerRushAttempt'], ['CMP%', 'Completion % allowed', 'passing.completionPct'],
      ['PASS TD', 'Passing touchdowns allowed', 'passing.passingTouchdowns'], ['RUSH TD', 'Rushing touchdowns allowed', 'rushing.rushingTouchdowns'],
      ['SACK', 'Sacks', 'passing.sacks', true], ['INT', 'Interceptions', 'passing.interceptions', true],
      ['3RD%', '3rd down % allowed', 'miscellaneous.thirdDownConvPct'], ['4TH%', '4th down % allowed', 'miscellaneous.fourthDownConvPct']].filter((x) => teams.some((t) => t.opp[x[2]]));
    if (D.length >= 3) {
      const trim = (v) => (/^-?\d+\.\d{2,}$/.test(v) ? String(Math.round(Number(v) * 10) / 10) : v);
      teams.forEach((t) => { t.stats.defense = D.map((x) => trim(t.opp[x[2]] ?? '')); });
      const oi = cats.findIndex((c) => c.key === 'receiving');
      cats.splice(oi >= 0 ? oi + 1 : 0, 0, { key: 'defense', title: 'Defense', labels: D.map((x) => x[0]), names: D.map((x) => x[1]), ids: D.map((x) => 'opp.' + x[2]),
        low: D.map((x) => !x[3]) });
    }
  }
  // Which columns rank fewest-first (giveaways, penalties, what the defense allowed).
  const LOW = /^(totalGiveaways|Giveaways|Interceptions thrown|Fumbles lost|Fumbles|totalPenalties|totalPenaltyYards|interceptions|sacks|sackYardsLost|fumblesLost|rushingFumbles|rushingFumblesLost|avgTurnovers|turnovers|avgGoalsAgainst|goalsAgainst|penaltyMinutes|ERA|WHIP|errors|avgFouls|fouls)$/;
  for (const c of cats) if (!c.low) c.low = c.ids.map((id) => (c.key === 'passing' && /^(interceptions|sacks|sackYardsLost)$/.test(id)) || (c.key !== 'passing' && LOW.test(id)));
  const season0 = Number(d.requestedSeason?.year || d.season?.year) || Number(season) || null;
  return { lg, season: season0, cats: cats.filter((c) => teams.some((t) => t.stats[c.key]?.length)), teams };
}

/* ---------- one game ---------- */
// Which box-score rows we show, in order, and what we call them. Labels match the plain-English tips.
const STAT_PICKS = {
  football: [['totalYards', 'Total yards'], ['netPassingYards', 'Passing yards'], ['rushingYards', 'Rushing yards'], ['thirdDownEff', '3rd down'], ['fourthDownEff', '4th down'], ['turnovers', 'Turnovers'], ['possessionTime', 'Time of possession']],
  basketball: [['fieldGoalsMade-fieldGoalsAttempted', 'Field goals'], ['threePointFieldGoalsMade-threePointFieldGoalsAttempted', '3-pointers'], ['freeThrowsMade-freeThrowsAttempted', 'Free throws'], ['totalRebounds', 'Rebounds'], ['offensiveRebounds', 'Offensive rebounds'], ['defensiveRebounds', 'Defensive rebounds'], ['assists', 'Assists'], ['turnovers', 'Turnovers'], ['fouls', 'Fouls']],
  hockey: [['shotsTotal', 'Shots on goal'], ['powerPlayGoals', 'Power play goals'], ['faceoffsWon', 'Faceoffs won'], ['hits', 'Hits'], ['blockedShots', 'Blocked shots']],
  soccer: [['possessionPct', 'Possession'], ['totalShots', 'Shots'], ['shotsOnTarget', 'Shots on goal'], ['wonCorners', 'Corners'], ['foulsCommitted', 'Fouls']],
  baseball: [['hits', 'Hits'], ['runs', 'Runs'], ['errors', 'Errors'], ['homeRuns', 'Home runs'], ['strikeouts', 'Strikeouts']],
};
// "5-12" reads as 5 of 12, "31:24" as minutes, anything else as a number.
export function statNumber(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d+)\s*[-/]\s*(\d+)$/); if (m) return +m[2] ? +m[1] / +m[2] : 0;
  m = s.match(/^(\d+):(\d{2})$/); if (m) return +m[1] + +m[2] / 60;
  const n = parseFloat(s.replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}
// "41-88" or "22/31" as a percentage ("46.6%"), or '' when it is not a made-of-attempted pair.
export function pctOf(v, digits = 0) {
  const m = String(v ?? '').trim().match(/^(\d+)\s*[-/]\s*(\d+)$/);
  if (!m || !+m[2] || +m[1] > +m[2]) return '';
  return `${(100 * +m[1] / +m[2]).toFixed(digits)}%`;
}
// Only these are made-of-attempted. Things like sacks ("1-7") and penalties ("5-45") look the same but are not.
const PCT_STATS = new Set(['Field goals', '3-pointers', 'Free throws', '3rd down', '4th down', '3rd down eff.', '4th down eff.', 'Comp/Att', 'Red zone TDs']);
export const PCT_COLS = new Set(['FG', '3PT', 'FT', 'C/ATT']);
function statRows(box, awayId, homeId, sport, drives) {
  const teams = box?.teams || [];
  const of = (id) => (teams.find((t) => String(t.team?.id) === String(id))?.statistics) || [];
  const a = of(awayId), h = of(homeId);
  if (!a.length || !h.length) return [];
  const row = (name, label) => {
    const x = a.find((s) => s.name === name), y = h.find((s) => s.name === name);
    if (!x || !y) return null;
    const av = String(x.displayValue ?? ''), hv = String(y.displayValue ?? '');
    if (!av && !hv) return null;
    const lab = label || x.label || x.displayName || name, pct = PCT_STATS.has(lab);
    return { label: lab, away: av, home: hv, awayN: statNumber(av), homeN: statNumber(hv), awayPct: pct ? pctOf(av) : '', homePct: pct ? pctOf(hv) : '' };
  };
  if (sport === 'football') return footballRows(box, drives, awayId, homeId, a, h, row);
  let rows = (STAT_PICKS[sport] || []).map(([n, l]) => row(n, l)).filter(Boolean);
  // Basketball fouls: technicals and flagrants ride under the bar, only when there are any.
  const fl = rows.find((r) => r.label === 'Fouls');
  if (sport === 'basketball' && fl) {
    const extra = (list) => [['totalTechnicalFouls', 'tech'], ['flagrantFouls', 'flagrant']].map(([k, w]) => { const n = Number(list.find((x) => x.name === k)?.displayValue) || 0; return n ? `${n} ${w}` : ''; }).filter(Boolean).join(' · ');
    const da = extra(a), dh = extra(h);
    if (da || dh) Object.assign(fl, { awayDet: da, homeDet: dh });
  }
  // The feed names stats differently per sport. If none of ours matched, show the first few it does have.
  if (!rows.length) rows = a.slice(0, 6).map((s) => row(s.name, s.label || s.displayName)).filter(Boolean);
  return rows;
}
// Football: the full offensive picture. Plays, per-play, touchdowns, sacks and red zone are not in the team box,
// so they come from the player box (touchdowns) and the drives (sacks, red zone trips).
function footballRows(box, drives, awayId, homeId, a, h, row) {
  const raw = (list, name) => String(list.find((s) => s.name === name)?.displayValue ?? '').trim();
  const players = box?.players || [];
  const total = (id, cat, key) => {
    const c = (players.find((t) => String(t.team?.id) === String(id))?.statistics || []).find((x) => x.name === cat);
    const i = (c?.keys || []).indexOf(key);
    return i >= 0 ? Number(c.totals?.[i]) || 0 : null;
  };
  const all = [...(drives?.previous || []), ...(drives?.current ? [drives.current] : [])].filter((d, i, arr) => arr.findIndex((x) => x.id === d.id) === i);
  const sacks = (id) => { let n = 0, y = 0; for (const d of all) if (String(d.team?.id) === String(id)) for (const p of d.plays || []) if (/sack/i.test(p.type?.text || '')) { n++; const m = /loss of (\d+) yards?/i.exec(p.text || ''); y += m ? +m[1] : Math.abs(Number(p.statYardage) || 0); } return [n, y]; };
  const redzone = (id) => {
    let trips = 0, tds = 0;
    for (const d of all) {
      if (String(d.team?.id) !== String(id)) continue;
      const deep = (d.plays || []).some((p) => Number(p.start?.yardsToEndzone) <= 20 && String(p.start?.team?.id ?? id) === String(id));
      if (!deep) continue;
      trips++;
      if (d.isScore && /touchdown|\btd\b/i.test(`${d.displayResult || ''} ${d.result || ''}`) && !returnScoreAgainst(d, id)) tds++;
    }
    return `${tds}/${trips}`;
  };
  const num = (v) => { const n = parseFloat(String(v).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
  const make = (label, av, hv, pct) => (av === '' && hv === '' ? null : { label, away: String(av), home: String(hv), awayN: statNumber(av), homeN: statNumber(hv), awayPct: pct ? pctOf(String(av)) : '', homePct: pct ? pctOf(String(hv)) : '' });
  const side = (list, id) => {
    const att = num((raw(list, 'completionAttempts').split(/[/-]/)[1]) || '') || 0, rush = num(raw(list, 'rushingAttempts')) || 0, yds = num(raw(list, 'totalYards'));
    const plays = att + rush, [sk, sy] = sacks(id), [pen, peny] = raw(list, 'totalPenaltiesYards').split('-');
    return {
      plays: plays || '', ypp: plays && yds != null ? (yds / plays).toFixed(1) : '', passTd: total(id, 'passing', 'passingTouchdowns') ?? '', rushTd: total(id, 'rushing', 'rushingTouchdowns') ?? '',
      sacked: drives ? sk : '', sackYds: drives ? sy : '', rz: drives ? redzone(id) : '', pen: pen ?? '', penYds: peny ?? '',
      third: raw(list, 'thirdDownEff').replace('-', '/'), fourth: raw(list, 'fourthDownEff').replace('-', '/'),
    };
  };
  const A = side(a, awayId), H = side(h, homeId);
  const pick = (name, label) => row(name, label);
  // Related numbers ride along under the main bar as a small line per team, so one tile tells the whole story.
  const with_ = (r, parts) => {
    if (!r) return null;
    const line = (k) => parts.map(([v, fmt]) => { const x = String(v[k] ?? '').trim(); return x === '' ? '' : fmt(x); }).filter(Boolean).join(' · ');
    const da = line(0), dh = line(1);
    return da || dh ? { ...r, awayDet: da, homeDet: dh } : r;
  };
  const both = (fn) => [fn(a, A), fn(h, H)];
  const per = (n, word) => `${n} ${word}${n === '1' ? '' : 's'}`;
  return [
    with_(pick('totalYards', 'Total yards'), [[[A.plays, H.plays], (v) => per(v, 'play')], [[A.ypp, H.ypp], (v) => `${v} per play`]]),
    pick('firstDowns', 'First downs'),
    with_(pick('netPassingYards', 'Passing yards'), [
      [both((l) => raw(l, 'completionAttempts').replace('-', '/')), (v) => v],
      [both((l) => raw(l, 'yardsPerPass')), (v) => `${v} per att`],
      [[A.passTd, H.passTd], (v) => `${v} TD`],
    ]),
    with_(pick('rushingYards', 'Rushing yards'), [
      [both((l) => raw(l, 'rushingAttempts')), (v) => per(v, 'carry').replace('carrys', 'carries')],
      [both((l) => raw(l, 'yardsPerRushAttempt')), (v) => `${v} per carry`],
      [[A.rushTd, H.rushTd], (v) => `${v} TD`],
    ]),
    with_(pick('turnovers', 'Turnovers'), [
      [both((l) => raw(l, 'interceptions')), (v) => `${v} INT`],
      [both((l) => raw(l, 'fumblesLost')), (v) => `${v} fumbles lost`.replace(/^1 fumbles/, '1 fumble')],
    ]),
    with_(make('Sacked', A.sacked, H.sacked), [[[A.sackYds, H.sackYds], (v) => `${v} yds lost`]]),
    make('Red zone TDs', A.rz, H.rz, true),
    with_(make('3rd down eff.', A.third, H.third, true), [[[A.fourth, H.fourth], (v) => `4th down ${v}`]]),
    with_(make('Penalties', A.pen, H.pen), [[[A.penYds, H.penYds], (v) => `${v} yds`]]),
    pick('possessionTime', 'Time of possession'),
  ].filter(Boolean);
}
/* ---------- player box score ---------- */
// Column order we want up front per sport. Anything else the feed sends follows after, so nothing is hidden.
const BOX_FIRST = {
  basketball: ['MIN', 'PTS', 'REB', 'AST', '+/-', 'FG', '3PT', 'FT', 'STL', 'BLK', 'TO'],
};
const FOOTBALL_GROUPS = ['passing', 'rushing', 'receiving', 'defensive', 'interceptions', 'fumbles', 'kicking', 'punting', 'kickreturns', 'puntreturns'];

// Forced fumbles are not in the feed's box score, so count them from the play-by-play:
// pro plays read "FUMBLES (T.Watt)", college plays read "fumbled, forced by Tre Watt".
// Names are matched by first initial + last name, which is how both spellings line up with the box score.
export const nameKey = (n) => { const p = String(n || '').toLowerCase().replace(/[^a-z.\s'-]/g, '').split(/[.\s]+/).filter(Boolean); return p.length ? p[0][0] + p[p.length - 1] : ''; };
export function forcedFumbles(drives) {
  const out = {}; // offense team id -> { nameKey: count } credited to the OTHER team's defenders
  const all = [...(drives?.previous || []), ...(drives?.current ? [drives.current] : [])];
  const seen = new Set();
  for (const d of all) {
    if (seen.has(d.id)) continue; seen.add(d.id);
    const off = String(d.team?.id ?? '');
    for (const p of d.plays || []) {
      const text = String(p.text || '');
      const names = [...text.matchAll(/FUMBLES?\s*\(([^)]+)\)/g)].map((m) => m[1]).concat([...text.matchAll(/forced by ([A-Z][A-Za-z.'-]*(?: [A-Z][A-Za-z.'-]*){0,2})/g)].map((m) => m[1]));
      for (const n of names) {
        if (/aborted/i.test(n)) continue;
        const k = nameKey(n); if (!k) continue;
        (out[off] = out[off] || {})[k] = ((out[off] || {})[k] || 0) + 1;
      }
    }
  }
  return out;
}
// The feed's display text puts the team in front ("Buffalo Passing"). The plain stat name is cleaner.
const titleOf = (g, sport) => {
  const t = String(g.name || g.text || g.displayName || '').trim();
  // Baseball tables only carry a type: batting or pitching.
  if (!t && /^batting$/i.test(g.type || '')) return 'Hitting';
  if (!t && /^pitching$/i.test(g.type || '')) return 'Pitching';
  if (!t) return sport === 'basketball' ? 'Players' : 'Stats';
  // Short enough for the table's name column: "Kick Returns" reads "Kick Ret".
  return (t.charAt(0).toUpperCase() + t.slice(1)).replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^(Kick|Punt) Returns?$/i, '$1 Ret').replace(/^Interceptions$/i, 'INTs');
};
// plusMinus: optional { athleteId: number } worked out from the play-by-play, used when the feed has no +/- column.
export function playerBox(box, awayId, homeId, sport, plusMinus, ff) {
  const out = [];
  for (const id of [awayId, homeId]) {
    const side = (box?.players || []).find((p) => String(p.team?.id) === String(id));
    let groups = (side?.statistics || []).map((g) => {
      const labels = (g.labels || g.names || g.keys || []).map((l) => cleanText(l));
      const keys = g.keys || g.names || [];
      // Make sure plus/minus is labeled the way fans know it even if the feed only names the key.
      labels.forEach((l, i) => { if (!l && /plusMinus/i.test(keys[i] || '')) labels[i] = '+/-'; });
      const addPm = sport === 'basketball' && plusMinus && !labels.includes('+/-');
      const pmIdx = labels.length;
      if (addPm) labels.push('+/-');
      const pmText = (a) => { const v = plusMinus[String(a.athlete?.id ?? '')] ?? 0; return v > 0 ? `+${v}` : String(v); };
      const first = BOX_FIRST[sport] || [];
      const order = [...first.map((l) => labels.indexOf(l)).filter((i) => i >= 0), ...labels.map((_, i) => i).filter((i) => !first.includes(labels[i]))];
      const rows = (g.athletes || []).filter((a) => !a.didNotPlay && (a.stats || []).length).map((a) => ({
        id: String(a.athlete?.id ?? ''),
        name: cleanText(a.athlete?.displayName || a.athlete?.shortName || ''),
        pos: a.athlete?.position?.abbreviation || '',
        starter: a.starter === true,
        stats: order.map((i) => (addPm && i === pmIdx ? pmText(a) : String(a.stats[i] ?? ''))),
      })).filter((r) => r.name);
      return { key: String(g.name || g.type || '').toLowerCase(), title: titleOf(g, sport), labels: order.map((i) => labels[i]), rows, totals: Array.isArray(g.totals) && g.totals.length ? order.map((i) => String(g.totals[i] ?? '')) : null };
    }).filter((g) => g.rows.length && g.labels.length);
    if (sport === 'football') {
      // Give the defense table the two columns fans look for: forced fumbles and fumble recoveries.
      const def = groups.find((g) => g.key === 'defensive'), fum = groups.find((g) => g.key === 'fumbles');
      if (def) {
        const other = String(id) === String(awayId) ? String(homeId) : String(awayId);
        const forced = ff ? (ff[other] || {}) : null; // fumbles forced while the other team had the ball
        const recIdx = fum ? fum.labels.indexOf('REC') : -1;
        const recOf = (r) => (recIdx < 0 ? 0 : Number(fum.rows.find((x) => x.id && x.id === r.id)?.stats[recIdx]) || 0);
        if (forced) { def.labels.push('FF'); def.rows.forEach((r) => r.stats.push(String(forced[nameKey(r.name)] || 0))); if (def.totals) def.totals.push(String(def.rows.reduce((n, r) => n + Number(r.stats[r.stats.length - 1]), 0))); }
        if (recIdx >= 0) { def.labels.push('FR'); def.rows.forEach((r) => r.stats.push(String(recOf(r)))); if (def.totals) def.totals.push(String(def.rows.reduce((n, r) => n + Number(r.stats[r.stats.length - 1]), 0))); }
      }
    }
    if (sport === 'football') groups = groups.filter((g) => FOOTBALL_GROUPS.includes(g.key)).sort((x, y) => FOOTBALL_GROUPS.indexOf(x.key) - FOOTBALL_GROUPS.indexOf(y.key));
    out.push({ teamId: String(id), groups });
  }
  return out.some((t) => t.groups.length) ? out : [];
}

/* ---------- score chart: both teams' scores across the game. Facts only, no predictions. ---------- */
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

/* ---------- plus/minus worked out from the play-by-play ---------- */
// Some leagues (college hoops) do not send +/-. If every substitution is in the play-by-play we can count it:
// follow who is on the floor, and credit each basket to the ten players out there.
// If the lineups ever stop adding up to five a side, we return null and show nothing rather than a wrong number.
// Subs made between free throws count after the last free throw: the shots belong to the five on the floor at the foul.
function subsAfterFreeThrows(plays) {
  const isSub = (p) => /substitution/i.test(p.type?.text || '') || /subbing (in|out)|enters the game/i.test(p.text || '');
  const isFt = (p) => /free ?throw/i.test(`${p.type?.text || ''} ${p.text || ''}`);
  const at = (p) => `${p.period?.number}|${p.clock?.displayValue}`;
  const later = new Map(), out = [];
  plays.forEach((p, i) => {
    if (isSub(p)) {
      let last = -1;
      for (let j = i + 1; j < plays.length && at(plays[j]) === at(p); j++) if (isFt(plays[j])) last = j;
      if (last > i) { if (!later.has(last)) later.set(last, []); later.get(last).push(p); return; }
    }
    out.push(p);
    (later.get(i) || []).forEach((x) => out.push(x));
  });
  return out;
}
export function plusMinusFromPlays(rawPlays, starters, awayId, homeId) {
  rawPlays = subsAfterFreeThrows(rawPlays || []);
  const on = { [awayId]: new Set(starters[awayId] || []), [homeId]: new Set(starters[homeId] || []) };
  if (on[awayId].size !== 5 || on[homeId].size !== 5) return null;
  const pm = {}; let pa = 0, ph = 0, subs = 0;
  for (const p of rawPlays || []) {
    const text = String(p.text || ''), type = String(p.type?.text || '');
    const tid = String(p.team?.id ?? ''), who = (p.participants || []).map((x) => String(x.athlete?.id ?? '')).filter(Boolean);
    if (/substitution/i.test(type) || /subbing (in|out)|enters the game/i.test(text)) {
      // A sub the feed logs twice or out of order is skipped rather than throwing away the whole game.
      const set = on[tid]; if (!set || !who.length) continue;
      if (/enters the game for/i.test(text) && who.length >= 2) { set.delete(who[1]); set.add(who[0]); }
      else if (/subbing out/i.test(text)) set.delete(who[0]);
      else if (/subbing in|enters the game/i.test(text)) set.add(who[0]);
      else continue;
      subs++; continue;
    }
    const a = Number(p.awayScore), h = Number(p.homeScore);
    if (!Number.isFinite(a) || !Number.isFinite(h) || (a === pa && h === ph)) continue;
    if (a < pa || h < ph) continue; // a corrected score: wait for it to catch back up
    if (on[awayId].size !== 5 || on[homeId].size !== 5) return null; // the log lost track of who is on the floor
    const d = (a - pa) - (h - ph);
    on[awayId].forEach((id) => { pm[id] = (pm[id] || 0) + d; });
    on[homeId].forEach((id) => { pm[id] = (pm[id] || 0) - d; });
    pa = a; ph = h;
  }
  return subs > 0 && pa + ph > 0 ? pm : null; // no substitutions logged means we cannot know who was on the floor
}
function startersOf(box, ids) {
  const out = {};
  for (const id of ids) {
    const side = (box?.players || []).find((p) => String(p.team?.id) === String(id));
    out[id] = (side?.statistics?.[0]?.athletes || []).filter((a) => a.starter === true).map((a) => String(a.athlete?.id ?? ''));
  }
  return out;
}

/* ---------- football drives ---------- */
// Field position runs 0 to 100 left to right, with the away team driving right and the home team driving left.
// The feed sometimes measures a play's end spot from the wrong goal line (the 99 instead of the 1).
// When the flipped reading matches the yards gained far better, use it.
export function fixSpot(from, to, yards) {
  if (from == null || to == null || yards == null) return to;
  const want = from - yards;
  return Math.abs(100 - to - want) + 3 < Math.abs(to - want) ? 100 - to : to;
}
// What the newest football play is, for the live field's little shows. Pure text and numbers in, a plain description out.
// kind: 'fg' | 'td' | 'safety' | 'turnover' | 'punt' | 'kickoff' | 'big' | ''.
// A score the officials took away: "TOUCHDOWN nullified by penalty", "touchdown called back", "safety negated".
export const CALLED_BACK = /\b(touchdown|td|safety)\b[\s,]*(?:was\s+|is\s+)?(?:nullified|negated|wiped out|called back|overturned|reversed|taken off the board)\b/i;
export function fieldMoment(p) {
  if (!p) return { kind: '' };
  // Read a called-back score as the play it really was (a kickoff, a run...) and flag it, so nothing celebrates a score that did not count.
  if (CALLED_BACK.test(String(p.text || ''))) return { ...fieldMoment({ ...p, text: String(p.text).replace(new RegExp(CALLED_BACK.source, 'gi'), 'score called back') }), nulled: true };
  const type = String(p.type || ''), text = String(p.text || ''), both = `${type} ${text}`;
  if (/field goal/i.test(type) && !/fake/i.test(both)) {
    const blocked = /block/i.test(both);
    const good = !blocked && /good/i.test(both) && !/no good|missed/i.test(both);
    // Where a miss went, when the feed says (the NFL does; college only says NO GOOD).
    const miss = good ? '' : blocked ? 'blocked' : /hit (the )?left upright/i.test(text) ? 'leftpost' : /hit (the )?right upright/i.test(text) ? 'rightpost'
      : /wide left/i.test(text) ? 'left' : /wide right/i.test(text) ? 'right' : /short/i.test(text.replace(/short (left|right|middle)/gi, '')) ? 'short' : 'wide';
    const label = { blocked: 'Blocked', leftpost: 'Off the left upright', rightpost: 'Off the right upright', left: 'Wide left', right: 'Wide right', short: 'Short', wide: '' }[miss] || '';
    return { kind: 'fg', good, miss, label, yards: Number((/(\d+)[ -]yards?/i.exec(text) || [])[1]) || null };
  }
  if (/touchdown/i.test(both) || /\bfor a TD\b/i.test(text)) {
    const two = /two-point|2-pt|2 pt/i.test(text) ? (/fail|incomplete|no good/i.test(text.slice(text.search(/two-point|2-pt|2 pt/i))) ? 'failed' : 'good') : '';
    // Touchdowns the other side scored on the play: pick six, scoop and score, return touchdowns.
    const how = /intercept/i.test(both) ? 'Pick Six' : /fumble/i.test(both) && !/fumble recovery \(own\)/i.test(type) ? 'Scoop & Score'
      : /blocked/i.test(both) ? 'Blocked Kick TD' : /punt/i.test(both) && /return/i.test(both) ? 'Punt Return TD' : /kickoff/i.test(both) && /return/i.test(both) ? 'Kick Return TD' : '';
    return { kind: 'td', two, turnover: /intercept|fumble/i.test(both), ret: /return|recover|block/i.test(type), how };
  }
  if (/safety/i.test(type)) return { kind: 'safety' };
  const lost = /intercept/i.test(type) ? 'Interception' : /fumble recovery \(opponent\)|opp fumble recovery|muffed punt recovery \(opponent\)/i.test(type) ? 'Fumble' : '';
  // A fumble the other side recovered on a play the feed files under something else (a strip sack, say).
  if (!lost && p.kept === false && /fumble/i.test(text) && /recovered by/i.test(text) && !/\bpunts?\b|kickoff|field goal/i.test(both)) return { kind: 'turnover', how: /sack/i.test(type) ? 'Strip Sack' : 'Fumble' };
  if (lost) {
    // On a punt, "opponent" recovery means the kicking team got it back: the drive's team keeps the ball.
    if (p.kept === true && /\bpunts?\b/i.test(text)) { const n = Number((/punts?\s+(?:for\s+)?(\d+)\s+(?:yards?|yds?)\b/i.exec(text) || [])[1]); return { kind: 'punt', yards: Number.isFinite(n) && n > 0 ? n : null, touchback: false, blocked: false, recovered: true }; }
    if (p.kept !== true) return { kind: 'turnover', how: lost };
  }
  if (/^punt|blocked punt/i.test(type)) {
    const n = Number((/punts?\s+(?:for\s+)?(\d+)\s+(?:yards?|yds?)\b/i.exec(text) || [])[1]);
    return { kind: 'punt', yards: Number.isFinite(n) && n > 0 ? n : null, touchback: /touchback/i.test(text), blocked: /block/i.test(both) };
  }
  if (/^kickoff/i.test(type)) {
    const n = Number((/kick(?:s|off)?\s+(?:for\s+)?(\d+)\s+(?:yards?|yds?)\b/i.exec(text) || [])[1]);
    return { kind: 'kickoff', yards: Number.isFinite(n) && n > 0 ? n : null, touchback: /touchback/i.test(text) };
  }
  if (p.kept !== false && Number(p.yards) >= 20 && /rush|pass|reception|sack/i.test(type)) return { kind: 'big', yards: Number(p.yards) };
  return { kind: '' };
}

// Where a touchback puts the ball, as yards to the end zone, by league and season. Only a fallback: the feed's own drive start wins.
export function touchbackSpot(lg, season, kind) {
  if (kind === 'punt') return 80; // both levels: the 20
  if (lg === 'nfl') return season >= 2025 ? 65 : season === 2024 ? 70 : season >= 2016 ? 75 : 80;
  return season >= 2012 || !season ? 75 : 80; // college: the 25 since 2012
}
// A drive's start text ("SMU 25", "50") as yards to the end zone for the drive's team.
export function spotToEnd(text, abbr) {
  const m = /^\s*([A-Za-z&.' -]*?)\s*(\d{1,2})\s*$/.exec(String(text || ''));
  if (!m) return null;
  const n = Number(m[2]);
  if (n === 50 || !m[1]) return n === 50 ? 50 : null;
  return m[1].trim().toUpperCase() === String(abbr || '').toUpperCase() ? 100 - n : n;
}

// Where a kick return ended, read from the play's words: the last "to XXX nn" ("kicks 62 yards from WAS 35 to NYG 3.
// G.Desrosiers to NYG 27 for 24 yards"). In yards to the end zone the receiving team (mine) attacks. The words can use
// another abbreviation than ours (WAS for WSH), so a near match by first letter counts.
export function kickReturnSpot(text, mine, theirs) {
  const all = [...String(text || '').matchAll(/\bto\s+(?:([A-Z]{2,4})\s+)?(\d{1,2})\b/g)];
  const m = all[all.length - 1];
  if (!m) return null;
  const n = Number(m[2]);
  if (n === 50) return 50;
  const a = String(m[1] || '').toUpperCase(), me = String(mine).toUpperCase(), them = String(theirs).toUpperCase();
  if (!a) return null;
  if (a === me) return 100 - n;
  if (a === them) return n;
  if (me && a[0] === me[0] && (!them || a[0] !== them[0])) return 100 - n;
  if (them && a[0] === them[0] && (!me || a[0] !== me[0])) return n;
  return null;
}
const spotText = (toEnd, mine, theirs) => { const r = Math.round(toEnd); return r === 50 ? '50' : r > 50 ? `${mine} ${100 - r}` : `${theirs} ${r}`; };

// A drive that ended with the other side scoring on the return: a pick six, scoop and score, or a punt or blocked kick run back.
// The feed files it under the offense's drive ("Interception Touchdown"), but the points went the other way.
function returnScoreAgainst(d, teamId) {
  const last = d?.plays?.[d.plays.length - 1];
  if (d?.isScore !== true || !last || CALLED_BACK.test(last.text || '')) return '';
  const t = `${last.type?.text || ''}`, both = `${t} ${last.text || ''}`;
  if (!/return touchdown|(interception|fumble).*touchdown/i.test(t)) return '';
  if (String(last.start?.team?.id ?? teamId) !== String(teamId)) return ''; // the drive team's own kick return: their score
  return /intercept/i.test(both) ? 'Pick Six' : /fumble/i.test(both) ? 'Scoop & Score' : /block/i.test(both) ? 'Blocked Kick TD' : /punt/i.test(both) ? 'Punt Return TD' : 'Return TD';
}
export function normDrives(drives, awayId, homeId, live, opts = {}) {
  const list = [...(drives?.previous || [])];
  const cur = drives?.current;
  if (cur && !list.some((d) => String(d.id) === String(cur.id))) list.push(cur);
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
  // Team abbreviations by id, for drives whose team the feed got wrong.
  const abbrOf = {};
  for (const d of list) if (d.team?.id) abbrOf[String(d.team.id)] = d.team.abbreviation;
  // Where a play started, in yards to the end zone its offense attacks. The feed's number is sometimes flipped (a punt from
  // the NYG 25 came in as 25 to go, not 75), so trust the spot it writes out ("4th & 19 at NYG 25") when there is one.
  const startSpot = (p) => {
    const raw = num(p.start?.yardsToEndzone);
    const at = /\bat\s+(.+)$/i.exec(String(p.start?.downDistanceText || ''))?.[1] || p.start?.possessionText;
    const abbr = abbrOf[String(p.start?.team?.id ?? '')];
    const txt = at && abbr ? spotToEnd(at, abbr) : null;
    // Only when it is the feed's number flipped: an abbreviation that doesn't match ours can't move the ball anywhere else.
    return raw != null && txt != null && txt !== raw && txt === 100 - raw ? txt : raw;
  };
  // A kick's end spot, counted for the receiving team. Fresh off the kick the feed can send 0 for it: read the words instead.
  const kickEndRaw = (p) => {
    const raw = num(p.end?.yardsToEndzone);
    if (!/kickoff|\bpunts?\b/i.test(`${p.type?.text || ''} ${p.text || ''}`) || (raw != null && raw > 0 && raw < 100) || /touchback/i.test(p.text || '')) return raw;
    const kicker = String(p.start?.team?.id ?? ''), rcv = Object.keys(abbrOf).find((id) => id !== kicker);
    return (rcv ? kickReturnSpot(p.text, abbrOf[rcv], abbrOf[kicker]) : null) ?? raw;
  };
  return list.map((d, i) => {
    // The feed sometimes credits a drive to the wrong team (after a blocked punt, say, SMU's touchdown drive came in as Tulane's
    // "Downs Touchdown"). Go by who ran the scrimmage plays when they all agree.
    const runners = new Set((d.plays || []).filter((p) => !/kickoff|punt|extra point|penalty|timeout|end of/i.test(`${p.type?.text || ''}`) && p.start?.team?.id).map((p) => String(p.start.team.id)));
    const fedId = String(d.team?.id ?? '');
    const teamId = runners.size === 1 && !runners.has(fedId) && [String(awayId), String(homeId)].includes([...runners][0]) ? [...runners][0] : fedId;
    const swapped = teamId !== fedId;
    const plays = (d.plays || []).map((p) => ({
      text: cleanText(p.text),
      down: cleanText(p.start?.downDistanceText || p.start?.shortDownDistanceText || ''),
      period: p.period?.number || 0, clock: p.clock?.displayValue || '',
      scoring: p.scoringPlay === true, away: Number(p.awayScore), home: Number(p.homeScore),
      // For the live field: where the play started and ended (yards to the end zone the offense is attacking), and what comes next.
      type: cleanText(p.type?.text || ''), yards: num(p.statYardage), from: startSpot(p), to: /\bpunts?\b|kickoff/i.test(p.text || '') ? num(p.end?.yardsToEndzone) : fixSpot(startSpot(p), num(p.end?.yardsToEndzone), num(p.statYardage)), // kick yards are not field position, so no spot check
      // endRaw is the feed's own end spot (after a kick it is counted from the receiving team's side); mine = the drive's team ran the play.
      endRaw: kickEndRaw(p), mine: String(p.start?.team?.id ?? teamId) === teamId,
      kept: String(p.end?.team?.id ?? teamId) === teamId, nextDown: Number(p.end?.down) || 0, nextDist: num(p.end?.distance),
      next: cleanText(p.end?.downDistanceText || ''), nextShort: cleanText(p.end?.shortDownDistanceText || ''), spot: cleanText(p.end?.possessionText || ''),
    })).filter((p) => p.text);
    const first = d.plays?.[0], last = d.plays?.[d.plays.length - 1];
    let result = cleanText(d.displayResult || d.result || d.shortDisplayResult || '');
    // A finished drive can trail a stoppage the feed tacks on after the punt or score (an official timeout, the end of a
    // quarter). Left in, the live field reads it as the latest play: the punting team still "has the ball" with a fresh down.
    if (result) while (plays.length > 1 && /timeout|end of|two-minute|two minute/i.test(plays[plays.length - 1].type) && !plays[plays.length - 1].scoring) plays.pop();
    const against = returnScoreAgainst(d, teamId); // the defense scored on this drive's last play
    // "Downs Touchdown" and the like: the feed glued the other team's turnover onto this drive's score.
    if (!against && d.isScore === true && /touchdown|\btd\b/i.test(result)) result = result.replace(/^\s*(downs|punt|blocked punt|fumble|interception)\s+/i, '');
    if (against) result = against;
    if (swapped && /^downs$/i.test(result)) result = '';
    const kind = against ? 'defTd' : d.isScore === true && /touchdown|\btd\b/i.test(result) ? 'td' : d.isScore === true && /field goal|\bfg\b/i.test(result) ? 'fg'
      : /intercept|fumble|downs|safety/i.test(result) && d.isScore !== true ? 'turnover' : 'other';
    // A drive that opens on the other team's kick starts where the kick ended. The feed's drive start text says where;
    // the kick play's own spots are the kicking team's.
    const kickOpen = !!first && /kickoff|\bpunts?\b/i.test(`${first.type?.text || ''} ${first.text || ''}`) && String(first.start?.team?.id ?? teamId) !== teamId;
    const tb = kickOpen && /touchback/i.test(first.text || '') ? touchbackSpot(opts.lg, opts.season, /kickoff/i.test(`${first.type?.text || ''} ${first.text || ''}`) ? 'kickoff' : 'punt') : null;
    // Right after the kick the feed may not have written the drive's start yet (and sends a start of 0): then the kick's
    // own end spot, which the feed counts for the receiving team, is where this drive begins.
    const kickEnd = kickOpen && String(first.end?.team?.id ?? '') === teamId ? num(first.end?.yardsToEndzone) : null;
    // Last resort, still before the feed fills in any spots: the kick's own text says where the return ended
    // ("G.Desrosiers to NYG 27 for 24 yards").
    const myAbbr = abbrOf[teamId] || d.team?.abbreviation || '', theirAbbr = Object.entries(abbrOf).find(([id]) => id !== teamId)?.[1] || '';
    const kickText = kickOpen && !tb ? kickReturnSpot(first.text, myAbbr, theirAbbr) : null;
    // Fresh off the kick the feed can write the drive's start as the goal line itself ("DET 0"): that is not a real spot.
    const stRaw = spotToEnd(d.start?.text, myAbbr), stJunk = stRaw != null && (stRaw <= 0 || stRaw >= 100);
    const startToEnd = (stJunk ? null : stRaw) ?? tb ?? (kickEnd > 0 && kickEnd < 100 ? kickEnd : null) ?? kickText;
    const from = kickOpen && startToEnd != null ? startToEnd : num(first?.start?.yardsToEndzone ?? d.start?.yardsToEndzone);
    // Where the drive ended is its start plus the yards it gained. The last play's own end spot is no good:
    // after a punt or field goal it is where the ball landed, not where the offense got to.
    const gained = num(d.yards) ?? num((String(d.description || '').match(/(-?\d+)\s+yards?/i) || [])[1]);
    const to = from == null ? null : kind === 'td' ? 0 : gained != null ? from - gained : num(last?.end?.yardsToEndzone ?? d.end?.yardsToEndzone);
    const side = teamId === String(homeId) ? 'home' : teamId === String(awayId) ? 'away' : null;
    const pos = (toEnd) => (toEnd == null || !side ? null : Math.max(0, Math.min(100, side === 'away' ? 100 - toEnd : toEnd)));
    return {
      id: String(d.id ?? i), teamId, side,
      result, kind, isScore: d.isScore === true, turnover: kind === 'turnover' || kind === 'defTd',
      scoreSide: kind === 'defTd' ? (side === 'away' ? 'home' : 'away') : side, // who the points went to
      summary: cleanText(d.description || ''),
      period: d.start?.period?.number || plays[0]?.period || 0, clock: d.start?.clock?.displayValue || plays[0]?.clock || '',
      startText: (stJunk && kickOpen ? '' : cleanText(d.start?.text || '')) || (kickOpen && from != null ? spotText(from, myAbbr, theirAbbr) : ''), startToEnd: kickOpen ? from : null,
      x0: pos(from), x1: pos(to),
      plays,
      live: !!live && !!cur && String(d.id) === String(cur.id),
      // Score once the drive was over (extra point included), from its last play that carries one.
      score: (() => { const p = [...plays].reverse().find((x) => Number.isFinite(x.away) && Number.isFinite(x.home)); return p ? { away: p.away, home: p.home } : null; })(),
    };
  }).filter((d) => d.side && (d.plays.length || d.summary)).reduce((acc, d) => {
    // A defensive two (a try blocked or picked and run back) is part of the scoring drive's try, not a drive of its own:
    // fold it under the drive before it, with that drive's score updated.
    const twoOnly = d.plays.length && d.plays.every((p) => /defensive (pat|2pt|two)|return for (a )?defensive (pat|2)/i.test(`${p.type} ${p.text}`));
    const prev = acc[acc.length - 1];
    if (twoOnly && prev) { acc[acc.length - 1] = { ...prev, plays: [...prev.plays, ...d.plays], score: d.score || prev.score, live: prev.live || d.live }; return acc; }
    acc.push(d); return acc;
  }, []).map((d, i, all) => {
    // Show the score on drives that changed it (touchdowns, field goals, and safeties or return scores by the other side).
    const prev = all.slice(0, i).reverse().find((x) => x.score)?.score || { away: 0, home: 0 };
    return { ...d, scoreChanged: !!d.score && (d.score.away !== prev.away || d.score.home !== prev.home) };
  });
}

/* ---------- basketball shots ---------- */
// Feed coordinates are in feet on a half court: x across (0 to 50), y out from the basket. Free throws carry junk values.
export function normShots(rawPlays) {
  return (rawPlays || []).filter((p) => p.shootingPlay && p.coordinate && !/free throw/i.test(`${p.type?.text || ''} ${p.text || ''}`)).map((p) => ({
    teamId: String(p.team?.id ?? ''),
    x: Number(p.coordinate.x), y: Number(p.coordinate.y),
    made: p.scoringPlay === true,
    three: Number(p.scoreValue) === 3 || /three point|3-pt|3pt/i.test(`${p.type?.text || ''} ${p.text || ''}`),
    period: p.period?.number || 0, id: String(p.id ?? ''), text: cleanText(p.text || ''),
  })).filter((sh) => sh.teamId && Number.isFinite(sh.x) && Number.isFinite(sh.y) && sh.x >= -2 && sh.x <= 52 && sh.y >= -6 && sh.y <= 95);
}

/* ---------- soccer shots on the pitch ---------- */
// The feed's commentary tags each shot with where it was struck: x 0..100 toward the goal being attacked, y 0..100 across.
// Away attacks the right goal and home the left, so the two sides never overlap.
const PITCH_KIND = (t) => (/^goal\b|own goal|penalty - scored/i.test(t) ? 'goal' : /penalty - (saved|missed)/i.test(t) ? (/saved/i.test(t) ? 'save' : 'miss') : /on target/i.test(t) ? 'save' : /woodwork|post|bar/i.test(t) ? 'post' : /block/i.test(t) ? 'block' : /off target|miss/i.test(t) ? 'miss' : null);
export function normPitch(data, game) {
  const src = (data.commentary || []).map((c) => c.play).filter(Boolean);
  const plays = src.length ? src : (data.keyEvents || []);
  const sideOf = (team) => {
    const id = String(team?.id ?? ''), nm = String(team?.displayName || team?.name || '').toLowerCase();
    for (const [side, t] of [['away', game.away], ['home', game.home]]) {
      if (id && id === t.id) return side;
      const names = [t.full, t.name, t.short].filter(Boolean).map((x) => String(x).toLowerCase());
      if (nm && names.some((n) => n && (nm === n || nm.startsWith(n) || n.startsWith(nm)))) return side;
    }
    return null;
  };
  const seen = new Set();
  return plays.map((p) => {
    const kind = PITCH_KIND(String(p.type?.text || ''));
    const x = Number(p.fieldPositionX), y = Number(p.fieldPositionY);
    const side = sideOf(p.team);
    if (!kind || !side || !Number.isFinite(x) || !Number.isFinite(y) || p.shootout) return null;
    const key = `${kind}:${x}:${y}:${p.period?.number}`;
    if (seen.has(key)) return null; seen.add(key);
    const away = side === 'away';
    return {
      kind, side, teamId: away ? game.away.id : game.home.id, period: p.period?.number || 0, clock: p.clock?.displayValue || '',
      x: away ? x : 100 - x, y: away ? y : 100 - y,
      who: cleanText(p.participants?.[0]?.athlete?.displayName || ''), text: cleanText(p.text || ''),
    };
  }).filter(Boolean);
}

/* ---------- hockey shots on the rink ---------- */
// A scoring run: points one team has scored in a row with the other team held to zero, counted back from the newest play.
// plays: in order, each with away/home running scores. Returns { side, pts } or null.
export function scoringRun(plays, min = 10) {
  let side = null, pts = 0;
  let after = null;
  for (let i = (plays || []).length - 1; i >= 0; i--) {
    const p = plays[i];
    const a = Number(p.away), h = Number(p.home);
    if (!Number.isFinite(a) || !Number.isFinite(h)) continue;
    if (after) {
      const da = after.a - a, dh = after.h - h;
      if (da > 0 || dh > 0) {
        const sd = da > 0 && dh === 0 ? 'away' : dh > 0 && da === 0 ? 'home' : 'both';
        if (sd === 'both' || (side && sd !== side)) break;
        side = sd; pts += sd === 'away' ? da : dh;
      }
    }
    after = { a, h };
  }
  return side && pts >= min ? { side, pts } : null;
}

// Hockey, right now: who is on the power play and for how much longer, and whose net is empty.
// pp: { side: 'away' | 'home' (the team with the extra skater), left: seconds as of the newest play, skaters: '5 on 4' } or null.
// emptyNet: sides whose goalie is off the ice. Clocks in the feed count up through each 20-minute period.
export function rinkState(data, awayId, homeId) {
  const plays = data?.plays || [];
  const side = (id) => (String(id) === String(awayId) ? 'away' : String(id) === String(homeId) ? 'home' : null);
  const secs = (p) => { const m = /^(\d+):(\d+)/.exec(p.clock?.displayValue || ''); return ((p.period?.number || 1) - 1) * 1200 + (m ? Number(m[1]) * 60 + Number(m[2]) : 0); };
  const now = plays.length ? secs(plays[plays.length - 1]) : 0;
  const pens = [];
  plays.forEach((p, i) => {
    const mins = Number(p.type?.penaltyMinutes), sd = side(p.team?.id);
    if (!sd || !(mins === 2 || mins === 4 || mins === 5)) return;
    const start = secs(p);
    let end = start + mins * 60;
    // A minor ends early when the other team scores on the power play.
    if (mins === 2) { const g = plays.slice(i + 1).find((q) => q.scoringPlay === true && side(q.team?.id) && side(q.team?.id) !== sd && /power play/i.test(q.strength?.text || '')); if (g) end = Math.min(end, secs(g)); }
    pens.push({ sd, start, end, i });
  });
  const live = pens.filter((x) => x.end > now);
  const n = { away: live.filter((x) => x.sd === 'away').length, home: live.filter((x) => x.sd === 'home').length };
  let pp = null;
  if (n.away !== n.home) {
    const short = n.away > n.home ? 'away' : 'home';
    const mine = live.filter((x) => x.sd === short);
    // The feed's own word wins: if a play after the newest penalty is tagged even strength, the advantage is over.
    const since = plays.slice(Math.max(...mine.map((x) => x.i)) + 1).filter((q) => q.strength?.text && secs(q) > Math.max(...mine.map((x) => x.start)));
    const lastTag = since.length ? since[since.length - 1].strength.text : '';
    if (!/even/i.test(lastTag)) {
      const sk = (k) => 5 - Math.min(2, n[k]);
      pp = { side: short === 'away' ? 'home' : 'away', left: Math.max(0, Math.min(...mine.map((x) => x.end)) - now), skaters: `${sk(short === 'away' ? 'home' : 'away')} on ${sk(short)}` };
    }
  }
  // Empty net: a team with skaters on the ice and no goalie among them.
  const goalies = new Set((data?.boxscore?.players || []).flatMap((t) => (t.statistics || []).filter((g) => /goal/i.test(g.name || '')).flatMap((g) => (g.athletes || []).map((a) => String(a.athlete?.id ?? '')))));
  const emptyNet = goalies.size ? (data?.onIce || []).filter((o) => side(o.teamId) && (o.entries || []).length >= 4 && !(o.entries || []).some((e) => goalies.has(String(e.athleteid)))).map((o) => side(o.teamId)) : [];
  return { pp, emptyNet };
}

// Rink in feet, measured from center ice: x -100..100 (goal to goal), y -42.5..42.5.
// Teams swap ends every period, so each team's shots are turned to face one goal: away shoots right, home shoots left.
export function normIce(rawPlays, awayId, homeId) {
  const kindOf = (p) => {
    const t = `${p.type?.text || ''}`.toLowerCase();
    if (p.scoringPlay === true || /^goal\b/.test(t)) return 'goal';
    if (/block/.test(t)) return null; // credited to the blocker, so the spot says nothing about the shooter
    if (/miss/.test(t)) return 'miss';
    // Type text only: the feed now marks every hockey play (faceoffs, hits...) as a "shooting play".
    if (/shot|save/.test(t)) return 'save';
    return null;
  };
  let ev = (rawPlays || []).map((p) => ({
    kind: p.coordinate ? kindOf(p) : null, teamId: String(p.team?.id ?? ''),
    x: Number(p.coordinate?.x), y: Number(p.coordinate?.y), period: p.period?.number || 0,
    text: cleanText(p.text || ''), id: String(p.id ?? ''),
  })).filter((e) => e.kind && (e.teamId === String(awayId) || e.teamId === String(homeId)) && Number.isFinite(e.x) && Number.isFinite(e.y));
  if (!ev.length) return [];
  // Some feeds count from a corner (0..200, 0..85) instead of from center ice.
  if (!ev.some((e) => e.x < 0) && ev.some((e) => e.x > 100)) ev = ev.map((e) => ({ ...e, x: e.x - 100, y: e.y - 42.5 }));
  ev = ev.filter((e) => Math.abs(e.x) <= 101 && Math.abs(e.y) <= 44);
  const groups = new Map();
  ev.forEach((e) => { const k = `${e.teamId}:${e.period}`; groups.set(k, [...(groups.get(k) || []), e]); });
  for (const [k, list] of groups) {
    const mean = list.reduce((n, e) => n + e.x, 0) / list.length;
    const wantRight = k.startsWith(String(awayId) + ':');
    if ((mean > 0) !== wantRight) list.forEach((e) => { e.x = -e.x; e.y = -e.y; });
  }
  return ev;
}

// Everything else with a spot on the ice: hits, blocks, takeaways, giveaways and penalties, credited to the team that made
// the play (a block goes to the blocker's team, a penalty to the team that took it). Teams swap ends every period, so each
// period gets one turn, read from that period's shots (away shoots right), and every play in it turns with it.
export const ICE_EVENTS = ['hit', 'block', 'take', 'give', 'pen'];
export function normIceEvents(rawPlays, awayId, homeId) {
  const A = String(awayId), Hm = String(homeId);
  const kindOf = (p) => {
    const t = `${p.type?.text || ''}`.toLowerCase();
    if (p.type?.penaltyMinutes != null || p.type?.penaltyType || /penalty/.test(t)) return 'pen';
    if (/^hit/.test(t)) return 'hit';
    if (/block/.test(t)) return 'block';
    if (/takeaway/.test(t)) return 'take';
    if (/giveaway/.test(t)) return 'give';
    return null;
  };
  const shotOf = (p) => { const t = `${p.type?.text || ''}`.toLowerCase(); return p.scoringPlay === true || /^goal\b|shot|save|miss/.test(t) ? !/block/.test(t) : false; };
  let all = (rawPlays || []).filter((p) => p.coordinate).map((p) => ({
    kind: kindOf(p), shot: kindOf(p) ? false : shotOf(p), teamId: String(p.team?.id ?? ''),
    x: Number(p.coordinate?.x), y: Number(p.coordinate?.y), period: p.period?.number || 0,
    text: cleanText(p.text || ''), mins: Number(p.type?.penaltyMinutes) || null, id: String(p.id ?? ''),
  })).filter((e) => (e.kind || e.shot) && (e.teamId === A || e.teamId === Hm) && Number.isFinite(e.x) && Number.isFinite(e.y));
  if (!all.some((e) => e.kind)) return [];
  // Some feeds count from a corner (0..200, 0..85) instead of from center ice.
  if (!all.some((e) => e.x < 0) && all.some((e) => e.x > 100)) all = all.map((e) => ({ ...e, x: e.x - 100, y: e.y - 42.5 }));
  // Which periods to turn: away shots should sit right of center, home shots left.
  const lean = new Map();
  all.filter((e) => e.shot).forEach((e) => lean.set(e.period, (lean.get(e.period) || 0) + (e.teamId === A ? e.x : -e.x)));
  const flip = new Map([...lean].map(([p, v]) => [p, v < 0]));
  const turn = (p) => (flip.has(p) ? flip.get(p) : flip.has(p - 1) ? !flip.get(p - 1) : flip.has(p + 1) ? !flip.get(p + 1) : false); // ends swap each period
  return all.filter((e) => e.kind && Math.abs(e.x) <= 101 && Math.abs(e.y) <= 44)
    .map(({ shot, ...e }) => (turn(e.period) ? { ...e, x: -e.x, y: -e.y } : e));
}

/* ---------- play-by-play (everything that is not football, which reads by drive) ---------- */
export function normPlays(rawPlays) {
  let pa = 0, ph = 0;
  return (rawPlays || []).map((p) => {
    const a = Number(p.awayScore), h = Number(p.homeScore);
    const scored = p.scoringPlay === true || (Number.isFinite(a) && Number.isFinite(h) && (a !== pa || h !== ph));
    if (Number.isFinite(a) && Number.isFinite(h)) { pa = a; ph = h; }
    const cx = Number(p.coordinate?.x), cy = Number(p.coordinate?.y);
    return { text: cleanText(p.text), period: p.period?.number || 0, clock: p.clock?.displayValue || '', teamId: String(p.team?.id ?? ''), scoring: scored, away: a, home: h,
      id: String(p.id ?? ''), type: cleanText(p.type?.text || ''), pts: Number(p.scoreValue) || 0, shot: p.shootingPlay === true,
      // Basketball: feet on a half court, x across (0 to 50) and y out from the basket. Free throws carry junk spots.
      xy: Number.isFinite(cx) && Number.isFinite(cy) && cx > -900 && !/free throw/i.test(`${p.type?.text || ''} ${p.text || ''}`) ? { x: cx, y: cy } : null };
  }).filter((p) => p.text);
}

// Before a game: season numbers side by side, each team's last five, the standings that matter, and season leaders.
function normPreview(data, game, lg) {
  const ids = [game.away.id, game.home.id];
  const teamsBox = data.boxscore?.teams || [];
  const statsOf = (id) => teamsBox.find((t) => String(t.team?.id) === id)?.statistics || [];
  const A = statsOf(game.away.id), H = statsOf(game.home.id);
  const num = (v) => { const n = parseFloat(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
  const short = (l) => cleanText(l).replace(/\s+Per Game$/i, '').replace(/^Yards (Passing|Rushing)$/i, '$1 Yards');
  const seen = new Set();
  const compare = A.filter((s) => s.name !== 'streak' && !seen.has(s.name) && seen.add(s.name)).map((s) => {
    const h = H.find((x) => x.name === s.name);
    if (!h) return null;
    const pct = /pct|percent/i.test(s.name);
    return { key: s.name, label: short(s.label || s.displayName || s.name), away: pct ? `${Math.round(Number(s.displayValue))}%` : String(s.displayValue ?? ''), home: pct ? `${Math.round(Number(h.displayValue))}%` : String(h.displayValue ?? ''),
      awayN: num(s.displayValue), homeN: num(h.displayValue), pct, lowerBetter: /against|allowed|turnover/i.test(s.name + ' ' + (s.label || '')) };
  }).filter((r) => r && r.awayN != null && r.homeN != null && (r.awayN || r.homeN) && !/^team turnovers$/i.test(r.label));
  compare.sort((a, b) => a.lowerBetter - b.lowerBetter); // offense first, then what they give up
  const streak = Object.fromEntries(ids.map((id) => [id, String(statsOf(id).find((s) => s.name === 'streak')?.displayValue || '')]));
  const last5 = {};
  (data.lastFiveGames || []).forEach((t) => {
    const id = String(t.team?.id ?? '');
    last5[id] = (t.events || []).map((e) => ({
      id: String(e.id ?? ''), date: e.gameDate || null, at: e.atVs || '',
      opp: e.opponent?.id ? normTeam(e.opponent, lg) : null,
      result: String(e.gameResult || ''), score: String(e.score || ''),
    })).sort((a, b) => String(b.date).localeCompare(String(a.date))); // most recent first
  });
  // The feed sends a different pile of columns per sport (NBA: GB, L, STRK, PCT, W). Boil it down to the few that matter.
  const sport = LEAGUE[lg]?.sport;
  const cols = sport === 'soccer' ? [['GP', ['gamesPlayed']], ['GD', ['pointDifferential']], ['PTS', ['points']]]
    : sport === 'hockey' ? [['REC', ['@rec']], ['PTS', ['points']]]
      : LEAGUE[lg]?.college ? [['REC', ['@rec']], ['CONF', ['vsConf', 'vs. Conf.', 'CONF', 'VS CONF']]]
        : sport === 'football' ? [['REC', ['@rec']], ['PCT', ['winPercent']]]
        : [['REC', ['@rec']], ['PCT', ['winPercent']], ['GB', ['gamesBehind']]];
  const standings = (data.standings?.groups || []).map((g) => {
    const entries = g.standings?.entries || [];
    const val = (e, names) => {
      const st = e.stats || [];
      const by = (n) => st.find((x) => x.name === n || x.abbreviation === n || x.type === n || x.shortDisplayName === n);
      if (names[0] === '@rec') {
        const o = by('overall') || by('total');
        if (o && /^\d+-\d+/.test(String(o.displayValue ?? o.summary ?? ''))) return recOnly(o.displayValue ?? o.summary);
        const w = by('wins')?.displayValue, l = by('losses')?.displayValue, t = (by('otLosses') || by('ties'))?.displayValue;
        return w != null && l != null ? [w, l, ...(t != null && (sport === 'hockey' || t !== '0') ? [t] : [])].join('-') : '';
      }
      for (const n of names) { const x = by(n); if (x) return String(x.displayValue ?? x.summary ?? ''); }
      return '';
    };
    const use = cols.filter(([, names]) => entries.some((e) => val(e, names)));
    return {
      title: shortGroup(cleanText(g.header || '').replace(/^\d{4}(-\d{2})?\s+/, '').replace(/\s+Standings$/i, '')),
      cols: use.map(([label]) => label),
      rows: entries.map((e) => ({ id: String(e.id ?? ''), name: cleanText(typeof e.team === 'string' ? e.team : e.team?.displayName || ''), stats: use.map(([, names]) => val(e, names)) })),
    };
  }).filter((g) => g.rows.length);
  const leaders = {};
  (data.leaders || []).forEach((t) => {
    const id = String(t.team?.id ?? '');
    leaders[id] = (t.leaders || []).map((c) => {
      const x = c.leaders?.[0]; if (!x) return null;
      const a = x.athlete || {};
      const main = x.mainStat?.value ?? x.displayValue ?? '';
      return { key: String(c.name || ''), title: cleanText(c.displayName || c.name || ''), value: String(main),
        unit: cleanText(x.mainStat?.label || ''), player: { id: String(a.id ?? ''), name: cleanText(a.shortName || a.displayName || ''), jersey: a.jersey ? String(a.jersey) : '' }, sub: cleanText(x.summary || '') };
    }).filter(Boolean);
  });
  const has = compare.length || Object.keys(last5).length || standings.length || Object.keys(leaders).length;
  return has ? { compare, streak, last5, standings, leaders } : null;
}

export async function getGame(lg, id) {
  const data = await get(url(SITE, lg, '/summary', { event: id }));
  const out = gameFromSummary(lg, id, data);
  if (lg === 'cfb' && Number(data.header?.season?.type) === 2) { try { await addDivisionRanks([out.game], Number(data.header?.season?.year), Number(data.header?.week)); } catch { /* fine */ } }
  return out;
}
export async function getSummary(lg, id) {
  return get(url(SITE, lg, '/summary', { event: id }));
}

/* ---------- replay: step through a finished game as if it were live, one play at a time ---------- */
// Every play in order. Football keeps them inside drives, so each step remembers which drive it is in.
export function replaySteps(data, sport) {
  if (sport === 'football') return (data?.drives?.previous || []).flatMap((d, k) => (d.plays || []).map((p, j) => ({ k, j, p })));
  return (Array.isArray(data?.plays) ? data.plays : []).map((p, j) => ({ j, p }));
}
// The steps worth jumping to: scores, turnovers, kicks, penalties, big gains.
export function replayMoments(steps, sport) {
  const re = sport === 'football' ? /field goal|intercept|fumble recovery \(opp|opp fumble|punt|kickoff|safety|touchdown/i
    : sport === 'hockey' ? /goal|hooking|tripping|slashing|high-sticking|interference|holding|roughing|penalty|cross-checking|delay of game/i : /^$/;
  return steps.map((x, i) => {
    const t = `${x.p.type?.text || ''}`;
    const hit = x.p.scoringPlay === true || re.test(t) || (sport === 'hockey' && x.p.type?.penaltyMinutes) || (sport === 'football' && Number(x.p.statYardage) >= 20);
    return hit ? i : -1;
  }).filter((i) => i >= 0);
}
// The summary as it stood after step i: later plays gone, score and clock from that play, the game marked live.
export function replayCut(data, sport, i) {
  const steps = replaySteps(data, sport);
  const at = steps[Math.max(0, Math.min(i, steps.length - 1))];
  if (!at) return data;
  const d = { ...data };
  let kept;
  if (sport === 'football') {
    const prev = data.drives.previous;
    const cur = { ...prev[at.k], plays: prev[at.k].plays.slice(0, at.j + 1) };
    if (at.j < prev[at.k].plays.length - 1) Object.assign(cur, { isScore: false, displayResult: '', result: '', shortDisplayResult: '', yards: undefined, description: `${at.j + 1} plays` });
    d.drives = { previous: [...prev.slice(0, at.k), cur], current: cur };
    kept = new Set(d.drives.previous.flatMap((x) => x.plays.map((p) => String(p.id))));
  } else {
    d.plays = data.plays.slice(0, at.j + 1);
    kept = new Set(d.plays.map((p) => String(p.id)));
  }
  d.scoringPlays = (data.scoringPlays || []).filter((p) => kept.has(String(p.id)));
  delete d.onIce; // who is on the ice is only known for right now
  // Score and line score as of this play.
  const flat = steps.slice(0, i + 1).map((x) => x.p).filter((p) => Number.isFinite(Number(p.awayScore)));
  const lastP = at.p, per = lastP.period?.number || 1;
  const endOf = (n) => { const q = flat.filter((p) => (p.period?.number || 0) <= n); return q.length ? q[q.length - 1] : { awayScore: 0, homeScore: 0 }; };
  const comp = { ...data.header.competitions[0] };
  comp.competitors = comp.competitors.map((c) => {
    const k = c.homeAway === 'home' ? 'homeScore' : 'awayScore';
    const lines = Array.from({ length: per }, (_, n) => { const v = Number(endOf(n + 1)[k]) - Number(n ? endOf(n)[k] : 0); return { value: v, displayValue: String(v) }; });
    return { ...c, score: String(Number(endOf(per)[k]) || 0), linescores: lines, winner: undefined, timeoutsRemaining: undefined, timeoutsUsed: undefined };
  });
  const clock = lastP.clock?.displayValue || '';
  const nth = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;
  const detail = `${clock} - ${nth(per)}`;
  comp.status = { ...comp.status, period: per, displayClock: clock, type: { ...(comp.status?.type || {}), state: 'in', completed: false, name: 'STATUS_IN_PROGRESS', description: 'In Progress', detail, shortDetail: detail } };
  comp.situation = undefined;
  d.header = { ...data.header, competitions: [comp] };
  return d;
}

// A live game's clock as "13:58 - 1H": seconds left and the period label, so two feeds can be compared.
export function clockOf(text) {
  const m = /^(\d{1,2}):(\d{2})(?:\.\d)?\s*-\s*(.+)$/.exec(String(text || '').trim());
  return m ? { secs: Number(m[1]) * 60 + Number(m[2]), per: m[3].trim().toLowerCase() } : null;
}
// The game page reads ESPN's per-game feed; the Scores list reads its scoreboard. The per-game feed's clock now and then
// sticks on a wrong value while the scoreboard stays right, so when both are live in the same period and their clocks are
// more than two minutes apart (the scoreboard is at most ~30 seconds old), the scoreboard's clock wins.
export function pickClock(game, board) {
  if (!game || !board || game.state !== 'live' || board.state !== 'live') return game;
  // Football's game feed has timeouts used across the game but not what's left this half; the scoreboard knows.
  if (board.timeouts && !game.timeoutsBad && !game.timeouts?.away && !game.timeouts?.home) game = { ...game, timeouts: board.timeouts };
  const a = clockOf(game.statusText), b = clockOf(board.statusText);
  if (!a || !b || a.per !== b.per || Math.abs(a.secs - b.secs) <= 120) return game;
  return { ...game, statusText: board.statusText };
}
export function gameFromSummary(lg, id, data) {
  const L = LEAGUE[lg];
  const comp = data.header?.competitions?.[0];
  if (!comp) throw new FeedError('That game is not in the feed.', 404);
  const game = normEvent({ id: data.header.id || id, date: comp.date, competitions: [comp] }, lg);
  if (!game.note && data.header?.gameNote) { game.note = cleanText(data.header.gameNote); playoffSeeds(game); } // playoff round, when the competition has no notes
  game.season = Number(data.header?.season?.year) || null; // the season this game belongs to, for links to that season's team pages
  // The feed's header (status and score) sometimes sticks, say on "Halftime", while its play-by-play keeps going.
  // When the newest play is past the header (a later period, or more points), the plays win.
  if (game.state === 'live' && Array.isArray(data.plays) && data.plays.length) {
    const lp = data.plays[data.plays.length - 1];
    const per = Number(lp.period?.number) || 0, la = Number(lp.awayScore), lh = Number(lp.homeScore);
    const ga = Number(game.away.score) || 0, gh = Number(game.home.score) || 0;
    const later = per > (Number(game.period) || 0) && !/^end/i.test(String(lp.type?.text || ''));
    if (Number.isFinite(la) && Number.isFinite(lh) && (later || la + lh > ga + gh)) {
      game.away.score = String(Math.max(la, ga)); game.home.score = String(Math.max(lh, gh));
      if (later || /halftime|^end of|intermission/i.test(game.statusText || '')) {
        const nth = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;
        game.period = per;
        game.statusText = halves(lg, `${lp.clock?.displayValue || ''} - ${nth(per)}`);
      }
    }
  }
  // Football timeouts reset each half, but the feed keeps the game's running total. In the second half, count this half's
  // timeout plays (they carry the team) off the full play list; at halftime everyone has three again.
  if (game.state === 'live' && L.sport === 'football' && Number(game.period) <= 4) {
    const hp = (data.drives?.previous || []).concat(data.drives?.current ? [data.drives.current] : []).flatMap((d) => d.plays || []);
    const src = hp.length ? hp : (Array.isArray(data.plays) ? data.plays : []);
    const half2 = Number(game.period) >= 3 || /halftime/i.test(game.statusText || '');
    if (half2 && src.length) {
      // Who called it: the play's text ("Timeout #2 by IND at 02:24"). The play's start team is the offense, not the caller.
      const caller = (x) => {
        const ab = (String(x.text || '').match(/\bby\s+([A-Z][A-Z0-9&.]{1,5})\b/) || [])[1];
        if (ab) { const t = [game.away, game.home].find((t) => String(t.abbr || '').toUpperCase() === ab.toUpperCase().slice(0, 4)); if (t) return String(t.id); }
        return String(x.team?.id || '');
      };
      const used = (tid) => new Set(src.filter((x) => Number(x.period?.number) >= 3 && /^timeout$/i.test(String(x.type?.text || '')) && caller(x) === String(tid)).map((x) => x.id || x.sequenceNumber || x.text)).size;
      const mk = (tid) => ({ left: /halftime/i.test(game.statusText || '') && Number(game.period) < 3 ? 3 : Math.max(0, 3 - used(tid)), total: 3 });
      // The feed sometimes files TV and official timeouts under a team (seven "Alabama" timeouts in one half). More than
      // three in a half can't be real, and then no count from the feed can be trusted: show no dots rather than wrong ones.
      if (Math.max(used(game.away.id), used(game.home.id)) > 3) { game.timeouts = null; game.timeoutsBad = true; }
      else game.timeouts = { away: mk(game.away.id), home: mk(game.home.id) };
    }
  }
  const started = game.state === 'live' || game.state === 'final';
  // Soccer files its goals under keyEvents (flagged scoringPlay) with no running score: build the scoring list from those.
  const scoringSrc = (data.scoringPlays || []).length || L.sport !== 'soccer' ? (data.scoringPlays || []) : soccerScoring(data.keyEvents, game);
  const plays = scoringSrc.map((p) => ({
    text: cleanText(p.text),
    // The feed files a safety that came off a sack and a fumble under "Penalty": call it what it is.
    kind: /\bfor (a )?safety\b|\bsafety\b\s*$/i.test(cleanText(p.text)) && !/touchdown|field goal/i.test(cleanText(p.text)) ? 'Safety' : cleanText(p.type?.text || p.scoringType?.displayName || ''),
    period: p.period?.number || 0,
    clock: p.clock?.displayValue || '',
    teamId: String(p.team?.id ?? ''),
    away: Number(p.awayScore), home: Number(p.homeScore),
  })).filter((p) => p.text);
  // Basketball has no scoring-play list, but its full play-by-play carries the running score.
  const all = Array.isArray(data.plays) && data.plays.length ? data.plays : scoringSrc;
  const timeline = all.map((p) => ({ period: p.period?.number || 0, clock: p.clock?.displayValue || '', away: Number(p.awayScore), home: Number(p.homeScore) }));
  let plusMinus = null;
  if (L.sport === 'basketball' && started) {
    try { plusMinus = plusMinusFromPlays(data.plays, startersOf(data.boxscore, [game.away.id, game.home.id]), game.away.id, game.home.id); } catch { plusMinus = null; }
  }
  // When the latest play happened, by the wall clock: during a break, that's when the break started.
  const walls = [...(Array.isArray(data.plays) ? data.plays : []), ...(data.drives?.previous || []).flatMap((d) => d.plays || []), ...(data.drives?.current?.plays || [])]
    .map((p) => Date.parse(p.wallclock || '')).filter(Number.isFinite);
  const lastWall = walls.length ? Math.max(...walls) : null;
  return {
    game, lastWall,
    stats: statRows(data.boxscore, game.away.id, game.home.id, L.sport, data.drives),
    box: playerBox(data.boxscore, game.away.id, game.home.id, L.sport, plusMinus, L.sport === 'football' && data.drives ? forcedFumbles(data.drives) : null),
    plays,
    chart: started ? scoreSeries(game, timeline, L) : null,
    drives: L.sport === 'football' ? normDrives(data.drives, game.away.id, game.home.id, game.state === 'live', { lg, season: game.season }) : [],
    shots: L.sport === 'basketball' ? normShots(data.plays) : [],
    ice: L.sport === 'hockey' ? normIce(data.plays, game.away.id, game.home.id) : [],
    iceEvents: L.sport === 'hockey' ? normIceEvents(data.plays, game.away.id, game.home.id) : [],
    rink: L.sport === 'hockey' && game.state === 'live' ? rinkState(data, game.away.id, game.home.id) : null,
    pitch: L.sport === 'soccer' ? normPitch(data, game) : [],
    pbp: L.sport === 'football' ? [] : normPlays(Array.isArray(data.plays) && data.plays.length ? data.plays : data.keyEvents),
    venue: [data.gameInfo?.venue?.fullName, [data.gameInfo?.venue?.address?.city, data.gameInfo?.venue?.address?.state || data.gameInfo?.venue?.address?.country].filter(Boolean).join(', ')].filter(Boolean).map(cleanText).join(' · '),
    preview: started ? null : normPreview(data, game, lg),
    leaders: (() => { try { return gameLeaders(data, game, lg, plusMinus); } catch { return null; } })(),
  };
}

/* ---------- game leaders: the top performer per team in each headline stat, for a finished game ---------- */
// Reads the box score the feed sends (and soccer's rosters). Hockey gets three stars picked from the box, since the
// feed sends no official ones. Returns { rows: [{ label, away, home }] } or { stars: [...] }, or null.
// "Patrick Mahomes" -> "P. Mahomes"; one-word names stay.
const initialName = (n) => { const w = String(n).trim().split(/\s+/); return w.length > 1 && !/^\w\.$/.test(w[0]) ? `${w[0][0]}. ${w.slice(1).join(' ')}` : String(n); };
// Goals out of a soccer match's key events, shaped like scoringPlays (running score counted, own goals credited to the other side, shootout kicks left out).
function soccerScoring(events, game) {
  let a = 0, h = 0;
  const out = [];
  for (const e of (events || []).filter((x) => x.scoringPlay && !x.shootout)) {
    let side = String(e.team?.id) === String(game.away.id) ? 'away' : String(e.team?.id) === String(game.home.id) ? 'home' : null;
    if (!side) continue;
    if (/own goal/i.test(e.type?.text || '')) side = side === 'away' ? 'home' : 'away';
    if (side === 'away') a++; else h++;
    const who = e.participants?.[0]?.athlete?.displayName, ast = e.participants?.[1]?.athlete?.displayName;
    const own = /own goal/i.test(e.type?.text || '');
    const text = who ? `${who}${own ? ' (own goal)' : /penalty/i.test(e.type?.text || '') ? ' (penalty)' : ''}${ast && !own ? `, assist ${ast}` : ''}` : (e.shortText || e.text || 'Goal');
    out.push({ text, type: { text: 'Goal' }, period: e.period, clock: e.clock, team: { id: side === 'away' ? game.away.id : game.home.id }, awayScore: a, homeScore: h });
  }
  return out;
}
// The NHL's own three stars, through our worker (the league's site doesn't answer browsers). Null when there aren't any.
export async function getNhlStars(game) {
  const date = new Date(game.date).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const r = await fetch(`/api/nhl/stars?date=${date}&away=${encodeURIComponent(game.away.abbr)}&home=${encodeURIComponent(game.home.abbr)}`, { headers: { accept: 'application/json' } });
  if (!r.ok) return null;
  const d = await r.json();
  return d?.stars?.length === 3 ? d.stars : null;
}
export function gameLeaders(data, game, lg, plusMinus) {
  const L = LEAGUE[lg];
  if (game.state !== 'final') return null;
  const teamIds = [String(game.away.id), String(game.home.id)];
  const num = (v) => { const n = parseFloat(String(v).replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
  // Every player in a team's box groups: { id, name, pos, jersey, by: { groupName: { LABEL: value } } }
  const players = (tid) => {
    const side = (data.boxscore?.players || []).find((p) => String(p.team?.id) === tid);
    const map = new Map();
    for (const g of side?.statistics || []) {
      const labels = (g.labels || g.names || g.keys || []).map((l) => cleanText(l));
      const gname = String(g.name || g.type || '').toLowerCase();
      for (const a of g.athletes || []) {
        if (a.didNotPlay || !(a.stats || []).length) continue;
        const id = String(a.athlete?.id ?? ''); if (!id) continue;
        if (!map.has(id)) map.set(id, { id, tid, name: initialName(cleanText(a.athlete?.displayName || a.athlete?.shortName || '')), pos: a.athlete?.position?.abbreviation || '', jersey: a.athlete?.jersey != null ? String(a.athlete.jersey) : '', by: {} });
        const row = {}; labels.forEach((l, i) => { row[l] = a.stats[i]; });
        map.get(id).by[gname] = { ...(map.get(id).by[gname] || {}), ...row };
      }
    }
    return [...map.values()];
  };
  const best = (list, group, label, tie) => {
    let top = null, tv = 0;
    for (const p of list) { const g = p.by[group]; if (!g || g[label] == null) continue; const v = num(g[label]) * 1000 + (tie ? num(g[tie]) : 0); if (v > tv) { top = p; tv = v; } }
    return top;
  };
  const pm = (p) => { const v = p.by.__pm ?? null; return v; };
  const item = (p, val, sub) => (p ? { id: p.id, name: p.name, pos: p.pos, jersey: p.jersey, val: String(val), sub: sub || '' } : null);
  const rows = [];
  const both = (label, f) => { const r = teamIds.map((t) => f(players(t))); if (r[0] || r[1]) rows.push({ label, away: r[0], home: r[1] }); };
  if (L.sport === 'football') {
    both('Passing Yards', (l) => { const p = best(l, 'passing', 'YDS'); const g = p?.by.passing; return p && num(g.YDS) > 0 ? item(p, g.YDS, [g['C/ATT'], num(g.TD) ? `${g.TD} TD` : '', num(g.INT) ? `${g.INT} INT` : ''].filter(Boolean).join(', ')) : null; });
    both('Rushing Yards', (l) => { const p = best(l, 'rushing', 'YDS'); const g = p?.by.rushing; return p && g.CAR ? item(p, g.YDS, [`${g.CAR} CAR`, num(g.TD) ? `${g.TD} TD` : ''].filter(Boolean).join(', ')) : null; });
    both('Receiving Yards', (l) => { const p = best(l, 'receiving', 'YDS'); const g = p?.by.receiving; return p && g.REC ? item(p, g.YDS, [`${g.REC} REC`, num(g.TD) ? `${g.TD} TD` : ''].filter(Boolean).join(', ')) : null; });
    both('Sacks', (l) => { const p = best(l, 'defensive', 'SACKS'); return p && num(p.by.defensive.SACKS) > 0 ? item(p, p.by.defensive.SACKS, '') : null; });
    both('Tackles', (l) => { const p = best(l, 'defensive', 'TOT'); const g = p?.by.defensive; return p && num(g.TOT) > 0 ? item(p, g.TOT, `${g.SOLO || 0} SOLO`) : null; });
  } else if (L.sport === 'basketball') {
    const plus = (p) => { const v = plusMinus?.[p.id] ?? (p.by[''] ? null : null); const own = Object.values(p.by)[0]?.['+/-']; const x = own != null && own !== '' ? num(own) : v; return x == null ? '' : x > 0 ? `+${x}` : String(x); };
    const g1 = (p) => Object.values(p.by)[0] || {};
    const take = (l, label, tie) => { let top = null, tv = -1; for (const p of l) { const v = num(g1(p)[label]) * 1000 + (tie ? num(g1(p)[tie]) : 0); if (v > tv) { top = p; tv = v; } } return top; };
    const fg = (v) => String(v ?? '').replace('-', '/');
    both('Points', (l) => { const p = take(l, 'PTS'); return p ? item(p, g1(p).PTS, [`${fg(g1(p).FG)} FG`, g1(p).FT && g1(p).FT !== '0-0' ? `${fg(g1(p).FT)} FT` : ''].filter(Boolean).join(', ')) : null; });
    both('Rebounds', (l) => { const p = take(l, 'REB'); return p ? item(p, g1(p).REB, [g1(p).DREB != null ? `${g1(p).DREB} DREB, ${g1(p).OREB} OREB` : ''].filter(Boolean).join(', ')) : null; });
    both('Assists', (l) => { const p = take(l, 'AST'); return p ? item(p, g1(p).AST, [`${g1(p).TO ?? 0} TO`, g1(p).MIN ? `${g1(p).MIN} MIN` : ''].filter(Boolean).join(', ')) : null; });
    both('+/-', (l) => { let top = null, tv = -Infinity; for (const p of l) { const s = plus(p); if (s === '') continue; const v = Number(s); if (v > tv) { top = p; tv = v; } } return top ? item(top, plus(top), `${g1(top).PTS ?? 0} PTS`) : null; });
  } else if (L.sport === 'baseball') {
    const bat = (p) => p.by.batting || p.by.hitting || Object.values(p.by).find((g) => g.AB != null) || {};
    const pit = (p) => p.by.pitching || Object.values(p.by).find((g) => g.IP != null) || {};
    const top = (l, f) => { let t = null, tv = 0; for (const p of l) { const v = f(p); if (v > tv) { t = p; tv = v; } } return t; };
    both('Hits', (l) => { const p = top(l, (x) => num(bat(x).H) * 100 + num(bat(x).RBI) * 10 + num(bat(x).HR)); return p && num(bat(p).H) > 0 ? item(p, bat(p).H, `${bat(p)['H-AB'] || ''}${num(bat(p).RBI) ? `, ${bat(p).RBI} RBI` : ''}`.replace(/^, /, '')) : null; });
    both('RBI', (l) => { const p = top(l, (x) => num(bat(x).RBI) * 100 + num(bat(x).HR) * 10 + num(bat(x).H)); return p && num(bat(p).RBI) > 0 ? item(p, bat(p).RBI, `${bat(p)['H-AB'] || ''}${num(bat(p).HR) ? `, ${bat(p).HR} HR` : ''}`.replace(/^, /, '')) : null; });
    both('Strikeouts', (l) => { const p = top(l, (x) => num(pit(x).K) * 100 + num(pit(x).IP)); return p && pit(p).K != null && num(pit(p).IP) > 0 ? item(p, pit(p).K, `${pit(p).IP} IP, ${pit(p).ER ?? 0} ER`) : null; });
  } else if (L.sport === 'soccer') {
    const rosters = (data.rosters || []);
    const stat = (r, name) => { const s = (r.stats || []).find((x) => x.name === name); return s ? num(s.value ?? s.displayValue) : 0; };
    const has = (r, name) => (r.stats || []).some((x) => x.name === name);
    const mine = (tid) => ((rosters.find((x) => String(x.team?.id) === tid)?.roster) || []).filter((r) => r.athlete).map((r) => ({ r, id: String(r.athlete.id), name: initialName(cleanText(r.athlete.displayName || r.athlete.shortName || '')), pos: r.position?.abbreviation || '', jersey: r.jersey != null ? String(r.jersey) : '' }));
    const topBy = (l, f) => { let t = null, tv = 0; for (const x of l) { const v = f(x.r); if (v > tv) { t = x; tv = v; } } return t ? { x: t, v: tv } : null; };
    const cat = (label, f, sub) => { const out = teamIds.map((t) => { const b = topBy(mine(t), f); return b ? item(b.x, b.v, sub(b.x.r)) : null; }); if (out[0] || out[1]) rows.push({ label, away: out[0], home: out[1] }); };
    cat('Total Shots', (r) => stat(r, 'totalShots'), (r) => `${stat(r, 'shotsOnTarget')} SOG${stat(r, 'totalGoals') ? `, ${stat(r, 'totalGoals')} G` : ''}`);
    cat('Accurate Passes', (r) => stat(r, 'accuratePasses'), (r) => (has(r, 'totalPasses') ? `${stat(r, 'totalPasses')} PASS` : ''));
    cat('Defensive Interventions', (r) => stat(r, 'interceptions') + stat(r, 'effectiveTackles') + stat(r, 'effectiveClearance') + stat(r, 'blockedShots'), (r) => [stat(r, 'effectiveTackles') ? `${stat(r, 'effectiveTackles')} TKL` : '', stat(r, 'interceptions') ? `${stat(r, 'interceptions')} INT` : '', stat(r, 'effectiveClearance') ? `${stat(r, 'effectiveClearance')} CLR` : ''].filter(Boolean).join(', '));
    cat('Saves', (r) => stat(r, 'saves'), (r) => `${stat(r, 'shotsFaced') || stat(r, 'saves') + stat(r, 'goalsConceded')} SOGA`);
  } else if (L.sport === 'hockey') {
    const winner = num(game.away.score) > num(game.home.score) ? teamIds[0] : teamIds[1];
    // The game-winner: the winning team's goal that put them ahead for good (one more than the loser's total). Not in a shootout.
    const loserGoals = Math.min(num(game.away.score), num(game.home.score));
    const wGoals = (data.plays || []).filter((q) => q.scoringPlay === true && String(q.team?.id) === winner && Number(q.period?.number || 0) < 5);
    const gwg = String(wGoals[loserGoals]?.participants?.[0]?.athlete?.id || '');
    const cand = [];
    for (const t of teamIds) for (const p of players(t)) {
      const sk = p.by.forwards || p.by.defenses || p.by.skaters;
      const gk = p.by.goalies;
      if (gk && num(gk.SA) > 0) {
        const sv = num(gk.SV) || num(gk.SA) - num(gk.GA);
        // A goalie rates on workload and save percentage, win or lose: a big night in a loss can still earn a star.
        const pct = sv / num(gk.SA);
        cand.push({ p, score: sv * 0.09 + (pct - 0.9) * 30 + (t === winner ? 0.5 : 0) + (num(gk.GA) === 0 ? 1.5 : 0), line: `${sv} Saves, ${gk['SV%'] != null && gk['SV%'] !== '' ? String(gk['SV%']).replace(/^0\./, '.') : (sv / num(gk.SA)).toFixed(3).replace(/^0/, '')} SV%`, tid: t });
      } else if (sk) {
        const g = num(sk.G), a = num(sk.A);
        const won = gwg && String(p.id) === gwg;
        if (g + a > 0 || num(sk.SOG) >= 5) cand.push({ p, score: g * 2 + a + num(sk.SOG) * 0.1 + (t === winner ? 0.05 : 0) + (won ? 1.5 : 0), line: `${g} ${g === 1 ? 'Goal' : 'Goals'}, ${a} ${a === 1 ? 'Assist' : 'Assists'}${won ? ' \u00b7 GWG' : ''}`, tid: t });
      }
    }
    cand.sort((x, y) => y.score - x.score);
    // The first star goes to the winning side; the other two to whoever played best, either team.
    const top = cand.find((c) => c.tid === winner) || cand[0];
    const pick = cand.filter((c) => c !== top).slice(0, 2);
    const stars = (top ? [top, ...pick] : []).map((c, i) => ({ ...item(c.p, '', c.line), star: i + 1, tid: c.tid }));
    // Everyone who played, so the league's official stars (looked up separately) can be matched to their pages.
    const roster = teamIds.flatMap((t) => players(t).map((p) => ({ ...item(p, '', ''), tid: t, full: p.name })));
    return stars.length ? { stars, roster } : null;
  }
  return rows.length ? { rows } : null;
}

/* ---------- headlines, written from final scores by template (no AI yet) ---------- */
const BLOWOUT = { football: 21, basketball: 20, hockey: 4, baseball: 6, soccer: 3 };
const CLOSE = { football: 3, basketball: 3, hockey: 1, baseball: 1, soccer: 1 };
export function headlineFor(g) {
  const L = LEAGUE[g.lg];
  const h = parseInt(g.home.score, 10), a = parseInt(g.away.score, 10);
  if (g.state !== 'final' || !Number.isFinite(h) || !Number.isFinite(a)) return null;
  const tag = (t) => (t.rank ? `No. ${t.rank} ${t.name}` : t.name);
  if (h === a) return { title: `${g.home.name} and ${g.away.name} draw, ${h}-${a}`, weight: 2 };
  const W = h > a ? g.home : g.away, Lo = h > a ? g.away : g.home;
  const hi = Math.max(h, a), lo = Math.min(h, a), margin = hi - lo, score = `${hi}-${lo}`;
  const ot = /OT|SO/i.test(g.statusText);
  // Pro nicknames are plural ("Bengals beat"), schools are singular ("Ohio State beats").
  const plural = !L.college && /s$/i.test(W.name);
  const v = (one, many) => (plural ? many : one);
  const upset = Lo.rank && (!W.rank || W.rank > Lo.rank + 4);
  if (upset) return { title: `${W.name} ${v('stuns', 'stun')} ${tag(Lo)}, ${score}`, weight: 6 };
  if (ot) return { title: `${tag(W)} ${v('outlasts', 'outlast')} ${tag(Lo)} in overtime, ${score}`, weight: 5 };
  if (margin <= (CLOSE[L.sport] ?? 3)) return { title: `${tag(W)} ${v('edges', 'edge')} ${tag(Lo)}, ${score}`, weight: 4 };
  if (margin >= (BLOWOUT[L.sport] ?? 20)) return { title: `${tag(W)} ${v('rolls', 'roll')} past ${tag(Lo)}, ${score}`, weight: 3 };
  return { title: `${tag(W)} ${v('beats', 'beat')} ${tag(Lo)}, ${score}`, weight: W.rank || Lo.rank ? 3 : 1 };
}
