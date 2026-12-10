// iPhone glitch guard. After the keyboard or a dropdown's picker wheel closes (search box, season picker), iOS can leave the visible screen shifted against the
// page's layout: the bottom bar floats up mid-screen and the top header slides out of view until something forces a
// re-layout. When the keyboard is gone, nudge the scroll position in place, which snaps both back.
const vv = typeof window !== 'undefined' ? window.visualViewport : null;
const typing = () => { const el = document.activeElement; return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable); };
let t = null;
const settle = () => {
  clearTimeout(t);
  t = setTimeout(() => {
    if (typing()) return;
    const x = window.scrollX, y = window.scrollY; // a same-spot scroll can be skipped, so step off a pixel and back
    window.scrollTo(x, y + 1); window.scrollTo(x, y);
  }, 120);
};
if (typeof document !== 'undefined') {
  const field = (el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '');
  // While a text box has the keyboard up, iOS slides the layout under the visible screen as you scroll, which carries the fixed
  // ticker and tab bar off the bottom. Tuck them away until the keyboard is gone.
  const typingField = (el) => /^(INPUT|TEXTAREA)$/.test(el?.tagName || '') && !/^(checkbox|radio|button|submit|range)$/.test(el.type || '');
  document.addEventListener('focusin', (e) => { if (typingField(e.target)) document.documentElement.classList.add('typing'); });
  document.addEventListener('focusout', (e) => { if (typingField(e.target)) document.documentElement.classList.remove('typing'); });
  document.addEventListener('focusout', (e) => { if (field(e.target)) settle(); });
  // A picked dropdown can stay focused after its wheel closes: let it go, then settle.
  document.addEventListener('change', (e) => { if (e.target?.tagName === 'SELECT') { e.target.blur(); settle(); } });
  vv?.addEventListener('resize', () => { if (!typing() && vv.height >= window.innerHeight - 40) settle(); });
  vv?.addEventListener('scroll', () => { if (!typing() && vv.scale <= 1.01 && vv.offsetTop > 1) settle(); });
}

// Backstop: if iOS still leaves the visible screen shifted below the layout (the tab bar parked mid-screen, as after waking the
// app or closing a picker), carry the bar down to the bottom of what's actually visible, every frame it's off, until it settles.
if (typeof document !== 'undefined' && vv) {
  let raf = 0;
  const standalone = !!(navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches);
  let probe = null;
  const probeEl = () => {
    if (!probe) { probe = document.createElement('div'); probe.setAttribute('aria-hidden', 'true'); probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:100%;pointer-events:none;visibility:hidden'; document.body.appendChild(probe); }
    return probe;
  };
  const pin = () => {
    raf = 0;
    const dock = document.querySelector('.dock');
    if (!dock) return;
    const off = typing() || vv.scale > 1.01 ? 0 : Math.round(vv.offsetTop + vv.height - window.innerHeight);
    let d = off > 1 && off < 800 ? off : 0;
    // iOS can also leave the layout itself short (innerHeight stuck well under the screen) while the visual viewport reports nothing wrong.
    // A home-screen app on a phone fills the whole screen (translucent status bar), so a big shortfall is the glitch: carry the bar to the screen bottom.
    // innerHeight is not always the truth: what position:fixed hangs from (the layout viewport) can be shorter than it reports, so also ask a
    // fixed full-height probe and the document's own client height, and trust the shortest.
    if (!d && !typing() && vv.scale <= 1.01 && standalone && window.innerWidth < 700) {
      const sh = window.innerWidth > window.innerHeight ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
      const probe = probeEl();
      const h = Math.min(window.innerHeight, document.documentElement.clientHeight || 9999, probe?.offsetHeight || 9999);
      const gap = Math.round(sh - h);
      if (gap > 40 && gap < 800) d = gap;
    }
    dock.style.transform = d ? `translateY(${d}px)` : '';
  };
  const queue = () => { if (!raf) raf = requestAnimationFrame(pin); };
  vv.addEventListener('resize', queue); vv.addEventListener('scroll', queue); window.addEventListener('scroll', queue, { passive: true });
  // Coming back to the app (from a Live Activity, another app, the lock screen) is another time iOS can come back shifted.
  const back = () => { settle(); queue(); setTimeout(queue, 300); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') back(); });
  setInterval(() => { if (document.visibilityState === 'visible') queue(); }, 500); // cheap catch-all for glitches that fire no event
  window.addEventListener('pageshow', back); window.addEventListener('focus', back); window.addEventListener('orientationchange', back);
}
