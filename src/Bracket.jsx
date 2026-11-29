// Tournament brackets: one round at a time on a phone (swipe or tap the round pills), the whole tree on a tablet.
import React, { useEffect, useMemo, useRef } from 'react';
import { getBracket, ensureColors } from './data/espn.js';
import { TOURNEYS, tourneyById, tourneyFor, tourneyInSeason, pathOf, nextLine, winnerOf, realTeam, roundOf } from './data/bracket.js';
import { useQuery, useFavs, favKey } from './data/store.js';
import { go, Blob, RankBlob, Loading, Problem, Empty, Stamp, useSticky, statusLabel, shortStatus, fmtDate, fmtTime } from './ui.jsx';

export const Trophy = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="trophy">
    <path d="M7 4h10v4a5 5 0 0 1-10 0V4Z M7 6H4v1.5A3.5 3.5 0 0 0 7.5 11 M17 6h3v1.5A3.5 3.5 0 0 1 16.5 11 M12 13v4 M8.5 20h7 M9.5 17h5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const bracketRefresh = (b) => (b?.rounds?.some((r) => r.games.some((g) => g.state === 'live')) ? 30000 : 300000);
export function useBracket(id) { return useQuery(id ? `bracket:${id}` : null, () => getBracket(id), bracketRefresh); }

// The way in from a list of games or a game page: one slim bar per tournament in view.
export function TourneyBar({ games, style }) {
  const ts = useMemo(() => {
    const m = new Map();
    for (const g of games || []) { const t = tourneyFor(g); if (t && !m.has(t.id)) m.set(t.id, t); }
    return [...m.values()];
  }, [games]);
  if (!ts.length) return null;
  return (
    <div className="tbars" style={style}>
      {ts.map((t) => (
        <button key={t.id} className="tbar" onClick={() => go(bracketHref(t))}>
          <Trophy /><b>{t.name}</b><span>Bracket ›</span>
        </button>
      ))}
    </div>
  );
}
// Under a game page's scoreboard: which round this is, and the way to the whole bracket.
export function GameBracketLink({ g }) {
  const t = tourneyFor(g);
  if (!t) return null;
  const r = t.rounds[Math.max(0, roundOf(t, g.note))];
  return (
    <button className="tbar solo" onClick={() => go(bracketHref(t))}>
      <Trophy /><b>{t.short} · {r}</b><span>View bracket ›</span>
    </button>
  );
}

// Brackets live on their league's page, on the Bracket tab, set to that tournament.
export const bracketHref = (t) => `league/${t.lg}/bracket/${t.id}`;
// For the Leagues tab and a league page: the tournaments that are on this time of year.
export const liveTourneys = (lg) => TOURNEYS.filter((t) => (!lg || t.lg === lg) && tourneyInSeason(t));

