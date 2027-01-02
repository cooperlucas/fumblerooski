// Link-preview pictures (1200x630) for shared game, team and player links, drawn as SVG and turned into a PNG by the worker.
// Pure functions: facts in, SVG text out. Fonts are worker/fonts (Archivo cuts, renamed), sized with worker/fontmetrics.js.
import { WIDTHS } from './fontmetrics.js';
import { MASCOT } from './mascot.js';

export const W = 1200, H = 630;
const BG = '#15100C', INK = '#F8F2E7', DIM = '#9C9084', FAINT = '#2A211B', GOLD = '#F5C04A', LIVE = '#FF4A3D';
const F = { display: 'RooskiDisplay', bold: 'RooskiBold', text: 'RooskiText' };

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// How wide a line of text is at a size, in pixels.
export function textWidth(s, font, size) {
  const w = WIDTHS[font] || WIDTHS.RooskiBold;
  let t = 0; for (const ch of String(s)) t += w[ch] ?? w.M ?? 700;
  return (t * size) / 1000;
}
// The biggest size (up to max) at which the text fits the width; below min it's cut with an ellipsis.
export function fit(s, font, maxW, max, min = Math.round(max * 0.55)) {
  let size = max, text = String(s ?? '');
  const need = textWidth(text, font, max);
  if (need > maxW) size = Math.max(min, Math.floor((max * maxW) / need));
  while (text.length > 1 && textWidth(text, font, size) > maxW) text = text.slice(0, -2).trimEnd() + '…';
  return { text, size };
}
const txt = (x, y, s, font, size, fill, anchor = 'start', extra = '') =>
  `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" fill="${fill}" text-anchor="${anchor}"${extra}>${esc(s)}</text>`;
const fitTxt = (x, y, s, font, maxW, max, fill, anchor = 'start', min) => { const f = fit(s, font, maxW, max, min); return txt(x, y, f.text, font, f.size, fill, anchor); };

