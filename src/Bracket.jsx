import { createPortal } from 'react-dom';
// Tournament brackets, drawn like a TV bracket: rounds as columns, thin connector lines, scroll sideways through the rounds.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getBracket, ensureColors, liveColor } from './data/espn.js';
import { TOURNEYS, tourneyById, tourneyFor, tourneyInSeason, pathOf, winnerOf, realTeam, roundOf, FIRST_YEAR, seasonOf, defaultSeason } from './data/bracket.js';
import { useQuery, useFavs, favKey } from './data/store.js';
import { go, Loading, Problem, Empty, Stamp, useSticky, statusLabel, shortStatus, fmtTime , sharedYear } from './ui.jsx';

export const Trophy = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="trophy">
    <path d="M7 4h10v4a5 5 0 0 1-10 0V4Z M7 6H4v1.5A3.5 3.5 0 0 0 7.5 11 M17 6h3v1.5A3.5 3.5 0 0 1 16.5 11 M12 13v4 M8.5 20h7 M9.5 17h5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const bracketRefresh = (b) => (b?.rounds?.some((r) => r.games.some((g) => g.state === 'live')) ? 30000 : 300000);
export function useBracket(id, season) { return useQuery(id ? `bracket:${id}${season ? ':' + season : ''}` : null, () => getBracket(id, season || undefined), season ? () => 3600000 : bracketRefresh); }
// How a season reads: NBA and NHL span two years.
const yearLabel = (t, y) => (t.lg === 'nba' || t.lg === 'nhl' ? `${y - 1}-${String(y).slice(2)}` : String(y));
// Every tournament with past seasons, plus whatever's on now: what a league page offers.
export const leagueTourneys = (lg) => TOURNEYS.filter((t) => t.lg === lg && (tourneyInSeason(t) || FIRST_YEAR[t.id]));

// The way in from a list of games or a game page: one slim bar per tournament in view.
// Small trophy links for the tournaments in a set of games, for a card header (beside See all / Schedule).
export function BracketLinks({ games }) {
  const ts = useMemo(() => {
    const m = new Map();
    for (const g of games || []) { const t = tourneyFor(g); if (t && !m.has(t.id) && thisSeason(t, g)) m.set(t.id, t); }
    return [...m.values()];
  }, [games]);
  return ts.map((t) => <button key={t.id} className="link" aria-label={t.name + ' BracketZone'} onClick={() => go(bracketHref(t))}><Trophy size={12} /> {t.short}</button>);
}
export function TourneyBar({ games, style }) {
  const ts = useMemo(() => {
    const m = new Map();
    for (const g of games || []) { const t = tourneyFor(g); if (t && !m.has(t.id) && thisSeason(t, g)) m.set(t.id, t); }
    return [...m.values()];
  }, [games]);
  if (!ts.length) return null;
  return (
    <div className="tbars" style={style}>
      {ts.map((t) => (
        <button key={t.id} className="tbar" onClick={() => go(bracketHref(t))}>
          <Trophy /><b>{t.name.length > 20 && t.short ? t.short : t.name}</b><span><em className="bz">BracketZone</em> ›</span>
        </button>
      ))}
    </div>
  );
}
// Under a game page's scoreboard: which round this is, and the way to the whole bracket.
// Only this season's tournament has a bracket here, so an old playoff game (from a past season's schedule) gets no link.
const thisSeason = (t, g) => tourneyInSeason(t) && Math.abs(Date.now() - Date.parse(g?.date || '')) < 75 * 864e5;
export function GameBracketLink({ g }) {
  const t = tourneyFor(g);
  if (!t || !thisSeason(t, g)) return null;
  const r = t.rounds[Math.max(0, roundOf(t, g.note))];
  return (
    <button className="tbar solo" onClick={() => go(bracketHref(t))}>
      <Trophy /><b>{t.short} · {r}</b><span><em className="bz">BracketZone</em> ›</span>
    </button>
  );
}

// Brackets live on their league's page, on the Bracket tab, set to that tournament.
export const bracketHref = (t) => `league/${t.lg}/bracket/${t.id}`;
// For the Leagues tab and a league page: the tournaments that are on this time of year.
export const liveTourneys = (lg) => TOURNEYS.filter((t) => (!lg || t.lg === lg) && tourneyInSeason(t));


/* ---------- the bracket page ---------- */
const SHORT = { 'first round': 'R1', 'second round': 'R2', 'third round': 'R3', quarterfinals: 'QF', semifinals: 'SF', 'wild card': 'WC', 'round one': 'R1', 'conf. semifinals': 'Semis', 'conf. finals': 'Conf' };
const railName = (name, last) => (last ? (name.length <= 8 ? name : 'Final') : SHORT[name.toLowerCase()] || name);
const dayOf = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }).toUpperCase(); };
const dayKey = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
// The days a round is played on (games not played yet). One day: the header carries the date. Several: a range there,
// and each game says its own day.
const roundDays = (r) => [...new Set(r.games.filter((g) => g.state !== 'final' && !g.series).map((g) => dayKey(g.date)).filter(Boolean))];
const span = (r) => {
  const ds = r.games.filter((g) => g.state !== 'final').map((g) => new Date(g.date)).filter((d) => !isNaN(d)).sort((a, b) => a - b);
  if (!ds.length) return '';
  const a = ds[0], z = ds[ds.length - 1];
  if (dayKey(a) === dayKey(z)) return dayOf(a);
  return a.getMonth() === z.getMonth() ? `${dayOf(a)}–${z.getDate()}` : `${dayOf(a)}–${dayOf(z)}`;
};
const wkDay = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }).toUpperCase(); };

