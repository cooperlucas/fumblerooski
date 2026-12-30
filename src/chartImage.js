// Turn a chart on screen (its SVG) into a PNG with a small caption, for the press-and-hold image menu. The SVG's look mostly comes from CSS (classes, theme variables), which a standalone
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

// The picture: a dark card with the title on top, the chart, and the app's name underneath.
export async function chartPng(svg, { title = '', sub = '' } = {}) {
  const S = 3, pad = 14 * S, { im, w, h } = await svgImage(svg, S);
  const font = getComputedStyle(document.body).fontFamily;
  const head = title ? (sub ? 46 : 30) * S : 0, foot = 22 * S;
  const c = document.createElement('canvas');
  c.width = w + pad * 2; c.height = h + pad * 2 + head + foot;
  const x = c.getContext('2d');
  x.fillStyle = '#1A1411'; x.fillRect(0, 0, c.width, c.height);
  x.textBaseline = 'top';
  if (title) { x.fillStyle = '#F5EBDD'; x.font = `italic 900 ${17 * S}px ${font}`; x.fillText(title, pad, pad); }
  if (sub) { x.fillStyle = '#A8998A'; x.font = `700 ${12 * S}px ${font}`; x.fillText(sub, pad, pad + 23 * S); }
  x.drawImage(im, pad, pad + head, w, h);
  x.fillStyle = '#FFBE2E'; x.font = `italic 900 ${11 * S}px ${font}`; x.textAlign = 'right';
  x.fillText('fumblerooski.app', c.width - pad, pad + head + h + 8 * S);
  return new Promise((ok) => c.toBlob(ok, 'image/png'));
}
