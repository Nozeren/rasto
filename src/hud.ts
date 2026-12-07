/**
 * Recording HUD (plain script). Shows what the main window sends (current case, step, timer, result flash) and sends
 * button presses back; it holds no recording state of its own. Wrapped in a function so its names don't collide with
 * renderer.ts, which shares the global script scope at compile time.
 */
(() => {
  const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  let state: HudState | null = null;

  /** Tells a screen reader what the recording is doing, only when that changes. */
  function announce(text: string): void {
    const live = byId('announce');
    if (live.textContent !== text) live.textContent = text;
  }

  /** A button whose meaning changes: its tooltip and its name for screen readers. */
  function describeButton(id: string, text: string): void {
    const button = byId<HTMLButtonElement>(id);
    button.title = text;
    button.setAttribute('aria-label', text);
  }

  function format(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  function elapsed(s: HudState): number {
    return s.activeMs + (s.paused ? 0 : Date.now() - s.segmentStart);
  }

  function render(): void {
    if (!state) return;
    const s = state;
    byId('timer').textContent = s.countdownUntil ? '00:00' : format(elapsed(s));
    byId('label').textContent = s.label;
    byId('position').textContent = `${s.section} ${s.position}/${s.total}`;
    byId('cases').textContent = s.caseCount > 1 ? `Case ${s.caseIndex + 1}/${s.caseCount}` : '';

    // A guide ends with Done and has no Fail or Blocked, also while the countdown runs.
    byId('pass-label').textContent = s.guide ? 'Done' : 'Pass';
    byId<HTMLButtonElement>('fail').hidden = s.guide;
    byId<HTMLButtonElement>('blocked').hidden = s.guide;

    // Keycap hints: the last key on each result button; the keys all three share ("Ctrl+Alt") once, top right.
    const combos = (['pass', 'fail', 'blocked'] as const).map((action) => s.keys?.[action] ?? []);
    const shared = combos.every((keys) => keys.length > 1 && keys.slice(0, -1).join('+') === combos[0].slice(0, -1).join('+'));
    (['pass', 'fail', 'blocked'] as const).forEach((action, i) => {
      const cap = byId(`key-${action}`);
      const keys = combos[i];
      // Without shared keys the whole hotkey wouldn't fit on a button: it is in the tooltip instead.
      cap.hidden = !shared || !keys.length;
      cap.textContent = keys[keys.length - 1] ?? '';
      const name = action === 'pass' ? (s.guide ? 'Guide done' : 'This case passed') : action === 'fail' ? 'This case failed' : 'This case is blocked';
      byId<HTMLButtonElement>(action).title = keys.length ? `${name} (${keys.join(keys.some((k) => /[⌃⌥⇧⌘]/.test(k)) ? '' : '+')})` : name;
    });
    // The hint row gives the shortcuts in full: "Step Ctrl+Alt+← / →  ·  Case result Ctrl+Alt+1 / 2 / 3".
    const mac = (s.keys?.pass ?? []).some((k) => /[⌃⌥⇧⌘]/.test(k));
    const join = (keys: string[]) => keys.join(mac ? '' : '+');
    const group = (name: string, list: string[][]): (string | HTMLElement)[] => {
      const set = list.filter((keys) => keys.length);
      if (!set.length) return [];
      const lead = set[0].slice(0, -1);
      const same = set.every((keys) => keys.length === lead.length + 1 && lead.every((k, i) => keys[i] === k));
      const cap = document.createElement('kbd');
      cap.textContent = same ? `${join(lead)}${lead.length && !mac ? '+' : ''}${set.map((keys) => keys[keys.length - 1]).join(' / ')}` : set.map(join).join(' / ');
      return [`${name} `, cap];
    };
    const hint = byId('keys-hint');
    const parts = [
      group('Step', [s.keys?.previous ?? [], s.keys?.next ?? []]),
      group(s.guide ? 'Done' : 'Case result', s.guide ? [s.keys?.pass ?? []] : combos),
    ].filter((p) => p.length);
    const signature = JSON.stringify([s.keys, s.guide]);
    hint.hidden = !parts.length;
    if (hint.dataset.keys !== signature) {
      hint.dataset.keys = signature;
      hint.textContent = '';
      parts.forEach((p, i) => hint.append(...(i ? ['  ·  '] : []), ...p));
      hint.title = 'Hotkeys. They work while your app has the focus.';
    }
    byId('case-group').hidden = s.guide;
    for (const [id, action, label] of [['prev', 'previous', 'Previous step'], ['next', 'next', 'Next step'], ['note', 'note', 'Add a note to this step']] as const) {
      describeButton(id, s.keys?.[action]?.length ? `${label} (${s.keys[action].join(s.keys[action].some((k) => /[⌃⌥⇧⌘]/.test(k)) ? '' : '+')})` : label);
    }

    const stepEl = byId('step');
    const remaining = s.countdownUntil ? Math.ceil((s.countdownUntil - Date.now()) / 1000) : 0;
    const counting = remaining > 0;
    document.body.classList.toggle('counting', counting);
    document.body.classList.toggle('paused', s.paused && !counting);
    // The state as a mark and a word: Starting, Paused, Recording.
    const [stateName, stateWord, stateMark] = counting ? ['starting', 'Starting', 'clock'] : s.paused ? ['paused', 'Paused', 'pause'] : ['recording', 'Recording', 'record'];
    byId('state').dataset.state = stateName;
    byId('state-text').textContent = stateWord;
    byId('state-icon').setAttribute('href', `#i-${stateMark}`);
    if (counting) {
      stepEl.classList.remove('flash');
      stepEl.style.background = '';
      stepEl.innerHTML = '';
      stepEl.title = '';
      const big = document.createElement('span');
      big.className = 'count';
      big.textContent = String(remaining);
      stepEl.append(big, document.createTextNode('  Recording starts — switch to the browser'));
      byId('timer').textContent = '00:00';
      ['prev', 'next', 'pass', 'fail', 'blocked', 'pause'].forEach((id) => (byId<HTMLButtonElement>(id).disabled = true));
      describeButton('stop', 'Cancel');
      byId('stop-label').textContent = 'Cancel';
      announce('Recording is about to start');
      return;
    }
    describeButton('stop', 'Stop recording');
    byId('stop-label').textContent = 'Stop';
    announce(s.paused ? 'Recording paused' : 'Recording');

    const flashing = s.flash && Date.now() < s.flash.until;
    stepEl.classList.toggle('flash', !!flashing);
    stepEl.style.background = flashing && s.flash ? s.flash.color : '';
    if (flashing && s.flash) {
      stepEl.textContent = s.flash.text;
      stepEl.title = s.flash.text;
    } else {
      stepEl.title = `${s.guide ? `${s.position}.` : s.keyword} ${s.text}`.trim();
      stepEl.innerHTML = '';
      const marker = document.createElement('span');
      // A guide shows its step number where a case shows the Given / When / Then keyword.
      marker.className = s.guide ? 'kw guide-number' : `kw kw-${s.keyword}`;
      marker.textContent = s.guide ? String(s.position) : s.keyword;
      stepEl.append(marker, document.createTextNode(` ${s.text}`));
    }

    byId<HTMLButtonElement>('prev').disabled = !s.canPrevious || s.finishing;
    byId<HTMLButtonElement>('next').disabled = !s.canNext || s.finishing;
    ['pass', 'fail', 'blocked'].forEach((id) => (byId<HTMLButtonElement>(id).disabled = s.paused || s.finishing));
    byId('pause-label').textContent = s.paused ? 'Resume' : 'Pause';
    byId('pause-icon').setAttribute('href', `#i-${s.paused ? 'play' : 'pause'}`);
    byId<HTMLButtonElement>('pause').title = s.paused ? 'Resume the recording' : 'Pause the recording';
    byId<HTMLButtonElement>('pause').disabled = s.finishing;
  }

  window.recorder.onHudState((next) => {
    state = next;
    render();
  });

  // Timer and the end of a result flash need repainting without a new state.
  window.setInterval(render, 250);

  const actions: [string, HudAction][] = [
    ['prev', 'previous'], ['next', 'next'], ['pass', 'pass'], ['fail', 'fail'], ['blocked', 'blocked'],
    ['pause', 'pause'], ['stop', 'stop'], ['show-main', 'show-main'],
  ];
  actions.forEach(([id, action]) => byId<HTMLButtonElement>(id).addEventListener('click', () => window.recorder.hudAction(action)));

  // The note box: main grows the HUD by a row and focuses it; Enter sends the note, Esc (or leaving it) cancels.
  const form = byId<HTMLFormElement>('note-form');
  const input = byId<HTMLInputElement>('note-text');
  const closeNote = (text: string | null) => {
    if (form.hidden) return;
    form.hidden = true;
    input.value = '';
    window.recorder.hudNote(text);
  };
  byId<HTMLButtonElement>('note').addEventListener('click', () => window.recorder.noteOpen());
  window.recorder.onHudNoteOpen(() => {
    form.hidden = false;
    input.focus();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    closeNote(input.value.trim() || null);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeNote(null);
  });
})();
