/* Back to the top (owner, 2026-12-20: «سهم في دائرة يكون عائم، وكل ما أعمل اسكرول لأسفل مؤشر على الدائرة يزيد لحد ما أوصل لنهاية التصفح، ولما أضغط على السهم الصفحة تطلع لفوق»).
   One round button (#totop in index.html) with a ring around it. The ring fills as the page is read: empty at the top, full at the very end of the page. A press takes the page to its beginning.
   It shows once the page has moved a little and goes when the page is back at its top. Nothing here writes to the page except the button itself, and nothing is stored or sent. */
(function () {
  'use strict';
  var btn = document.getElementById('totop');
  if (!btn) return;
  var ring = btn.querySelector('.tt-ring');
  var LENGTH = 2 * Math.PI * 21;      /* the circumference of the ring (r = 21 in the markup) */
  var APPEAR = 240;                    /* px of scrolling before the button appears */
  var queued = false;
  if (ring) ring.style.strokeDasharray = LENGTH.toFixed(2);

  function words() {
    var en = document.documentElement.getAttribute('lang') === 'en';
    btn.setAttribute('aria-label', en ? 'Back to top' : 'العودة إلى أعلى الصفحة');
  }

  function paint() {
    queued = false;
    var de = document.documentElement;
    var y = window.pageYOffset || de.scrollTop || 0;
    var span = de.scrollHeight - de.clientHeight;
    var read = span > 0 ? Math.min(1, Math.max(0, y / span)) : 0;
    if (ring) ring.style.strokeDashoffset = (LENGTH * (1 - read)).toFixed(2);
    var on = y > APPEAR && span > 0;
    if (on !== btn.classList.contains('on')) btn.classList.toggle('on', on);   /* hidden = visibility:hidden, so the keyboard cannot reach it either */
  }
  function queue() {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(paint);
  }

  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue, { passive: true });
  window.addEventListener('load', queue);
  /* the page grows and shrinks as sections arrive and as an inner page replaces the home page: the ring follows the new length */
  if (window.ResizeObserver) new ResizeObserver(queue).observe(document.body);
  /* the language switch rewrites <html lang>: the button's name follows it */
  if (window.MutationObserver) new MutationObserver(words).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });

  btn.addEventListener('click', function () {
    var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, left: 0, behavior: calm ? 'auto' : 'smooth' });
  });

  words();
  paint();
}());
