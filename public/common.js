// common.js - shared by every page: loader, clock, leadership showcase, live updates, login guard and role menus
document.body.classList.add('app');
const COLLEGE_LOGO = '<img src="images/college-logo.jpg" alt="" class="brand-mark-image">';
const LEADERS = [
  {
    name: 'Steve Jobs',
    role: 'Co-founder, Apple',
    quote: 'Stay hungry. Stay foolish.',
    source: 'Stanford Commencement Address · 2005',
    sourceUrl: 'https://news.stanford.edu/stories/2005/06/youve-got-find-love-jobs-says',
    image: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ae/Steve_Jobs_Headshot_2010_%28cropped_6%29.jpg/960px-Steve_Jobs_Headshot_2010_%28cropped_6%29.jpg'
  },
  {
    name: 'Jeff Bezos',
    role: 'Founder, Amazon',
    quote: 'Cleverness is a gift, kindness is a choice.',
    source: 'Princeton Baccalaureate Address · 2010',
    sourceUrl: 'https://www.princeton.edu/news/2010/05/30/amazoncom-founder-jeff-bezos-addresses-2010-princeton-baccalaureate',
    image: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fc/260202-D-PM193-2205_SECWAR_Arsenal_of_Freedom_Tour_-_Florida_%283x4_cropped_on_Bezos_and_rotated%29.jpg/960px-260202-D-PM193-2205_SECWAR_Arsenal_of_Freedom_Tour_-_Florida_%283x4_cropped_on_Bezos_and_rotated%29.jpg'
  },
  {
    name: 'James Clear',
    role: 'Author, Atomic Habits',
    quote: 'You do not rise to the level of your goals. You fall to the level of your systems.',
    source: 'Atomic Habits · official summary',
    sourceUrl: 'https://jamesclear.com/atomic-habits-summary',
    image: 'https://upload.wikimedia.org/wikipedia/commons/1/17/James_Clear_in_2010.jpg'
  },
  {
    name: 'Angela Duckworth',
    role: 'Psychologist and author',
    quote: 'Grit is passion and perseverance for very long-term goals.',
    source: 'TED Talk · Grit: The Power of Passion and Perseverance',
    sourceUrl: 'https://www.ted.com/talks/angela_lee_duckworth_grit_the_power_of_passion_and_perseverance/transcript',
    image: 'https://upload.wikimedia.org/wikipedia/commons/f/fa/Angela_Duckworth%2C_2017_%28cropped%29.jpg'
  },
  {
    name: 'Jocko Willink',
    role: 'Author and retired Navy SEAL officer',
    quote: 'Discipline equals freedom.',
    source: 'Discipline Equals Freedom: Field Manual',
    sourceUrl: 'https://jocko.com/books/',
    image: 'https://upload.wikimedia.org/wikipedia/commons/f/ff/Jocko-Willink-SEAL.jpg'
  },
  {
    name: 'Viktor Frankl',
    role: 'Psychiatrist and author',
    quote: 'When we are no longer able to change a situation, we are challenged to change ourselves.',
    source: "Man's Search for Meaning",
    sourceUrl: 'https://www.beacon.org/Mans-Search-for-Meaning-P152.aspx',
    image: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/f/fe/Viktor_Frankl2.jpg/960px-Viktor_Frankl2.jpg'
  },
  {
    name: 'Marcus Aurelius',
    role: 'Roman emperor and Stoic philosopher',
    quote: 'The happiness of your life depends upon the quality of your thoughts.',
    source: 'Meditations · Book 5',
    sourceUrl: 'https://www.gutenberg.org/files/2680/2680-h/2680-h.htm',
    image: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/e/ec/MSR-ra-61-b-1-DM.jpg/960px-MSR-ra-61-b-1-DM.jpg'
  },
  {
    name: 'Benjamin Franklin',
    role: 'Writer, inventor, and statesman',
    quote: 'Well done is better than well said.',
    source: "Poor Richard's Almanack",
    sourceUrl: 'https://en.wikisource.org/wiki/Poor_Richard%27s_Almanack',
    image: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/8/87/Joseph_Siffrein_Duplessis_-_Benjamin_Franklin_-_Google_Art_Project.jpg/960px-Joseph_Siffrein_Duplessis_-_Benjamin_Franklin_-_Google_Art_Project.jpg'
  },
  {
    name: 'Abraham Lincoln',
    role: '16th President of the United States',
    quote: 'Government of the people, by the people, for the people.',
    source: 'Gettysburg Address · 1863',
    sourceUrl: 'https://en.wikisource.org/wiki/Gettysburg_Address',
    image: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Abraham_Lincoln_O-77_matte_collodion_print.jpg/960px-Abraham_Lincoln_O-77_matte_collodion_print.jpg'
  },
  {
    name: 'Theodore Roosevelt',
    role: '26th President of the United States',
    quote: 'It is not the critic who counts.',
    source: 'Citizenship in a Republic · 1910',
    sourceUrl: 'https://en.wikisource.org/wiki/Citizenship_in_a_Republic',
    image: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/2b/Theodore_Roosevelt_by_the_Pach_Bros_%284x5_cropped%29_%283%29.jpg/960px-Theodore_Roosevelt_by_the_Pach_Bros_%284x5_cropped%29_%283%29.jpg'
  }
];
document.querySelectorAll('.brand-mark').forEach(e => e.innerHTML = COLLEGE_LOGO);
const reveal = () => document.body.classList.add('go');

