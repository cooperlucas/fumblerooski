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

// A card built from ordinary page elements (bars, numbers): drawn whole, as it looks on screen.
async function htmlImage(el, scale, skip) {
  const { toCanvas } = await import('html-to-image');
  // Let bars finish growing in first (endless ones, like a live dot's pulse, don't count).
  const anims = el.getAnimations?.({ subtree: true }).filter((a) => a.effect?.getTiming?.().iterations !== Infinity) || [];
  await Promise.race([Promise.all(anims.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 2000))]);
  const bg = getComputedStyle(el).backgroundColor;
  const opts = { pixelRatio: scale, backgroundColor: bg, filter: (n) => n !== skip, cacheBust: false, style: { margin: '0' } }; // no margin, or the card slides down and loses its bottom edge
  await toCanvas(el, opts); // Safari draws a first pass without the web fonts; the second one has them
  const c = await toCanvas(el, opts);
  return { im: c, w: c.width, h: c.height };
}

// The picture: a dark card with the title on top, the chart, and the app's name underneath.
export async function chartPng(node, { title = '', sub = '' } = {}, skip) {
  const S = 3, pad = 14 * S, { im, w, h } = node instanceof SVGElement ? await svgImage(node, S) : await htmlImage(node, S, skip);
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
