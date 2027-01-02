// TV Guide: the day's games laid out like a cable grid. One row per network, time across the top, each game a block
// as long as a game usually runs, in its two teams' colors. Tap a block for the game. Team colors and abbreviations
// only, no logos, same as everywhere else in the app.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LEAGUE } from './data/leagues.js';
import { getScoreboard, liveColor } from './data/espn.js';
import { useQuery, boardRefresh, useLeaguePrefs, shownLeagues, useFavs, favKey } from './data/store.js';
import { go, swap, Loading, Problem, Empty, shortTv, ShareLink } from './ui.jsx';

const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
const dayOf = (s) => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
// How long a game usually takes, start to final, in minutes.
const RUN = { cfb: 210, nfl: 195, nba: 150, wnba: 120, ncaam: 120, ncaaw: 120, nhl: 150, mlb: 180, epl: 115, mls: 115 };
const PX = 2.4; // pixels per minute: a half hour is 72
const LANE = 66, LABEL = 76;
// Broadcast networks first, then cable sports channels, then the rest in the order they turn up.
const ORDER = ['ABC', 'CBS', 'FOX', 'NBC', 'ESPN', 'ESPN2', 'ESPNU', 'ESPNEWS', 'FS1', 'FS2', 'TNT', 'TBS', 'truTV', 'BTN', 'SECN', 'ACCN', 'CBSSN', 'NFL Net', 'NBA TV', 'NHL Net', 'MLB Net', 'USA', 'CW', 'ION', 'Peacock', 'Prime', 'Netflix', 'Apple TV', 'P+', 'ESPN+', 'Max'];
const STREAMERS = /^(\S+\+|HBCU Go|Peacock|Prime|Netflix|Apple TV\+?|P\+|Paramount\+|Max|HBO Max|YouTube|DAZN|Fubo|ESPN Unlimited|FloSports|B1G\+|NFL\+|NBA League Pass|Victory\+)$/i;
const tvName = (n) => shortTv(String(n || '').replace(/^SEC Network$/i, 'SECN').replace(/^ACC Network$/i, 'ACCN').replace(/^CBS Sports Network$/i, 'CBSSN').replace(/^NFL Network$/i, 'NFL Net').replace(/^NHL Network$/i, 'NHL Net').replace(/^MLB Network$/i, 'MLB Net').replace(/^Big Ten Network$/i, 'BTN').replace(/^The CW( Network)?$/i, 'CW').replace(/^USA Net(work)?$/i, 'USA').replace(/^Fox$/, 'FOX'));
const lum = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return 0.2; const n = parseInt(m[1], 16); return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255; };
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// Which row a game goes in: its first national TV channel, or (when streaming is on) its first streaming home,
// or (when local is on) the Local TV row.
function channelOf(g, { streaming, local }) {
  const nat = (g.tv?.national || []).map(tvName);
  const tv = nat.find((n) => !STREAMERS.test(n));
  if (tv) return tv;
  const st = nat.find((n) => STREAMERS.test(n));
  if (st && streaming) return st;
  if (!nat.length && local && (g.tv?.home?.length || g.tv?.away?.length)) return 'Local TV';
  return null;
}

// The whole day's board as one picture (every national TV game, like a listings page), drawn by the worker, shown in
// the same picture sheet as a held card: Copy, Share, or press and hold to save.
const SITE = /^https?:$/.test(location.protocol) ? '' : 'https://fumblerooski.app'; // the iPhone app asks the website
// Only the leagues the person has on, same as the grid on screen.
function boardPicture(day, lgs, favs) {
  const all = Object.values(LEAGUE).filter((l) => !l.fight).map((l) => l.id);
  const q = new URLSearchParams();
  if (lgs.length && all.some((id) => !lgs.includes(id))) q.set('lg', [...lgs].sort().join(','));
  // Pinned teams get their star in the picture too.
  const mine = favs.map(favKey).filter((k) => lgs.includes(k.split(':')[0])).sort();
  if (mine.length) q.set('fav', mine.join(','));
  const only = q.toString() ? `?${q}` : '';
  window.dispatchEvent(new CustomEvent('fr:picture', { detail: {
    name: `tv-guide-${day}`,
    make: async () => { const r = await fetch(`${SITE}/og/tvgrid/all/${day}.png${only}`); if (!r.ok || !/image/.test(r.headers.get('content-type') || '')) throw new Error(String(r.status)); return r.blob(); },
  } }));
}