// A team color that shows up on the dark paper: the alternate when the main one is near black, lifted if both are dark.
const lum = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return 0; const n = parseInt(m[1], 16); const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
export function glow(main, alt) {
  const a = `#${String(main || '').replace('#', '')}`, b = `#${String(alt || '').replace('#', '')}`;
  let c = /^#[0-9a-f]{6}$/i.test(a) ? a : '#5A6B7D';
  if (lum(c) < 0.03 && /^#[0-9a-f]{6}$/i.test(b) && lum(b) > lum(c) && lum(b) < 0.85) c = b;
  if (lum(c) < 0.03) c = '#4A5A6E';
  return c;
}
const img = (href, x, y, w, h) => (href ? `<image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet" href="${href}" xlink:href="${href}"/>` : '');

// Shared frame: paper, a colored wash per side, the brand stripe along the top and the footer with the mascot.
function frame(body, { washes = [], league = '', leagueColor = GOLD, foot = '' } = {}) {
  const defs = washes.map((w, i) => `<radialGradient id="wash${i}" cx="${w.cx / W}" cy="${w.cy / H}" r="${w.r / W}" gradientUnits="objectBoundingBox" fx="${w.cx / W}" fy="${w.cy / H}"><stop offset="0" stop-color="${w.color}" stop-opacity="0.62"/><stop offset="0.55" stop-color="${w.color}" stop-opacity="0.2"/><stop offset="1" stop-color="${w.color}" stop-opacity="0"/></radialGradient>`).join('');
  const washRects = washes.map((w, i) => `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#wash${i})"/>`).join('');
  const mark = 'FUMBLEROOSKI', markSize = 30, markW = textWidth(mark, F.display, markSize);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>${defs}</defs>
<rect width="${W}" height="${H}" fill="${BG}"/>${washRects}
<rect x="0" y="0" width="${W}" height="8" fill="#22D3D6"/><rect x="0" y="14" width="${W}" height="4" fill="${INK}" opacity="0.85"/><rect x="0" y="24" width="${W}" height="4" fill="#8B5CF6"/>
${league ? txt(60, 86, league.toUpperCase(), F.display, 26, leagueColor, 'start', ' letter-spacing="1.5"') : ''}
${body}
<rect x="0" y="${H - 92}" width="${W}" height="92" fill="${BG}" opacity="0.72"/>
<rect x="60" y="${H - 92}" width="${W - 120}" height="2" fill="${FAINT}"/>
${foot ? fitTxt(60, H - 36, foot, F.text, W - 120 - markW - 120, 26, DIM) : ''}
<svg x="${W - 60 - markW - 76}" y="${H - 72}" width="64" height="50" viewBox="0 0 64 50">${MASCOT}</svg>
${txt(W - 60, H - 34, mark, F.display, markSize, INK, 'end', ' letter-spacing="0.5"')}
</svg>`;
}

// game: { league, leagueColor, state: 'pre'|'in'|'post', status, note, away, home } with sides
// { name, abbr, rank, record, score, winner, color, alt, logo (data URI) }.
export function gameSvg(g) {
  const sides = [['away', 215], ['home', 985]];
  let body = '';
  const washes = sides.map(([k, cx]) => ({ cx, cy: 260, r: 520, color: glow(g[k].color, g[k].alt) }));
  for (const [k, cx] of sides) {
    const t = g[k];
    body += img(t.logo, cx - 110, 140, 220, 220);
    if (!t.logo) body += txt(cx, 290, t.abbr || '', F.display, 90, INK, 'middle');
    const rank = t.rank ? `#${t.rank} ` : '';
    const nameFit = fit(t.name, F.bold, 360 - textWidth(rank, F.bold, 40), 44, 26);
    body += `<text x="${cx}" y="432" font-family="${F.bold}" font-size="${nameFit.size}" fill="${INK}" text-anchor="middle">${rank ? `<tspan fill="${GOLD}">${esc(rank)}</tspan>` : ''}${esc(nameFit.text)}</text>`;
    if (t.record) body += txt(cx, 474, t.record, F.text, 28, DIM, 'middle');
  }
  if (g.state === 'pre') {
    body += txt(600, 282, g.neutral ? 'VS' : 'AT', F.display, 64, DIM, 'middle');
    // Day on one line, kickoff time under it.
    String(g.status || '').split(' · ').slice(0, 2).forEach((line, i) => { body += fitTxt(600, 346 + i * 42, line, F.bold, 300, 34, i ? INK : GOLD, 'middle', 20); });
  } else {
    const a = String(g.away.score ?? ''), h = String(g.home.score ?? '');
    // The two scores hug a dash in the middle, each with room up to its logo.
    const size = Math.min(150, fit(a.length >= h.length ? a : h, F.display, 195, 150, 70).size);
    const col = (t) => (g.state === 'post' && !t.winner && (g.away.winner || g.home.winner) ? DIM : INK);
    body += txt(562, 300, a, F.display, size, col(g.away), 'end');
    body += txt(638, 300, h, F.display, size, col(g.home), 'start');
    body += `<rect x="586" y="${300 - size * 0.4}" width="28" height="9" rx="4" fill="${DIM}"/>`;
    const live = g.state === 'in';
    const st = fit(String(g.status || '').toUpperCase(), F.display, 330, 32, 20);
    const stW = textWidth(st.text, F.display, st.size) + (live ? 26 : 0);
    if (live) body += `<circle cx="${600 - stW / 2 + 8}" cy="${370 - st.size * 0.35}" r="8" fill="${LIVE}"/>`;
    body += txt(600 + (live ? 13 : 0), 370, st.text, F.display, st.size, live ? INK : GOLD, 'middle');
  }
  return frame(body, { washes, league: g.league, leagueColor: g.leagueColor, foot: g.note });
}

// team: { league, leagueColor, first, second, record, standing, next, color, alt, logo }
export function teamSvg(t) {
  const c = glow(t.color, t.alt);
  let body = img(t.logo, 60, 130, 330, 330);
  if (!t.logo) body += txt(225, 330, t.abbr || '', F.display, 110, INK, 'middle');
  const x = 450, maxW = W - x - 60;
  let y = 210;
  const one = fit(t.first, F.display, maxW, 92, 48);
  body += txt(x, y, one.text, F.display, one.size, INK); y += 62;
  if (t.second) { body += fitTxt(x, y, t.second, F.bold, maxW, 48, INK); y += 80; } else y += 24;
  if (t.record) {
    const rec = t.record, rs = 52, rw = textWidth(rec, F.display, rs);
    body += txt(x, y, rec, F.display, rs, GOLD);
    if (t.standing) body += fitTxt(x + rw + 24, y - 4, t.standing, F.text, maxW - rw - 24, 32, INK);
    y += 64;
  } else if (t.standing) { body += fitTxt(x, y, t.standing, F.text, maxW, 32, INK); y += 56; }
  if (t.next) body += fitTxt(x, y, t.next, F.text, maxW, 28, DIM);
  return frame(body, { washes: [{ cx: 225, cy: 295, r: 560, color: c }], league: t.league, leagueColor: t.leagueColor, foot: t.foot });
}

