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
  /** What to put back on undo: each entry is a sentence and the decisions as they were. */
  const undoStack = [];
  let hasMoved = false;
  let onlyOpen = false;
  // Two screenshots next to each other are too small to read on a phone.
  let mode = matchMedia('(max-width: 40em)').matches ? 'swipe' : 'side-by-side';
  // Below 900px the details take the place of the screenshot, so start with the screenshot.
  if (matchMedia('(max-width: 56.25em)').matches) {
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
    railLinks.filter((link) => !link.closest('[hidden]') && !link.hidden)
      .map((link) => document.getElementById(link.hash.slice(1)));

  function show(target, { jump = true } = {}) {
    if (!target) return;
    [...shots, ...pages].forEach((el) => el.classList.toggle('is-active', el === target));
    // The sizes above a shot always mark that shot, so they are left alone.
    $$('[aria-current]:not(.sizes a)').forEach((el) => el.removeAttribute('aria-current'));
    $$(`a[href="#${CSS.escape(target.id)}"]:not(.sizes a)`).forEach((el) => el.setAttribute('aria-current', 'true'));
    rail.classList.remove('is-open');
    $('.rail-toggle')?.setAttribute('aria-expanded', 'false');
    const group = $(`.shot-link[href="#${CSS.escape(target.id)}"]`)?.closest('.group');
    if (group) group.open = true;
    // On a small screen the page scrolls instead, and it must stay at the picture.
    if (active && rail.scrollHeight > rail.clientHeight) $('.shot-link[aria-current]')?.scrollIntoView({ block: 'nearest' });
    const opening = !active;
    // An address with a hash makes the browser scroll there once the page has loaded, past the verdict and the warnings.
    if (!opening) history.replaceState(null, '', `#${target.id}`);
    hasMoved ||= !opening;
    active = target;
    areaIndex = 0;
    $('#dock-same').checked = false;
    if (target.classList.contains('shot')) {
      setMode(mode);
      const sizes = $('.sizes', target);
      const own = $('[aria-current]', sizes);
      if (own) sizes.scrollLeft += own.getBoundingClientRect().right - sizes.getBoundingClientRect().right;
      if (jump) jumpWhenSeen(target);
      const position = queue.indexOf(target);
      live.textContent = `${target.dataset.label}. ${position < 0 ? '' : `Shot ${position + 1} of ${queue.length} to review.`}`;
    }
    updateDock();
    if (!opening) {
      keepFocus();
      // On a low screen the page scrolls, and the question below the last shot must not be asked before the next one is seen.
      if ([document.documentElement, target.parentElement].some((el) => el.scrollHeight > el.clientHeight)) target.scrollIntoView({ block: 'start' });
    }
  }

  /** What had the focus may be gone now: the list closes on a phone, and the question ends after the last shot. */
  function keepFocus() {
    const at = document.activeElement;
    if (at && at !== document.body && at.checkVisibility()) return;
    const heading = $('h2', active);
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  function setMode(next) {
    mode = next;
    if (!active?.classList.contains('shot')) return;
    const usable = $('.view-mode-toolbar .seg', active) ? next : 'side-by-side';
    active.dataset.viewMode = usable;
    $$('.view-mode-btn', active).forEach((btn) =>
      btn.setAttribute('aria-pressed', String(btn.dataset.viewMode === usable)));
    flip(false);
    sayLost(active);
    if (usable === 'swipe') centerSeamOn(currentAreas()[areaIndex]);
  }

  /** On a small screen the details take the place of the pictures, so choosing how to compare closes them. */
  function chooseMode(next) {
    setMode(next);
    if (!$('.stage', active)?.checkVisibility()) actions.details();
  }

  /** Shows the other version in the same place, which makes a small move easy to see. */
  function flip(toBaseline = !active.classList.contains('is-flipped')) {
    const stage = $('.stage', active);
    const { scrollTop, scrollLeft } = stage;
    active.classList.toggle('is-flipped', toBaseline);
    stage.scrollTo(scrollLeft, scrollTop);
    const button = $('.flip-btn', active);
    if (button) button.textContent = toBaseline ? 'Show current' : `Show ${active.dataset.before.toLowerCase()}`;
    if (active.dataset.viewMode === 'flip') live.textContent = toBaseline ? active.dataset.before : 'Current';
  }

  // --- Changed areas ----------------------------------------------------------

  /** Outlines are repeated per image, so read them from whichever image is on screen. */
  function currentAreas() {
    if (!active) return [];
    let pane = { diff: '.pane-diff', flip: active.classList.contains('is-flipped') ? '.pane-baseline' : '.pane-current' }[active.dataset.viewMode] ?? '.pane-current';
    // Where the new picture is missing, the old one shows them.
    if (['side-by-side', 'swipe', 'onion'].includes(active.dataset.viewMode) && $('.pane-current .is-lost', active) && $('.pane-baseline .area', active)) pane = '.pane-baseline';
    return $$(`${pane} .area`, active);
  }

  // On a small phone the slider is hidden, and its handle can be below the window.
  $$('.swipe-slider').forEach((slider) => slider.addEventListener('focus', () => {
    if (slider.matches(':focus-visible')) $('.seam svg', active)?.scrollIntoView({ block: 'nearest' });
  }));

  function centerSeamOn(area) {
    // The seam counts in the wider version.
    const share = Number(area?.closest('.pane').style.getPropertyValue('--share')) || 1;
    const at = area ? (parseFloat(area.style.left) + parseFloat(area.style.width) / 2) * share : 50;
    setSeam(at);
  }

  function setSeam(percent) {
    const value = Math.max(0, Math.min(100, percent));
    $('.stage', active).style.setProperty('--seam', `${value}%`);
    $('.swipe-slider', active).value = value;
  }

  /** One loose turn of a grease pencil, stretched to the change. The line keeps its width. */
  function ring() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.setAttribute('class', 'ring');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    path.setAttribute('d', 'M64 5C32-2 5 10 2 44c-3 36 28 52 58 53c26 1 38-20 38-46C98 22 80 3 46 6C38 7 31 9 26 13');
    svg.append(path);
    return svg;
  }

  let waitingFor = null;

  /** One line above the pictures of a shot says which of this view are missing. */
  function sayLost(shot) {
    const inView = shot.dataset.viewMode === 'diff' ? '.pane-diff' : '.pane:not(.pane-diff)';
    const lost = $$(inView, shot).filter((pane) => $('.is-lost', pane)).map((pane) => $('figcaption', pane).textContent.trim().toLowerCase().replace('this run', 'the screenshot'));
    let note = $('.lost-note', shot);
    if (note) note.hidden = lost.length === 0;
    if (lost.length === 0) return;
    if (!note) {
      note = document.createElement('p');
      note.className = 'lost-note';
      note.setAttribute('role', 'status');
      $('.stage', shot).prepend(note);
    }
    const names = lost.length < 3 ? lost.join(' and ') : `${lost.slice(0, -1).join(', ')} and ${lost.at(-1)}`;
    note.textContent = `Not loaded: ${names}. ${location.protocol === 'file:' ? 'Keep the folder images next to report.html.' : 'Reload the page to try again.'}`;
    if (shot === active) note.scrollIntoView({ block: 'nearest' });
  }

  /** A picture that is not there would look like a white page, and somebody would judge it. */
  $$('.frame img').forEach((img) => {
    const frame = img.closest('.frame');
    const done = () => {
      frame.classList.remove('is-waiting');
      if (img.naturalWidth > 0 || frame.classList.contains('is-lost')) return;
      frame.classList.add('is-lost');
      sayLost(frame.closest('.shot'));
    };
    if (img.complete && img.getAttribute('src') && img.naturalWidth > 0) return;
    frame.classList.add('is-waiting');
    img.addEventListener('load', done);
    img.addEventListener('error', done);
    // It can have failed before this script ran.
    if (img.complete && img.currentSrc) done();
  });

  /** Goes to the first change once the pictures are on screen, so that it is clear where on the page it is. */
  async function jumpWhenSeen(shot) {
    waitingFor = shot;
    const pictures = $$('.frame img', shot).filter((img) => img.offsetParent);
    const tooLong = new Promise((done) => setTimeout(done, 1000));
    await Promise.race([Promise.allSettled(pictures.map((img) => img.decode())), tooLong]);
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    // Nothing to do when someone has already moved on.
    if (waitingFor === shot && active === shot) showArea(0);
  }

  /** After another view or shot. The line about a missing picture is more important than the change. */
  function showArea(index = areaIndex) {
    const note = $('.lost-note:not([hidden])', active);
    if (!note) return goToArea(index);
    note.scrollIntoView({ block: 'nearest' });
    markArea(index);
  }

  /** Rings a change, and says which one it is. */
  function markArea(index) {
    waitingFor = null;
    const areas = currentAreas();
    const counter = $('.jump span', active);
    if (areas.length === 0) return undefined;
    areaIndex = (index + areas.length) % areas.length;
    const area = areas[areaIndex];
    if (counter) counter.textContent = `Change ${areaIndex + 1} of ${areas.length}`;
    const name = $('.jump-name', active);
    if (name) name.textContent = name.title = area.dataset.selector;
    const id = area.dataset.area;
    $$('.area', active).forEach((el) => {
      el.classList.remove('is-lit');
      el.classList.toggle('is-current', el.dataset.area === id);
      if (el.dataset.area === id) {
        if (!$('.ring', el)) el.prepend(ring());
        void el.offsetWidth; // Restart the animation when the same change is shown twice.
        el.classList.add('is-lit');
      }
    });
    return area;
  }

  function goToArea(index) {
    const area = markArea(index);
    if (!area) return;
    if (active.dataset.viewMode === 'swipe') centerSeamOn(area);
    const stage = $('.stage', active);
    const box = area.getBoundingClientRect();
    const view = stage.getBoundingClientRect();
    const offset = Math.max(4.5 * parseFloat(getComputedStyle(document.documentElement).fontSize), (view.height - box.height) / 2);
    const top = Math.max(0, Math.min(stage.scrollTop + box.top - view.top - offset, stage.scrollHeight - stage.clientHeight));
    // In a low window the change can end up behind the question or below the window. Then the page scrolls too, but only as
    // far as needed, and never so far that the name of the shot goes: it says what the question is about. The first shot stays
    // where it is, below the notices.
    const end = box.top + stage.scrollTop - top + Math.min(box.height, 120);
    const hidden = end + 8 - Math.min(innerHeight, $('.foot').getBoundingClientRect().top);
    const main = $('.main');
    const name = $('h2', active).getBoundingClientRect();
    const isMain = getComputedStyle(main).overflowY === 'auto';
    const room = Math.max(name.top, name.bottom - 1.5 * parseFloat(getComputedStyle($('h2', active)).lineHeight)) - (isMain ? main.getBoundingClientRect().top : 0);
    if (hasMoved && hidden > 0 && room > 0) (isMain ? main : document.documentElement).scrollTop += Math.min(hidden, room);
    stage.scrollTo({
      top,
      left: stage.scrollLeft + box.left - view.left - Math.max(24, (view.width - box.width) / 2),
      behavior: calmMotion ? 'auto' : 'smooth',
    });
  }

  /** On a small or zoomed screen the page scrolls too, so bring the pictures into view first. */
  function lookAt(index) {
    $('.stage', active).scrollIntoView({ block: 'nearest' });
    goToArea(index);
  }

  // --- Decisions --------------------------------------------------------------

  const undecided = () => queue.filter((shot) => !decisions[shot.id]);

  /** Undecided shots in which the same elements changed as in this one. */
  const sameChange = (shot) => (shot.dataset.change
    ? undecided().filter((other) => other !== shot && other.dataset.change === shot.dataset.change)
    : []);

  function save() {
    try {
      localStorage.setItem(storeKey, JSON.stringify(decisions));
    } catch {
      // See above.
    }
    renderDecisions();
  }

  /** The label of a shot. A name in Hebrew or Arabic must not reorder the words around it. */
  const isolated = ({ dataset: { route, label } }) => (label.startsWith(route) ? [el('bdi', {}, ...breakable(route)), label.slice(route.length)] : [label]);
  /** A long address can break after each slash. */
  const breakable = (route) => route.split(/(?<=.\/)/).flatMap((part) => [part, el('wbr')]);

  let answeredAt = -Infinity;
  /** The buttons for an answer act on the next change too, so the second click of a double click would be for one that nobody has seen. */
  const isDoubleClick = (event) => event.detail > 1 && event.timeStamp - answeredAt < 400;

  function decide(value) {
    if (!queue.includes(active)) return;
    answeredAt = performance.now();
    if (value === 'noise' && active.dataset.status !== 'regression') return;
    const others = $('#dock-same').checked ? sameChange(active) : [];
    const before = { ...decisions };
    if (decisions[active.id] === value) delete decisions[active.id];
    else [active, ...others].forEach((shot) => { decisions[shot.id] = value; });
    const label = others.length > 0 ? `${others.length + 1} shots` : active.dataset.label;
    undoStack.push({
      before,
      shot: active,
      text: [decisions[active.id] ? `${DECISION_LABEL[value]}: ` : 'No decision: ', ...(others.length > 0 ? [label] : isolated(active))],
    });
    save();
    if (!decisions[active.id]) return updateDock();
    const after = queue.slice(queue.indexOf(active) + 1).concat(queue);
    show(after.find((shot) => !decisions[shot.id]) ?? nextSteps);
  }

  function undo() {
    const last = undoStack.pop();
    if (!last) return;
    answeredAt = performance.now();
    decisions = last.before;
    save();
    show(last.shot);
    live.textContent = `Undone. ${last.shot.dataset.label}`;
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
    const progress = $('#progress');
    if (progress) {
      $('span', progress).textContent = `${done} of ${queue.length} decided`;
      Object.assign($('progress', progress), { max: queue.length, value: done });
    }
    const last = undoStack.at(-1);
    $('#undo').hidden = !last;
    if (last) $('#undo span').replaceChildren(...last.text);
    filterRail();
    const button = $('#next-steps-link');
    if (button) {
      button.textContent = done === 0 ? 'What to do next' : 'Next steps';
      button.classList.toggle('btn-main', done === queue.length);
    }
    renderNextSteps();
  }

  function updateDock() {
    const position = queue.indexOf(active);
    dock.classList.toggle('is-open', position >= 0);
    if (position < 0) return;
    // A new page, or one whose baseline could not be read: there is only one image to judge.
    const isNew = active.dataset.status !== 'regression';
    $('#dock-q').textContent = isNew ? 'Does this page look right?' : 'Did you mean to change this?';
    const same = decisions[active.id] ? 0 : sameChange(active).length;
    $('.dock-same').hidden = same === 0;
    $('.dock-same span').firstChild.data = `Same answer for ${same} more `;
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

  /** An address that reads from right to left goes in a box of its own, or a line break mixes up its parts. */
  const inOrder = (word) => (/[\u0590-\u08ff]/.test(word)
    ? word.split(/(\/[^',@]*)/).map((part, i) => (i % 2 === 1 ? el('bdi', {}, ...breakable(part)) : part))
    : [word]);

  function commandBlock(text, label) {
    const button = el('button', { type: 'button', textContent: 'Copy' });
    button.setAttribute('aria-label', label);
    button.addEventListener('click', () => copy(text, button));
    // Each word is a box of its own, so a line never breaks inside --confirm-baselines.
    const words = text.split(/(\S+)/).map((part, i) => (i % 2 === 1 ? el('span', {}, ...inOrder(part)) : part));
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
      const remote = document.body.dataset.remote || 'origin';
      const review = fromCi ? `git fetch ${remote} +refs/heads/frontguard-baselines:refs/remotes/${remote}/frontguard-baselines\n${CLI} review --from frontguard-report` : `${CLI} review`;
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
            el('p', {}, 'You kept some sizes of ', ...partial.flatMap((route, i) => [i > 0 ? ', ' : '', el('bdi', { textContent: route })]), ' but not all of them. To pick one shot at a time, run:'),
            commandBlock(`${review} --confirm-baselines`, 'Copy command that reviews one shot at a time'));
        }
        out.push(
          el('p', { textContent: document.body.dataset.remote ? 'Then share the new baselines:' : 'This repository has no remote yet, so first add one with the name origin. Then share the new baselines:' }),
          commandBlock(`git push ${remote} frontguard-baselines`, 'Copy command that shares the baselines'));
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
      el('a', { href: `#${shot.id}` }, el('code', {}, ...isolated(shot)), el('span', { textContent: shot.dataset.summary }))));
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
    // The name of the button stays the same, so say it here.
    live.textContent = button.textContent;
    setTimeout(() => { button.textContent = original; }, 1500);
  }

  // --- Events -------------------------------------------------------------------

  let saySearch;
  function filterRail() {
    const query = search?.value.trim().toLowerCase() ?? '';
    let visible = 0;
    $$('.group').forEach((group) => {
      let inGroup = 0;
      $$('.rail-shots', group).forEach((block) => {
        const links = $$('.shot-link', block);
        links.forEach((link) => {
          const shot = document.getElementById(link.hash.slice(1));
          link.hidden = onlyOpen && !(queue.includes(shot) && !decisions[shot.id]);
        });
        const match = block.dataset.route.toLowerCase().includes(query) && links.some((link) => !link.hidden);
        block.hidden = !match;
        if (match) inGroup += 1;
      });
      // Other checks have no pages to match, so only a search or the list of open shots hides them.
      group.hidden = (query !== '' || onlyOpen) && inGroup === 0;
      if (query && inGroup > 0) group.open = true;
      visible += inGroup;
    });
    const empty = $('#empty-filter-state');
    empty.textContent = onlyOpen && !query ? 'You have decided on every shot.' : 'No pages match';
    empty.hidden = visible > 0 || (query === '' && !onlyOpen);
    return visible;
  }

  // Speech input and a hand that slips can both press single letters, so they can be switched off.
  let keysOn = true;
  try {
    keysOn = localStorage.getItem('frontguard-keys') !== 'off';
  } catch {
    // See above.
  }

  const KEYS = [
    ['j k', 'Next, previous shot'],
    ['n p', 'Next, previous change on the page'],
    ['f', 'Flip between baseline and current'],
    ['1 to 5', 'Ways to compare, in the order of the buttons'],
    ['a', 'Yes, keep it'],
    ['x', 'No, it’s a bug'],
    ['u', 'Undo the last decision'],
    ['b d', 'Outlines, details'],
    ['z', 'Actual size'],
    ['/', 'Find a page, in a long list'],
    ['?', 'This list'],
  ];

  function showKeys() {
    if (queue.length === 0) return;
    let dialog = $('#keys');
    if (!dialog) {
      const rows = KEYS.map(([keys, what]) =>
        `<dt>${keys.split(' ').map((key) => (key === 'to' ? key : `<kbd>${key}</kbd>`)).join(' ')}</dt><dd>${what}</dd>`);
      document.body.insertAdjacentHTML('beforeend', `<dialog class="keys" id="keys" aria-labelledby="keys-title">
        <h2 id="keys-title" tabindex="-1" autofocus>Keyboard shortcuts</h2><dl>${rows.join('')}</dl>
        <label class="keys-switch"><input type="checkbox" id="keys-on"${keysOn ? ' checked' : ''}><span>Use these keys</span></label>
        <form method="dialog"><button class="btn btn-main">Close</button></form></dialog>`);
      dialog = $('#keys');
    }
    dialog.showModal();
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
      showArea();
    },
    rail: () => {
      const open = rail.classList.toggle('is-open');
      $('.rail-toggle').setAttribute('aria-expanded', String(open));
    },
    flip: () => flip(),
    undo,
    keys: showKeys,
    next: () => lookAt(areaIndex + 1),
    prev: () => lookAt(areaIndex - 1),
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
    if (!button) {
      if (active?.dataset.viewMode === 'flip' && event.target.closest('.frame')) flip();
      return;
    }
    if (button.dataset.viewMode) {
      chooseMode(button.dataset.viewMode);
      showArea();
    } else if (isDoubleClick(event) && button.matches('[data-decide], [data-action="undo"]')) {
      return;
    } else if (button.dataset.action) actions[button.dataset.action]();
    else if (button.dataset.list) {
      onlyOpen = button.dataset.list === 'open';
      $$('[data-list]').forEach((other) => other.setAttribute('aria-pressed', String(other === button)));
      filterRail();
    } else if (button.dataset.decide) decide(button.dataset.decide);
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
    if (event.target === search) {
      const found = filterRail();
      // Say it once, after the last letter.
      clearTimeout(saySearch);
      saySearch = setTimeout(() => {
        live.textContent = found === 0 ? 'No pages match' : `${found} ${found === 1 ? 'page matches' : 'pages match'}`;
      }, 600);
    }
    else if (event.target.id === 'keys-on') {
      keysOn = event.target.checked;
      try {
        localStorage.setItem('frontguard-keys', keysOn ? 'on' : 'off');
      } catch {
        // See above.
      }
    }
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
      // Two fingers zoom.
      if (!event.isPrimary) drag = null;
      if (active.dataset.viewMode !== 'swipe' || event.button !== 0 || !event.isPrimary) return;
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

  const MODES = { 1: 'side-by-side', 2: 'swipe', 3: 'flip', 4: 'onion', 5: 'diff' };
  // The browser scrolls the row of sizes only until a part of the link shows.
  document.addEventListener('focusin', (event) => {
    if (event.target.matches('.sizes a')) event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  document.addEventListener('keydown', (event) => {
    // The same for a key that is held.
    if (event.repeat && !event.target.matches('input:not([type="range"], [type="checkbox"]), textarea, select') && (/^[axru]$/i.test(event.key) || (event.key === 'Enter' && event.target.closest('[data-decide], [data-action="undo"]')))) return event.preventDefault();
    if (!keysOn || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.matches('input:not([type="range"], [type="checkbox"]), textarea, select')) {
      if (event.key === 'Escape') event.target.blur();
      return;
    }
    if ($('#keys')?.open) return;
    // Caps Lock gives capitals.
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (key === '/' && search) {
      event.preventDefault();
      search.focus();
    } else if (key === 'j') step(1);
    else if (key === 'k') step(-1);
    else if (key === 'u') undo();
    else if (key === '?') actions.keys();
    else if (!active?.classList.contains('shot')) return;
    else if (MODES[key]) {
      chooseMode(MODES[key]);
      showArea();
    } else if (key === 'f') {
      if (active.dataset.viewMode === 'flip') flip();
      else if ($('.flip-btn', active)) {
        chooseMode('flip');
        flip(true);
      }
    } else if (key === 'b') actions.outlines();
    else if (key === 'd') actions.details();
    else if (key === 'z') actions.zoom();
    else if (key === 'n') actions.next();
    else if (key === 'p') actions.prev();
    else if (key === 'a') decide('accept');
    else if (key === 'x' || key === 'r') decide('bug');
  });

  window.addEventListener('hashchange', () => {
    const target = document.getElementById(location.hash.slice(1));
    if (target && target !== active && target.matches('.shot, .page')) show(target);
  });

  // Paper has no slider, so it gets the pictures side by side, whatever the screen shows.
  let onScreen;
  const toPaper = (isPaper) => {
    if (isPaper && !onScreen) {
      onScreen = $$('.shot[data-view-mode]').map((shot) => [shot, shot.dataset.viewMode]);
      onScreen.forEach(([shot]) => { shot.dataset.viewMode = 'side-by-side'; });
    } else if (!isPaper && onScreen) {
      onScreen.forEach(([shot, view]) => { shot.dataset.viewMode = view; });
      onScreen = undefined;
    }
  };
  // There, the button that turns it off again is gone.
  matchMedia('screen and (max-width: 62.9375em)').addEventListener('change', (event) => {
    if (!event.matches) return;
    $$('.zoom-full').forEach((stage) => stage.classList.remove('zoom-full'));
    $$('[data-action="zoom"]').forEach((button) => button.setAttribute('aria-pressed', 'false'));
  });

  window.addEventListener('beforeprint', () => toPaper(true));
  window.addEventListener('afterprint', () => toPaper(false));
  matchMedia('print').addEventListener('change', (event) => toPaper(event.matches));

  // What scrolls has to be reachable by keyboard.
  const notices = $('.notices');
  if (notices) {
    const mark = () => {
      const below = notices.scrollHeight - notices.clientHeight;
      if (below > 0) notices.tabIndex = 0;
      else notices.removeAttribute('tabindex');
      notices.classList.toggle('has-more', below - notices.scrollTop > 4);
    };
    new ResizeObserver(mark).observe(notices);
    notices.addEventListener('scroll', mark);
    notices.addEventListener('toggle', mark, true);
  }

  // --- Start --------------------------------------------------------------------

  renderDecisions();
  const linked = location.hash.length > 1 ? document.getElementById(location.hash.slice(1)) : null;
  const first = linked?.matches('.shot, .page')
    ? linked
    : undecided()[0] ?? (queue.length > 0 ? nextSteps : $('#summary') ?? orderedShots()[0] ?? pages[0]);
  show(first);
})();