export default function TvGuide({ day: dayParam }) {
  const prefs = useLeaguePrefs();
  const today = ymd(new Date());
  const day = dayParam || today;
  const isToday = day === today;
  const lgs = shownLeagues(prefs).filter((l) => !l.fight).map((l) => l.id);
  const favs = useFavs();
  const favSet = useMemo(() => new Set(favs.map(favKey)), [favs]);
  const [streaming, setStreaming] = useState(false);
  const [local, setLocal] = useState(false);
  const q = useQuery(`tv:${day}:${lgs.join(',')}`, async () => {
    const got = await Promise.allSettled(lgs.map((lg) => getScoreboard(lg, day)));
    const games = got.flatMap((r) => (r.status === 'fulfilled' ? r.value.games : []));
    if (!games.length && got.every((r) => r.status === 'rejected')) throw got[0].reason;
    return { games };
  }, isToday ? boardRefresh : () => 0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(t); }, []);

  // Rows of blocks, with games that overlap on one channel stacked into lanes.
  const grid = useMemo(() => {
    const start = dayOf(day).getTime(), end = start + 86400000 + 3 * 3600000; // the day, plus games that run past midnight
    const items = [];
    for (const g of q.data?.games || []) {
      const t = Date.parse(g.date);
      if (!Number.isFinite(t) || t < start || t >= start + 86400000 || g.state === 'off' || g.tbd) continue;
      const ch = channelOf(g, { streaming, local });
      if (!ch) continue;
      let stop = t + (RUN[g.lg] || 150) * 60000;
      if (g.state === 'live') stop = Math.max(stop, now + 15 * 60000); // running long: the block grows with it
      items.push({ g, ch, t, stop: Math.min(stop, end) });
    }
    if (!items.length) return null;
    const t0 = Math.floor(Math.min(...items.map((x) => x.t)) / 1800000) * 1800000;
    const t1 = Math.ceil(Math.max(...items.map((x) => x.stop)) / 1800000) * 1800000;
    const byCh = new Map();
    items.sort((a, b) => a.t - b.t).forEach((x) => { if (!byCh.has(x.ch)) byCh.set(x.ch, []); byCh.get(x.ch).push(x); });
    const rank = (c) => { const i = ORDER.findIndex((o) => o.toLowerCase() === c.toLowerCase()); return c === 'Local TV' ? 999 : i < 0 ? 500 : i; };
    const rows = [...byCh.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([ch, list]) => {
      const laneEnd = [];
      for (const x of list) {
        let lane = laneEnd.findIndex((e) => e <= x.t);
        if (lane < 0) { lane = laneEnd.length; laneEnd.push(0); }
        laneEnd[lane] = x.stop; x.lane = lane;
      }
      return { ch, list, lanes: laneEnd.length };
    });
    const slots = [];
    for (let s = t0; s < t1; s += 1800000) slots.push(s);
    return { t0, t1, rows, slots, width: ((t1 - t0) / 60000) * PX };
  }, [q.data, day, streaming, local, isToday ? Math.floor(now / 300000) : 0]);

  // Open on what's on now (today) or the first games of the day.
  const box = useRef(null);
  const placed = useRef('');
  useEffect(() => {
    if (!grid || !box.current || placed.current === day) return;
    placed.current = day;
    const at = isToday && now > grid.t0 ? ((now - grid.t0) / 60000) * PX - 90 : 0;
    box.current.scrollLeft = Math.max(0, at);
  }, [grid, day]);

  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() + i); return d; });
  return (
    <div className="tvpage">
      <div className="chips" role="group" aria-label="Day">
        {days.map((d, i) => { const k = ymd(d); return (
          <button key={k} className="chipb" aria-pressed={k === day} onClick={() => swap(i ? `tv/${k}` : 'tv')}>
            {i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' })}
          </button>); })}
      </div>
      <div className="chips tvopts" role="group" aria-label="Show">
        <button className="chipb" aria-pressed={streaming} onClick={() => setStreaming((v) => !v)}>Streaming</button>
        <button className="chipb" aria-pressed={local} onClick={() => setLocal((v) => !v)}>Local TV</button>
        <span className="tvnote">All times {new Intl.DateTimeFormat([], { timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value || 'local'}</span>
        {/* The link names the day, so it shows that day's lineup whenever it's opened. */}
        <button className="bshare" aria-label="Picture of the whole board" onClick={() => boardPicture(day, lgs, favs)}>
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16.5 15.5 11 6 19.5" /></svg>
        </button>
        <ShareLink path={`tv/${day}`} label="Share this TV guide" />
      </div>
      {q.loading && !q.data ? <Loading rows={6} />
        : q.error && !q.data ? <Problem error={q.error} retry={q.reload} />
          : !grid ? <Empty>{streaming && local ? 'Nothing on TV this day.' : 'Nothing on national TV this day. Turn on Streaming or Local TV to see the rest.'}</Empty> : (
            <div className="tvg" ref={box}>
              <div className="tvin" style={{ width: LABEL + grid.width }}>
                <div className="tvtimes" style={{ paddingLeft: LABEL }}>
                  <span className="tvcorner" style={{ width: LABEL }} />
                  {grid.slots.map((s) => { const [hm, ap] = clock(s).split(' '); return <span key={s} className="tvslot" style={{ width: 30 * PX }}>{hm}{ap ? <small>{ap}</small> : null}</span>; })}
                </div>
                {grid.rows.map((r) => (
                  <div key={r.ch} className="tvrow" style={{ height: r.lanes * LANE + 8 }}>
                    <div className="tvch" style={{ width: LABEL }}><span style={r.ch.length > 6 ? { fontSize: r.ch.length > 8 ? 10 : 11 } : undefined}>{r.ch}</span></div>
                    <div className="tvlane" style={{ width: grid.width }}>
                      {r.list.map((x) => <Block key={x.g.lg + x.g.id} x={x} t0={grid.t0} favSet={favSet} />)}
                    </div>
                  </div>
                ))}
                {isToday && now >= grid.t0 && now <= grid.t1 ? <div className="tvnow" style={{ left: LABEL + ((now - grid.t0) / 60000) * PX }} aria-hidden="true" /> : null}
              </div>
            </div>
          )}
    </div>
  );
}

const Star = () => <svg className="tvstar" viewBox="0 0 24 24" width="12" height="12" aria-label="Your team"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" fill="currentColor" /></svg>;

function Block({ x, t0, favSet }) {
  const { g } = x;
  const w = ((x.stop - x.t) / 60000) * PX - 4;
  const narrow = w < 150;
  const live = g.state === 'live', done = g.state === 'final';
  const side = (t, other, atWord) => {
    const bg = liveColor(t) || '#444';
    const ink = lum(bg) > 0.6 ? '#0C1124' : '#fff';
    const lose = done && Number(t.score) < Number(other.score);
    return (
      <span className="tvteam" style={{ background: bg, color: ink }}>
        {atWord ? <i>{atWord}</i> : null}
        {favSet.has(favKey(t)) ? <Star /> : null}
        {t.rank ? <b className="tvrk">{t.rank}</b> : null}
        <span className="tvnm">{narrow ? t.abbr : t.name}</span>
        {live || done ? <span className="tvsc" style={{ opacity: lose ? 0.6 : 1 }}>{t.score}</span> : null}
      </span>
    );
  };
  const when = live ? g.statusText : done ? 'Final' : clock(x.t);
  return (
    <button className={'tvblk' + (done ? ' done' : '') + (favSet.has(favKey(g.away)) || favSet.has(favKey(g.home)) ? ' mine' : '')} style={{ left: ((x.t - t0) / 60000) * PX + 2, width: w, top: x.lane * LANE + 4, height: LANE - 4, '--lg': LEAGUE[g.lg]?.color }}
      onClick={() => go(`game/${g.lg}/${g.id}`)}
      aria-label={`${LEAGUE[g.lg]?.short}: ${g.away.name} ${g.neutral ? 'vs' : 'at'} ${g.home.name}, ${live || done ? `${g.away.score} to ${g.home.score}, ` : ''}${when}`}>
      <span className="tvwhen">{live ? <em className="tvlive" /> : null}<b>{LEAGUE[g.lg]?.short}</b> {when}</span>
      {side(g.away, g.home)}
      {side(g.home, g.away, g.neutral ? 'vs' : 'at')}
    </button>
  );
}
