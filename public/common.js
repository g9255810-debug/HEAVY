const SPARK = '<svg viewBox="0 0 48 48" fill="currentColor"><path d="M24 2c2.2 13.8 7.9 19.6 22 22-14.1 2.4-19.8 8.2-22 22-2.2-13.8-7.9-19.6-22-22 14.1-2.4 19.8-8.2 22-22Z"/></svg>';
document.querySelectorAll('.spark').forEach(e => e.innerHTML = SPARK);

const reveal = () => document.body.classList.add('go');
const L = document.getElementById('loader');

// Loader: counts 000 to 100, then slides up (once per visit)
if (L && !sessionStorage.getItem('seen')) {
  const f = document.getElementById('fill');
  const c = document.getElementById('count');
  const T = 1300, t0 = performance.now();
  const ease = t => t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t + 2, 3) / 2;
  (function tick(n) {
    const t = Math.min((n - t0) / T, 1);
    const p = Math.round(ease(t) * 100);
    f.style.width = p + '%';
    c.textContent = String(p).padStart(3, '0');
    if (t < 1) requestAnimationFrame(tick);
    else {
      sessionStorage.setItem('seen', '1');
      L.classList.add('out');
      setTimeout(() => { L.remove(); reveal(); }, 500);
    }
  })(t0);
} else {
  if (L) L.remove();
  reveal();
}

// Live clock
const ck = document.getElementById('clock');
function clk() {
  if (!ck) return;
  const d = new Date();
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  ck.innerHTML = 'Local time <b>' + h + ':' + m + ap + '</b> &bull; <b>' + d.getDate() + ' ' +
    d.toLocaleString('en', { month: 'long' }) + ', ' + d.getFullYear() + '</b>';
}
clk();
setInterval(clk, 1000);
// ---- v3: daily motivational quote + live updates ----
const QUOTES = [
  'Small steps taken every day will take you farther than big plans you never start.',
  'Your hostel room is where your future gets built, one focused hour at a time.',
  'Discipline today is the freedom you will thank yourself for tomorrow.',
  'Every great engineer started as a beginner who refused to quit.',
  "Don't wait to feel ready. Start, and readiness will follow.",
  'Your degree opens the door. Your skills and habits decide how far you walk through it.',
  'Be the student who builds things, not the one who only waits for results.'
];
const qe = document.getElementById('quote');
if (qe) qe.textContent = '\u201C' + QUOTES[Math.floor(Date.now() / 86400000) % QUOTES.length] + '\u201D';
function live(cb) {
  const es = new EventSource('/api/events');
  es.onmessage = e => cb(JSON.parse(e.data));
  return es;
}
// ---- v4: shared top bar for the safety pages + extra nav links ----
(function () {
  const t = document.getElementById('top');
  if (t) {
    t.outerHTML = '<header><div class="shell"><a class="logo" href="index.html"><span class="spark"></span>RSR Hostel</a><nav><a href="index.html">Add student</a><a href="records.html">Records</a><a href="attendance.html">Attendance</a></nav></div></header>' +
      '<section class="hero"><div class="shell"><div class="rv"><span class="eyebrow"><i></i>Kadanuthala, SPSR Nellore, Andhra Pradesh &middot; ' + t.dataset.label + '</span></div>' +
      '<h1 class="rv">RSR Engineering College</h1><p class="college rv">Ramireddy Subbarami Reddy Engineering College &middot; Hostel Management System</p>' +
      '<blockquote class="quote rv" id="quote"></blockquote></div><div class="mark">RSR</div></section>';
    document.getElementById('quote').textContent = '\u201C' + QUOTES[Math.floor(Date.now() / 86400000) % QUOTES.length] + '\u201D';
    document.querySelectorAll('.spark').forEach(e => e.innerHTML = SPARK);
    const f = document.createElement('footer');
    f.innerHTML = '<b>RSR Engineering College</b> &middot; Kadanuthala, SPSR Nellore &middot; Hostel Management System';
    document.body.appendChild(f);
  }
  const nv = document.querySelector('nav');
  if (!nv) return;
  [['gate.html', 'Gate'], ['safety.html', 'Safety'], ['enroll.html', 'Enroll'], ['facecheck.html', 'Face check']].forEach(([h, label]) => {
    if (!nv.querySelector('a[href="' + h + '"]')) {
      const a = document.createElement('a'); a.href = h; a.textContent = label; nv.appendChild(a);
    }
  });
  nv.querySelectorAll('a').forEach(a => { if (location.pathname.endsWith('/' + a.getAttribute('href'))) a.classList.add('on'); });
})();
// ---- v5: login, roles and protected pages ----
(function () {
  const TOKEN = localStorage.getItem('token');
  const ROLE = localStorage.getItem('role');
  const page = location.pathname.split('/').pop() || 'index.html';
  const HOME = { warden: 'records.html', security: 'gate.html', ao: 'reports.html', student: 'me.html' };
  const ALL = ['warden', 'security', 'ao', 'student'];
  const PAGES = {
    'index.html': ['warden'], 'records.html': ['warden'], 'attendance.html': ['warden'],
    'gate.html': ['security', 'warden'], 'safety.html': ['warden'], 'enroll.html': ['warden'],
    'facecheck.html': ['warden'], 'users.html': ['warden'], 'reports.html': ['ao', 'warden'],
    'me.html': ['student'], 'account.html': ALL
  };
  const NAV = {
    warden: [['index.html', 'Add student'], ['records.html', 'Records'], ['attendance.html', 'Attendance'], ['gate.html', 'Gate'],
      ['safety.html', 'Safety'], ['enroll.html', 'Enroll'], ['facecheck.html', 'Face check'], ['reports.html', 'Reports'],
      ['users.html', 'Users'], ['account.html', 'Account']],
    security: [['gate.html', 'Gate'], ['account.html', 'Account']],
    ao: [['reports.html', 'Reports'], ['account.html', 'Account']],
    student: [['me.html', 'My room'], ['account.html', 'Account']]
  };
  const signOut = () => { localStorage.clear(); location.replace('login.html'); };

  // Every /api request automatically carries the login token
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