// player: { league, leagueColor, name, line, team, color, alt, photo, logo }
export function playerSvg(p) {
  const c = glow(p.color, p.alt);
  let body = '';
  if (p.photo) body += `<clipPath id="ph"><rect x="40" y="110" width="380" height="428"/></clipPath><g clip-path="url(#ph)">${img(p.photo, 20, 150, 420, 388)}</g>`;
  else if (p.logo) body += img(p.logo, 80, 150, 300, 300);
  else body += txt(230, 380, String(p.name || '').split(' ').map((w) => w[0] || '').join('').slice(0, 3).toUpperCase(), F.display, 140, INK, 'middle');
  if (p.photo && p.logo) body += img(p.logo, 330, 118, 84, 84);
  const x = 470, maxW = W - x - 60;
  const parts = String(p.name || '').split(' ');
  const first = parts.length > 1 ? parts.slice(0, -1).join(' ') : '', last = parts[parts.length - 1] || '';
  let y = 230;
  if (first) { body += fitTxt(x, y - 74, first, F.bold, maxW, 48, INK); }
  const l = fit(last.toUpperCase(), F.display, maxW, 96, 48);
  body += txt(x, y, l.text, F.display, l.size, INK); y += 66;
  if (p.line) { body += fitTxt(x, y, p.line, F.bold, maxW, 34, GOLD); y += 52; }
  if (p.team) body += fitTxt(x, y, p.team, F.text, maxW, 30, DIM);
  return frame(body, { washes: [{ cx: 230, cy: 330, r: 560, color: c }], league: p.league, leagueColor: p.leagueColor, foot: p.foot });
}

// tv: { label, rows: [{ time, net, league, leagueColor, state, neutral, away, home }], more }
export function tvSvg(t) {
  let body = txt(W - 60, 86, `${t.label.toUpperCase()} · ET`, F.display, 26, INK, 'end', ' letter-spacing="1"');
  const rows = t.rows.slice(0, 7), top = 112, rh = 58;
  rows.forEach((r, i) => {
    const y = top + i * rh, mid = y + rh / 2;
    if (i % 2 === 0) body += `<rect x="40" y="${y}" width="${W - 80}" height="${rh - 4}" rx="12" fill="#FFFFFF" opacity="0.04"/>`;
    const live = r.state === 'in';
    body += txt(60, mid + 10, r.time, F.bold, 26, live ? LIVE : r.state === 'post' ? DIM : GOLD);
    // Network tag
    const nf = fit(r.net, F.display, 118, 22, 14);
    body += `<rect x="210" y="${mid - 19}" width="134" height="38" rx="9" fill="#2B2119" stroke="#47382A" stroke-width="2"/>`;
    body += txt(277, mid + 8, nf.text, F.display, nf.size, INK, 'middle');
    // Teams: a color chip and the name, away at home
    let x = 372;
    const team = (s, maxW) => {
      const c = glow(s.color, s.alt);
      body += `<rect x="${x}" y="${mid - 15}" width="12" height="30" rx="4" fill="${c}"/>`;
      x += 24;
      const rank = s.rank ? `${s.rank} ` : '';
      const rw = rank ? textWidth(rank, F.bold, 20) : 0;
      if (rank) body += txt(x, mid + 8, rank, F.bold, 20, GOLD);
      const f = fit(s.name, F.bold, maxW - rw, 30, 18);
      body += txt(x + rw, mid + 10, f.text, F.bold, f.size, INK);
      x += rw + textWidth(f.text, F.bold, f.size) + 14;
    };
    team(r.away, 300);
    body += txt(x, mid + 8, r.neutral ? 'vs' : 'at', F.text, 22, DIM); x += 36;
    team(r.home, 300);
    body += txt(W - 60, mid + 8, r.league, F.display, 18, r.leagueColor || GOLD, 'end');
  });
  if (!rows.length) body += txt(W / 2, 320, 'TV GUIDE', F.display, 80, INK, 'middle');
  return frame(body, { league: 'Sports on TV', leagueColor: GOLD, foot: t.more ? `+ ${t.more} more games on national TV, by network and time` : 'Every game by network and time' });
}

