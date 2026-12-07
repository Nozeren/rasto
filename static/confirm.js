'use strict';
// Rasto's confirmation window. Text goes in with textContent only. Allow counts only for a real mouse click
// (trusted, detail > 0: Enter or Space on a button make a click with detail 0); main drops every key but Escape anyway.
(async () => {
  const bridge = window.rastoConfirm;
  const asked = await bridge.request();
  if (!asked) return;
  // A setting change arrives as "set <key> to <value>: <what it means>": lead with what it means, the key under it.
  // Anything else is shown whole. Every word main sent is on screen either way.
  const setting = /^set ([\w.]+ to (?:true|false)): (.+)$/s.exec(asked.what);
  document.getElementById('what').textContent = setting ? setting[2] : asked.what;
  if (setting) {
    document.getElementById('how').textContent = setting[1];
    document.getElementById('how-line').hidden = false;
  }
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