function useWide() {
  const q = '(min-width: 700px) and (pointer: coarse), (min-width: 1000px)';
  const [on, setOn] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(q).matches);
  useEffect(() => { if (typeof matchMedia === 'undefined') return undefined; const m = matchMedia(q); const f = () => setOn(m.matches); m.addEventListener?.('change', f); return () => m.removeEventListener?.('change', f); }, []);
  return on;
}

// Where every box goes. The round with the most games (the last such, so byes sit beside it) is the spine, one box per
// row; earlier rounds sit level with the game they feed, later rounds halfway between the two games that feed them.
export function layoutTree(b, d) {
  const boxH = d.rh * 2, top = d.top;
  const S = b.rounds.map((r) => Math.max(r.slots || 0, r.games.length));
  const most = Math.max(...S);
  let base = 0; S.forEach((s, i) => { if (s === most) base = i; });
  const cols = b.rounds.map((r, i) => ({ r, x: d.pad + i * (d.colW + d.gapX), items: [] }));
  const where = new Map(); // game id -> { c, col }
  const place = (i, g, c0) => { const c = Math.round(c0); const it = { g, c }; cols[i].items.push(it); if (g) where.set(g.id, { c, col: i, it }); }; // whole pixels: crisp lines
  // the spine
  for (let k = 0; k < S[base]; k++) place(base, b.rounds[base].games[k] || null, top + d.label + k * d.pitch + boxH / 2);
  // earlier rounds, level with the game they feed
  for (let i = base - 1; i >= 0; i--) {
    let spare = top + d.label + S[base] * d.pitch + boxH / 2;
    const used = new Map();
    // A round the same size as the next (CFP first round into quarterfinals with byes): one game feeds one game,
    // so a game with no known path yet takes the next open spot beside a game in the following round.
    // That's also any round whose games each feed a different game (D-III: 8 first-round games into 16 second-round games).
    const nexts = b.rounds[i].games.map((g) => g.next?.id).filter(Boolean);
    const oneToOne = S[i] === S[i + 1] || (nexts.length > 0 && new Set(nexts).size === nexts.length && S[i] < S[i + 1]);
    const open = oneToOne ? cols[i + 1].items.filter((it) => !(it.g && b.rounds[i].games.some((g) => g.next?.id === it.g.id))) : [];
    for (const g of b.rounds[i].games) {
      const n = g.next && where.get(g.next.id);
      if (n && oneToOne) {
        // One feeder per game: sit level with the spot its winner takes (top row if they're listed first, else the bottom).
        const top = g.next.side ? g.next.side === 'away' : true; // 'away' is the top row of the box
        place(i, g, n.c + (top ? -d.rh / 2 : d.rh / 2));
        where.get(g.id).level = true;
      }
      else if (n) { const k = used.get(g.next.id) || 0; used.set(g.next.id, k + 1); place(i, g, n.c + (k ? boxH + 6 : 0)); }
      else if (open.length && S[i] === S[i + 1]) { const it = open.shift(); place(i, g, it.c + d.rh / 2); cols[i].items[cols[i].items.length - 1].to = it; } // level with the lower spot: the winner plays the bye seed
      else { place(i, g, spare); spare += d.pitch; }
    }
  }
  // later rounds: between their two feeders, or between two boxes of the round before when not set yet
  for (let i = base + 1; i < cols.length; i++) {
    const prev = cols[i - 1].items;
    for (let k = 0; k < S[i]; k++) {
      const g = b.rounds[i].games[k] || null;
      const rs = (b.t.reseed || []).includes(i); // reseeded round: not tied to the games before it, so no lines and no centering on them
      const fc = g && !rs ? ['away', 'home'].map((sd) => where.get(g.from[sd])).filter(Boolean).map((x) => x.c) : [];
      const pc = [prev[2 * k], prev[2 * k + 1]].filter(Boolean).map((x) => x.c);
      // One feeder (the other team had a bye): sit level with it, the feeder's winner in its own row.
      const sd1 = g && fc.length === 1 ? ['away', 'home'].find((sd) => where.get(g.from[sd])) : null;
      // ...unless the other team is still to come out of the game paired with that feeder (a semifinal with one side set):
      // then it sits between the two games like any other, lines from both.
      const pair = [prev[2 * k], prev[2 * k + 1]];
      const pending = sd1 && pair.every(Boolean) && pair.some((p) => p.g && p.g.id === g.from[sd1]);
      if (sd1 && !pending) { const f = where.get(g.from[sd1]); place(i, g, f.c + (sd1 === 'away' ? d.rh / 2 : -d.rh / 2)); f.level = true; continue; }
      const c = fc.length === 2 ? (fc[0] + fc[1]) / 2 : pc.length ? pc.reduce((a, x) => a + x, 0) / pc.length : fc[0] ?? top + d.label + k * d.pitch + boxH / 2;
      place(i, g, c);
      if (pending) cols[i].items[cols[i].items.length - 1].pair = true;
      // A slot whose game isn't set yet still takes the winners already through: whoever won the two games feeding it.
      if ((!g || (!realTeam(g.away) && !realTeam(g.home))) && !(b.t.reseed || []).includes(i)) {
        const it = cols[i].items[cols[i].items.length - 1];
        const w = [prev[2 * k], prev[2 * k + 1]].map((p) => (p?.g ? winnerOf(p.g) : null));
        if (w[0] || w[1]) it.adv = w;
      }
    }
  }
  // connector lines: from each feeder (or, before matchups are set, the two boxes of the round before) into its game
  const lines = [];
  cols.forEach((col, i) => col.items.forEach((it, k) => {
    if (i === 0) return;
    const x2 = col.x;
    const feeders = it.g && !(b.t.reseed || []).includes(i) ? ['away', 'home'].map((sd) => it.g.from[sd]).filter(Boolean).map((id) => ({ id, ...where.get(id) })).filter((f) => f.col != null) : [];
    if (feeders.length && !it.pair) feeders.forEach((f) => lines.push({ x1: cols[f.col].x + d.colW, y1: f.c, x2, y2: f.level ? f.c : it.c, from: f.id, to: it.g.id, fi: f.it, ti: it, lv: !!f.level }));
    else if (i <= base && cols[i - 1].items.some((p) => p.to === it)) cols[i - 1].items.filter((p) => p.to === it).forEach((p) => lines.push({ x1: cols[i - 1].x + d.colW, y1: p.c, x2, y2: p.c, from: p.g?.id, to: it.g?.id, fi: p, ti: it, lv: true }));
    else if (i > base && (it.pair || !(b.t.reseed || []).includes(i))) [cols[i - 1].items[2 * k], cols[i - 1].items[2 * k + 1]].filter(Boolean).forEach((p) => lines.push({ x1: cols[i - 1].x + d.colW, y1: p.c, x2, y2: it.c, from: p.g?.id, to: it.g?.id, fi: p, ti: it, lv: false }));
  }));
  cols.forEach((col) => col.items.forEach((it) => { it.x = col.x; }));
  const height = Math.max(...cols.flatMap((c) => c.items.map((x) => x.c + boxH / 2))) + 16;
  return { cols, lines, width: cols[cols.length - 1].x + d.colW + d.pad, height, boxH, heads: cols.map((c, i) => ({ x: c.x, i })) };
}