const SHOWCASE_MARKUP = '<section class="hero"><div class="shell"><div class="leader-showcase" aria-label="Leaders and wisdom showcase">' +
  '<div class="leader-intro-portraits" aria-hidden="true"></div>' +
  '<div class="leader-visual"><div class="leader-photo-frame has-fallback"><div class="leader-photo-fallback" aria-hidden="true"><span></span></div>' +
  '<img class="leader-photo is-active" alt="" decoding="async" referrerpolicy="no-referrer">' +
  '<img class="leader-photo" alt="" aria-hidden="true" decoding="async" referrerpolicy="no-referrer"></div>' +
  '<a class="leader-photo-credit" target="_blank" rel="noopener noreferrer">Portrait source · Wikimedia Commons</a></div>' +
  '<div class="leader-copy"><p class="leader-kicker" data-reveal>LEADERS &amp; WISDOM SHOWCASE <span class="leader-context"></span></p>' +
  '<h1 class="sr-only">Leaders and wisdom</h1><blockquote class="leader-quote" data-reveal></blockquote>' +
  '<div class="leader-byline" data-reveal><h2 class="leader-name"></h2><p class="leader-role"></p></div>' +
  '<a class="leader-source" data-reveal target="_blank" rel="noopener noreferrer"></a>' +
  '<div class="leader-controls"><button class="leader-previous" type="button" aria-label="Show previous leader">&larr;</button>' +
  '<span class="leader-count" aria-live="polite"></span><button class="leader-next" type="button" aria-label="Show next leader">&rarr;</button></div>' +
  '</div></div></div></section>';

function createFallbackPortrait() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500"><rect width="400" height="500" fill="#0b0b0b"/><circle cx="200" cy="170" r="72" fill="#555"/><path d="M58 440c8-105 62-160 142-160s134 55 142 160" fill="#555"/></svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

function commonsFilePage(imageUrl) {
  const path = new URL(imageUrl).pathname;
  const filename = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)).replace(/^\d+px-/, '');
  return 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(filename);
}

