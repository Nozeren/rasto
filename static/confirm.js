'use strict';
// Rasto's confirmation window. Text goes in with textContent only. Allow counts only for a real mouse click
// (trusted, detail > 0: Enter or Space on a button make a click with detail 0); main drops every key but Escape anyway.
(async () => {
  const bridge = window.rastoConfirm;
  const asked = await bridge.request();
  if (!asked) return;
  document.getElementById('what').textContent = asked.what;
  document.getElementById('who').textContent = asked.who;
  document.getElementById('seconds').textContent = String(asked.seconds);
  const allow = document.getElementById('allow');
  setTimeout(() => (allow.disabled = false), asked.armMs);
  const mouseClick = (event) => event.isTrusted && event.detail > 0 && event.button === 0;
  allow.addEventListener('click', (event) => {
    if (!allow.disabled && mouseClick(event)) bridge.answer(true);
  });
  document.getElementById('cancel').addEventListener('click', (event) => {
    if (mouseClick(event)) bridge.answer(false);
  });
  // No key does anything but Escape (main drops them too, before the page; this holds for keys that reach it anyway).
  window.addEventListener('keydown', (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape' && event.isTrusted) bridge.answer(false);
  }, true);
  window.addEventListener('keyup', (event) => event.preventDefault(), true);
  window.addEventListener('keypress', (event) => event.preventDefault(), true);
  // Buttons never keep focus, so no key can act on them.
  document.addEventListener('focusin', (event) => event.target instanceof HTMLElement && event.target.blur());
})();