/* ---------- the bracket page ---------- */
export function BracketPage({ id, embedded }) {
  const t = tourneyById(id);
  const q = useBracket(t ? id : null);
  const b = q.data;
  const favs = useFavs();
  const favIds = useMemo(() => new Set(favs.filter((f) => t && f.lg === t.lg).map((f) => String(f.id))), [favs, t]);
  const mine = useMemo(() => (b ? b.teams.filter((x) => favIds.has(String(x.team.id))) : []), [b, favIds]);
  const [follow, setFollow] = useSticky(`bk:${id}:f`, null);
  const shownFollow = follow === 'none' ? null : follow || (mine.find((x) => !x.out) || mine[0])?.team.id || null;
  const [pick, setPick] = useSticky(`bk:${id}:r`, null);
  const ri = b ? Math.min(pick ?? b.current, b.rounds.length - 1) : 0;
  const path = useMemo(() => (b ? pathOf(b, shownFollow) : new Set()), [b, shownFollow]);
  const pills = useRef(null);
  useEffect(() => { if (b) ensureColors(b.teams.map((x) => x.team), 48); }, [b]);
  useEffect(() => { const el = pills.current?.querySelector('[aria-pressed="true"]'); if (el && pills.current) pills.current.scrollLeft = el.offsetLeft - (pills.current.clientWidth - el.offsetWidth) / 2; }, [ri, !!b]);
  const swipe = useSwipe((dir) => { if (b) setPick(Math.max(0, Math.min(b.rounds.length - 1, ri + dir))); });
  if (!t) return <Empty>That tournament is not in the app.</Empty>;
  if (q.loading && !b) return <Loading rows={6} />;
  if (q.error && !b) return <Problem error={q.error} retry={q.reload} />;
  if (!b.rounds.some((r) => r.games.length)) return <Empty>The {t.name} bracket is not out yet. It fills in here as soon as the matchups are set.</Empty>;
  const followTeam = (tid) => {
    setFollow(tid || 'none');
    if (!tid) return;
    const last = [...b.rounds].reverse().find((r) => r.games.some((g) => g.away.id === tid || g.home.id === tid));
    if (last) setPick(last.i);
  };
  const live = b.rounds.some((r) => r.games.some((g) => g.state === 'live'));
  const alive = b.teams.filter((x) => !x.out), out = b.teams.filter((x) => x.out);
  return (
    <div className="bk">
      {b.champion ? (
        <div className="bkchamp"><Trophy size={22} /><span><small>{t.rounds[t.rounds.length - 1]} champion</small><b>{b.champion.name}</b></span><Blob team={b.champion} size={36} /></div>
      ) : null}
      {mine.length ? (
        <div className="bkmine">
          {mine.map((x) => (
            <button key={x.team.id} className={'bkchip' + (shownFollow === x.team.id ? ' on' : '')} onClick={() => followTeam(shownFollow === x.team.id ? null : x.team.id)}>
              <Blob team={x.team} size={22} /><span><b>{x.team.name}</b><small>{x.out ? `Out · ${t.rounds[x.round]}` : `In the ${t.rounds[x.round]}`}</small></span>
            </button>
          ))}
        </div>
      ) : null}
      <label className="pick bkfollow">
        <span style={{ position: 'absolute', left: -9999 }}>Follow a team</span>
        <select value={shownFollow || ''} onChange={(e) => followTeam(e.target.value || null)}>
          <option value="">Follow a team…</option>
          {alive.length ? <optgroup label="Still alive">{alive.map((x) => <option key={x.team.id} value={x.team.id}>{x.team.name}</option>)}</optgroup> : null}
          {out.length ? <optgroup label="Out">{out.map((x) => <option key={x.team.id} value={x.team.id}>{x.team.name}</option>)}</optgroup> : null}
        </select>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4 L6 8 L10 4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </label>

      {/* Phone: one round at a time. */}
      <div className="bkphone">
        <div className="chips bkpills" role="tablist" aria-label="Round" ref={pills}>
          {b.rounds.map((r) => (
            <button key={r.i} role="tab" className="chipb" aria-pressed={r.i === ri} aria-selected={r.i === ri} onClick={() => setPick(r.i)}>
              {r.name}{r.games.some((g) => g.state === 'live') ? <span className="dot" aria-hidden="true" /> : null}
            </button>
          ))}
        </div>
        <div className="bkround" {...swipe}>
          <RoundList b={b} r={b.rounds[ri]} path={path} follow={shownFollow} />
        </div>
        <div className="bknav">
          {ri > 0 ? <button className="link" onClick={() => setPick(ri - 1)}>‹ {b.rounds[ri - 1].name}</button> : <span />}
          {ri < b.rounds.length - 1 ? <button className="link" onClick={() => setPick(ri + 1)}>{b.rounds[ri + 1].name} ›</button> : <span />}
        </div>
      </div>

      {/* Tablet: the whole tree. */}
      <div className="bktree" role="region" aria-label={`${t.name} bracket`}>
        {b.rounds.map((r) => (
          <div className="bkcol" key={r.i}>
            <div className="bkcolh">{r.name}</div>
            <div className="bkcells">
              {cellsOf(b, r).map((cell, k) => (
                <div key={k} className={'bkcell' + (cell.length === 2 ? ' pair' : cell.length === 1 && cell[0]?.next ? ' feed' : '')}>
                  {cell.map((g, j) => (g ? <BkGame key={g.id} g={g} b={b} path={path} follow={shownFollow} /> : <BkTbd key={'t' + j} />))}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {embedded ? null : <Stamp at={q.updatedAt} live={live} />}
    </div>
  );
}

// A round's games on the phone, in pairs that meet next (with a bracket line), TBD cards for games not set yet.
function RoundList({ b, r, path, follow }) {
  const groups = [];
  for (const g of r.games) {
    const last = groups[groups.length - 1];
    if (g.next && last && last[0].next?.id === g.next.id) last.push(g); else groups.push([g]);
  }
  const missing = Math.max(0, r.slots - r.games.length);
  const prev = b.rounds[r.i - 1];
  return (
    <>
      {groups.map((grp, k) => (
        <div key={k} className={'bkgroup' + (grp.length === 2 ? ' pair' : '')}>
          {grp.map((g) => <BkGame key={g.id} g={g} b={b} path={path} follow={follow} wide />)}
        </div>
      ))}
      {missing ? (
        <>
          {prev && prev.games.length ? <p className="bkset">Matchups are set once the {prev.name.toLowerCase()} is done.</p> : null}
          {Array.from({ length: missing }, (_, k) => <div key={'m' + k} className="bkgroup"><BkTbd wide /></div>)}
        </>
      ) : null}
    </>
  );
}

function BkGame({ g, b, path, follow, wide }) {
  const fin = g.state === 'final', pre = g.state === 'pre' || g.state === 'off';
  const w = winnerOf(g);
  const real = realTeam(g.away) || realTeam(g.home);
  const on = path.has(g.id), dim = follow && !on && b.rounds[g.round].games.some((x) => path.has(x.id));
  const label = pre ? (g.tbd ? fmtDate(g.date) : `${fmtDate(g.date)} · ${fmtTime(g.date)}`) : shortStatus(statusLabel(g));
  const nx = nextLine(b, g);
  const side = (tm) => {
    const ok = realTeam(tm);
    const lose = fin && w && w.id !== tm.id;
    return (
      <span className={'bkt' + (lose ? ' lose' : '') + (follow && tm.id === follow ? ' me' : '')}>
        {ok ? (tm.rank && tm.rank <= 25 ? <RankBlob team={tm} rank={tm.rank} size={24} /> : <Blob team={tm} size={24} />) : <span className="bkq" aria-hidden="true">?</span>}
        <span className="nm">{ok ? tm.name : 'TBD'}{ok && wide && tm.record ? <small> {tm.record}</small> : null}</span>
        <span className="sc">{pre || !ok ? '' : tm.score}</span>
      </span>
    );
  };
  return (
    <button className={'bkg' + (wide ? ' row' : '') + (on ? ' on' : '') + (dim ? ' dim' : '') + (g.state === 'live' ? ' live' : '')} disabled={!real} onClick={() => go(`game/${g.lg}/${g.id}`)}>
      <span className="bks">{side(g.away)}{side(g.home)}</span>
      <span className="bkm">
        <span className="st" style={{ color: g.state === 'live' ? 'var(--pink)' : fin ? 'var(--soft)' : 'var(--teal)' }}>{g.state === 'live' ? <span className="dot" aria-hidden="true" /> : null}{pre && wide && !g.tbd ? <>{fmtDate(g.date)}<br />{fmtTime(g.date)}</> : label}</span>
        {nx ? <span className="nx">{nx}</span> : null}
      </span>
    </button>
  );
}
const BkTbd = ({ wide }) => (
  <div className={'bkg tbd' + (wide ? ' row' : '')} aria-label="Matchup not set yet">
    <span className="bks">
      <span className="bkt"><span className="bkq" aria-hidden="true">?</span><span className="nm">TBD</span></span>
      <span className="bkt"><span className="bkq" aria-hidden="true">?</span><span className="nm">TBD</span></span>
    </span>
  </div>
);

// Tree cells for a round: grouped by the next-round game they feed, so every column lines up with the one after it.
function cellsOf(b, r) {
  const next = b.rounds[r.i + 1];
  const pad = (list) => [...list, ...Array.from({ length: Math.max(0, r.slots - list.length) }, () => null)];
  if (!next || !next.games.length || !r.games.some((g) => g.next)) return pad(r.games).map((g) => [g]);
  const cells = [], used = new Set();
  for (const n of next.games) {
    const fs = ['away', 'home'].map((sd) => r.games.find((g) => g.id === n.from[sd])).filter(Boolean);
    fs.forEach((g) => used.add(g.id));
    cells.push(fs);
  }
  // Games whose next game is not set yet: two to a cell, in order, like the slots they will fill.
  const rest = r.games.filter((g) => !used.has(g.id));
  for (let k = 0; k < rest.length; k += 2) cells.push(rest.slice(k, k + 2));
  return cells;
}

function useSwipe(onDir) {
  const st = useRef(null);
  return {
    onTouchStart: (e) => { const p = e.touches[0]; st.current = { x: p.clientX, y: p.clientY }; },
    onTouchEnd: (e) => {
      const s = st.current; st.current = null;
      if (!s) return;
      const p = e.changedTouches[0], dx = p.clientX - s.x, dy = p.clientY - s.y;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { onDir(dx < 0 ? 1 : -1); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    },
  };
}
