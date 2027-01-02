// What a shared link is about, in words: the facts behind a game, team or player link's preview (title, description,
// picture). Pure apart from the `get` passed in (fetch JSON), so it runs the same in the worker and in a test.
import { LEAGUE } from '../src/data/leagues.js';

export const SITE = 'https://site.api.espn.com/apis/site/v2/sports';
const COMMON = 'https://site.web.api.espn.com/apis/common/v3/sports';

const ET = 'America/New_York';
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: ET, weekday: 'short', month: 'short', day: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' });
export const when = (iso, withTime = true) => { const d = new Date(iso); if (isNaN(d)) return ''; return withTime ? `${dayFmt.format(d)} · ${timeFmt.format(d)} ET` : dayFmt.format(d); };

const logoOf = (team) => {
  const ls = team?.logos || [];
  return (ls.find((l) => l.rel?.includes('dark')) || ls.find((l) => l.rel?.includes('default')) || ls[0])?.href || team?.logo || '';
};
const recordOf = (c) => (c.record || c.records || []).find((r) => r.type === 'total')?.summary || (c.record || c.records || [])[0]?.summary || (typeof c.record === 'string' ? c.record : '');
const shortName = (t, college) => (college ? t.location || t.shortDisplayName : t.shortDisplayName || t.name || t.nickname) || t.displayName || t.abbreviation || '';
const rankOf = (c) => { const r = Number(c.curatedRank?.current ?? c.rank); return r >= 1 && r <= 25 ? r : 0; };

export async function gameFacts(lg, id, get) {
  const L = LEAGUE[lg];
  if (!L || L.fight) return null;
  const d = await get(`${SITE}/${L.sport}/${L.slug}/summary?event=${encodeURIComponent(id)}`);
  const c = d?.header?.competitions?.[0];
  if (!c?.competitors?.length) return null;
  const st = c.status?.type || {};
  const state = st.state === 'in' ? 'in' : st.state === 'post' ? 'post' : 'pre';
  const side = (ha) => {
    const x = c.competitors.find((k) => k.homeAway === ha) || {}; const t = x.team || {};
    return { id: String(t.id || ''), name: shortName(t, L.college), full: t.displayName || shortName(t, L.college), abbr: t.abbreviation || '', rank: L.college ? rankOf(x) : 0, record: recordOf(x), score: x.score ?? '', winner: !!x.winner, color: t.color, alt: t.alternateColor, logoUrl: logoOf(t) };
  };
  const away = side('away'), home = side('home');
  const canceled = /cancel|postpon|suspend/i.test(st.name || st.description || '');
  const timeKnown = c.timeValid !== false && !/TBD|TBA/i.test(st.detail || '');
  const status = canceled ? (st.shortDetail || st.description || 'Postponed')
    : state === 'pre' ? when(c.date, timeKnown)
      : state === 'post' ? (st.shortDetail || 'Final')
        : (st.shortDetail || st.detail || 'Live');
  const note = (d.header?.gameNote || c.notes?.[0]?.headline || '').replace(/\s+(presented|powered|brought to you)\s+by\b.*$/i, '').trim(); // no sponsor names
  const venue = d.gameInfo?.venue?.fullName || '';
  const neutral = !!c.neutralSite;
  const nm = (t) => `${t.rank ? `#${t.rank} ` : ''}${t.name}`;
  let title;
  if (state === 'pre' || canceled) title = `${nm(away)} ${neutral ? 'vs' : 'at'} ${nm(home)}`;
  else {
    const [a, b] = state === 'post' && home.winner ? [home, away] : [away, home];
    title = `${nm(a)} ${a.score}, ${nm(b)} ${b.score}`;
  }
  const tag = canceled ? status : state === 'pre' ? status : state === 'post' ? status : `Live · ${status}`;
  const bits = [note, venue && !note.includes(venue) ? venue : ''].filter(Boolean).join(' · ');
  const description = `${bits ? bits + '. ' : ''}${state === 'pre' ? 'Preview, then live score and play-by-play' : 'Box score, scoring plays and play-by-play'} on Fumblerooski. No betting odds.`;
  return {
    kind: 'game', lg, id, state, key: `${state}-${away.score}-${home.score}-${status}`,
    title: `${title} · ${tag}`, description, alt: `${away.full} ${state === 'pre' ? (neutral ? 'vs' : 'at') : away.score + ','} ${home.full}${state === 'pre' ? '' : ' ' + home.score}, ${tag}`,
    pic: { league: L.name, leagueColor: L.color, state: canceled ? 'pre' : state, status, note: note || venue, neutral, away, home },
  };
}

