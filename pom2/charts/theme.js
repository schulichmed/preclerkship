/* The chart pages' share of the portal's theme: the same "pc-theme" choice the
   course pages store, so a chart opens in the theme the reader picked there and
   the nav's toggle changes it everywhere. Loaded in the head, before the page is
   drawn, so there is no flash of the other theme. With no stored choice it
   follows the OS. Inside a lecture note (?embed) the note sets the theme
   (chart.js / flow.js), so this only gives the first paint. */
(function () {
  var root = document.documentElement, KEY = "pc-theme", stored = null, mq = null;
  /* marked now, not when chart.js runs, so the nav never shows inside a note */
  if (/[?&]embed(=|&|$)/.test(location.search)) root.classList.add("embed");
  try { stored = localStorage.getItem(KEY); } catch (e) {}
  if (stored !== "dark" && stored !== "light") stored = null;
  if (window.matchMedia) mq = window.matchMedia("(prefers-color-scheme: dark)");
  function os() { return mq && mq.matches ? "dark" : "light"; }
  function apply(t) {
    root.setAttribute("data-theme", t);
    var b = document.getElementById("theme-btn");
    if (!b) return;
    b.setAttribute("aria-pressed", t === "dark" ? "true" : "false");
    b.setAttribute("aria-label", "Switch to " + (t === "dark" ? "light" : "dark") + " mode");
    b.title = b.getAttribute("aria-label");
  }
  function follow() { if (!stored) apply(os()); }
  apply(stored || os());
  if (mq && mq.addEventListener) mq.addEventListener("change", follow);
  else if (mq && mq.addListener) mq.addListener(follow);
  /* another tab (a course page or another chart) changed the theme */
  window.addEventListener("storage", function (e) {
    if (e.key !== KEY || root.classList.contains("embed")) return;
    stored = e.newValue === "dark" || e.newValue === "light" ? e.newValue : null;
    apply(stored || os());
  });
  document.addEventListener("DOMContentLoaded", function () { apply(root.getAttribute("data-theme")); });
  document.addEventListener("click", function (e) {
    var b = e.target && e.target.closest ? e.target.closest("#theme-btn") : null;
    if (!b) return;
    stored = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    try { localStorage.setItem(KEY, stored); } catch (e2) {}
    var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (document.startViewTransition && !calm) document.startViewTransition(function () { apply(stored); });
    else apply(stored);
  });
})();