// The full board: every national TV game of the day on a network-by-time grid, like a cable listings page.
// grid: { label, games: [{ t, lg, league, leagueColor, net, state, neutral, away, home }] }
const RUN = { cfb: 210, nfl: 195, nba: 150, wnba: 120, ncaam: 120, ncaaw: 120, nhl: 150, mlb: 180, epl: 115, mls: 115 };
const NET_ORDER = ['ABC', 'CBS', 'FOX', 'NBC', 'ESPN', 'ESPN2', 'ESPNU', 'ESPNEWS', 'FS1', 'FS2', 'TNT', 'TBS', 'truTV', 'BTN', 'SECN', 'ACCN', 'CBSSN', 'NFL Net', 'NBA TV', 'NHL Net', 'MLB Net', 'USA', 'CW', 'ION'];
const etTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
export function tvGridSvg(grid, now = Date.now(), favs = new Set()) {
  const SLOT = 64, LAB = 150, PAD = 40, LANEH = 66, HEAD = 146, TIMES = 44, FOOT = 104;
  const items = (grid.games || []).map((g) => {
    let stop = g.t + (RUN[g.lg] || 150) * 60000;
    if (g.state === 'in') stop = Math.max(stop, now + 15 * 60000);
    return { ...g, stop };
  }).sort((a, b) => a.t - b.t);
  if (!items.length) return tvSvg({ label: grid.label, rows: [], more: 0 });
  const t0 = Math.floor(Math.min(...items.map((x) => x.t)) / 1800000) * 1800000;
  const t1 = Math.ceil(Math.max(...items.map((x) => x.stop)) / 1800000) * 1800000;
  const px = SLOT / 30 / 60000; // pixels per millisecond
  const byNet = new Map();
  for (const x of items) { if (!byNet.has(x.net)) byNet.set(x.net, []); byNet.get(x.net).push(x); }
  const rank = (n) => { const i = NET_ORDER.findIndex((o) => o.toLowerCase() === n.toLowerCase()); return i < 0 ? 500 : i; };
  const rows = [...byNet.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1].length - a[1].length).map(([net, list]) => {
    const ends = [];
    for (const x of list) { let l = ends.findIndex((e) => e <= x.t); if (l < 0) { l = ends.length; ends.push(0); } ends[l] = x.stop; x.lane = l; }
    return { net, list, lanes: ends.length };
  });
  const gridW = ((t1 - t0) * px), w = Math.round(PAD * 2 + LAB + gridW);
  const rowsH = rows.reduce((n, r) => n + r.lanes * LANEH + 8, 0);
  const h = HEAD + TIMES + rowsH + FOOT;
  const gx = PAD + LAB, gy = HEAD + TIMES;
  let o = '';
  // Half-hour columns and their times
  for (let s = t0, i = 0; s < t1; s += 1800000, i++) {
    const x = gx + (s - t0) * px;
    o += `<rect x="${x}" y="${HEAD}" width="1" height="${TIMES + rowsH}" fill="${FAINT}"/>`;
    const [hm, ap] = etTime.format(new Date(s)).split(' ');
    o += txt(x + 7, HEAD + 17, hm, F.bold, 17, INK) + txt(x + 7, HEAD + 34, ap || '', F.bold, 12, DIM);
  }
  o += `<rect x="${PAD}" y="${HEAD + TIMES - 2}" width="${LAB + gridW}" height="2" fill="${FAINT}"/>`;
  let y = gy;
  rows.forEach((r, ri) => {
    const rh = r.lanes * LANEH + 8;
    if (ri % 2 === 0) o += `<rect x="${gx}" y="${y}" width="${gridW}" height="${rh}" fill="#FFFFFF" opacity="0.025"/>`;
    o += `<rect x="${PAD}" y="${y + 3}" width="${LAB - 10}" height="${rh - 6}" rx="10" fill="#211912"/>`;
    const nf = fit(r.net, F.display, LAB - 30, 26, 14);
    o += txt(PAD + (LAB - 10) / 2, y + rh / 2 + nf.size * 0.36, nf.text, F.display, nf.size, INK, 'middle');
    for (const x of r.list) {
      const bx = gx + (x.t - t0) * px + 2, bw = Math.max(20, (x.stop - x.t) * px - 4), by = y + 4 + x.lane * LANEH, bh = LANEH - 6;
      const half = bh / 2, id = `b${ri}_${x.lane}_${Math.round(bx)}`;
      const ac = glow(x.away.color, x.away.alt), hc = glow(x.home.color, x.home.alt);
      const done = x.state === 'post';
      const fav = (s) => !!s.id && favs.has(`${x.lg}:${s.id}`);
      const mine = fav(x.away) || fav(x.home);
      o += `<clipPath id="${id}"><rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="9"/></clipPath><g clip-path="url(#${id})"${done ? ' opacity="0.72"' : ''}>`;
      o += `<rect x="${bx}" y="${by}" width="${bw}" height="${half}" fill="${ac}"/><rect x="${bx}" y="${by + half}" width="${bw}" height="${half}" fill="${hc}"/>`;
      o += `<rect x="${bx}" y="${by}" width="6" height="${bh}" fill="${x.leagueColor || GOLD}"/>`;
      const line = (s, top, word) => {
        const c = top ? ac : hc, ink = lum(c) > 0.33 ? '#0C1124' : '#FFFFFF';
        let tx = bx + 14; const base = by + (top ? 0 : half) + half / 2 + 7;
        const sc = x.state === 'pre' ? '' : String(s.score ?? '');
        const scW = sc ? textWidth(sc, F.display, 20) + 12 : 0;
        if (word) { o += txt(tx, base - 1, word, F.text, 13, ink, 'start', ' opacity="0.8"'); tx += textWidth(word, F.text, 13) + 6; }
        if (fav(s)) { o += `<path transform="translate(${tx} ${base - 16}) scale(0.75)" d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" fill="${GOLD}" stroke="#0C1124" stroke-width="1.6" stroke-linejoin="round"/>`; tx += 22; }
        if (s.rank) { const rw = textWidth(String(s.rank), F.bold, 14) + 8; o += `<rect x="${tx}" y="${base - 15}" width="${rw}" height="19" rx="4" fill="#0C1124" opacity="0.6"/>`; o += txt(tx + rw / 2, base - 1, String(s.rank), F.bold, 14, GOLD, 'middle'); tx += rw + 6; }
        const room = bx + bw - 10 - scW - tx;
        if (room > 14) { const nm = textWidth(s.name, F.bold, 19) <= room ? s.name : s.abbr || s.name; o += fitTxt(tx, base, nm, F.bold, room, 19, ink, 'start', 12); }
        if (sc) o += txt(bx + bw - 10, base + 1, sc, F.display, 20, ink, 'end');
      };
      line(x.away, true);
      line(x.home, false, x.neutral ? 'vs' : 'at');
      o += '</g>';
      if (mine) o += `<rect x="${bx - 1}" y="${by - 1}" width="${bw + 2}" height="${bh + 2}" rx="10" fill="none" stroke="${GOLD}" stroke-width="3"/>`;
      if (x.state === 'in') o += `<circle cx="${bx + bw - 8}" cy="${by + 8}" r="5" fill="${LIVE}" stroke="#15100C" stroke-width="2"/>`;
    }
    y += rh;
  });
  // A now line while the day is on
  if (now > t0 && now < t1) { const nx = gx + (now - t0) * px; o += `<rect x="${nx - 1.5}" y="${gy}" width="3" height="${rowsH}" fill="${LIVE}"/>`; }
  const mark = 'FUMBLEROOSKI', markW = textWidth(mark, F.display, 34);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="${w}" height="${h}" fill="${BG}"/>
<rect x="0" y="0" width="${w}" height="8" fill="#22D3D6"/><rect x="0" y="14" width="${w}" height="4" fill="${INK}" opacity="0.85"/><rect x="0" y="24" width="${w}" height="4" fill="#8B5CF6"/>
${txt(PAD, 100, 'SPORTS ON TV', F.display, 44, GOLD, 'start', ' letter-spacing="1"')}
${txt(w - PAD, 100, `${String(grid.label || '').toUpperCase()} · ALL TIMES ET`, F.display, 30, INK, 'end', ' letter-spacing="1"')}
${o}
<rect x="${PAD}" y="${h - FOOT + 22}" width="${w - PAD * 2}" height="2" fill="${FAINT}"/>
${txt(PAD, h - 34, `${items.length} games on national TV · fumblerooski.app/tv`, F.text, 26, DIM)}
<svg x="${w - PAD - markW - 88}" y="${h - 78}" width="74" height="58" viewBox="0 0 64 50">${MASCOT}</svg>
${txt(w - PAD, h - 32, mark, F.display, 34, INK, 'end', ' letter-spacing="0.5"')}
</svg>`;
}