export async function teamFacts(lg, id, get) {
  const L = LEAGUE[lg];
  if (!L || L.fight) return null;
  const d = await get(`${SITE}/${L.sport}/${L.slug}/teams/${encodeURIComponent(id)}`);
  const t = d?.team;
  if (!t?.displayName) return null;
  const record = t.record?.items?.find((r) => r.type === 'total')?.summary || t.record?.items?.[0]?.summary || '';
  const standing = (t.standingSummary || '').replace('American Football Conference', 'AFC').replace('National Football Conference', 'NFC');
  let next = '';
  const ev = t.nextEvent?.[0], ec = ev?.competitions?.[0];
  if (ec && ec.status?.type?.state !== 'post') {
    const me = ec.competitors?.find((k) => String(k.team?.id) === String(t.id)), op = ec.competitors?.find((k) => String(k.team?.id) !== String(t.id));
    if (op) next = `Next: ${me?.homeAway === 'home' && !ec.neutralSite ? 'vs' : me?.homeAway === 'away' ? 'at' : 'vs'} ${shortName(op.team || {}, L.college)} · ${when(ev.date, ec.timeValid !== false)}`;
  }
  const first = L.college ? (t.location || t.displayName) : (t.location || t.displayName);
  const second = L.college ? (t.nickname && t.nickname !== t.location ? t.nickname : t.name || '') : (t.name || t.nickname || '');
  const line = [record, standing].filter(Boolean).join(', ');
  return {
    kind: 'team', lg, id, key: `${record}-${standing}-${next}`,
    title: `${t.displayName}${record ? ` (${record})` : ''} · ${L.short}`,
    description: `${line ? line + '. ' : ''}Schedule, scores, roster and stats on Fumblerooski. No betting odds.`,
    alt: `${t.displayName}${line ? ', ' + line : ''}`,
    pic: { league: L.name, leagueColor: L.color, first, second: second && second !== first ? second : '', abbr: t.abbreviation, record, standing, next, color: t.color, alt: t.alternateColor, logoUrl: logoOf(t) },
  };
}

export async function playerFacts(lg, id, get) {
  const L = LEAGUE[lg];
  if (!L || L.fight) return null;
  const d = await get(`${COMMON}/${L.sport}/${L.slug}/athletes/${encodeURIComponent(id)}`);
  const a = d?.athlete;
  if (!a?.displayName) return null;
  const t = a.team || {};
  const pos = a.position?.abbreviation || a.position?.displayName || '';
  const line = [a.displayJersey || (a.jersey ? `#${a.jersey}` : ''), pos, L.college ? a.displayExperience : ''].filter(Boolean).join(' · ');
  return {
    kind: 'player', lg, id, key: `${t.id || ''}-${line}`,
    title: `${a.displayName}${pos ? `, ${pos}` : ''}${t.displayName ? ` · ${t.displayName}` : ''}`,
    description: `${[line, t.displayName].filter(Boolean).join(', ')}. Game log, season stats and career numbers on Fumblerooski. No betting odds.`,
    alt: `${a.displayName}${t.displayName ? ', ' + t.displayName : ''}`,
    pic: { league: L.name, leagueColor: L.color, name: a.displayName, line, team: t.displayName || '', color: t.color, alt: t.alternateColor, photoUrl: a.headshot?.href || '', logoUrl: logoOf(t) },
  };
}

// Other app screens: a title from the address alone (no lookup).
export function screenFacts(parts) {
  const [name, a, b] = parts;
  const L = LEAGUE[a];
  const pick = {
    league: L ? `${L.name} ${b === 'standings' ? 'Standings' : b === 'bracket' ? 'Bracket' : b === 'scores' ? 'Scores' : 'Scores and Standings'}` : '',
    stats: L ? `${L.name} Stats` : 'Stats Leaders',
    leaders: L ? `${L.name} Leaders` : '',
    bracket: 'BracketZone',
    tv: 'TV Guide: Sports on TV Today',
    scores: 'Scores', leagues: 'Leagues', search: 'Search', about: 'About', settings: 'Settings',
  }[name];
  if (!pick) return null;
  const description = L && (name === 'league' || name === 'stats' || name === 'leaders') ? `${L.name} live scores, schedules, standings and stats. No betting odds, no account.` : null;
  return { kind: 'screen', title: `${pick} · Fumblerooski`, description };
}