// A big bracket (32 teams and up) folded in half: the top half reads left to right, the bottom half right to left, and
// the title game sits in the middle where they meet. Half as tall, so a lot less scrolling down.
export function mirrorTree(L, d) {
  const last = L.cols.length - 1;
  if (last < 2) return L;
  const fin = L.cols[last].items[0], semis = L.cols[last - 1].items;
  if (!fin || semis.length !== 2) return L;
  const step = d.colW + d.gapX, boxH = L.boxH;
  const split = (semis[0].c + semis[1].c) / 2;
  const dy = semis[0].c - semis[1].c; // lifts the bottom half level with the top
  const right = new Set();
  L.cols.forEach((col, i) => col.items.forEach((it) => {
    if (i === last) { it.x = d.pad + last * step; it.c = semis[0].c; return; }
    if (it.c > split) { right.add(it); it.c += dy; it.x = d.pad + (2 * last - i) * step; } else it.x = d.pad + i * step;
  }));
  // Nothing above the first row.
  const all = L.cols.flatMap((c) => c.items);
  const lift = Math.min(...all.map((it) => it.c)) - (d.top + d.label + boxH / 2);
  if (lift > 0) all.forEach((it) => { it.c -= lift; });
  const lines = L.lines.filter((ln) => ln.fi && ln.ti).map((ln) => {
    const ltr = ln.fi.x < ln.ti.x;
    return { ...ln, x1: ltr ? ln.fi.x + d.colW : ln.fi.x, y1: ln.fi.c, x2: ltr ? ln.ti.x : ln.ti.x + d.colW, y2: ln.lv ? ln.fi.c : ln.ti.c };
  });
  const heads = [...L.cols.map((c, i) => ({ x: d.pad + i * step, i })), ...L.cols.slice(0, last).map((c, i) => ({ x: d.pad + (2 * last - i) * step, i, mirror: true })).reverse()];
  return { ...L, lines, heads, mirrored: true, width: d.pad * 2 + (2 * last + 1) * d.colW + 2 * last * d.gapX, height: Math.max(...all.map((it) => it.c + boxH / 2)) + 16, right };
}

