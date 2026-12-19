{
  // View tabs: a row of .view-tab buttons that each reveal the .view-panel
  // with a matching data-panel id. Click-driven only (no auto-advance).
  for (const tabRow of document.querySelectorAll('.view-tabs')) {
    const tabs = [...tabRow.querySelectorAll('.view-tab')];
    const group = tabRow.closest('[data-tab-group]') || document;
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        tabs.forEach((t) => t.setAttribute('aria-selected', 'false'));
        tab.setAttribute('aria-selected', 'true');
        for (const panel of group.querySelectorAll('.view-panel')) {
          panel.classList.toggle('is-active', panel.dataset.panel === tab.dataset.tab);
        }
      });
    });
  }

  // Mobile menu
  const head = document.querySelector('.site-head');
  const menuBtn = document.querySelector('.menu-btn');
  if (head && menuBtn) {
    menuBtn.addEventListener('click', () => {
      const open = head.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', String(open));
      menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    });
  }

  // Lesson quizzes: each fieldset has data-answer="a|b|c"
  for (const quiz of document.querySelectorAll('.quiz')) {
    const btn = quiz.querySelector('.check');
    const out = quiz.querySelector('.quiz-result');
    btn.addEventListener('click', () => {
      let right = 0, answered = 0;
      const sets = quiz.querySelectorAll('fieldset');
      for (const fs of sets) {
        const answer = fs.dataset.answer;
        for (const opt of fs.querySelectorAll('.opt')) opt.classList.remove('right', 'wrong');
        const picked = fs.querySelector('input:checked');
        if (!picked) continue;
        answered++;
        const correct = picked.value === answer;
        if (correct) right++;
        picked.closest('.opt').classList.add(correct ? 'right' : 'wrong');
        if (!correct) fs.querySelector('input[value="' + answer + '"]').closest('.opt').classList.add('right');
      }
      out.textContent = answered < sets.length
        ? 'Answer all ' + sets.length + ' questions, then check again.'
        : 'You got ' + right + ' of ' + sets.length + ' right.' + (right === sets.length ? ' Well done.' : ' The correct answers are marked in green.');
    });
  }

  // Simple required-field check shared by the forms
  function check(form) {
    let ok = true;
    for (const el of form.querySelectorAll('[required]')) {
      const err = form.querySelector('#' + el.id + '-err');
      let msg = '';
      if (el.type === 'checkbox') { if (!el.checked) msg = 'Please tick this box to continue.'; }
      else if (!el.value.trim()) msg = 'Please fill this in.';
      else if (el.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(el.value)) msg = 'Please enter a valid email address.';
      else if (el.type === 'password' && el.value.length < 8) msg = 'Use at least 8 characters.';
      if (err) err.textContent = msg;
      el.setAttribute('aria-invalid', msg ? 'true' : 'false');
      if (msg) ok = false;
    }
    return ok;
  }

  // Contact, login and sign-up forms show a message until the backend is connected (Phase 2)
  for (const form of document.querySelectorAll('form[data-demo]')) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!check(form)) return;
      const status = form.querySelector('.status');
      status.textContent = form.dataset.demo;
      status.classList.add('show');
      status.focus();
    });
  }

  // Sign-up: fill the referral code from ?ref=CODE when present
  const ref = document.querySelector('#ref');
  if (ref) {
    try {
      const code = new URLSearchParams(location.search).get('ref');
      if (code) ref.value = code.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 20);
    } catch (e) { /* ignore */ }
  }

  // Footer year
  const y = document.querySelector('#year');
  if (y) y.textContent = String(new Date().getFullYear());

  const prefersMotion = window.matchMedia('(prefers-reduced-motion: no-preference)').matches;

  // Hero dashboard-preview card: count the balance figures up and fill the
  // referral-level bars once, on load. Reduced motion just shows final values.
  const countups = document.querySelectorAll('.countup');
  if (countups.length) {
    const fmt = (cents) => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    countups.forEach((el) => {
      const target = Number(el.dataset.target || 0);
      if (!prefersMotion) { el.textContent = fmt(target); return; }
      const start = performance.now();
      const duration = 1200;
      function tick(now) {
        const p = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - p, 3);
        el.textContent = fmt(Math.round(target * eased));
        if (p < 1) requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
  }
  const fillBars = document.querySelectorAll('.preview-fill span');
  if (fillBars.length) {
    fillBars.forEach((el) => {
      const w = el.dataset.width || 0;
      if (!prefersMotion) { el.style.width = w + '%'; return; }
      requestAnimationFrame(() => requestAnimationFrame(() => { el.style.width = w + '%'; }));
    });
  }

  // Scroll reveal: sections/cards fade + rise into place as they enter the
  // viewport, instead of just appearing. Skipped entirely for anyone who
  // prefers reduced motion - everything just shows up immediately.
  if (prefersMotion && 'IntersectionObserver' in window) {
    const targets = document.querySelectorAll('.band:not(.hero) .card, .band:not(.hero) .price, .signal-card, details.qa, .band:not(.hero) .section-head');
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          io.unobserve(entry.target);
        }
      }
    }, { threshold: 0.15, rootMargin: '0px 0px -40px 0px' });
    targets.forEach((el, i) => {
      el.classList.add('reveal');
      el.style.transitionDelay = (i % 4) * 60 + 'ms';
      io.observe(el);
    });
  }
}
