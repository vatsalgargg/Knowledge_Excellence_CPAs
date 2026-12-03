if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
window.addEventListener('pageshow', () => window.scrollTo({ top: 0, behavior: 'instant' }));

// ── Fast Page Loader Dismissal (CSP Compliant) ───────────────────────────
function dismissLoader() {
  const loader = document.getElementById('pageLoader');
  if (!loader || loader.classList.contains('loader-done')) return;
  loader.classList.add('loader-done');
  setTimeout(() => {
    try { loader.remove(); } catch (_) {}
  }, 450);
}

if (document.readyState === 'complete' || document.readyState === 'interactive') {
  dismissLoader();
} else {
  document.addEventListener('DOMContentLoaded', dismissLoader, { once: true });
  window.addEventListener('load', dismissLoader, { once: true });
}

document.addEventListener('DOMContentLoaded', () => {
  dismissLoader();
  window.scrollTo({ top: 0, behavior: 'instant' });

  // ── Security Logger ──────────────────────────────────────────────────────
  // Local diagnostics only. Never include URLs, field values or provider messages.
  // Server-side failures are logged separately by the Worker.
  const secLog = {
    _fmt: (level, event, detail) => ({
      level, event,
      status: Number.isInteger(detail?.status) ? detail.status : undefined,
      ts: new Date().toISOString(),
    }),
    warn:  (event, detail) => console.warn('[KECPA-SEC]',  JSON.stringify(secLog._fmt('WARN',  event, detail))),
    error: (event, detail) => console.error('[KECPA-SEC]', JSON.stringify(secLog._fmt('ERROR', event, detail))),
    info:  (event, detail) => console.info('[KECPA-SEC]',  JSON.stringify(secLog._fmt('INFO',  event, detail))),
  };

  // ── Form Rate Limiter ─────────────────────────────────────────────────────
  // Browser convenience only; the Worker (/api/contact) enforces Turnstile server-side.
  const RATE_LIMIT_MS = 60_000;
  const RL_KEY = 'kecpa_form_last_submit';
  let lastSubmission = 0;
  function getLastSubmission() {
    try { return parseInt(localStorage.getItem(RL_KEY) || '0', 10) || lastSubmission; }
    catch { return lastSubmission; }
  }
  function isRateLimited() {
    return Date.now() - getLastSubmission() < RATE_LIMIT_MS;
  }
  function markSubmission() {
    lastSubmission = Date.now();
    try { localStorage.setItem(RL_KEY, String(lastSubmission)); }
    catch { /* Private browsers can block storage; retain this session's cooldown. */ }
  }

  // ── Input Sanitizer ───────────────────────────────────────────────────────
  // Strips all HTML tags, script-injectable characters, and dangerous patterns
  // from a string before it is sent anywhere. Defense against XSS / script injection.
  function sanitize(str) {
    if (typeof str !== 'string') return '';
    return str
      .replace(/</g, '&lt;')          // block < (HTML tags / script injection)
      .replace(/>/g, '&gt;')          // block >
      .replace(/&(?!amp;|lt;|gt;|quot;|#\d+;)/g, '&amp;') // escape stray &
      .replace(/"/g, '&quot;')        // block attribute injection
      .replace(/'/g, '&#x27;')        // block attribute injection
      .replace(/`/g, '&#x60;')        // block template literal injection
      .replace(/javascript:/gi, '')   // block javascript: URIs
      .replace(/on\w+\s*=/gi, '')     // block inline event handlers (onclick= etc.)
      .trim();
  }

  // ── Field Validators ──────────────────────────────────────────────────────
  // Each returns null if valid, or an error string if invalid.
  const ALLOWED_SERVICES = [
    '', 'Financial Accounting & Reporting', 'Tax Preparation, Advisory & Planning',
    'Audit Support & Compliance', 'Bookkeeping & Payroll', 'Virtual CFO & Advisory'
  ];

  const validators = {
    name(v) {
      if (!v || v.length < 2)  return 'Name must be at least 2 characters.';
      if (v.length > 80)       return 'Name must be 80 characters or fewer.';
      if (!/^[A-Za-z\s'-]+$/.test(v)) return 'Name may only contain letters, spaces, hyphens, and apostrophes.';
      return null;
    },
    phone(v) {
      if (!v || v.length < 7)  return 'Phone number must be at least 7 digits.';
      if (v.length > 20)       return 'Phone number must be 20 characters or fewer.';
      if (!/^\+?[0-9\s()-]+$/.test(v)) return 'Enter a valid phone number.';
      return null;
    },
    email(v) {
      if (!v)                  return 'Email address is required.';
      if (v.length > 254)      return 'Email address is too long.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'Enter a valid email address.';
      return null;
    },
    service(v) {
      if (!ALLOWED_SERVICES.includes(v)) {
        secLog.warn('INVALID_SELECT_VALUE', { field: 'service', value: v });
        return 'Please select a valid service from the list.';
      }
      return null;
    },
    message(v) {
      if (v.length > 2000) return 'Message must be 2,000 characters or fewer.';
      return null;
    }
  };

  // Show / clear inline validation errors
  function showFieldError(id, msg) {
    let el = document.getElementById(id + '_err');
    if (!el) {
      el = document.createElement('span');
      el.id = id + '_err';
      el.className = 'field-error';
      el.setAttribute('role', 'alert');
      document.getElementById(id)?.insertAdjacentElement('afterend', el);
    }
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
    const field = document.getElementById(id);
    field?.setAttribute('aria-invalid', String(Boolean(msg)));
    field?.setAttribute('aria-describedby', el.id);
  }

  // 1. NAVBAR SCROLL
  const navbar = document.getElementById('navbar');

  // 2. MOBILE MENU
  const menuToggle = document.getElementById('menuToggle');
  const navLinks = document.getElementById('navLinks');
  function setMenu(isOpen) {
    navLinks.classList.toggle('open', isOpen);
    menuToggle.classList.toggle('open', isOpen);
    menuToggle.setAttribute('aria-expanded', String(isOpen));
    menuToggle.setAttribute('aria-label', isOpen ? 'Close navigation' : 'Open navigation');
  }
  menuToggle.addEventListener('click', () => setMenu(!navLinks.classList.contains('open')));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && navLinks.classList.contains('open')) {
      setMenu(false);
      menuToggle.focus();
    }
  });
  document.addEventListener('click', event => {
    if (!navbar.contains(event.target)) setMenu(false);
  });
  navbar.addEventListener('focusout', event => {
    if (!navbar.contains(event.relatedTarget)) setMenu(false);
  });
  window.matchMedia('(min-width: 1025px)').addEventListener('change', () => setMenu(false));
  navLinks.querySelectorAll('a').forEach(link => {
    link.addEventListener('click', () => {
      setMenu(false);
    });
  });

  // 3. SCROLL REVEAL
  // Native scroll: pinned service photos and finite reveals.
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const servicePhotos = [...document.querySelectorAll('.service-photo')];
  const serviceIndex = document.querySelector('.service-photo-index');

  const cards = [...document.querySelectorAll('.service-card')];
  const processSteps = [...document.querySelectorAll('.process-step')];
  const process = document.getElementById('process');
  const progress = document.querySelector('.reading-progress');
  const navAnchors = [...navLinks.querySelectorAll('.nav-link')];
  const sections = [...document.querySelectorAll('main > section[id]')];
  const clamp = value => Math.min(1, Math.max(0, value));
  // Reveal once, with content visible even when observation/animation is unavailable.
  // Individual translate avoids competing with the scroll-driven card transforms.
  const revealAnimations = new Set();
  const pendingReveals = new WeakMap();
  const revealTargets = [...document.querySelectorAll('.reveal-up, .reveal-left, .reveal-right, .footer-col, .footer-brand, .footer-wordmark')];
  if ('IntersectionObserver' in window && typeof Element.prototype.animate === 'function') {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(({ target, isIntersecting }) => {
        if (!isIntersecting) return;
        observer.unobserve(target);
        target.classList.add('motion-entered');
        const animation = pendingReveals.get(target);
        if (!animation || animation.playState === 'idle') return;
        if (motionPreference.matches || target.contains(document.activeElement)) animation.cancel();
        else animation.play();
      });
    }, { threshold: 0, rootMargin: '0px 0px 64px 0px' });
    revealTargets.forEach(target => {
        const bounds = target.getBoundingClientRect();
        // Never hide content already on screen. Prepare offscreen reveals before scrolling.
        if (motionPreference.matches || bounds.top < innerHeight || target.contains(document.activeElement)) return;
        const mobile = window.innerWidth <= 760;
        const sideways = window.innerWidth > 760 && target.matches('.reveal-left, .reveal-right');
        const fromLeft = target.matches('.reveal-left');
        const room = Math.max(0, (fromLeft ? bounds.left : innerWidth - bounds.right) - 2);
        const x = sideways ? Math.min(48, room) * (fromLeft ? -1 : 1) : 0;
        const siblings = [...target.parentElement.children].filter(el => revealTargets.includes(el));
        const delay = mobile ? 0 : Math.min(Math.max(0, siblings.indexOf(target)) * 120, 300);
        const animation = target.animate([
          { opacity: 0, translate: `${x}px ${mobile ? 16 : sideways ? 24 : 56}px` },
          { opacity: 1, translate: '0px 0px' }
        ], { duration: mobile ? 400 : 950, delay, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' });
        animation.pause();
        pendingReveals.set(target, animation);
        revealAnimations.add(animation);
        animation.finished.then(() => revealAnimations.delete(animation), () => revealAnimations.delete(animation));
        observer.observe(target);
    });
  }
  document.addEventListener('focusin', () => {
    revealAnimations.forEach(animation => {
      if (animation.effect.target.contains(document.activeElement)) animation.cancel();
    });
  });
  // Read untransformed layout on resize only. Measuring animated bounds on every
  // scroll creates feedback and visible judder as cards rotate into position.
  let cardLayout = [], stepLayout = [];
  function measureMotion() {
    const measure = el => {
      let top = 0;
      for (let node = el; node; node = node.offsetParent) top += node.offsetTop;
      return { top, height: el.offsetHeight };
    };
    cardLayout = cards.map(measure);
    let stepTop = measure(document.querySelector('.process-steps')).top;
    stepLayout = processSteps.map(step => {
      const rect = { top: stepTop, height: step.offsetHeight };
      stepTop += step.offsetHeight + parseFloat(getComputedStyle(step).marginBottom);
      return rect;
    });
  }
  measureMotion();
  let frame = 0;
  function renderMotion() {
    frame = 0;
    const height = window.innerHeight;
    const reduced = motionPreference.matches;
    const desktop = window.innerWidth > 760;
    const processRect = process.getBoundingClientRect();

    const cardRects = cardLayout.map(rect => ({ top: rect.top - window.scrollY, bottom: rect.top + rect.height - window.scrollY }));
    const sectionRects = sections.map(section => section.getBoundingClientRect());
    const scrollRange = document.documentElement.scrollHeight - height;
    progress.style.transform = `scaleX(${clamp(window.scrollY / Math.max(1, scrollRange))})`;
    navbar.classList.toggle('scrolled', window.scrollY > 30);
    const current = sections.filter((section, i) => sectionRects[i].top < height * .4).at(-1)?.id || 'home';
    navAnchors.forEach(link => {
      if (link.hash === `#${current}`) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
    const activeService = Math.max(0, cardRects.findLastIndex(rect => rect.top < height * .6));
    servicePhotos.forEach((photo, i) => photo.classList.toggle('is-active', i === activeService));
    serviceIndex.textContent = `0${activeService + 1} / 05`;
    if (reduced) {
      revealAnimations.forEach(animation => animation.cancel());
      [...cards, ...processSteps].forEach(el => el.style.transform = '');
      return;
    }
    // Phone cards use only the one-time reveal, not a second scroll transform.
    if (!desktop) {
      [...cards, ...processSteps].forEach(el => el.style.transform = '');
      return;
    }
    cards.forEach((card, i) => {
      const rect = cardRects[i];
      if (rect.bottom < 0 || rect.top > height) return;
      const enter = clamp((rect.top - height * .35) / (height * .65));
      card.style.transform = `translateY(${enter * (desktop ? 48 : 16)}px)`;
    });
    processSteps.forEach((step, i) => {
      if (processRect.bottom < 0 || processRect.top > height) return;
      const p = clamp((height * .9 - (stepLayout[i].top - window.scrollY)) / (height * .45));
      const next = stepLayout[i + 1];
      const covered = next ? clamp((height * .7 - (next.top - window.scrollY)) / (height * .7 - 48)) : 0;
      step.style.transform = desktop ? `scale(${.92 + p * .08 - covered * .045})` : `translateY(${(1-p)*16}px)`;
    });
  }
  function scheduleMotion() { if (!frame) frame = requestAnimationFrame(renderMotion); }
  window.addEventListener('scroll', scheduleMotion, { passive: true });
  window.addEventListener('resize', () => { measureMotion(); scheduleMotion(); }, { passive: true });
  motionPreference.addEventListener('change', scheduleMotion);
  document.fonts.ready.then(() => { measureMotion(); scheduleMotion(); });
  window.addEventListener('load', () => { measureMotion(); scheduleMotion(); }, { once: true });
  scheduleMotion();


  // 6. SCROLL TO TOP
  document.getElementById('scrollTop')?.addEventListener('click', (e) => {
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: motionPreference.matches ? 'instant' : 'smooth' });
  });

  // 7. CONTACT FORM — with sanitization, validation, rate limiting, honeypot
  const contactForm = document.getElementById('contactForm');
  const submitBtn   = document.getElementById('submitBtn');
  const formStatus  = document.getElementById('formStatus');

  // Character counter for message field
  const msgArea    = document.getElementById('message');
  const msgCounter = document.getElementById('msgCounter');
  if (msgArea && msgCounter) {
    msgArea.addEventListener('input', () => {
      const len = msgArea.value.length;
      msgCounter.textContent = `${len} / 2000`;
      msgCounter.style.color = len > 1800 ? '#dc2626' : '';
    });
  }

  // ── Cloudflare Turnstile ──────────────────────────────────────────────────
  // The script loads only when the form comes near the screen (or gets focus), so it
  // never costs the first paint. The Worker checks each token with the secret key.
  const tsBox = document.getElementById('turnstileWidget');
  let tsLoading = null;
  let tsWidgetId = null;
  let tsToken = '';
  let tsWaiters = [];
  function setTurnstileToken(token) {
    tsToken = token || '';
    if (tsToken) { tsWaiters.forEach(fn => fn(tsToken)); tsWaiters = []; }
  }
  function loadTurnstile() {
    if (!tsBox) return Promise.reject(new Error('no widget'));
    if (tsLoading) return tsLoading;
    tsLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    }).then(() => {
      tsWidgetId = window.turnstile.render(tsBox, {
        sitekey: tsBox.dataset.sitekey,
        action: 'contact',
        theme: 'light',
        size: 'flexible',
        appearance: 'interaction-only',
        'refresh-expired': 'auto',
        callback: setTurnstileToken,
        'expired-callback': () => setTurnstileToken(''),
        'error-callback': () => { setTurnstileToken(''); return true; },
        'before-interactive-callback': () => tsBox.classList.add('is-visible'),
        'after-interactive-callback': () => tsBox.classList.remove('is-visible'),
      });
    });
    tsLoading.catch(() => secLog.warn('TURNSTILE_LOAD_FAILED'));
    return tsLoading;
  }
  // Resolves with a token, or '' if none arrives in time.
  function waitForTurnstileToken(ms) {
    if (tsToken) return Promise.resolve(tsToken);
    return new Promise(resolve => {
      const done = token => { clearTimeout(timer); resolve(token); };
      const timer = setTimeout(() => { tsWaiters = tsWaiters.filter(fn => fn !== done); resolve(''); }, ms);
      tsWaiters.push(done);
    });
  }
  function resetTurnstile() {
    // A token works once only, so get a fresh one after every send.
    setTurnstileToken('');
    if (tsWidgetId !== null) { try { window.turnstile.reset(tsWidgetId); } catch { /* widget gone */ } }
  }
  if (contactForm && tsBox) {
    contactForm.addEventListener('focusin', () => { loadTurnstile().catch(() => {}); }, { once: true });
    if ('IntersectionObserver' in window) {
      const tsObserver = new IntersectionObserver(entries => {
        if (entries.some(en => en.isIntersecting)) { tsObserver.disconnect(); loadTurnstile().catch(() => {}); }
      }, { rootMargin: '600px 0px' });
      tsObserver.observe(contactForm);
    } else {
      loadTurnstile().catch(() => {});
    }
  }

  if (contactForm) {
    contactForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      // 1. Honeypot check
      const honeypot = contactForm.querySelector('input[name="_gotcha"]');
      if (honeypot && honeypot.value) {
        secLog.warn('HONEYPOT_TRIGGERED', { field: '_gotcha' });
        return;
      }

      // 2. Rate limit check
      if (isRateLimited()) {
        const remaining = Math.ceil((RATE_LIMIT_MS - (Date.now() - getLastSubmission())) / 1000);
        secLog.warn('RATE_LIMIT_HIT', { cooldown_s: remaining });
        formStatus.className = 'form-status error';
        formStatus.textContent = `⚠️ Please wait ${remaining}s before sending another message.`;
        return;
      }

      submitBtn.disabled = true;
      submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Sending…';
      formStatus.className = 'form-status';
      formStatus.textContent = '';

      // 3. Validate all fields — show inline errors, abort if any fail
      const fields = { name: 'name', phone: 'phone', email: 'email', service: 'service', message: 'message' };
      let hasError = false;
      for (const [field, id] of Object.entries(fields)) {
        const el  = document.getElementById(id);
        const val = el ? el.value : '';
        const err = validators[field] ? validators[field](val) : null;
        showFieldError(id, err);
        if (err) hasError = true;
      }
      if (hasError) {
        secLog.warn('VALIDATION_FAILED', { fields: Object.keys(fields) });
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Send message';
        contactForm.querySelector('[aria-invalid="true"]')?.focus();
        return;
      }

      // 4. Turnstile — wait briefly for the token; the Worker rejects sends without one
      const turnstileToken = await loadTurnstile().then(() => waitForTurnstileToken(8000), () => null);
      if (!turnstileToken) {
        secLog.warn('TURNSTILE_NO_TOKEN');
        formStatus.className = 'form-status error';
        formStatus.textContent = turnstileToken === null
          ? 'The security check could not load. Please refresh the page, or email support@knowledgeexcellencecpa.com.'
          : 'Please complete the security check above, then press Send message again.';
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Send message';
        return;
      }

      // 5. Sanitize — build a clean FormData with stripped values only
      const cleanData = new FormData();
      cleanData.append('name',    sanitize(document.getElementById('name').value));
      cleanData.append('phone',   sanitize(document.getElementById('phone').value));
      cleanData.append('email',   sanitize(document.getElementById('email').value));
      cleanData.append('service', sanitize(document.getElementById('service').value));
      cleanData.append('message', sanitize(document.getElementById('message').value));
      cleanData.append('cf-turnstile-response', turnstileToken);

      try {
        const res = await fetch(contactForm.action, {
          method: 'POST',
          body: cleanData,
          headers: { 'Accept': 'application/json' }
        });

        if (res.ok) {
          markSubmission();
          secLog.info('FORM_SUBMIT_SUCCESS', { status: res.status });
          formStatus.className = 'form-status success';
          formStatus.textContent = '✅ Thank you! We\'ll be in touch within 24 hours.';
          contactForm.reset();
          if (msgCounter) msgCounter.textContent = '0 / 2000';
        } else {
          const data = await res.json().catch(() => ({}));
          const msg = data.errors ? data.errors.map(e => e.message).join(', ') : 'Submission failed.';
          secLog.error('FORM_SUBMIT_FAILED', { status: res.status, msg });
          formStatus.className = 'form-status error';
          formStatus.textContent = '❌ ' + msg;
        }
      } catch (err) {
        secLog.error('FORM_NETWORK_ERROR', { message: err.message });
        formStatus.className = 'form-status error';
        formStatus.textContent = '❌ Network error. Please email us directly.';
      } finally {
        resetTurnstile();
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fas fa-paper-plane"></i> Send message';
      }
    });
  }

  // ── INTRO VIDEO ───────────────────────────────────────────────────────────
  // Nothing ever autoplays: each player shows its cover and a branded play button,
  // and starts only when that button is pressed. Without JS, native controls remain.
  const introVideo = document.getElementById('introVideo');
  // Covers load only when a player is about to be seen, so they never compete
  // with the first paint on slow connections.
  const loadPoster = video => { if (video?.dataset.poster && !video.poster) video.poster = video.dataset.poster; };
  if (introVideo) {
    if ('IntersectionObserver' in window) {
      const posterObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) { loadPoster(introVideo); posterObserver.disconnect(); }
      }, { rootMargin: '800px 0px' });
      posterObserver.observe(introVideo);
    } else {
      loadPoster(introVideo);
    }
  }
  document.querySelectorAll('.intro-video-frame').forEach(frame => {
    const video = frame.querySelector('video');
    const play = frame.querySelector('.intro-video-play');
    if (!video || !play) return;
    video.controls = false;
    play.hidden = false;
    play.addEventListener('click', () => {
      play.hidden = true;
      video.controls = true;
      video.play().catch(() => {});
      video.focus({ preventScroll: true });
    });
  });

  // Pop-up player for the hero and Partner Pass links. It opens on the cover;
  // closing (×, Esc or backdrop) always pauses.
  const videoModal = document.getElementById('videoModal');
  const modalVideo = document.getElementById('modalVideo');
  if (videoModal && modalVideo && typeof videoModal.showModal === 'function') {
    let videoReturn = null;
    const openVideo = () => {
      videoReturn = document.activeElement;
      introVideo?.pause();
      setMenu(false);
      document.documentElement.classList.add('pp-open');
      loadPoster(modalVideo);
      videoModal.showModal();
      videoModal.querySelector('.intro-video-play:not([hidden])')?.focus();
    };
    // Pause the moment closing starts: the dialog's 'close' event fires a task after it
    // closes, so pausing only there let a moment of audio play on after Esc or ×.
    const closeVideo = () => { modalVideo.pause(); videoModal.close(); };
    videoModal.addEventListener('cancel', () => modalVideo.pause());
    videoModal.addEventListener('close', () => {
      modalVideo.pause();
      document.documentElement.classList.remove('pp-open');
      videoReturn?.focus?.({ preventScroll: true });
    });
    document.getElementById('videoModalClose').addEventListener('click', closeVideo);
    videoModal.addEventListener('click', event => { if (event.target === videoModal) closeVideo(); });
    document.querySelectorAll('[data-video-open]').forEach(button => button.addEventListener('click', () => {
      if (document.getElementById('partnerPass')?.open) {
        document.dispatchEvent(new CustomEvent('kecpa:close-pass'));
        setTimeout(openVideo, motionPreference.matches ? 0 : 340);
      } else {
        openVideo();
      }
    }));
  }

  // ── PARTNER PASS POPUP ────────────────────────────────────────────────────
  // Outreach to CPA firms outside India. It never covers the page on arrival (Google's
  // intrusive-interstitial guidance, and it would otherwise become the page's Largest
  // Contentful Paint). It opens on its own at most once per browser session, and only
  // after the visitor engages: scrolling halfway down the page, or spending 20 s on the
  // page and then interacting. On phones it never opens on its own on the first page
  // view of a session. The reopen tab lets anyone open it at any time.
  // sessionStorage holds only "already shown" and a page-view count; the typed firm name
  // is never stored and never leaves the page unless the visitor submits the contact form.
  const pp = document.getElementById('partnerPass');
  if (pp && typeof pp.showModal === 'function') {
    const swing = document.getElementById('ppSwing');
    const ppForm = document.getElementById('ppForm');
    const firmInput = document.getElementById('ppFirm');
    const cardName = document.getElementById('ppCardName');
    const status = document.getElementById('ppStatus');
    const statusText = document.getElementById('ppStatusText');
    const serial = document.getElementById('ppSerial');
    const reopen = document.getElementById('ppReopen');
    const stage = pp.querySelector('.pp-stage');
    let lastFocus = null;
    let passOpened = false;

    // sessionStorage can be missing or throw (private mode, blocked site data).
    const PASS_SHOWN_KEY = 'kecpa:partner-pass';
    const PAGE_VIEWS_KEY = 'kecpa:page-views';
    const recall = key => { try { return sessionStorage.getItem(key); } catch { return null; } };
    const remember = (key, value) => { try { sessionStorage.setItem(key, value); } catch { /* not persisted */ } };

    // Damped pendulum: runs only while the badge is moving, then stops its frame loop.
    let angle = 0, velocity = 0, swingFrame = 0, lastTick = 0;
    function swingStep(now) {
      const dt = Math.min((now - lastTick) / 1000, 0.032);
      lastTick = now;
      velocity += (-42 * angle - 1.7 * velocity) * dt;
      angle += velocity * dt;
      swing.style.setProperty('--pp-angle', `${angle.toFixed(3)}deg`);
      swing.style.setProperty('--pp-tilt', (angle / 10).toFixed(3));
      if (Math.abs(angle) < 0.02 && Math.abs(velocity) < 0.05) {
        angle = velocity = 0;
        swing.style.setProperty('--pp-angle', '0deg');
        swingFrame = 0;
        return;
      }
      swingFrame = requestAnimationFrame(swingStep);
    }
    function nudge(impulse) {
      if (motionPreference.matches) return;
      velocity = Math.max(-140, Math.min(140, velocity + impulse));
      if (!swingFrame) { lastTick = performance.now(); swingFrame = requestAnimationFrame(swingStep); }
    }
    swing.addEventListener('animationend', () => {
      swing.classList.add('is-settled');
      nudge(70);
    });
    pp.querySelector('.pp-hang').addEventListener('pointermove', event => {
      if (event.pointerType === 'mouse') nudge(event.movementX * 0.9);
    });
    pp.querySelector('.pp-hang').addEventListener('pointerdown', () => nudge(angle >= 0 ? -60 : 60));

    // Live badge personalization (textContent only).
    const cleanFirm = value => value.replace(/[^\p{L}\p{N} &.,'-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 48);
    function renderBadge() {
      const firm = cleanFirm(firmInput.value);
      const active = firm.length >= 2;
      cardName.textContent = firm || 'Your CPA Firm';
      cardName.classList.toggle('is-placeholder', !firm);
      status.classList.toggle('is-active', active);
      statusText.textContent = active ? 'Pass activated' : 'Add your firm name';
      let hash = 0;
      for (const ch of firm.toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)) % 9973;
      serial.textContent = `No. 2027-${String(firm ? hash : 0).padStart(4, '0')}`;
    }
    let wasActive = false;
    firmInput.addEventListener('input', () => {
      renderBadge();
      const active = status.classList.contains('is-active');
      if (active !== wasActive) nudge(active ? 45 : -25);
      wasActive = active;
    });

    function openPass() {
      if (pp.open) return;
      passOpened = true;
      lastFocus = document.activeElement;
      setMenu(false);
      reopen.hidden = true;
      swing.classList.remove('is-settled');
      angle = velocity = 0;
      swing.style.setProperty('--pp-angle', '0deg');
      document.documentElement.classList.add('pp-open');
      pp.showModal();
      stage.scrollTop = 0;
    }
    function closePass(kind = 'dismissed') {
      if (!pp.open || pp.classList.contains('is-closing')) return;
      const finish = () => {
        pp.classList.remove('is-closing');
        pp.close();
        document.documentElement.classList.remove('pp-open');
        cancelAnimationFrame(swingFrame);
        swingFrame = 0;
        reopen.hidden = kind === 'claimed';
        remember(PASS_SHOWN_KEY, kind);
        if (kind !== 'claimed') lastFocus?.focus?.({ preventScroll: true });
      };
      if (motionPreference.matches) return finish();
      pp.classList.add('is-closing');
      setTimeout(finish, 320);
    }

    pp.addEventListener('cancel', event => { event.preventDefault(); closePass(); });
    document.addEventListener('kecpa:close-pass', () => closePass());
    document.getElementById('ppClose').addEventListener('click', () => closePass());
    document.getElementById('ppLater').addEventListener('click', () => closePass());
    stage.addEventListener('click', event => {
      if (event.target === stage || event.target.classList.contains('pp-grid')) closePass();
    });
    reopen.addEventListener('click', openPass);
    // Keep the reopen tab off the hero, where it would cover the hero actions.
    const placeReopen = () => reopen.classList.toggle('is-away', scrollY < innerHeight * 0.7);
    addEventListener('scroll', placeReopen, { passive: true });
    placeReopen();

    ppForm.addEventListener('submit', event => {
      event.preventDefault();
      const firm = cleanFirm(firmInput.value);
      const message = document.getElementById('message');
      if (message && !message.value.trim()) {
        message.value = `Partner Pass request${firm ? ` from ${firm}` : ''}: we are a CPA firm outside India `
          + 'interested in outsourcing bookkeeping, tax return preparation, and advisory support.';
        message.dispatchEvent(new Event('input', { bubbles: true }));
      }
      closePass('claimed');
      setTimeout(() => {
        document.getElementById('contact')?.scrollIntoView({ behavior: motionPreference.matches ? 'auto' : 'smooth' });
        setTimeout(() => document.getElementById('name')?.focus({ preventScroll: true }), motionPreference.matches ? 0 : 700);
      }, motionPreference.matches ? 0 : 340);
    });

    // ── Auto-open on engagement, once per session ──
    const AUTO_OPEN_SCROLL = 0.5;      // fraction of the scrollable page
    const AUTO_OPEN_DELAY = 20_000;    // ms on the page before an interaction may open it
    const isPhone = window.matchMedia('(max-width: 760px)').matches;
    const pageViews = Number(recall(PAGE_VIEWS_KEY) || 0) + 1;
    remember(PAGE_VIEWS_KEY, String(pageViews));
    const alreadyShown = recall(PASS_SHOWN_KEY);

    if (alreadyShown || (isPhone && pageViews === 1)) {
      // No auto-open on this view; offer the tab instead (unless they already claimed it).
      reopen.hidden = alreadyShown === 'claimed';
    } else {
      const INPUT_EVENTS = ['pointerdown', 'wheel', 'touchstart', 'keydown'];
      let timeUp = false;
      let interacted = false;
      const busy = () => document.querySelector('dialog[open]')
        || document.getElementById('navLinks')?.classList.contains('open')
        || document.activeElement?.matches?.('input, textarea, select');
      const scrolledFar = () => {
        const scrollable = document.documentElement.scrollHeight - innerHeight;
        return scrollable > 0 && scrollY / scrollable >= AUTO_OPEN_SCROLL;
      };
      const stop = () => {
        clearTimeout(timer);
        removeEventListener('scroll', onScroll);
        INPUT_EVENTS.forEach(type => removeEventListener(type, onInteract));
      };
      const tryOpen = () => {
        if (passOpened) return stop(); // already opened from the reopen tab
        if (busy()) return;
        stop();
        remember(PASS_SHOWN_KEY, 'shown');
        openPass();
      };
      // Only scrolling the visitor does counts: anchor jumps and scroll restoration also
      // fire scroll events. Any real input also ends LCP measurement, so the pass can
      // never be recorded as the page's largest paint.
      function onScroll() {
        if (interacted && (scrolledFar() || timeUp)) tryOpen();
      }
      function onInteract() { interacted = true; }
      const timer = setTimeout(() => {
        timeUp = true;
        if (interacted) tryOpen();
      }, AUTO_OPEN_DELAY);
      addEventListener('scroll', onScroll, { passive: true });
      INPUT_EVENTS.forEach(type => addEventListener(type, onInteract, { passive: true }));
    }
  }

  // Log unhandled JS errors (unusual JS exceptions may indicate tampering)
  window.addEventListener('error', (e) => {
    secLog.error('UNHANDLED_JS_ERROR', { message: e.message, file: e.filename, line: e.lineno });
  });

  // Log failed resource loads (CSP violations, blocked scripts, missing assets)
  window.addEventListener('error', (e) => {
    if (e.target && e.target !== window) {
      secLog.warn('RESOURCE_LOAD_FAILED', { tag: e.target.tagName, src: e.target.src || e.target.href });
    }
  }, true);

});