export function BracketPage({ id, embedded, picker }) {
  const t0 = tourneyById(id);
  // Past seasons: back as far as ESPN has the games.
  const [yr, setYr] = useSticky(`bk:${id}:yr`, null);
  // Opens on the one going on, or between seasons on the last one played.
  const live0 = t0 ? tourneyInSeason(t0) : false;
  const def = t0 ? defaultSeason(t0) : null;
  const q = useBracket(t0 ? id : null, yr || (live0 ? null : def));
  const b = q.data;
  const t = b?.t || t0; // the format as that season was played
  const years = t0 && FIRST_YEAR[id] ? Array.from({ length: def - FIRST_YEAR[id] + 1 }, (_, i) => def - i) : [];
  // Arriving from the Standings tab: open the year picked there (and drop back to the default when it went back to this season).
  useEffect(() => {
    if (!t0) return;
    const v = sharedYear.get(t0.lg) || null;
    if (v && years.includes(v)) { const want = v === def ? null : v; if (want !== (yr || null)) setYr(want); } else if (!v && yr) setYr(null);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const wide = useWide();
  const favs = useFavs();
  const favIds = useMemo(() => new Set(favs.filter((f) => t && f.lg === t.lg).map((f) => String(f.id))), [favs, t]);
  const mine = useMemo(() => (b ? b.teams.filter((x) => favIds.has(String(x.team.id))) : []), [b, favIds]);
  const [follow, setFollow] = useSticky(`bk:${id}:f`, null);
  const shown = follow === 'none' ? null : follow || (mine.find((x) => !x.out) || mine[0])?.team.id || null;
  const path = useMemo(() => (b ? pathOf(b, shown) : new Set()), [b, shown]);
  const d = wide ? { rh: 27, colW: 200, gapX: 44, pitch: 80, label: 16, top: 6, pad: 18 } : { rh: 23, colW: 160, gapX: 28, pitch: 70, label: 15, top: 6, pad: 16 };
  // A play-in round (March's First Four) stays out of the tree until it's picked on the rail.
  const [ffOn, setFfOn] = useState(false);
  useEffect(() => { setFfOn(false); }, [yr]);
  const off = b && !ffOn && b.rounds.length > 2 && /^(first four|opening round)$/i.test(b.rounds[0].name) ? 1 : 0;
  const bv = useMemo(() => (b && off ? { ...b, rounds: b.rounds.slice(off).map((r, i) => ({ ...r, i })) } : b), [b, off]);
  // 32 teams and up: fold it so the title game sits in the middle.
  const L = useMemo(() => {
    if (!bv || !bv.rounds.length) return null;
    const lt = layoutTree(bv, d);
    const most = Math.max(...bv.rounds.map((r) => Math.max(r.slots || 0, r.games.length)));
    return most >= 16 ? mirrorTree(lt, d) : lt;
  }, [bv, wide]);
  const scroller = useRef(null);
  const heads = useRef(null);
  const Y0 = 8; // space above the first box (its time label sits in the layout's own top margin)
  const [at, setAt] = useState(0);
  const [atTab, setAtTab] = useState(0);
  const rail = useRef(null);
  // Pinch to zoom (out to the whole bracket, in to normal size), and a GTA-style minimap of where you are.
  const [z, setZ] = useState(1);
  const zr = useRef(1); // the live zoom (ahead of z while fingers are down)
  const inner = useRef(null), sizer = useRef(null), headsZ = useRef(null);
  const [view, setView] = useState(null); // the part of the tree on screen, in tree coordinates
  const raf = useRef(0);
  const measure = () => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const el = scroller.current; if (!el) return;
      const zz = zr.current, r = el.getBoundingClientRect(), cs = getComputedStyle(document.documentElement);
      const visTop = Math.max(r.top, (parseFloat(cs.getPropertyValue('--headh')) || 0) + 34), visBot = Math.min(r.bottom, window.innerHeight - (parseFloat(cs.getPropertyValue('--dockh')) || 0));
      setView({ x: el.scrollLeft / zz, w: el.clientWidth / zz, y: (visTop - r.top) / zz, h: Math.max(0, visBot - visTop) / zz, sw: el.clientWidth, top: visTop, bot: visBot });
    });
  };
  useEffect(() => { window.addEventListener('scroll', measure, { passive: true }); window.addEventListener('resize', measure); return () => { window.removeEventListener('scroll', measure); window.removeEventListener('resize', measure); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Zoom to nz keeping the tree point (fx, fy) under the screen point (cx, cy). Straight on the DOM while the fingers move;
  // React catches up when they lift.
  const zoomTo = (nz, fx, fy, cx, cy) => {
    const el = scroller.current; if (!el) return;
    zr.current = nz;
    // A transform, not CSS zoom: Safari's zoom leaves the type at full size in shrunken boxes.
    if (inner.current) inner.current.style.transform = `scale(${nz})`;
    if (sizer.current) { sizer.current.style.width = L.width * nz + 'px'; sizer.current.style.height = (L.height + Y0) * nz + 'px'; }
    if (headsZ.current) { headsZ.current.style.transform = `scale(${nz})`; headsZ.current.parentElement.style.width = L.width * nz + 'px'; }
    const r = el.getBoundingClientRect();
    el.scrollLeft = fx * nz - (cx - r.left);
    window.scrollTo(0, window.scrollY + r.top + fy * nz - cy);
    if (heads.current) heads.current.style.transform = `translateX(${-el.scrollLeft}px)`;
    measure();
  };
  const minZ = () => Math.min(1, ((scroller.current?.clientWidth || 360) - 8) / (L?.width || 1));
  useEffect(() => {
    const el = scroller.current; if (!el || !L) return undefined;
    let p = null;
    const two = (t) => ({ d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY), cx: (t[0].clientX + t[1].clientX) / 2, cy: (t[0].clientY + t[1].clientY) / 2 });
    const start = (e) => {
      if (e.touches.length !== 2) return; e.preventDefault();
      const g = two(e.touches), r = el.getBoundingClientRect();
      const clamp = (v, hi) => Math.max(0, Math.min(hi, v)); // fingers off the tree: zoom about its nearest edge
      p = { d: g.d, z: zr.current, fx: clamp((el.scrollLeft + g.cx - r.left) / zr.current, L.width), fy: clamp((g.cy - r.top) / zr.current, L.height) };
    };
    const move = (e) => {
      if (!p || e.touches.length !== 2) return; e.preventDefault();
      const g = two(e.touches);
      zoomTo(Math.max(minZ(), Math.min(1, p.z * g.d / p.d)), p.fx, p.fy, g.cx, g.cy);
    };
    const end = (e) => { if (p && e.touches.length < 2) { p = null; setZ(zr.current); } };
    const gest = (e) => e.preventDefault(); // Safari's own page zoom
    // Anywhere on the page, not just on the tree: zoomed out, the tree is short and fingers land on the space below it,
    // where Safari would zoom the whole page instead.
    const d = document;
    d.addEventListener('touchstart', start, { passive: false }); d.addEventListener('touchmove', move, { passive: false });
    d.addEventListener('touchend', end); d.addEventListener('touchcancel', end);
    d.addEventListener('gesturestart', gest, { passive: false }); d.addEventListener('gesturechange', gest, { passive: false });
    return () => {
      d.removeEventListener('touchstart', start); d.removeEventListener('touchmove', move); d.removeEventListener('touchend', end); d.removeEventListener('touchcancel', end);
      d.removeEventListener('gesturestart', gest); d.removeEventListener('gesturechange', gest);
    };
  }, [!!L, L?.width]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { measure(); }, [L, z]); // eslint-disable-line react-hooks/exhaustive-deps
  // Jump the screen so tree point (x, y) is in the middle of what's visible.
  const goTo = (x, y) => {
    const el = scroller.current; if (!el) return;
    const zz = zr.current, r = el.getBoundingClientRect();
    el.scrollLeft = x * zz - el.clientWidth / 2;
    const cs = getComputedStyle(document.documentElement);
    const visTop = (parseFloat(cs.getPropertyValue('--headh')) || 0) + 34, visBot = window.innerHeight - (parseFloat(cs.getPropertyValue('--dockh')) || 0);
    window.scrollTo(0, Math.max(0, window.scrollY + r.top + y * zz - (visTop + visBot) / 2));
    onScroll();
  };
  useEffect(() => { rail.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }, [atTab]);
  // Open on the round before the one being played, so the results lead into what's next.
  const startCol = b ? Math.max(0, b.current - (b.rounds[b.current]?.games.some((g) => g.state !== 'pre') ? 0 : 1)) : 0;
  useEffect(() => { const el = scroller.current; if (el && L) { const c = Math.max(0, startCol - off); el.scrollLeft = (L.cols[c].x - d.pad) * zr.current; if (heads.current) heads.current.style.transform = `translateX(${-el.scrollLeft}px)`; setAt(c + off); setAtTab(c + (off ? 1 : 0)); } }, [!!L, wide, yr, !!b]);
  // Just opened the play-in round: show it.
  useEffect(() => { const el = scroller.current; if (ffOn && el) { el.scrollLeft = 0; if (heads.current) heads.current.style.transform = 'translateX(0px)'; setAt(0); } }, [ffOn]);
  useEffect(() => { if (b) ensureColors(b.teams.map((x) => x.team), 48); }, [b]);
  if (!t) return <Empty>That tournament is not in the app.</Empty>;
  const yearPick = years.length > 1 ? (
    <label className="bkfollow bkyear">
      <span style={{ position: 'absolute', left: -9999 }}>Season</span>
      <select value={yr || def} onChange={(e) => { const n = Number(e.target.value); setYr(n === def ? null : n); if (t0) sharedYear.set(t0.lg, n); }}>
        {years.map((y) => <option key={y} value={y}>{yearLabel(t0, y)}</option>)}
      </select>
      <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4 L6 8 L10 4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </label>
  ) : null;
  // Top row: the season on the left, the tournament picker (when the page has one) on the right.
  const top = yearPick || picker ? <div className="bkbar bktop">{yearPick || <span />}{picker ? <div className="filters" style={{ margin: 0, flex: '1 1 auto', minWidth: 0 }}>{picker}</div> : null}</div> : null;
  if (q.loading && !b) return <>{top}<Loading rows={6} /></>;
  if (q.error && !b) return <>{top}<Problem error={q.error} retry={q.reload} /></>;
  if (!b.rounds.some((r) => r.games.length)) return <>{top}<Empty>{yr || !live0 ? `No ${t0.name} games from ${yearLabel(t0, yr || def)} in the feed.` : `The ${t0.name} bracket is not out yet. It fills in here once the matchups are set.`}</Empty></>;
  // A folded bracket gets every round on both sides of the rail: R1 ... SF, Final, SF ... R1.
  const tabs = L.mirrored ? [...(off ? [{ i: 0 }] : []), ...L.heads.map((h) => ({ i: h.i + off, x: h.x }))] : b.rounds.map((_, i) => ({ i }));
  const jumpX = (x, k) => { scroller.current?.scrollTo({ left: (x - d.pad) * zr.current, behavior: 'smooth' }); setAtTab(k); };
  const jump = (i) => { if (i < off) { setFfOn(true); return; } scroller.current?.scrollTo({ left: (L.cols[i - off].x - d.pad) * zr.current, behavior: 'smooth' }); setAt(i); };
  const onScroll = () => {
    if (heads.current) heads.current.style.transform = `translateX(${-scroller.current.scrollLeft}px)`;
    measure();
    const el = scroller.current, x = el.scrollLeft / zr.current + d.pad; let best = L.heads[0]; L.heads.forEach((h) => { if (Math.abs(h.x - x) < Math.abs(best.x - x)) best = h; });
    if (el.scrollLeft >= el.scrollWidth - el.clientWidth - 2) best = L.heads[L.heads.length - 1]; // all the way over: the last column is the one being looked at
    if (best.i + off !== at) setAt(best.i + off); const k = L.heads.indexOf(best) + (off ? 1 : 0); if (L.mirrored && k !== atTab) setAtTab(k); };
  const live = b.rounds.some((r) => r.games.some((g) => g.state === 'live'));
  const alive = b.teams.filter((x) => !x.out), out = b.teams.filter((x) => x.out);
  const last = b.rounds.length - 1, lastCol = L.cols.length - 1;
  const roundState = (r) => (r.games.some((g) => g.state === 'live') ? 'live' : r.games.length && r.games.every((g) => g.state === 'final') ? 'final' : r.games.length ? 'pre' : 'tbd');
  return (
    <div className="bk" data-z={z}>
      {top}
      <div className={'bkrail' + (L.mirrored ? ' mir' : '')} role="tablist" aria-label="Rounds" ref={rail}>
        {tabs.map((tb, k) => {
          const r = b.rounds[tb.i];
          const st = roundState(r);
          const on = L.mirrored ? k === atTab : tb.i === at;
          return (
            <button key={k} role="tab" aria-selected={on} className={'rr' + (on ? ' on' : '') + (st === 'live' ? ' live' : '')} onClick={() => (tb.x != null ? jumpX(tb.x, k) : jump(tb.i))}>
              <b>{railName(r.name, tb.i === last)}</b><span>{r.games[0] ? dayOf(r.games[0].date) : ' '}</span>
            </button>
          );
        })}
      </div>
      <div className="bkbar">
        <span className="bkcount">{b.champion ? <><Trophy size={13} /> {b.champion.name}</> : `${b.teams.length} teams · ${alive.length} left`}</span>
        <label className="bkfollow">
          <span style={{ position: 'absolute', left: -9999 }}>Follow a team</span>
          <select value={shown || ''} onChange={(e) => setFollow(e.target.value || 'none')}>
            <option value="">Follow a team</option>
            {alive.length ? <optgroup label="Still alive">{alive.map((x) => <option key={x.team.id} value={x.team.id}>{x.team.name}</option>)}</optgroup> : null}
            {out.length ? <optgroup label="Out">{out.map((x) => <option key={x.team.id} value={x.team.id}>{x.team.name}</option>)}</optgroup> : null}
          </select>
          <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4 L6 8 L10 4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </label>
      </div>
      {/* Round headers stay on screen while you scroll down; they slide sideways with the bracket. */}
      <div className="bkheads">
        <div className="bkheadsin" ref={heads} style={{ width: L.width * z }}>
         <div ref={headsZ} style={{ transform: `scale(${z})`, transformOrigin: '0 0', position: 'relative', width: L.width, height: '100%' }}>
          {L.heads.map(({ x, i, mirror }) => {
            const c = L.cols[i];
            const st = roundState(c.r);
            return (
              <div key={i + (mirror ? 'm' : '')} className={'bkch' + (mirror ? ' mir' : '') + (L.mirrored && i === lastCol ? ' mid' : '')} style={{ left: x, width: d.colW }}>
                {i === lastCol ? (t.rounds[last].toUpperCase()) : c.r.name.toUpperCase()}
                {t.series?.[i + off] ? <span className="bo">Best of {t.series[i + off]}{st === 'final' ? ' · Final' : ''}{st === 'live' ? <b className="lvb"> · Live</b> : ''}</span>
                  : st === 'tbd' && (t.reseed || []).includes(i + off) ? <i>RESEEDED</i> : st === 'final' ? <i>FINAL</i> : st === 'live' ? <i className="lv">LIVE</i> : st === 'pre' ? <i className="up">{span(c.r)}</i> : null}
              </div>
            );
          })}
         </div>
        </div>
      </div>
      <div className="bktree" ref={scroller} onScroll={onScroll} style={{ '--rh': d.rh + 'px', '--colw': d.colW + 'px' }}>
        <div className="bkinner" ref={sizer} style={{ width: L.width * z, height: (L.height + Y0) * z }}>
         <div ref={inner} style={{ position: 'absolute', left: 0, top: 0, width: L.width, height: L.height + Y0, transform: `scale(${z})`, transformOrigin: '0 0' }}>
          <svg className="bklines" width={L.width} height={L.height} style={{ top: Y0 }} aria-hidden="true">
            {L.lines.map((ln, k) => {
              const on = ln.from && ln.to && path.has(ln.from) && path.has(ln.to);
              // Each line runs through the middle of the 1px divider between a box's two rows (see Match's top).
              const mx = Math.round(ln.x1 + (ln.x2 - ln.x1) / 2) + 0.5;
              return <path key={k} d={`M${ln.x1} ${ln.y1 + 0.5} H${mx} V${ln.y2 + 0.5} H${ln.x2}`} className={on ? 'on' : undefined} />;
            })}
          </svg>
          {t.seeded && !L.mirrored ? (() => {
            // Conference labels at the top of each group in the widest round.
            const S = bv.rounds.map((r) => Math.max(r.slots, r.games.length)); let sp = 0; S.forEach((n, i) => { if (n === Math.max(...S)) sp = i; });
            const per = S[sp] / t.seeded.length;
            // Each half is labeled by the conference most of its teams play in (when known), not just by position.
            const nameOf = (gi) => {
              if (!b.groups) return t.seeded[gi];
              const n = new Map();
              L.cols[sp].items.slice(gi * per, (gi + 1) * per).forEach((it) => [it.g?.away, it.g?.home].forEach((tm) => { const k = tm && b.groups[tm.abbr]; if (k) n.set(k, (n.get(k) || 0) + 1); }));
              return [...n.entries()].sort((a, b2) => b2[1] - a[1])[0]?.[0] || t.seeded[gi];
            };
            return t.seeded.map((grp, gi) => { const it = L.cols[sp].items[gi * per]; return it && nameOf(gi) ? <div key={gi} className="bkgrp" style={{ left: L.cols[sp].x, top: Y0 + it.c - L.boxH / 2 - d.label - 2 }}>{nameOf(gi)}</div> : null; });
          })() : null}
          {L.cols.map((c, i) => c.items.map((it, k) => (
            <Match key={i + ':' + k} g={it.g} adv={it.adv} multi={roundDays(c.r).length > 1} mir={!!L.right?.has(it)} x={it.x ?? c.x} y={Y0 + it.c - d.rh - 1} w={d.colW} label={d.label} on={!!(it.g && path.has(it.g.id))} follow={shown} champ={i === lastCol ? b.champion : null} />
          )))}
         </div>
        </div>
      </div>
      {view && (L.width * z > view.sw + 4 || (L.height + Y0) * z > view.h * z + 4 || z < 0.999) ? (
        createPortal(<div className="bkmapdock"><MiniMap L={L} Y0={Y0} rh={d.rh} colW={d.colW} view={view} path={path} onGo={goTo} zoomed={z < 0.999} small={L.width * z <= view.sw + 4 && (L.height + Y0) <= view.h + 4}
          onZoom={() => { const el = scroller.current, v = view; const nz = zr.current < 0.999 ? 1 : minZ(); const cx = v.sw / 2, r = el.getBoundingClientRect(); zoomTo(nz, v.x + v.w / 2, v.y + v.h / 2, r.left + cx, (v.top + v.bot) / 2); setZ(nz); }} /></div>, document.body)
      ) : null}
      {embedded ? null : <Stamp at={q.updatedAt} live={live} />}
    </div>
  );
}

// Where you are in the bracket, like a game's minimap: every box in its spot, live ones pink, your team's path gold, and a
// frame around what's on screen. Tap or drag it to go there; the button zooms all the way out or back in.
function MiniMap({ L, Y0, rh, colW, view, path, onGo, onZoom, zoomed, small }) {
  const W = 124, H = Math.min(110, Math.max(44, (L.height + Y0) * (W / L.width)));
  const mx = W / L.width, my = H / (L.height + Y0);
  const go = (e) => { const r = e.currentTarget.getBoundingClientRect(); onGo((e.clientX - r.left) / mx, (e.clientY - r.top) / my); };
  return (
    <div className={'bkmap' + (small ? ' small' : '')}>
      {small ? null : <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ touchAction: 'none', display: 'block' }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); go(e); }} onPointerMove={(e) => { if (e.buttons || e.pointerType === 'touch') go(e); }}>
        {L.lines.map((ln, k) => { const mxx = (ln.x1 + (ln.x2 - ln.x1) / 2) * mx; return <path key={k} d={`M${ln.x1 * mx} ${(Y0 + ln.y1) * my} H${mxx} V${(Y0 + ln.y2) * my} H${ln.x2 * mx}`} stroke="var(--line3)" strokeWidth=".7" fill="none" />; })}
        {L.cols.map((c, i) => c.items.map((it, k) => {
          const g = it.g, hot = g?.state === 'live', on = g && path.has(g.id);
          return <rect key={i + ':' + k} x={(it.x ?? c.x) * mx} y={(Y0 + it.c - rh) * my} width={Math.max(2, colW * mx)} height={Math.max(2, rh * 2 * my)} rx="1"
            fill={hot ? 'var(--pink)' : on ? 'var(--yellow)' : g ? 'var(--soft)' : 'var(--line3)'} opacity={hot || on ? 1 : g?.state === 'final' ? 0.45 : 0.7} />;
        }))}
        <rect x={Math.max(0, view.x * mx)} y={Math.max(0, view.y * my)} width={Math.min(W, view.w * mx)} height={Math.max(4, Math.min(H, view.h * my))} rx="2" fill="rgba(255,190,46,.12)" stroke="var(--yellow)" strokeWidth="1.4" />
      </svg>}
      <button type="button" className="bkmapz" onClick={onZoom} aria-label={zoomed ? 'Zoom back in' : 'Zoom out to the whole bracket'}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5 L14 14 M5 7 H9" />{zoomed ? <path d="M7 5 V9" /> : null}</svg>
      </button>
    </div>
  );
}