function initLeaderShowcase(showcase) {
  const layers = Array.from(showcase.querySelectorAll('.leader-photo'));
  const frame = showcase.querySelector('.leader-photo-frame');
  const introPortraits = showcase.querySelector('.leader-intro-portraits');
  const copy = showcase.querySelector('.leader-copy');
  const quote = showcase.querySelector('.leader-quote');
  const name = showcase.querySelector('.leader-name');
  const role = showcase.querySelector('.leader-role');
  const source = showcase.querySelector('.leader-source');
  const photoCredit = showcase.querySelector('.leader-photo-credit');
  const count = showcase.querySelector('.leader-count');
  const slideCount = LEADERS.length + 1;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const fallbackPortrait = createFallbackPortrait();
  LEADERS.forEach(person => {
    const portrait = document.createElement('img');
    portrait.src = person.image;
    portrait.alt = person.name + ' portrait';
    portrait.decoding = 'async';
    portrait.referrerPolicy = 'no-referrer';
    portrait.onerror = () => {
      portrait.onerror = null;
      portrait.src = fallbackPortrait;
    };
    introPortraits.appendChild(portrait);
  });
  let current = 0, activeLayer = 0, timer = null, photoCleanupTimer = null, transition = 0;
  let hovered = false, focused = false;
  const transitions = ['slide', 'fade', 'zoom'];

  function showPhoto(person, motion) {
    const incomingIndex = 1 - activeLayer;
    const incoming = layers[incomingIndex], outgoing = layers[activeLayer];
    incoming.classList.remove('is-active', 'is-entering', 'is-leaving');
    incoming.alt = person.name + ' portrait';
    incoming.setAttribute('aria-hidden', 'false');
    incoming.dataset.transition = motion;

    function activate() {
      window.clearTimeout(photoCleanupTimer);
      frame.classList.remove('has-fallback');
      incoming.classList.add('is-active');
      if (!reducedMotion.matches) incoming.classList.add('is-entering');
      outgoing.dataset.transition = motion;
      outgoing.classList.remove('is-active');
      if (!reducedMotion.matches) outgoing.classList.add('is-leaving');
      activeLayer = incomingIndex;
      photoCleanupTimer = window.setTimeout(() => {
        incoming.classList.remove('is-entering');
        outgoing.classList.remove('is-leaving');
        outgoing.setAttribute('aria-hidden', 'true');
        outgoing.alt = '';
      }, 900);
    }

    incoming.onload = activate;
    incoming.onerror = () => {
      incoming.onerror = null;
      frame.classList.add('has-fallback');
      incoming.onload = activate;
      incoming.src = fallbackPortrait;
    };
    incoming.src = person.image;
  }

  function animateCopy(motion) {
    copy.classList.remove('is-entering');
    copy.dataset.transition = motion;
    if (!reducedMotion.matches) {
      requestAnimationFrame(() => copy.classList.add('is-entering'));
    }
  }

  function show(index, motion) {
    current = (index + slideCount) % slideCount;
    const isIntro = current === 0;
    const person = isIntro ? null : LEADERS[current - 1];
    showcase.classList.toggle('is-intro', isIntro);
    introPortraits.setAttribute('aria-hidden', String(!isIntro));
    if (person) {
      quote.textContent = '\u201C' + person.quote + '\u201D';
      name.textContent = person.name;
      role.textContent = person.role;
      source.textContent = person.source;
      source.href = person.sourceUrl;
      photoCredit.href = commonsFilePage(person.image);
    } else {
      quote.textContent = '';
      name.textContent = '';
      role.textContent = '';
      source.textContent = '';
      source.removeAttribute('href');
    }
    count.textContent = String(current + 1).padStart(2, '0') + ' / ' + String(slideCount).padStart(2, '0');
    const motionName = transitions[transition++ % transitions.length];
    animateCopy(motion || motionName);
    if (person && motion !== 'initial') showPhoto(person, motion || motionName);
  }

  function refreshTimer() {
    window.clearInterval(timer);
    if (reducedMotion.matches) return;
    timer = window.setInterval(() => {
      if (!hovered && !focused && !document.hidden) show(current + 1);
    }, 7000);
  }

  showcase.querySelector('.leader-previous').addEventListener('click', () => {
    show(current - 1);
    refreshTimer();
  });
  showcase.querySelector('.leader-next').addEventListener('click', () => {
    show(current + 1);
    refreshTimer();
  });
  showcase.addEventListener('mouseenter', () => { hovered = true; });
  showcase.addEventListener('mouseleave', () => { hovered = false; });
  showcase.addEventListener('focusin', () => { focused = true; });
  showcase.addEventListener('focusout', () => {
    window.setTimeout(() => { focused = showcase.contains(document.activeElement); }, 0);
  });
  document.addEventListener('visibilitychange', refreshTimer);
  if (reducedMotion.addEventListener) reducedMotion.addEventListener('change', refreshTimer);
  else if (reducedMotion.addListener) reducedMotion.addListener(refreshTimer);

  show(0, 'fade');
  refreshTimer();
}

// ---- Loading counter (plays once per visit, only on pages that have the loader) ----
const L = document.getElementById('loader');
if (L && !sessionStorage.getItem('seen')) {
  const f = document.getElementById('fill'), c = document.getElementById('count'), T = 1300, t0 = performance.now();
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  (function tick(n) {
    const t = Math.min((n - t0) / T, 1), p = Math.round(ease(t) * 100);
    f.style.width = p + '%'; c.textContent = String(p).padStart(3, '0');
    if (t < 1) requestAnimationFrame(tick);
    else { sessionStorage.setItem('seen', '1'); L.classList.add('out'); setTimeout(() => { L.remove(); reveal(); }, 500); }
  })(t0);
} else { if (L) L.remove(); reveal(); }

// ---- Live clock ----
const ck = document.getElementById('clock');
function clk() {
  if (!ck) return;
  const d = new Date(); let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0'), ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
  ck.innerHTML = 'Local time <b>' + h + ':' + m + ap + '</b> &bull; <b>' + d.getDate() + ' ' + d.toLocaleString('en', { month: 'long' }) + ', ' + d.getFullYear() + '</b>';
}
clk(); setInterval(clk, 1000);

// ---- Live updates from the server ----
function live(cb) {
  const es = new EventSource('/api/events');
  es.onmessage = e => cb(JSON.parse(e.data));
  return es;
}

