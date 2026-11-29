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
  const pin = () => {
    raf = 0;
    const dock = document.querySelector('.dock');
    if (!dock) return;
    const off = typing() || vv.scale > 1.01 ? 0 : Math.round(vv.offsetTop + vv.height - window.innerHeight);
    const d = off > 1 && off < 800 ? off : 0;
    dock.style.transform = d ? `translateY(${d}px)` : '';
  };
  const queue = () => { if (!raf) raf = requestAnimationFrame(pin); };
  vv.addEventListener('resize', queue); vv.addEventListener('scroll', queue); window.addEventListener('scroll', queue, { passive: true });
  // Coming back to the app (from a Live Activity, another app, the lock screen) is another time iOS can come back shifted.
  const back = () => { settle(); queue(); setTimeout(queue, 300); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') back(); });
  window.addEventListener('pageshow', back); window.addEventListener('focus', back); window.addEventListener('orientationchange', back);
}
