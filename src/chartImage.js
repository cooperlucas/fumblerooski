// Turn a chart on screen (its SVG, or a card of plain elements) into a PNG with a small caption, for the press-and-hold image menu. The SVG's look mostly comes from CSS (classes, theme variables), which a standalone
// image doesn't have, so each element's computed paint and type are written onto the copy first.
const PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity',
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'letter-spacing', 'text-anchor', 'dominant-baseline', 'paint-order', 'visibility', 'display'];

function inline(live, copy) {
  const cs = getComputedStyle(live);
  copy.setAttribute('style', PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(';'));
  copy.removeAttribute('class');
  for (let i = 0; i < live.children.length; i++) if (copy.children[i]) inline(live.children[i], copy.children[i]);
}

function svgImage(svg, scale) {
  const box = svg.getBoundingClientRect();
  const copy = svg.cloneNode(true);
  inline(svg, copy);
  const w = Math.round(box.width * scale), h = Math.round(box.height * scale);
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', w); copy.setAttribute('height', h);
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(copy));
  return new Promise((ok, no) => { const im = new Image(); im.onload = () => ok({ im, w, h }); im.onerror = no; im.src = url; });
}

// Text that sits on one line on screen stays on one line in the picture. The picture copies each box's size from the screen,
// and Safari measures the drawn text a hair wider, so a label that just fit ("Total yards") would wrap and run into the bar under it.
// Setting nowrap on text that's already one line changes nothing on screen; it's put back afterwards anyway.
function keepLines(root) {
  const rng = document.createRange(), set = [];
  root.querySelectorAll('*').forEach((n) => {
    if (!n.style || n.style.whiteSpace || ![...n.childNodes].some((t) => t.nodeType === 3 && t.textContent.trim())) return;
    rng.selectNodeContents(n);
    const rs = [...rng.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rs.length) return;
    const minH = Math.min(...rs.map((r) => r.height)), top = Math.min(...rs.map((r) => r.top));
    if (rs.every((r) => r.top - top < minH * 0.6)) { n.style.whiteSpace = 'nowrap'; set.push(n); } // a second line starts a full line lower
  });
  return () => set.forEach((n) => { n.style.whiteSpace = ''; });
}

// A card built from ordinary page elements (bars, numbers): drawn whole, as it looks on screen.
async function htmlImage(el, scale, skip) {
  const { toCanvas } = await import('html-to-image');
  // Let bars finish growing in first (endless ones, like a live dot's pulse, don't count).
  const anims = el.getAnimations?.({ subtree: true }).filter((a) => a.effect?.getTiming?.().iterations !== Infinity) || [];
  await Promise.race([Promise.all(anims.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 2000))]);
  const opts = { pixelRatio: scale, filter: (n) => n !== skip, cacheBust: false, style: { margin: '0' } }; // no margin, or the card slides down and loses its bottom edge; no fill, so the card's rounded corners show the frame behind them
  const undo = keepLines(el);
  try {
    await toCanvas(el, opts); // Safari draws a first pass without the web fonts; the second one has them
    const c = await toCanvas(el, opts);
    return { im: c, w: c.width, h: c.height };
  } finally { undo(); }
}

// The picture: a dark card with the title on top, the chart, and the app's name underneath.
export async function chartPng(node, caption = {}, skip) {
  const S = 3, { im, w, h } = node instanceof SVGElement ? await svgImage(node, S) : await htmlImage(node, S, skip);
  return framed(im, w, h, caption, S);
}

// Any card in the app (tables, lists, charts), as it would look with room for all of it: a copy is laid out off screen
// with its sideways scrollers opened up to full width, pinned duplicate headers dropped, the hidden ones shown, and
// nothing animating, then drawn.
export async function cardPng(card, caption = {}) {
  const S = 3;
  const copy = card.cloneNode(true);
  // Pinned (sticky) headers go back in their place: there's no page scrolling under them in a picture.
  const liveAll = card.querySelectorAll('*'), copyAll = copy.querySelectorAll('*');
  liveAll.forEach((n, i) => { if (getComputedStyle(n).position === 'sticky' && copyAll[i]) { copyAll[i].style.position = 'static'; copyAll[i].style.top = 'auto'; } });
  copy.querySelectorAll('.holdimg, .fhead, .bkmapdock').forEach((n) => n.remove());
  copy.querySelectorAll('thead.ghost').forEach((n) => { n.style.visibility = 'visible'; });
  [copy, ...copy.querySelectorAll('*')].forEach((n) => { if (n.style) { n.style.animation = 'none'; n.style.transition = 'none'; } });
  // Open up the scrollers: the copy grows as wide as its widest table (but never narrower than the card).
  const live = [...card.querySelectorAll('*')].filter((n) => n.scrollWidth > n.clientWidth + 2 && /auto|scroll|hidden|clip/.test(getComputedStyle(n).overflowX));
  const extra = live.reduce((m, n) => Math.max(m, n.scrollWidth - n.clientWidth), 0);
  copy.querySelectorAll('*').forEach((n) => { const o = n.style; if (o && n.matches('.pbox, .tswrap, .scrollx, [class*="scroll"]')) { o.overflow = 'visible'; o.marginTop = '0'; } });
  copy.querySelectorAll('.pbox').forEach((n) => { n.style.marginTop = '0'; });
  copy.style.margin = '0';
  copy.style.width = card.offsetWidth + extra + 'px';
  copy.style.maxWidth = 'none';
  copy.style.overflow = 'visible';
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-20000px;top:0;pointer-events:none;';
  card.parentNode.insertBefore(holder, card); // same spot in the page, so the same styles apply
  holder.appendChild(copy);
  try {
    const { im, w, h } = await htmlImage(copy, S);
    return framed(im, w, h, caption, S);
  } finally { holder.remove(); }
}

function framed(im, w, h, { title = '', sub = '' } = {}, S = 3) {
  const pad = 14 * S;
  const body = getComputedStyle(document.body), font = body.fontFamily;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--yellow').trim() || '#FFBE2E';
  const head = title ? (sub ? 46 : 30) * S : 0, foot = 22 * S;
  const c = document.createElement('canvas');
  c.width = w + pad * 2; c.height = h + pad * 2 + head + foot;
  const x = c.getContext('2d');
  x.fillStyle = body.backgroundColor || '#1A1411'; x.fillRect(0, 0, c.width, c.height); // the app's own theme, light or dark
  x.textBaseline = 'top';
  if (title) { x.fillStyle = body.color || '#F5EBDD'; x.font = `italic 900 ${17 * S}px ${font}`; x.fillText(title, pad, pad); }
  if (sub) { x.globalAlpha = 0.6; x.fillStyle = body.color || '#A8998A'; x.font = `700 ${12 * S}px ${font}`; x.fillText(sub, pad, pad + 23 * S); x.globalAlpha = 1; }
  x.drawImage(im, pad, pad + head, w, h);
  x.fillStyle = accent; x.font = `italic 900 ${11 * S}px ${font}`; x.textAlign = 'right';
  x.fillText('fumblerooski.app', c.width - pad, pad + head + h + 8 * S);
  return new Promise((ok) => c.toBlob(ok, 'image/png'));
}