// ---- Login guard, role menus, and the token on every request ----
(function () {
  const TOKEN = localStorage.getItem('token');
  const ROLE = localStorage.getItem('role');
  const page = location.pathname.split('/').pop() || 'index.html';
  const HOME = { ao: 'people.html', warden: 'records.html', security: 'gate.html', student: 'me.html' };
  const ALL = ['ao', 'warden', 'security', 'student'], STAFF2 = ['warden', 'ao'];
  const PAGES = {
    'register.html': STAFF2, 'people.html': STAFF2, 'records.html': STAFF2, 'attendance.html': STAFF2, 'reports.html': STAFF2,
    'facecheck.html': STAFF2, 'enroll.html': STAFF2, 'index.html': STAFF2, 'users.html': ['ao'],
    'leave-approval.html': STAFF2, 'gate.html': ['security', 'warden', 'ao'],
    'me.html': ['student'], 'leave.html': ['student'], 'account.html': ALL
  };
  const NAV = {
    ao: [['register.html', 'Register'], ['people.html', 'People'], ['records.html', 'Records'], ['attendance.html', 'Attendance'],
      ['leave-approval.html', 'Leave approval'], ['gate.html', 'Gate'], ['reports.html', 'Reports'], ['account.html', 'Account']],
    warden: [['register.html', 'Add student'], ['attendance.html', 'Attendance'], ['leave-approval.html', 'Leave approval'], ['records.html', 'Records'],
      ['reports.html', 'Reports'], ['gate.html', 'Gate'], ['people.html', 'People'], ['account.html', 'Account']],
    security: [['gate.html', 'Gate'], ['account.html', 'Account']],
    student: [['me.html', 'My room'], ['leave.html', 'Leave'], ['account.html', 'Account']]
  };
  const signOut = () => { localStorage.clear(); location.replace('login.html'); };

  // Shared navigation and showcase for pages with a generated top bar.
  const t = document.getElementById('top');
  if (t) {
    const label = t.dataset.label || '';
    t.outerHTML = '<header><div class="shell"><a class="logo" href="' + (HOME[ROLE] || 'login.html') + '"><span class="brand-mark"></span>RSR Hostel</a><nav></nav></div></header>' +
      SHOWCASE_MARKUP;
    const showcase = document.querySelector('.leader-showcase');
    showcase.querySelector('.leader-context').textContent = label ? ' · ' + label : '';
    initLeaderShowcase(showcase);
    document.querySelectorAll('.brand-mark').forEach(e => e.innerHTML = COLLEGE_LOGO);
    const f = document.createElement('footer');
    f.innerHTML = '<b>RSR Engineering College</b> &middot; Kadanuthala, SPSR Nellore &middot; Hostel Management System';
    document.body.appendChild(f);
  } else {
    const hero = document.querySelector('.hero');
    if (hero) {
      hero.outerHTML = SHOWCASE_MARKUP;
      const showcase = document.querySelector('.leader-showcase');
      const label = document.title.split(' - ')[0];
      showcase.querySelector('.leader-context').textContent = label ? ' · ' + label : '';
      initLeaderShowcase(showcase);
    }
  }

  // every /api request carries the login token
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, opts = {}) => {
    if (typeof url === 'string' && url.startsWith('/api') && !url.startsWith('/api/login'))
      opts.headers = { ...(opts.headers || {}), Authorization: 'Bearer ' + (localStorage.getItem('token') || '') };
    return realFetch(url, opts).then(r => { if (r.status === 401 && !url.startsWith('/api/login')) signOut(); return r; });
  };
  const RealES = window.EventSource;
  window.EventSource = function (url, cfg) {
    return new RealES(url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(localStorage.getItem('token') || ''), cfg);
  };

  if (page !== 'login.html') {
    if (!TOKEN || !ROLE) { document.body.style.display = 'none'; location.replace('login.html'); return; }
    if (PAGES[page] && !PAGES[page].includes(ROLE)) { document.body.style.display = 'none'; location.replace(HOME[ROLE] || 'login.html'); return; }
  }
  const nv = document.querySelector('nav');
  if (nv) {
    nv.innerHTML = '';
    if (page !== 'login.html') {
      (NAV[ROLE] || []).forEach(([h, label]) => {
        const a = document.createElement('a'); a.href = h; a.textContent = label;
        if (page === h) a.className = 'on'; nv.appendChild(a);
      });
      const o = document.createElement('a'); o.href = '#'; o.textContent = 'Log out';
      o.onclick = e => { e.preventDefault(); signOut(); }; nv.appendChild(o);
    }
  }
})();