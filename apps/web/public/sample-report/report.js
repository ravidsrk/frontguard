// Written by apps/web/sample/build.mjs. The source is packages/cli/src/report/assets/report.client.js.
/*
 * Inlined into every HTML report by src/report/html.ts. Plain browser script, no build step.
 * Without it the report is one long readable page; with it, one shot is on screen at a time.
 */
(() => {
  const $ = (selector, from = document) => from.querySelector(selector);
  const $$ = (selector, from = document) => [...from.querySelectorAll(selector)];
  const root = document.documentElement;
  const rail = $('.rail');
  const shots = $$('.shot');
  const pages = $$('.page');
  const railLinks = $$('.shot-link');
  const dock = $('#dock');
  const nextSteps = $('#next-steps');
  const search = $('#route-search');
  const live = $('#live');
  const NEEDS_DECISION = ['regression', 'error', 'new'];
  const queue = document.body.dataset.run === 'update'
    ? []
    : railLinks
        .map((link) => document.getElementById(link.hash.slice(1)))
        .filter((shot) => shot && NEEDS_DECISION.includes(shot.dataset.status) && $('.pane-current', shot));
  const calmMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const storeKey = `frontguard-review:${document.body.dataset.runId}`;
  // Set when new baselines have to be made in CI. `fromCi` says that this report was made there too.
  const { approveUrl, fromCi } = document.body.dataset;

  let decisions = {};
  // Two screenshots next to each other are too small to read on a phone.
  let mode = matchMedia('(max-width: 640px)').matches ? 'swipe' : 'side-by-side';
  // Below 900px the details take the place of the screenshot, so start with the screenshot.
  if (matchMedia('(max-width: 900px)').matches) {
    $$('.shot.show-details').forEach((shot) => {
      shot.classList.remove('show-details');
      $('[data-action="details"]', shot)?.setAttribute('aria-pressed', 'false');
    });
  }
  let active = null;
  let areaIndex = 0;

  root.classList.add('js');
  try {
    decisions = JSON.parse(localStorage.getItem(storeKey)) || {};
  } catch {
    // Storage can be blocked for file:// pages. Decisions then last until reload.
  }

  // --- Showing one thing at a time ------------------------------------------

  const orderedShots = () =>
    railLinks.filter((link) => !link.closest('[hidden]'))
      .map((link) => document.getElementById(link.hash.slice(1)));

  function show(target, { jump = true } = {}) {
    if (!target) return;
    [...shots, ...pages].forEach((el) => el.classList.toggle('is-active', el === target));
    $$('[aria-current]').forEach((el) => el.removeAttribute('aria-current'));
    $$(`a[href="#${CSS.escape(target.id)}"]`).forEach((el) => el.setAttribute('aria-current', 'true'));
    rail.classList.remove('is-open');
    const group = $(`.shot-link[href="#${CSS.escape(target.id)}"]`)?.closest('.group');
    if (group) group.open = true;
    history.replaceState(null, '', `#${target.id}`);
    active = target;
    areaIndex = 0;
    if (target.classList.contains('shot')) {
      setMode(mode);
      if (jump) requestAnimationFrame(() => goToArea(0));
      const position = queue.indexOf(target);
      live.textContent = `${target.dataset.label}. ${position < 0 ? '' : `Shot ${position + 1} of ${queue.length} to review.`}`;
    }
    updateDock();
  }

  function setMode(next) {
    mode = next;
    if (!active?.classList.contains('shot')) return;
    const usable = $('.view-mode-toolbar .seg', active) ? next : 'side-by-side';
    active.dataset.viewMode = usable;
    $$('.view-mode-btn', active).forEach((btn) =>
      btn.setAttribute('aria-pressed', String(btn.dataset.viewMode === usable)));
    if (usable === 'swipe') centerSeamOn(currentAreas()[areaIndex]);
  }

  // --- Changed areas ----------------------------------------------------------

  /** Outlines are repeated per image, so read them from whichever image is on screen. */
  function currentAreas() {
    if (!active) return [];
    const pane = active.dataset.viewMode === 'diff' ? '.pane-diff' : '.pane-current';
    return $$(`${pane} .area`, active);
  }

  function centerSeamOn(area) {
    const at = area ? parseFloat(area.style.left) + parseFloat(area.style.width) / 2 : 50;
    setSeam(at);
  }

  function setSeam(percent) {
    const value = Math.max(0, Math.min(100, percent));
    $('.stage', active).style.setProperty('--seam', `${value}%`);
    $('.swipe-slider', active).value = value;
  }

  function goToArea(index) {
    const areas = currentAreas();
    const counter = $('.jump span', active);
    if (areas.length === 0) return;
    areaIndex = (index + areas.length) % areas.length;
    const area = areas[areaIndex];
    if (counter) counter.textContent = `Change ${areaIndex + 1} of ${areas.length}`;
    if (active.dataset.viewMode === 'swipe') centerSeamOn(area);
    const stage = $('.stage', active);
    const box = area.getBoundingClientRect();
    const view = stage.getBoundingClientRect();
    stage.scrollTo({
      top: stage.scrollTop + box.top - view.top - Math.max(48, (view.height - box.height) / 2),
      left: stage.scrollLeft + box.left - view.left - Math.max(24, (view.width - box.width) / 2),
      behavior: calmMotion ? 'auto' : 'smooth',
    });
    const id = area.dataset.area;
    $$('.area', active).forEach((el) => {
      el.classList.remove('is-lit');
      el.classList.toggle('is-current', el.dataset.area === id);
      if (el.dataset.area === id) {
        void el.offsetWidth; // Restart the animation when the same change is shown twice.
        el.classList.add('is-lit');
      }
    });
  }

  // --- Decisions --------------------------------------------------------------

  const undecided = () => queue.filter((shot) => !decisions[shot.id]);

  function decide(value) {
    if (!queue.includes(active)) return;
    if (value === 'noise' && active.dataset.status !== 'regression') return;
    if (decisions[active.id] === value) delete decisions[active.id];
    else decisions[active.id] = value;
    try {
      localStorage.setItem(storeKey, JSON.stringify(decisions));
    } catch {
      // See above.
    }
    renderDecisions();
    if (!decisions[active.id]) return updateDock();
    const after = queue.slice(queue.indexOf(active) + 1).concat(queue);
    show(after.find((shot) => !decisions[shot.id]) ?? nextSteps);
  }

  const DECISION_LABEL = { accept: 'Keep', bug: 'Bug', noise: 'Noise' };

  function renderDecisions() {
    railLinks.forEach((link) => {
      const value = decisions[link.hash.slice(1)];
      if (value) link.dataset.decision = value;
      else delete link.dataset.decision;
      $('.mark', link).textContent = DECISION_LABEL[value] ?? '';
    });
    const done = queue.length - undecided().length;
    const button = $('#next-steps-link');
    if (button) button.textContent = done === 0 ? 'What to do next' : `Next steps (${done} of ${queue.length} reviewed)`;
    renderNextSteps();
  }

  function updateDock() {
    const position = queue.indexOf(active);
    dock.classList.toggle('is-open', position >= 0);
    if (position < 0) return;
    // A new page, or one whose baseline could not be read: there is only one image to judge.
    const isNew = active.dataset.status !== 'regression';
    $('#dock-q').textContent = isNew ? 'Does this page look right?' : 'Did you mean to change this?';
    $('#dock-pos').textContent = `${position + 1} of ${queue.length}`;
    $$('[data-decide]', dock).forEach((btn) => {
      btn.setAttribute('aria-pressed', String(decisions[active.id] === btn.dataset.decide));
      if (btn.dataset.decide === 'noise') btn.hidden = isNew;
      if (btn.dataset.decide === 'accept') btn.textContent = isNew ? 'Yes, save it' : 'Yes, keep it';
    });
  }

  // --- Next steps ---------------------------------------------------------------

  const CLI = 'npx -p @frontguard/cli frontguard';

  /** Quote for a POSIX shell. A crawled path can contain `$(…)`, so never paste it bare. */
  const shellQuote = (text) =>
    /^[\w/.,:@%+~=-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

  const areaNames = (shot) =>
    $$('.pane-current .area', shot).map((area) =>
      `${area.dataset.selector || 'unnamed area'} (${area.dataset.size} px at ${area.dataset.at})`);

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };

  function commandBlock(text, label) {
    const button = el('button', { type: 'button', textContent: 'Copy' });
    button.setAttribute('aria-label', label);
    button.addEventListener('click', () => copy(text, button));
    // Each word is a box of its own, so a line never breaks inside --confirm-baselines.
    const words = text.split(/(\S+)/).map((part, i) => (i % 2 === 1 ? el('span', { textContent: part }) : part));
    return el('div', { className: 'cmd' }, el('pre', {}, ...words), button);
  }

  function renderNextSteps() {
    if (!nextSteps) return;
    const body = $('#next-steps-body');
    const pick = (value) => queue.filter((shot) => decisions[shot.id] === value);
    const accepted = pick('accept');
    const bugs = pick('bug');
    const noise = pick('noise');
    const left = undecided();
    const out = [];
    $('h2', nextSteps).textContent = left.length === 0 && queue.length > 0 ? 'That’s everything reviewed' : 'Next steps';

    if (accepted.length > 0) {
      // `review --filter` works on whole routes, so a route goes in only when every size was kept.
      const routes = [...new Set(accepted.map((shot) => shot.dataset.route))];
      const whole = routes.filter((route) =>
        !route.includes(',') &&
        ![...route].some((ch) => ch < ' ') &&
        queue.every((shot) => shot.dataset.route !== route || decisions[shot.id] === 'accept'));
      const partial = routes.filter((route) => !whole.includes(route));
      // Saved on top of old baselines, the new ones could not be pushed. A local run has fetched them already.
      const review = fromCi ? `git fetch origin\n${CLI} review --from frontguard-report` : `${CLI} review`;
      out.push(el('h3', { textContent: `Save ${accepted.length === 1 ? '1 shot' : `${accepted.length} shots`} as the new baseline` }));
      if (approveUrl) {
        out.push(el('p', {},
          fromCi
            ? 'This report came from CI, so its baselines have to be made there too. '
            : 'Your baselines were made on another system, so new ones have to come from there too. ',
          el('a', { href: approveUrl, target: '_blank', rel: 'noopener', textContent: 'Here is how' }),
          bugs.length > 0 ? '. Fix the bugs first, because it saves every page as it looks then.' : '.'));
      }
      if (fromCi) {
        out.push(el('p', { textContent: 'Does your computer have the same system and browser as CI? Then you can save only these shots. Unzip the report into frontguard-report in your project and run:' }));
      } else if (!approveUrl && whole.length > 0) {
        out.push(el('p', { textContent: 'Run this in your project. It uses the screenshots you just looked at, without taking new ones.' }));
      }
      if (fromCi || !approveUrl) {
        if (whole.length > 0) {
          out.push(commandBlock(`${review} --filter ${shellQuote(whole.join(','))} --confirm-baselines`, 'Copy command that saves the kept shots'));
        }
        if (partial.length > 0) {
          out.push(
            el('p', { textContent: `You kept some sizes of ${partial.join(', ')} but not all of them. To pick one shot at a time, run:` }),
            commandBlock(`${review} --confirm-baselines`, 'Copy command that reviews one shot at a time'));
        }
        out.push(
          el('p', { textContent: 'Then share the new baselines:' }),
          commandBlock('git push origin frontguard-baselines', 'Copy command that shares the baselines'));
      }
    }

    if (bugs.length > 0) {
      const lines = bugs.map((shot) => {
        const names = areaNames(shot);
        return `- ${shot.dataset.label}: ${names.length > 0 ? names.join('; ') : shot.dataset.summary}`;
      });
      out.push(
        el('h3', { textContent: `Fix ${bugs.length === 1 ? '1 bug' : `${bugs.length} bugs`}` }),
        el('p', { textContent: 'Paste this into an issue, or hand it to your coding agent. Run Frontguard again once it’s fixed.' }),
        commandBlock(
          [`Frontguard found ${bugs.length === 1 ? 'a visual bug' : 'visual bugs'} on ${document.body.dataset.baseUrl}`, ...lines, `Check the fix with: ${CLI} run`].join('\n'),
          'Copy bug summary'));
    }

    if (noise.length > 0) {
      const selectors = [...new Set(noise.flatMap((shot) =>
        $$('.pane-current .area', shot).map((area) => area.dataset.selector).filter(Boolean)))];
      const today = new Date().toISOString().slice(0, 10);
      const rules = selectors.map((selector) => `    { selector: ${JSON.stringify(selector)}, since: '${today}' },`);
      out.push(
        el('h3', { textContent: 'Quiet what changes every run' }),
        el('p', { textContent: selectors.length > 0
          ? 'Hide these elements before the screenshot is taken. Add this to frontguard.config.ts:'
          : 'Frontguard could not name the element that moved. Hide it with an ignore rule in frontguard.config.ts, using its CSS selector.' }));
      if (rules.length > 0) out.push(commandBlock(['  ignore: [', ...rules, '  ],'].join('\n'), 'Copy ignore rules'));
      out.push(el('p', { textContent: 'If it’s a clock or an animation, try --freeze-time or --wait-for-stability first.' }));
    }

    const listOf = (list) => el('div', { className: 'to-list' }, ...list.map((shot) =>
      el('a', { href: `#${shot.id}` }, el('code', { textContent: shot.dataset.label }), el('span', { textContent: shot.dataset.summary }))));
    if (left.length > 0) {
      out.push(
        el('h3', { textContent: `${left.length === 1 ? '1 shot' : `${left.length} shots`} still to review` }),
        el('p', { textContent: 'Open each one and say whether the change was intended. The commands to run appear here.' }),
        listOf(left));
    }
    const broken = shots.filter((shot) => shot.dataset.status === 'error' && !queue.includes(shot));
    if (broken.length > 0) {
      out.push(
        el('h3', { textContent: `${broken.length === 1 ? '1 shot' : `${broken.length} shots`} could not be captured` }),
        el('p', { textContent: 'Check that these pages load, then run Frontguard again.' }),
        listOf(broken));
    }
    body.replaceChildren(...out);
  }

  // --- Copying ------------------------------------------------------------------

  async function copy(text, button) {
    const original = button.dataset.label ?? button.textContent;
    button.dataset.label = original;
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = el('textarea', { value: text });
      document.body.append(area);
      area.select();
      ok = document.execCommand('copy');
      area.remove();
    }
    button.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { button.textContent = original; }, 1500);
  }

  // --- Events -------------------------------------------------------------------

  function filterRail() {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    $$('.group').forEach((group) => {
      let inGroup = 0;
      $$('.rail-shots', group).forEach((block) => {
        const match = block.dataset.route.toLowerCase().includes(query);
        block.hidden = !match;
        if (match) inGroup += 1;
      });
      // Other checks have no pages to match, so only a search hides them.
      group.hidden = query !== '' && inGroup === 0;
      if (query && inGroup > 0) group.open = true;
      visible += inGroup;
    });
    $('#empty-filter-state').hidden = visible > 0;
  }

  const actions = {
    details: () => {
      const open = active.classList.toggle('show-details');
      $('[data-action="details"]', active)?.setAttribute('aria-pressed', String(open));
    },
    outlines: () => {
      const hidden = active.classList.toggle('hide-areas');
      $('[data-action="outlines"]', active)?.setAttribute('aria-pressed', String(!hidden));
    },
    zoom: () => {
      const full = $('.stage', active).classList.toggle('zoom-full');
      $('[data-action="zoom"]', active)?.setAttribute('aria-pressed', String(full));
      goToArea(areaIndex);
    },
    rail: () => {
      const open = rail.classList.toggle('is-open');
      $('.rail-toggle').setAttribute('aria-expanded', String(open));
    },
    next: () => goToArea(areaIndex + 1),
    prev: () => goToArea(areaIndex - 1),
  };

  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href^="#"]');
    if (link) {
      const target = document.getElementById(link.hash.slice(1));
      if (target?.matches('.shot, .page')) {
        event.preventDefault();
        show(target);
      }
      return;
    }
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.viewMode) {
      setMode(button.dataset.viewMode);
      goToArea(areaIndex);
    } else if (button.dataset.action) actions[button.dataset.action]();
    else if (button.dataset.decide) decide(button.dataset.decide);
    else if (button.dataset.go) step(Number(button.dataset.go));
    else if (button.dataset.copyFrom) copy(document.getElementById(button.dataset.copyFrom).textContent, button);
  });

  function step(by) {
    const list = queue.includes(active) ? queue : orderedShots();
    const at = list.indexOf(active);
    const target = list[Math.max(0, Math.min(list.length - 1, at + by))];
    if (target !== active) show(target);
  }

  document.addEventListener('input', (event) => {
    if (event.target === search) filterRail();
    else if (event.target.classList.contains('swipe-slider')) setSeam(Number(event.target.value));
    else if (event.target.classList.contains('onion-slider')) {
      $('.stage', active).style.setProperty('--mix', String(Number(event.target.value) / 100));
    }
  });

  $$('.pane-current .frame').forEach((frame) => {
    let drag = null;
    const follow = (event) => {
      const box = frame.getBoundingClientRect();
      setSeam(((event.clientX - box.left) / box.width) * 100);
    };
    frame.addEventListener('pointerdown', (event) => {
      if (active.dataset.viewMode !== 'swipe' || event.button !== 0) return;
      event.preventDefault();
      frame.setPointerCapture(event.pointerId);
      // A finger may be about to scroll the page, so touch waits for a sideways move.
      drag = { x: event.clientX, y: event.clientY, started: event.pointerType === 'mouse' };
      if (drag.started) follow(event);
    });
    frame.addEventListener('pointermove', (event) => {
      if (!drag) return;
      drag.started ||= Math.abs(event.clientX - drag.x) > Math.abs(event.clientY - drag.y);
      if (drag.started) follow(event);
    });
    frame.addEventListener('lostpointercapture', () => {
      drag = null;
    });
  });

  const MODES = { 1: 'side-by-side', 2: 'swipe', 3: 'onion', 4: 'diff' };
  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.matches('input:not([type="range"]), textarea, select')) {
      if (event.key === 'Escape') event.target.blur();
      return;
    }
    const key = event.key;
    if (key === '/' && search) {
      event.preventDefault();
      search.focus();
    } else if (key === 'j') step(1);
    else if (key === 'k') step(-1);
    else if (!active?.classList.contains('shot')) return;
    else if (MODES[key]) {
      setMode(MODES[key]);
      goToArea(areaIndex);
    } else if (key === 'b') actions.outlines();
    else if (key === 'd') actions.details();
    else if (key === 'n') actions.next();
    else if (key === 'p') actions.prev();
    else if (key === 'a') decide('accept');
    else if (key === 'x') decide('bug');
  });

  window.addEventListener('hashchange', () => {
    const target = document.getElementById(location.hash.slice(1));
    if (target && target !== active && target.matches('.shot, .page')) show(target);
  });

  // --- Start --------------------------------------------------------------------

  renderDecisions();
  const linked = location.hash.length > 1 ? document.getElementById(location.hash.slice(1)) : null;
  const first = linked?.matches('.shot, .page')
    ? linked
    : undecided()[0] ?? (queue.length > 0 ? nextSteps : $('#summary') ?? orderedShots()[0] ?? pages[0]);
  show(first);
})();