// A team name that steps its size down to fit its box before it ever cuts off.
function FitName({ children, className = 'nm' }) {
  const ref = useRef(null);
  const [fs, setFs] = useState(null);
  useLayoutEffect(() => { setFs(null); }, [children]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const base = parseFloat(getComputedStyle(el).fontSize);
    const cur = fs ?? base;
    if (el.scrollWidth > el.clientWidth + 0.5 && cur > 10) setFs(Math.max(10, cur - 0.5));
  });
  return <span ref={ref} className={className} style={fs ? { fontSize: fs } : undefined}>{children}</span>;
}

function Match({ g, adv, multi, x, y, w, label, on, follow, champ, mir }) {
  const style = { left: x, top: y, width: w };
  if (!g || (!realTeam(g.away) && !realTeam(g.home))) {
    const row = (tm) => (tm ? (
      <span className={'bkr' + (follow && tm.id === follow ? ' me' : '')}>
        <i style={{ background: liveColor(tm) }} />
        {tm.seed ? <b className="sd">{tm.seed}</b> : null}
        <FitName className="nm adv">{tm.name}</FitName>
      </span>
    ) : <span className="bkr"><span className="nm">TBD</span></span>);
    return (
      <div className={'bkm tbd' + (adv && adv[0] && adv[1] ? ' set' : '')} style={style} aria-label={adv ? `${adv[0]?.name || 'TBD'} vs ${adv[1]?.name || 'TBD'}, not scheduled yet` : 'Matchup not set yet'}>
        {row(adv?.[0])}{row(adv?.[1])}
      </div>
    );
  }
  const w0 = g.series ? [g.away, g.home].find((x) => x.winner) || null : winnerOf(g);
  // A series shows games won; between games it says which game is next and when.
  const pre = (g.state === 'pre' || g.state === 'off') && !(g.series && (+g.away.score || +g.home.score));
  const nextNo = g.series ? g.series.games.filter((x) => x.state === 'final').length + 1 : 0;
  const liveG = g.series ? g.series.games.find((x) => x.state === 'live') : null;
  const lab = g.state === 'live' ? (g.series ? `G${nextNo} · ` : '') + shortStatus(statusLabel(g)) + (liveG ? ` · ${liveG.away.abbr} ${liveG.away.score}-${liveG.home.score} ${liveG.home.abbr}` : '')
    : g.state === 'pre' || g.state === 'off'
      ? (g.series ? `G${nextNo} · ${dayOf(g.date)} · ` + (g.tbd ? '' : fmtTime(g.date))
        : g.dayTbd ? '' // a matchup filled in before ESPN says which slot (day and time) it plays in
        : multi ? `${new Date(g.date).toLocaleDateString([], { weekday: 'short' })}${g.tbd ? '' : ' ' + fmtTime(g.date)}` // the header has the range
        : g.tbd ? '' : fmtTime(g.date)) // one day: the header has the date
      : '';
  const row = (tm) => {
    const ok = realTeam(tm), lose = w0 && w0.id !== tm.id;
    return (
      <span className={'bkr' + (lose ? ' lose' : '') + (follow && tm.id === follow ? ' me' : '')}>
        <i style={{ background: ok ? liveColor(tm) : 'transparent' }} />
        {ok && tm.seed ? <b className="sd">{tm.seed}</b> : null}
        <FitName>{ok ? tm.name : 'TBD'}</FitName>
        {champ && champ.id === tm.id ? <Trophy size={12} /> : null}
        {g.series && ok ? (
          <span className="pips" aria-label={`${tm.score} ${+tm.score === 1 ? 'win' : 'wins'} in the series`}>
            {Array.from({ length: Math.ceil(g.series.bestOf / 2) }, (_, k) => <i key={k} className={k < +tm.score ? 'on' : undefined} />)}
          </span>
        ) : <span className="sc">{pre || !ok ? '' : tm.score}</span>}
      </span>
    );
  };
  return (
    <button className={'bkm' + (on ? ' on' : '') + (g.state === 'live' ? ' live' : '')} style={style} onClick={() => go(`game/${g.lg}/${g.open || g.id}`)}
      aria-label={`${g.away.name} ${pre ? 'at' : g.away.score + ','} ${g.home.name}${pre ? '' : ' ' + g.home.score}`}>
      {lab ? <span className={'bkl' + (g.state === 'live' ? ' lv' : '')}>{g.state === 'live' ? <span className="dot" aria-hidden="true" /> : null}{lab}</span> : null}
      {row(g.away)}{row(g.home)}
    </button>
  );
}