// A day's TV guide (/tv/20270102): the marquee games on national TV that day, for the link's title and picture.
const NET = { 'SEC Network': 'SECN', 'ACC Network': 'ACCN', 'CBS Sports Network': 'CBSSN', 'Big Ten Network': 'BTN', 'NFL Network': 'NFL Net', 'NHL Network': 'NHL Net', 'MLB Network': 'MLB Net', 'USA Network': 'USA', 'USA Net': 'USA', 'The CW': 'CW', Fox: 'FOX' };
const STREAM = /\+$|^(Peacock|Prime Video|Netflix|Apple TV|Max|HBO Max|YouTube|DAZN|HBCU Go)$/i;
const BIG = new Set(['ABC', 'CBS', 'FOX', 'NBC']), CABLE = new Set(['ESPN', 'ESPN2', 'TNT', 'TBS', 'truTV', 'FS1']);
const etDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: ET, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d).replace(/-/g, '');
export async function tvFacts(dayIn, get) {
  const day = /^\d{8}$/.test(dayIn || '') ? dayIn : etDay();
  const lgs = Object.values(LEAGUE).filter((L) => !L.fight);
  const boards = await Promise.allSettled(lgs.map((L) => {
    const q = new URLSearchParams({ ...(L.params || {}), dates: day });
    return get(`${SITE}/${L.sport}/${L.slug}/scoreboard?${q}`).then((d) => ({ L, d }));
  }));
  const games = [];
  for (const b of boards) {
    if (b.status !== 'fulfilled') continue;
    const { L, d } = b.value;
    for (const e of d.events || []) {
      const c = e.competitions?.[0]; if (!c) continue;
      const st = c.status?.type || {};
      if (/cancel|postpon/i.test(st.name || '')) continue;
      const nat = (c.geoBroadcasts || []).filter((x) => /national/i.test(x.market?.type || '') && !/radio/i.test(x.type?.shortName || '')).map((x) => x.media?.shortName).filter(Boolean).map((n) => NET[n] || n);
      const net = nat.find((n) => !STREAM.test(n));
      if (!net) continue;
      const side = (ha) => { const x = c.competitors?.find((k) => k.homeAway === ha) || {}; const t = x.team || {}; return { id: String(t.id || ''), name: shortName(t, L.college), abbr: t.abbreviation || '', rank: L.college ? rankOf(x) : 0, color: t.color, alt: t.alternateColor, score: x.score ?? '' }; };
      const away = side('away'), home = side('home');
      const state = st.state === 'in' ? 'in' : st.state === 'post' ? 'post' : 'pre';
      const weight = (BIG.has(net) ? 30 : CABLE.has(net) ? 18 : 8) + (away.rank ? 26 - away.rank : 0) / 2 + (home.rank ? 26 - home.rank : 0) / 2 + (L.id === 'nfl' ? 20 : 0) + (c.timeValid === false ? -50 : 0);
      games.push({ lg: L.id, league: L.short, leagueColor: L.color, net, date: c.date || e.date, timeKnown: c.timeValid !== false, state, status: st.shortDetail || '', neutral: !!c.neutralSite, away, home, weight });
    }
  }
  const label = when(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T17:00:00Z`, false);
  const top = [...games].sort((a, b) => b.weight - a.weight).slice(0, 7).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const nets = new Set(games.map((g) => g.net));
  const headline = top.slice().sort((a, b) => b.weight - a.weight).slice(0, 2).map((g) => `${g.away.rank ? '#' + g.away.rank + ' ' : ''}${g.away.name} ${g.neutral ? 'vs' : 'at'} ${g.home.rank ? '#' + g.home.rank + ' ' : ''}${g.home.name} (${g.net})`);
  return {
    kind: 'tv', lg: 'all', id: day, key: top.map((g) => `${g.away.abbr}${g.away.score}${g.home.abbr}${g.home.score}${g.state}`).join('|'),
    title: `Sports on TV · ${label}`,
    description: games.length ? `${games.length} games on national TV across ${nets.size} networks${headline.length ? `, including ${headline.join(' and ')}` : ''}. The full grid by network on Fumblerooski. No betting odds.` : 'The day\'s games by network and time on Fumblerooski. No betting odds.',
    alt: `Sports on TV, ${label}`,
    pic: { label, rows: top.map((g) => ({ ...g, time: g.state === 'pre' ? (g.timeKnown ? timeFmt.format(new Date(g.date)) : 'TBD') : g.state === 'in' ? 'LIVE' : 'FINAL' })), more: Math.max(0, games.length - top.length) },
    // Every game with a set time, for the full-board picture.
    grid: { label, games: games.filter((g) => g.timeKnown && Number.isFinite(Date.parse(g.date))).map(({ weight, status, timeKnown, date, ...g }) => ({ ...g, t: Date.parse(date) })) },
  };
}
