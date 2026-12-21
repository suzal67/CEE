/* =====================================================================
   AGENT GUIDE (read first)
   Single-file CEE mock-test portal: Tailwind CDN + vanilla JS + localStorage.
   Mobile-first: one 480px column, bottom tab bar (Home, Practice, Ask, Me).

   FILE MAP (search for the "// ----------" banners)
     storage      store.get/set (localStorage, memory fallback)
     data         PLANS (set packs + prices), TESTS (questions)
     state        users{}, user, T (running test), P (practice run)
     auth         login/logout, per-device free attempts
     views        showLogin, showDash (Home), showPractice, showAsk, showProfile (Me),
                  renderTest, showResult, showAdmin (?admin)
     ui kit       ic() icons, navBar(), statCard(), testCard(), subjectBars()
     features     practice, streak, bookmarks, autosave/resume, payments, Q&A

   RULES
     * View functions build an HTML string and set $app.innerHTML. Tab views end with
       navBar(tab); full-screen views (test, result, practice run) have no nav.
     * Handlers are global functions called from inline onclick="...".
     * Colours live in the CSS :root tokens. Do not hardcode new colours.
     * User data model (localStorage "cee_users"[email]):
       { name,email,phone,district,target,year, attempts(free, max 3 per device),
         plan(id of last pack), sets(remaining), setsTotal, marks[], streak{last,count},
         history[{id,date,testId,score,max,right,wrong,skipped,answers[],source,freeLeft,setsLeft}] }
     * Deduction happens on SUBMIT (submitTest): free attempts first, then sets.
     * Other keys: cee_cur, cee_free_used, cee_run_<email>, cee_pay, cee_qa.
     * Concept only: no server, no real auth, no real payment, sample peers for rank.

   COMMON CHANGES
     prices/sets -> PLANS | questions -> TESTS | tabs -> navBar()/showTab()
     rank peers -> PEERS | WhatsApp number/QR -> paywall()/qrSvg()
   ===================================================================== */
"use strict";
// ---------- storage (localStorage with in-memory fallback) ----------
var mem = {};
var store = {
  get: function (k) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return mem[k] || null; } },
  set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { mem[k] = v; } }
};
var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
var $app = document.getElementById('app');

// ---------- data ----------
var PLANS = [
  { id: '90', name: '90 Sets', sets: 90, price: 1199 },
  { id: '180', name: '180 Sets', sets: 180, price: 1899 },
  { id: '360', name: '360 Sets', sets: 360, price: 3499 }
];
// [subject, question, options, correctIndex, explanation]
var TESTS = [
  { id: 't1', name: 'Full CEE Mock Test #1', mins: 20, qs: [
    ['Physics', 'The dimensional formula of angular momentum is', ['ML²T⁻¹', 'MLT⁻¹', 'ML²T⁻²', 'MLT⁻²'], 0, 'L = r × p = m·v·r, so [M][LT⁻¹][L] = ML²T⁻¹.'],
    ['Physics', 'A ball is thrown straight up at 20 m/s (g = 10 m/s²). Its maximum height is', ['10 m', '20 m', '40 m', '5 m'], 1, 'H = u²/2g = 400/20 = 20 m.'],
    ['Physics', 'Which mirror is used as a rear-view mirror in vehicles?', ['Plane', 'Concave', 'Convex', 'Cylindrical'], 2, 'A convex mirror gives an erect, diminished image and a wide field of view.'],
    ['Chemistry', 'The atomic number of sodium is', ['9', '10', '12', '11'], 3, 'Sodium (Na) has 11 protons, so its atomic number is 11.'],
    ['Chemistry', 'The pH of 0.01 M HCl solution is', ['1', '2', '12', '7'], 1, 'HCl is a strong acid: [H⁺] = 10⁻² M, so pH = 2.'],
    ['Chemistry', 'The hybridization of carbon in ethene (C₂H₄) is', ['sp', 'sp³', 'sp²', 'sp³d'], 2, 'Each carbon forms three sigma bonds and one pi bond, which means sp² hybridization.'],
    ['Biology', 'Which organelle is called the powerhouse of the cell?', ['Mitochondria', 'Ribosome', 'Golgi body', 'Lysosome'], 0, 'Mitochondria produce most of the cell’s ATP by aerobic respiration.'],
    ['Biology', 'Which blood group is the universal donor?', ['AB+', 'O−', 'A+', 'B−'], 1, 'O-negative red cells carry no A, B or Rh antigens, so they are safe for almost everyone.'],
    ['Biology', 'Which enzyme unwinds the DNA double helix during replication?', ['Ligase', 'Polymerase', 'Helicase', 'Primase'], 2, 'Helicase breaks hydrogen bonds between base pairs and opens the replication fork.'],
    ['MAT', 'Find the next number: 2, 6, 12, 20, ?', ['28', '30', '32', '26'], 1, 'Differences are 4, 6, 8, so the next is +10: 20 + 10 = 30.'],
    ['MAT', 'Odd one out: Apple, Mango, Potato, Banana', ['Apple', 'Mango', 'Banana', 'Potato'], 3, 'Potato is a vegetable (tuber); the others are fruits.'],
    ['MAT', 'If CAT = 24 using A=1, B=2 … then DOG = ?', ['26', '24', '28', '22'], 0, 'D + O + G = 4 + 15 + 7 = 26.']
  ]}
];

// ---------- state ----------
var users = store.get('cee_users') || {};
var user = null;
var T = null; // active test state
var timerId = null;

// Free attempts are counted per device, so a new name/email cannot restart them.
function syncAttempts() {
  user.sets = user.sets || 0; user.setsTotal = user.setsTotal || 0;
  if (!PLANS.some(function (p) { return p.id === user.plan; })) user.plan = null;
  if (sbProfileSynced) { user.attempts = Math.max(0, user.attempts); return; }
  var used = store.get('cee_free_used') || 0;
  // Also count every test already saved in this browser (covers data from older versions).
  var saved = 0;
  Object.keys(users).forEach(function (k) { saved += (users[k].history || []).filter(function (e) { return e.source !== 'set'; }).length; });
  if (saved > used) { used = saved; store.set('cee_free_used', used); }
  user.attempts = Math.max(0, Math.min(user.attempts, 3 - used));
}
function saveUser() { users[user.email] = user; store.set('cee_users', users); }
// "planActive" now means the student has paid sets left (sets do not expire).
function planActive(u) { return (u.sets || 0) > 0; }
function planLabel(u) { var p = PLANS.filter(function (x) { return x.id === u.plan; })[0]; return p ? p.name + ' pack' : 'Free trial'; }
function locked(u) { return !planActive(u) && u.attempts <= 0; }
function fmtDate(ts) { return new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); }
function fmtDT(ts) { return new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
function fmtTime(s) { s = Math.max(0, s); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); }
function stopTimer() { if (timerId) { clearInterval(timerId); timerId = null; } }

// ---------- auth (Supabase + Google OAuth) ----------
var SUPABASE_URL = 'https://ujileucyzwrpwmjxunkr.supabase.co';
var SUPABASE_ANON_KEY = 'sb_publishable__-2vqDqMIQtQL0Ks-ugvow_v5Qdyu3o'; // public publishable key; safe in browser, RLS protects data
var sbConfigured = /^https:\/\//.test(SUPABASE_URL) && SUPABASE_URL.indexOf('YOUR_') !== 0 && SUPABASE_ANON_KEY.indexOf('YOUR_') !== 0 && SUPABASE_ANON_KEY.length > 20;
var sb = (sbConfigured && window.supabase && typeof window.supabase.createClient === 'function')
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    })
  : null;
var sbUser = null;
var sbProfileSynced = false;

function isDevMode() { return /[?&]dev\b/.test(location.search); }

function gSetup() {
  var err = document.getElementById('lerr');
  var btn = document.getElementById('gloginbtn');
  if (err) err.textContent = '';
  if (!sb) {
    if (err) err.textContent = 'Google sign-in via Supabase is not configured yet. Add your SUPABASE_URL and SUPABASE_ANON_KEY in script.js.';
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Redirecting to Google…'; }
  var redirectTo = location.origin + location.pathname;
  sb.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: redirectTo,
      queryParams: { prompt: 'select_account' }
    }
  }).then(function (res) {
    if (res && res.error) {
      if (err) err.textContent = res.error.message || 'Google sign-in failed. Try again.';
      if (btn) { btn.disabled = false; btn.innerHTML = gBtnInner(); }
    }
  }).catch(function () {
    if (err) err.textContent = 'Google sign-in failed. Check your connection and try again.';
    if (btn) { btn.disabled = false; btn.innerHTML = gBtnInner(); }
  });
}

function devLogin() {
  var email = 'demo.student@gmail.com';
  user = users[email] || { name: 'Demo Student', email: email, plan: null, sets: 0, setsTotal: 0, attempts: 3, history: [] };
  syncAttempts(); saveUser(); store.set('cee_cur', email); showDash();
}

function applySupabaseSession(session) {
  if (!session || !session.user || !session.user.email) return Promise.resolve(false);
  if (sbUser && sbUser.id === session.user.id && user) return Promise.resolve(true);
  sbUser = session.user;
  var email = session.user.email.toLowerCase();
  var meta = session.user.user_metadata || {};
  var displayName = meta.full_name || meta.name || email.split('@')[0];
  user = users[email] || { name: displayName, email: email, plan: null, sets: 0, setsTotal: 0, attempts: 3, history: [] };
  if (!user.name && displayName) user.name = displayName;
  store.set('cee_cur', email);
  return syncProfileFromSupabase().then(function () {
    syncAttempts(); saveUser(); showDash();
    return true;
  });
}

function syncProfileFromSupabase() {
  if (!sb || !sbUser) return Promise.resolve();
  return sb.from('profiles').select('*').eq('id', sbUser.id).maybeSingle().then(function (res) {
    if (res.error || !res.data) return;
    var p = res.data;
    sbProfileSynced = true;
    user.name = p.name || user.name;
    user.phone = p.phone || '';
    user.district = p.district || '';
    user.target = p.target || 'Not decided';
    user.year = p.year || '';
    user.plan = p.plan || null;
    user.sets = p.sets_remaining || 0;
    user.setsTotal = p.sets_total || 0;
    user.attempts = Math.max(0, 3 - (p.free_attempts_used || 0));
    if (Array.isArray(p.marks)) user.marks = p.marks;
    if (p.streak_last) user.streak = { last: p.streak_last, count: p.streak_count || 0 };
  }).catch(function () {});
}

function gBtnInner() {
  return '<svg width="20" height="20" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z"/><path fill="#FBBC05" d="M10.5 28.7a14.500 14.500 0 0 1 0-9.400l-7.900-6.100a24 24 0 0 0 0 21.600z"/><path fill="#34A853" d="M24 48c6.500 0 11.900-2.100 15.900-5.800l-7.600-5.900c-2.100 1.400-4.900 2.300-8.300 2.300-6.300 0-11.600-4.100-13.500-9.800l-7.900 6.100C6.500 42.600 14.600 48 24 48z"/></svg>Continue with Google';
}

function logout() {
  stopTimer(); T = null; user = null; sbUser = null; sbProfileSynced = false; store.set('cee_cur', null);
  if (sb) { sb.auth.signOut().finally(showLogin); }
  else showLogin();
}
function resetDemo() { store.set('cee_free_used', 0); user.plan = null; user.sets = 0; user.setsTotal = 0; user.attempts = 3; user.history = []; saveUser(); showDash(); }

// ---------- OMR marking sheet ----------
function omrSheet(rows, max) {
  var total = 0;
  var body = rows.map(function (r) {
    var delta = r.pick < 0 ? 0 : (r.pick === r.ans ? 1 : -0.25);
    total += delta;
    var pCls = r.pick < 0 ? 'skip' : (r.pick === r.ans ? 'ok' : 'no');
    var pTxt = r.pick < 0 ? '0' : (r.pick === r.ans ? '+1' : '−0.25');
    var bubbles = ['A', 'B', 'C', 'D'].map(function (ltr, k) {
      var bCls = '';
      if (r.pick === k) bCls = (k === r.ans ? ' ok' : ' no');
      return '<span class="omr-b' + bCls + '">' + ltr + '</span>';
    }).join('');
    return '<div class="omr-row"><span class="omr-num">' + r.num + '</span><div class="omr-opts">' + bubbles + '</div><span class="omr-pts ' + pCls + '">' + pTxt + '</span></div>';
  }).join('');
  var scoreTxt = Number.isInteger(total) ? String(total) : total.toFixed(2);
  return '<div class="omr-card" aria-label="OMR scoring breakdown">' + body +
    '<div class="omr-foot"><span class="mu text-sm">Your score</span><div><span class="omr-score">' + scoreTxt + '</span> <span class="mu text-sm">out of ' + max + '</span></div></div></div>';
}
function omrDemo() {
  return omrSheet([
    { num: 1, pick: 1, ans: 1 },
    { num: 2, pick: 3, ans: 0 },
    { num: 3, pick: -1, ans: 2 },
    { num: 4, pick: 0, ans: 0 }
  ], 4);
}

// ---------- views ----------
function showLogin() {
  $app.innerHTML =
    '<div class="min-h-[85vh] grid gap-6 items-center">' +
    '<div><h1 class="text-4xl font-bold leading-tight">Practice the CEE the way you will sit it.</h1>' +
    '<p class="mu mt-4 text-lg max-w-md">Timed mock tests in Physics, Chemistry, Biology and MAT, with negative marking and a full explanation for every question.</p></div>' +
    omrDemo() +
    '<div class="panel p-6 space-y-4"><h2 class="text-xl font-semibold">Sign in to start</h2>' +
    '<p class="mu text-sm">New students get 3 free test attempts. Only verified Google accounts can sign in.</p>' +
    '<div id="gbtn" class="flex justify-center min-h-[44px]"><button id="gloginbtn" class="btn w-full flex items-center justify-center gap-3" style="background:#fff;color:#1f1f1f" onclick="gSetup()">' + gBtnInner() + '</button></div>' +
    '<p id="lerr" class="text-sm" style="color:var(--bad)" role="alert"></p>' +
    (isDevMode() ? '<button class="ghost text-xs w-full" onclick="devLogin()">Dev preview (demo login)</button>' : '') +
    '</div></div>';
}

function header() {
  return '<header class="flex items-center justify-between mb-5"><div class="font-bold">CEE Mock Portal <span class="mu font-normal text-sm">Nepal</span></div>' +
    '<button class="ghost text-sm" onclick="logout()">Sign out</button></header>';
}

function stat(label, val, sub) {
  return '<div class="panel p-4"><div class="mu text-sm">' + label + '</div><div class="text-2xl font-semibold mt-1">' + val + '</div>' +
    (sub ? '<div class="mu text-xs mt-1">' + sub + '</div>' : '') + '</div>';
}

function showDash() {
  stopTimer(); T = null; syncAttempts();
  var act = planActive(user), lk = locked(user), st = profileStats();
  var h = header() +
    '<h1 class="text-2xl font-bold">' + greeting() + ', ' + esc(user.name.split(' ')[0]) + ' 👋</h1>' +
    '<p class="mu mb-5">Your preparation journey continues.</p>' +
    '<div class="grid grid-cols-2 gap-3 mb-3">' + statCard('clip', st.n, 'Tests completed') + statCard('target', st.n ? st.acc + '%' : '–', 'Average accuracy') + '</div>' +
    '<div class="panel p-4 mb-2 flex items-center justify-between gap-3 text-sm"><span><span class="mu">Free attempts</span> <b>' + user.attempts + '</b> &nbsp; <span class="mu">Sets</span> <b>' + user.sets + '</b></span><span class="mu text-xs">' + esc(planLabel(user)) + '</span></div>' +
    dashExtras() + '<h2 class="sec">Continue your preparation</h2>';
  TESTS.forEach(function (t) { h += testCard(t, lk); });
  h += subjectBars(st) + askCard();
  if (lk) h += paywall(false); else if (!act && user.attempts === 1) h += paywall(true);
  $app.innerHTML = h + navBar('home');
  var pf = document.getElementById('payf'); if (pf) pf.addEventListener('submit', sendPay);
}

function qrSvg() {
  var n = 25, s = 7, seed = 7, cells = '';
  function r() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }
  function finder(x, y) { return (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7); }
  for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
    var on;
    if (finder(x, y)) {
      var fx = x % (n - 7 + 0) , lx = x < 7 ? x : x - (n - 7), ly = y < 7 ? y : y - (n - 7);
      on = lx === 0 || lx === 6 || ly === 0 || ly === 6 || (lx >= 2 && lx <= 4 && ly >= 2 && ly <= 4);
    } else on = r() > 0.5;
    if (on) cells += '<rect x="' + x * s + '" y="' + y * s + '" width="' + s + '" height="' + s + '"/>';
  }
  var w = n * s;
  return '<svg viewBox="0 0 ' + w + ' ' + w + '" class="w-40 h-40 rounded-lg" style="background:#fff;padding:8px;box-sizing:content-box" role="img" aria-label="Placeholder eSewa QR code"><g fill="#111">' + cells + '</g></svg>';
}

function paywall(soft) {
  var h = '<section id="paywall" class="panel pay-in p-5 mb-8" style="border-color:var(--ac)">' +
    '<h2 class="text-xl font-semibold"><span class="dot"></span>' + (soft ? '2 of 3 free attempts used. Pay now to keep practising' : 'You have used all free attempts. Pay to continue') + '</h2>' +
    '<p class="mu mt-1 mb-5">' + (soft ? 'You have 1 free attempt left. Buy a set pack now so you can keep practising when it runs out.' : 'Choose a set pack. Each submitted test uses 1 set.') + '</p><div class="grid gap-4 mb-6">';
  PLANS.forEach(function (p) {
    h += '<div class="panel plan-card p-4" style="background:var(--panel2)"><div class="font-semibold">' + p.name + '</div>' +
      '<div class="text-3xl font-bold my-2">Rs ' + p.price.toLocaleString('en-US') + '</div>' +
      '<div class="mu text-sm mb-4">1 set per submitted test. No expiry. About Rs ' + (p.price / p.sets).toFixed(1) + ' per set.</div>' +
      '<button class="btn shine w-full" onclick="demoUnlock(\'' + p.id + '\')">Demo Unlock ' + p.sets + ' sets</button></div>';
  });
  h += '</div><div class="grid gap-6 items-center">' + qrSvg() +
    '<div><h3 class="font-semibold mb-2">How to pay with eSewa</h3><ol class="list-decimal pl-5 space-y-1 mu">' +
    '<li>Open eSewa and scan the QR code (this one is a placeholder; replace it with your real eSewa QR).</li>' +
    '<li>Pay the exact plan amount.</li>' +
    '<li>Take a screenshot of the payment success screen.</li>' +
    '<li>Send the screenshot, with your name and email, on WhatsApp: <a class="underline" style="color:var(--ac)" href="https://wa.me/9779800000000" target="_blank" rel="noopener">+977 98XXXXXXXX</a>.</li>' +
    '<li>We add the sets to your account after we verify the payment.</li></ol>' + payForm() + '</div></div></section>';
  return h;
}

function demoUnlock(id) {
  var p = PLANS.filter(function (x) { return x.id === id; })[0];
  user.plan = p.id; user.sets += p.sets; user.setsTotal += p.sets; saveUser(); showDash();
}

function historyTable() {
  if (!user.history.length) return '<div class="panel p-5 mu">No attempts yet. Start a test above and your scores will appear here.</div>';
  var h = '<div class="panel overflow-x-auto"><table><thead><tr><th>Date</th><th>Test</th><th>Score</th><th>Right</th><th>Wrong</th><th>Skipped</th><th>Deducted</th><th>Balance after</th><th></th></tr></thead><tbody>';
  user.history.slice().reverse().forEach(function (x) {
    h += '<tr><td>' + fmtDT(x.date) + '</td><td>' + esc(x.testName) + '</td><td class="font-semibold">' + x.score.toFixed(2) + ' / ' + x.max + '</td><td style="color:var(--ok)">' + x.right + '</td><td style="color:var(--bad)">' + x.wrong + '</td><td>' + x.skipped + '</td><td>' + deductTxt(x) + '</td><td>' + balTxt(x) + '</td><td><button class="ghost text-sm" onclick="showResult(' + x.id + ')">Review answers</button></td></tr>';
  });
  return h + '</tbody></table></div>';
}

function deductTxt(x) { return x.source === 'set' ? '1 set' : x.source === 'free' ? '1 free attempt' : 'None'; }
function balTxt(x) { return x.setsLeft == null ? '-' : x.freeLeft + ' free, ' + x.setsLeft + ' sets'; }

// ---------- test ----------
function startTest(id) {
  syncAttempts();
  if (locked(user)) { showDash(); return; }
  if (store.get(runKey())) { resumeTest(); return; }
  var t = TESTS.filter(function (x) { return x.id === id; })[0];
  if (!t) return;
  T = { t: t, i: 0, ans: t.qs.map(function () { return -1; }), flag: t.qs.map(function () { return false; }), end: Date.now() + t.mins * 60000 };
  stopTimer();
  timerId = setInterval(tick, 1000);
  persist();
  renderTest();
}
function tick() {
  if (!T) { stopTimer(); return; }
  var left = Math.round((T.end - Date.now()) / 1000);
  var el = document.getElementById('timer');
  if (el) { el.textContent = fmtTime(left); el.style.color = left < 60 ? 'var(--bad)' : 'var(--tx)'; }
  if (left <= 0) submitTest(true);
}
function renderTest() {
  var q = T.t.qs[T.i], n = T.t.qs.length, answered = T.ans.filter(function (a) { return a >= 0; }).length;
  var h = '<div class="flex flex-wrap items-center justify-between gap-3 mb-4 sticky top-0 z-20 py-2" style="background:var(--bg)"><div><div class="font-semibold text-lg">' + T.t.name + '</div>' +
    '<div class="mu text-sm">' + answered + ' of ' + n + ' answered</div></div>' +
    '<div class="flex items-center gap-3"><div class="panel px-4 py-2 text-xl font-semibold tabular-nums" id="timer" aria-label="Time left">' + fmtTime(Math.round((T.end - Date.now()) / 1000)) + '</div>' +
    '<button class="btn" onclick="submitTest(false)">Submit test</button></div></div>' +
    '<div class="grid gap-4"><div class="panel p-5">' +
    '<div class="mu text-sm mb-2">Question ' + (T.i + 1) + ' of ' + n + ', ' + q[0] + '</div>' +
    '<p class="text-lg font-medium mb-4">' + esc(q[1]) + '</p><div class="space-y-2">';
  q[2].forEach(function (o, k) {
    h += '<button class="opt' + (T.ans[T.i] === k ? ' s' : '') + '" onclick="pick(' + k + ')"><span class="mu font-semibold">' + 'ABCD'[k] + '</span><span>' + esc(o) + '</span></button>';
  });
  h += '</div><div class="flex flex-wrap gap-2 mt-5">' +
    '<button class="ghost" onclick="go(-1)"' + (T.i === 0 ? ' disabled' : '') + '>Previous</button>' +
    '<button class="ghost" onclick="go(1)"' + (T.i === n - 1 ? ' disabled' : '') + '>Next</button>' +
    '<button class="ghost" onclick="clearAns()">Clear answer</button>' +
    '<button class="ghost" onclick="flagQ()">' + (T.flag[T.i] ? 'Remove review mark' : 'Mark for review') + '</button></div></div>' +
    '<aside class="panel p-4 h-fit"><div class="font-semibold mb-3">Question palette</div><div class="grid grid-cols-6 gap-2">';
  for (var i = 0; i < n; i++) {
    h += '<button class="pal' + (T.flag[i] ? ' f' : T.ans[i] >= 0 ? ' a' : '') + (i === T.i ? ' c' : '') + '" onclick="jump(' + i + ')" aria-label="Question ' + (i + 1) + '">' + (i + 1) + '</button>';
  }
  h += '</div><div class="mu text-xs mt-4 space-y-1"><div><span style="color:var(--ok)">■</span> Answered</div><div><span style="color:#7c5cff">■</span> Marked for review</div><div>□ Not answered</div></div></aside></div>';
  $app.innerHTML = h;
}
function pick(k) { T.ans[T.i] = k; persist(); renderTest(); }
function clearAns() { T.ans[T.i] = -1; persist(); renderTest(); }
function flagQ() { T.flag[T.i] = !T.flag[T.i]; persist(); renderTest(); }
function go(d) { T.i = Math.min(T.t.qs.length - 1, Math.max(0, T.i + d)); persist(); renderTest(); }
function jump(i) { T.i = i; persist(); renderTest(); }

function submitTest(auto) {
  if (!T) return;
  stopTimer();
  var r = 0, w = 0, s = 0;
  T.t.qs.forEach(function (q, i) { if (T.ans[i] < 0) s++; else if (T.ans[i] === q[3]) r++; else w++; });
  var entry = {
    id: Date.now(), date: Date.now(), testId: T.t.id, testName: T.t.name,
    score: r - w * 0.25, max: T.t.qs.length, right: r, wrong: w, skipped: s,
    answers: T.ans.slice(), auto: !!auto
  };
  var finishLocal = function () {
    syncAttempts();
    if (user.attempts > 0) { user.attempts -= 1; store.set('cee_free_used', (store.get('cee_free_used') || 0) + 1); entry.source = 'free'; }
    else if (user.sets > 0) { user.sets -= 1; entry.source = 'set'; }
    else entry.source = 'none';
    entry.freeLeft = user.attempts; entry.setsLeft = user.sets;
    user.history.push(entry); saveUser(); store.set(runKey(), null); T = null;
    showResult(entry.id);
  };
  if (sb && sbUser && sbProfileSynced) {
    sb.rpc('submit_test_attempt', {
      p_test_id: entry.testId,
      p_test_name: entry.testName,
      p_score: entry.score,
      p_max: entry.max,
      p_right: entry.right,
      p_wrong: entry.wrong,
      p_skipped: entry.skipped,
      p_answers: entry.answers,
      p_auto: entry.auto
    }).then(function (res) {
      if (res && !res.error && res.data) {
        entry.source = res.data.source;
        entry.freeLeft = res.data.free_left;
        entry.setsLeft = res.data.sets_left;
        user.attempts = res.data.free_left;
        user.sets = res.data.sets_left;
        user.history.push(entry); saveUser(); store.set(runKey(), null); T = null;
        showResult(entry.id);
      } else {
        finishLocal();
      }
    }).catch(finishLocal);
    return;
  }
  finishLocal();
}

// ---------- result & review ----------
function payNudge() {
  if (planActive(user) || user.attempts > 1) return '';
  var msg = user.attempts === 1 ? '2 of 3 free attempts used. Buy a set pack to continue.' : 'All free attempts used. Pay to continue.';
  return '<div class="nudge mb-4"><span><span class="dot"></span>' + msg + '</span><button class="btn shine" onclick="goPay()">See plans</button></div>';
}
function goPay() { showDash(); var el = document.getElementById('paywall'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }

// ---------- ui kit: icons, nav, cards ----------
var ICON = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  book: '<path d="M2 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H2z"/><path d="M22 4h-7a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h8z"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-5.4A8 8 0 1 1 21 12z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  clip: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9z"/><path d="M9 14l2 2 4-4"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  cap: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2 9 2 12 0v-5"/>'
};
function ic(k, size) { var z = size || 22; return '<svg viewBox="0 0 24 24" width="' + z + '" height="' + z + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[k] + '</svg>'; }
var TABS = [['home', 'Home', 'home'], ['practice', 'Practice', 'book'], ['ask', 'Ask', 'chat'], ['me', 'Me', 'user']];
function navBar(tab) {
  return '<nav class="nav" aria-label="Main"><div class="nav-in">' + TABS.map(function (t) {
    return '<button class="' + (t[0] === tab ? 'on' : '') + '" onclick="showTab(\'' + t[0] + '\')"' + (t[0] === tab ? ' aria-current="page"' : '') + '>' + ic(t[2]) + '<span>' + t[1] + '</span></button>';
  }).join('') + '</div></nav>';
}
function showTab(t) { ({ home: showDash, practice: showPractice, ask: showAsk, me: showProfile })[t](); window.scrollTo(0, 0); }
function greeting() { var h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; }
function statCard(icon, val, label) { return '<div class="panel p-4"><div class="mu mb-2">' + ic(icon, 26) + '</div><div class="text-4xl font-bold">' + val + '</div><div class="mu text-sm mt-3">' + label + '</div></div>'; }
function testCard(t, lk) {
  var cost = user.attempts > 0 ? 'free attempt' : 'set';
  return '<div class="panel p-5 mb-3"><div class="text-xl font-bold">' + t.name + '</div>' +
    '<div class="mu text-sm mt-2">Timed examination · Negative marking · Performance report</div>' +
    '<div class="mu text-sm">' + t.qs.length + ' questions · ' + t.mins + ' minutes</div>' +
    '<div class="my-3"><span class="pill' + (lk ? ' lock">Locked' : '">Available') + '</span></div>' +
    (lk ? '<button class="btn w-full" disabled>Choose a pack to unlock</button>'
        : '<button class="btn w-full" onclick="startTest(\'' + t.id + '\')">Start Mock Test →</button><div class="mu text-xs mt-2 text-center">Uses 1 ' + cost + ' when submitted</div>') + '</div>';
}
function subjectBars(st) {
  var h = '<h2 class="sec">Your subject performance</h2><div class="space-y-4">';
  ['Physics', 'Chemistry', 'Biology', 'MAT'].forEach(function (k) {
    var o = st.subj[k], pc = o ? Math.round(o.c / o.n * 100) : 0;
    var col = !o ? 'var(--line)' : pc >= 70 ? 'var(--ok)' : pc >= 50 ? 'var(--ac)' : 'var(--bad)';
    h += '<div><div class="flex justify-between text-lg mb-1"><span class="font-semibold">' + k + '</span><span>' + (o ? pc + '%' : '–') + '</span></div><div class="bar"><i style="width:' + pc + '%;background:' + col + '"></i></div></div>';
  });
  return h + '</div>' + (st.n ? '' : '<p class="mu text-sm mt-3">Take a mock test to see your subject performance.</p>');
}
function askCard() {
  return '<button class="panel p-5 mt-6 w-full text-left" onclick="showTab(\'ask\')"><div class="flex items-center gap-3 text-xl font-bold">' + ic('cap', 28) + 'Ask an MBBS Student</div>' +
    '<p class="mu mt-2">Get guidance from an experienced medical entrance qualifier.</p></button>';
}
var PEERS = [88, 81, 76, 72, 69, 64, 58, 52, 45]; // sample peer average scores (%), concept only
function rankTxt(st) { if (!st.n) return '–'; var better = PEERS.filter(function (p) { return p > st.avgPct; }).length; return '#' + (better + 1) + ' of ' + (PEERS.length + 1); }
function footerLinks() {
  var h = '';
  if (/[?&]dev\b/.test(location.search)) h += '<div class="mt-4 text-center"><button class="ghost text-sm" onclick="resetDemo()">Dev: reset demo (3 attempts, no sets, clear history)</button></div>';
  return h;
}

// ---------- practice tab ----------
function showPractice() {
  stopTimer(); T = null;
  var wk = weakest(), st = profileStats(), o = wk && st.subj[wk];
  var h = header() + '<h1 class="text-2xl font-bold">Personalised practice</h1><p class="mu mb-5">Questions chosen from your own results.</p>' +
    '<div class="panel p-5 mb-6" style="border-color:var(--ac)"><div class="flex items-center gap-2 mu text-sm mb-2">' + ic('target', 18) + 'Recommended for you</div>' +
    (wk ? '<div class="text-lg font-semibold">' + wk + ' needs work: ' + Math.round(o.c / o.n * 100) + '% correct</div><p class="mu text-sm mt-1 mb-4">You keep missing these, so here are 6 more ' + wk + ' questions.</p><button class="btn w-full" onclick="startPractice(\'weak\')">Practise ' + wk + ' →</button>'
        : '<div class="text-lg font-semibold">Take a mock test first</div><p class="mu text-sm mt-1">After your first result we recommend questions from your weakest subject.</p>') + '</div>' + practiceSection();
  $app.innerHTML = h + navBar('practice');
}

// ---------- ask tab (Q&A and mentorship concept) ----------
var ASK_SUBJECTS = ['Physics', 'Chemistry', 'Biology', 'MAT', 'General'];
function showAsk() {
  stopTimer(); T = null;
  var qa = (store.get('cee_qa') || []).filter(function (r) { return r.email === user.email; }).reverse();
  var h = header() + '<h1 class="text-2xl font-bold">Ask and learn</h1><p class="mu mb-4">Get an explanation from the teaching assistant, or ask an MBBS student who qualified.</p>' +
    '<form id="askf" class="panel p-4 space-y-3" novalidate><div class="grid grid-cols-2 gap-3">' +
    '<div><label for="askto" class="text-sm mu">Ask</label><select id="askto" class="inp mt-1"><option value="ta">Teaching assistant</option><option value="mentor">MBBS student</option></select></div>' +
    '<div><label for="asksub" class="text-sm mu">Subject</label><select id="asksub" class="inp mt-1">' + ASK_SUBJECTS.map(function (x) { return '<option>' + x + '</option>'; }).join('') + '</select></div></div>' +
    '<div><label for="asktxt" class="text-sm mu">Your question</label><textarea id="asktxt" rows="3" class="inp mt-1" placeholder="Example: why is the pH of 0.01 M HCl equal to 2?"></textarea></div>' +
    '<p id="askerr" class="text-sm" style="color:var(--bad)" role="alert"></p><button class="btn w-full" type="submit">Send question</button></form>' +
    '<h2 class="sec">Your questions</h2>' + (qa.length ? qa.map(qaCard).join('') : '<div class="panel p-4 mu">No questions yet. Ask your first one above.</div>');
  $app.innerHTML = h + navBar('ask');
  document.getElementById('askf').addEventListener('submit', askSubmit);
}
function qaCard(r) {
  return '<div class="panel p-4 mb-3"><div class="flex justify-between items-center gap-2 text-xs mu mb-2"><span>' + esc(r.subject) + ' · ' + (r.to === 'ta' ? 'Teaching assistant' : 'MBBS student') + '</span><span class="pill' + (r.status === 'answered' ? '' : ' lock') + '">' + (r.status === 'answered' ? 'Answered' : 'Waiting') + '</span></div>' +
    '<p class="font-medium">' + esc(r.text) + '</p>' + (r.note ? '<p class="mu text-sm mt-2">' + esc(r.note) + '</p>' : '') +
    r.answers.map(function (a) { return '<div class="mt-3 p-3 rounded-xl text-sm" style="background:var(--bg)"><div class="text-xs" style="color:var(--ac)">' + esc(a.by) + '</div><div class="mu mt-1">' + esc(a.text) + '</div></div>'; }).join('') + '</div>';
}
function autoAnswer(text) {
  var words = text.toLowerCase().match(/[a-z0-9]{4,}/g) || [], best = null, top = 0;
  pool().forEach(function (e) {
    var hay = (e.q[1] + ' ' + e.q[4] + ' ' + e.q[2].join(' ')).toLowerCase();
    var n = words.filter(function (w) { return hay.indexOf(w) >= 0; }).length;
    if (n > top) { top = n; best = e; }
  });
  return top >= 2 ? best : null;
}
function askSubmit(e) {
  e.preventDefault();
  var text = document.getElementById('asktxt').value.trim(), err = document.getElementById('askerr');
  if (text.length < 8) { err.textContent = 'Write your question in a few words (at least 8 characters).'; return; }
  var r = { id: Date.now(), email: user.email, name: user.name, to: document.getElementById('askto').value, subject: document.getElementById('asksub').value, text: text, date: Date.now(), status: 'pending', answers: [], note: '' };
  if (r.to === 'ta') {
    var m = autoAnswer(text);
    if (m) { r.status = 'answered'; r.answers.push({ by: 'Teaching assistant', text: m.q[4] + ' Related practice question: ' + m.q[1] }); }
    else r.note = 'No quick answer found, so this was passed to an MBBS mentor.';
  } else r.note = 'An MBBS mentor will reply here.';
  var qa = store.get('cee_qa') || []; qa.push(r); store.set('cee_qa', qa); showAsk();
}
function adminQA() {
  var qa = (store.get('cee_qa') || []).filter(function (r) { return r.status === 'pending'; }).reverse();
  var h = '<h2 class="sec">Student questions for mentors</h2>';
  if (!qa.length) return h + '<div class="panel p-4 mu">No pending questions.</div>';
  return h + qa.map(function (r) {
    return '<div class="panel p-4 mb-3"><div class="text-xs mu">' + esc(r.name) + ' · ' + esc(r.subject) + '</div><p class="font-medium my-2">' + esc(r.text) + '</p>' +
      '<textarea id="qa-' + r.id + '" rows="2" class="inp" placeholder="Write the mentor answer"></textarea><button class="btn mt-2" onclick="answerQ(' + r.id + ')">Send answer</button></div>';
  }).join('');
}
function answerQ(id) {
  var t = document.getElementById('qa-' + id).value.trim(); if (t.length < 3) return;
  var qa = store.get('cee_qa') || [], r = qa.filter(function (x) { return x.id === id; })[0]; if (!r) return;
  r.answers.push({ by: 'MBBS mentor', text: t }); r.status = 'answered'; store.set('cee_qa', qa); showAdmin();
}

// ---------- concept features: practice, streak, bookmarks, autosave, payments ----------
function today(d) { return (d || new Date()).toLocaleDateString('en-CA'); }
function pool() { var a = []; TESTS.forEach(function (t) { t.qs.forEach(function (q, i) { a.push({ id: t.id + ':' + i, q: q }); }); }); return a; }
function byId(id) { return pool().filter(function (e) { return e.id === id; })[0]; }
function seedShuffle(arr, seed) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) { seed = (seed * 9301 + 49297) % 233280; var j = Math.floor(seed / 233280 * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
  return a;
}
function weakest() {
  var st = profileStats().subj, best = null, low = 2;
  Object.keys(st).forEach(function (k) { var r = st[k].c / st[k].n; if (r < low) { low = r; best = k; } });
  return best;
}
function isMarked(id) { return (user.marks || []).indexOf(id) >= 0; }
function markBtn(id) { return '<button class="ghost text-xs" onclick="toggleMark(\'' + id + '\',this)">' + (isMarked(id) ? 'Saved' : 'Save question') + '</button>'; }
function toggleMark(id, btn) {
  var m = user.marks || [], k = m.indexOf(id);
  if (k >= 0) m.splice(k, 1); else m.push(id);
  user.marks = m; saveUser(); btn.textContent = isMarked(id) ? 'Saved' : 'Save question';
}
function dailyDone() { return !!(user.streak && user.streak.last === today()); }
function updateStreak() {
  var st = user.streak || { last: '', count: 0 };
  if (st.last === today()) return;
  st.count = st.last === today(new Date(Date.now() - 864e5)) ? st.count + 1 : 1; st.last = today();
  user.streak = st; saveUser();
}
function practiceSection() {
  var wk = weakest(), saved = (user.marks || []).length, st = user.streak || { count: 0 };
  function card(t, d, b) { return '<div class="panel p-5 flex flex-col gap-3"><div><div class="font-semibold">' + t + '</div><div class="mu text-sm">' + d + '</div></div>' + b + '</div>'; }
  return '<h2 class="text-xl font-semibold mb-1">Practice</h2><p class="mu text-sm mb-3">Free quick practice with instant answers. It does not use free attempts or sets.</p><div class="grid gap-4 mb-8">' +
    card('Daily 5', '5 questions every day. Streak: ' + st.count + ' day' + (st.count === 1 ? '' : 's') + '.',
      '<button class="btn" onclick="startPractice(\'daily\')"' + (dailyDone() ? ' disabled>Done today, come back tomorrow' : '>Start daily 5') + '</button>') +
    card('Weak-topic drill', wk ? 'Your lowest subject so far is ' + wk + '.' : 'Take a test and we will find your weakest subject.',
      '<button class="btn" onclick="startPractice(\'weak\')"' + (wk ? '>Practise ' + wk : ' disabled>Take a test first') + '</button>') +
    card('Saved questions', saved ? saved + ' saved for revision.' : 'Save questions from any review or practice.',
      '<button class="btn" onclick="startPractice(\'saved\')"' + (saved ? '>Revise saved' : ' disabled>Nothing saved yet') + '</button>') + '</div>';
}
var P = null;
function startPractice(kind) {
  var items, title;
  if (kind === 'daily') { items = seedShuffle(pool(), parseInt(today().replace(/-/g, ''), 10)).slice(0, 5); title = 'Daily 5'; }
  else if (kind === 'weak') { var w = weakest(); if (!w) return; items = seedShuffle(pool().filter(function (e) { return e.q[0] === w; }), Date.now() % 1000 + 1).slice(0, 6); title = w + ' drill'; }
  else { items = (user.marks || []).map(byId).filter(Boolean); title = 'Saved questions'; }
  if (!items.length) return;
  P = { kind: kind, title: title, items: items, i: 0, pick: -1, right: 0 };
  renderPractice();
}
function renderPractice() {
  var h = header() + '<button class="ghost text-sm mb-4" onclick="showDash()">Exit practice</button>';
  if (P.i >= P.items.length) {
    if (P.kind === 'daily') updateStreak();
    var st = user.streak ? user.streak.count : 0;
    $app.innerHTML = h + '<div class="panel p-6"><h2 class="text-2xl font-bold">' + P.title + ' finished</h2><p class="text-3xl font-bold mt-2">' + P.right + ' of ' + P.items.length + ' correct</p>' +
      (P.kind === 'daily' ? '<p class="mu mt-2">Streak: ' + st + ' day' + (st === 1 ? '' : 's') + '.</p>' : '') + '<button class="btn mt-5" onclick="showDash()">Back to dashboard</button></div>';
    return;
  }
  var it = P.items[P.i], q = it.q;
  h += '<div class="panel p-5"><div class="flex justify-between gap-3 mb-2"><span class="mu text-sm">' + P.title + ', question ' + (P.i + 1) + ' of ' + P.items.length + ', ' + q[0] + '</span>' + markBtn(it.id) + '</div>' +
    '<p class="text-lg font-medium mb-4">' + esc(q[1]) + '</p><div class="space-y-2">';
  q[2].forEach(function (o, k) {
    var cls = P.pick < 0 ? '' : k === q[3] ? ' ok' : k === P.pick ? ' no' : '';
    h += '<button class="opt' + cls + '"' + (P.pick < 0 ? ' onclick="pickP(' + k + ')"' : ' disabled') + '><span class="mu font-semibold">' + 'ABCD'[k] + '</span><span>' + esc(o) + '</span></button>';
  });
  h += '</div>';
  if (P.pick >= 0) h += '<p class="mt-4 text-sm"><span class="font-semibold" style="color:' + (P.pick === q[3] ? 'var(--ok)">Correct. ' : 'var(--bad)">Not quite. ') + '</span><span class="mu">' + esc(q[4]) + '</span></p>' +
    '<button class="btn mt-4" onclick="nextP()">' + (P.i === P.items.length - 1 ? 'Finish' : 'Next question') + '</button>';
  $app.innerHTML = h + '</div>';
}
function pickP(k) { P.pick = k; if (k === P.items[P.i].q[3]) P.right++; renderPractice(); }
function nextP() { P.i++; P.pick = -1; renderPractice(); }

function runKey() { return 'cee_run_' + user.email; }
function persist() { if (T) store.set(runKey(), { id: T.t.id, i: T.i, ans: T.ans, flag: T.flag, end: T.end }); }
function resumeTest() {
  var r = store.get(runKey()), t = r && TESTS.filter(function (e) { return e.id === r.id; })[0];
  if (!t) { showDash(); return; }
  T = { t: t, i: r.i, ans: r.ans, flag: r.flag, end: r.end };
  if (T.end <= Date.now()) { submitTest(true); return; }
  stopTimer(); timerId = setInterval(tick, 1000); renderTest();
}
function dashExtras() {
  var h = '', run = store.get(runKey()), t = run && TESTS.filter(function (e) { return e.id === run.id; })[0];
  if (t) {
    var left = Math.round((run.end - Date.now()) / 1000);
    h += '<div class="nudge mb-4"><span><span class="dot"></span>Unfinished test: ' + t.name + '. ' + (left > 0 ? fmtTime(left) + ' left.' : 'Time is up.') + '</span><button class="btn" onclick="resumeTest()">' + (left > 0 ? 'Resume test' : 'Submit answers') + '</button></div>';
  }
  var pend = (store.get('cee_pay') || []).filter(function (r) { return r.email === user.email && r.status === 'pending'; })[0];
  if (pend) h += '<div class="nudge mb-4"><span>Payment request for the ' + pend.plan + ' set pack was sent. Waiting for verification.</span></div>';
  return h;
}
function trend() {
  var hs = user.history; if (hs.length < 2) return '';
  var pts = hs.map(function (x, i) { return [10 + i * (280 / (hs.length - 1)), 70 - Math.max(0, x.score) / x.max * 60]; });
  return '<div class="panel p-5 mb-6"><div class="font-semibold mb-2">Score trend</div><svg viewBox="0 0 300 80" class="w-full" role="img" aria-label="Score trend across attempts"><polyline fill="none" stroke="#f2a93b" stroke-width="2" points="' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join(' ') + '"/>' +
    pts.map(function (p) { return '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3" fill="#f2a93b"/>'; }).join('') + '</svg><div class="mu text-xs">Each point is one attempt, scored out of the full marks.</div></div>';
}
function payForm() {
  return '<form id="payf" class="mt-4 space-y-2" novalidate><h3 class="font-semibold">Already paid?</h3><div class="flex flex-wrap gap-2"><select id="payplan" class="inp" style="width:auto">' +
    PLANS.map(function (p) { return '<option value="' + p.id + '">' + p.name + ' (Rs ' + p.price + ')</option>'; }).join('') + '</select>' +
    '<input id="paynote" class="inp" style="flex:1;min-width:180px" placeholder="eSewa transaction ID"><button class="btn" type="submit">Send for verification</button></div>' +
    '<p id="payerr" class="text-sm" style="color:var(--bad)" role="alert"></p></form>';
}
function sendPay(e) {
  e.preventDefault();
  var note = document.getElementById('paynote').value.trim();
  if (note.length < 3) { document.getElementById('payerr').textContent = 'Enter your eSewa transaction ID so we can verify the payment.'; return; }
  var reqs = store.get('cee_pay') || [];
  reqs.push({ id: Date.now(), email: user.email, name: user.name, plan: document.getElementById('payplan').value, note: note, date: Date.now(), status: 'pending' });
  store.set('cee_pay', reqs); showDash();
}
function showAdmin() {
  users = store.get('cee_users') || {};
  var reqs = (store.get('cee_pay') || []).slice().reverse();
  var h = '<div class="flex flex-wrap items-center justify-between gap-3 mb-4"><h1 class="text-2xl font-bold">Admin: payment requests</h1><a class="ghost text-sm" href="' + location.pathname + '">Back to portal</a></div>' +
    '<p class="mu text-sm mb-4">Concept only. A real version needs an admin login and a server. Requests here come from students on this browser.</p>';
  if (!reqs.length) h += '<div class="panel p-5 mu">No payment requests yet. A student sends one from the paywall using "Already paid?".</div>';
  else {
    h += '<div class="panel overflow-x-auto"><table><thead><tr><th>Date</th><th>Student</th><th>Plan</th><th>Transaction note</th><th>Status</th><th></th></tr></thead><tbody>';
    reqs.forEach(function (r) {
      h += '<tr><td>' + fmtDT(r.date) + '</td><td>' + esc(r.name) + '<div class="mu text-xs">' + esc(r.email) + '</div></td><td>' + r.plan + ' sets</td><td>' + esc(r.note) + '</td><td>' + r.status + '</td><td>' +
        (r.status === 'pending' ? '<button class="btn" onclick="decidePay(' + r.id + ',true)">Approve</button> <button class="ghost" onclick="decidePay(' + r.id + ',false)">Reject</button>' : '') + '</td></tr>';
    });
    h += '</tbody></table></div>';
  }
  h += adminQA();
  $app.innerHTML = '<div>' + h + '</div>';
}
function decidePay(id, ok) {
  var reqs = store.get('cee_pay') || [], r = reqs.filter(function (x) { return x.id === id; })[0];
  if (!r) return;
  r.status = ok ? 'approved' : 'rejected';
  if (ok && users[r.email]) {
    var pl = PLANS.filter(function (p) { return p.id === r.plan; })[0];
    var u = users[r.email]; u.plan = pl.id; u.sets = (u.sets || 0) + pl.sets; u.setsTotal = (u.setsTotal || 0) + pl.sets; store.set('cee_users', users);
  }
  store.set('cee_pay', reqs); showAdmin();
}

// ---------- profile ----------
var TARGETS = ['MBBS', 'BDS', 'BSc Nursing', 'BPharm', 'BSc MLT', 'BPH / Public Health', 'Not decided'];
function initials(n) { var p = String(n).trim().split(/\s+/); return esc(((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase()); }
function profileStats() {
  var subj = {}, r = 0, w = 0, best = 0, sum = 0, pct = 0;
  user.history.forEach(function (x) {
    r += x.right; w += x.wrong; sum += x.score; pct += Math.max(0, x.score) / x.max * 100; if (x.score > best) best = x.score;
    var t = TESTS.filter(function (e) { return e.id === x.testId; })[0];
    if (!t) return;
    t.qs.forEach(function (q, i) {
      var o = subj[q[0]] || (subj[q[0]] = { c: 0, n: 0 });
      o.n++; if (x.answers[i] === q[3]) o.c++;
    });
  });
  var n = user.history.length;
  return { n: n, attempted: r + w, avgPct: n ? pct / n : 0, best: best, avg: n ? sum / n : 0, acc: r + w ? Math.round(r / (r + w) * 100) : 0, subj: subj };
}
function showProfile(saved) {
  stopTimer(); T = null;
  var st = profileStats();
  var h = header() + '<button class="ghost text-sm mb-4" onclick="showDash()">Back to dashboard</button>' +
    '<div class="grid gap-5">' +
    '<div class="panel p-5 h-fit"><div class="flex items-center gap-4"><span class="avatar">' + initials(user.name) + '</span>' +
    '<div class="min-w-0"><div class="font-semibold text-lg truncate">' + esc(user.name) + '</div><div class="mu text-sm truncate">' + esc(user.email) + '</div></div><button class="ghost text-sm ml-auto shrink-0" onclick="toggleEdit()">Edit profile</button></div>' + (saved ? '<p class="text-sm mt-3" style="color:var(--ok)">Profile saved.</p>' : '') +
    '<div class="mt-5 space-y-2 text-sm"><div class="flex justify-between"><span class="mu">Plan</span><span>' + esc(planLabel(user)) + '</span></div>' +
    '<div class="flex justify-between"><span class="mu">Sets left</span><span>' + user.sets + (user.setsTotal ? ' of ' + user.setsTotal : '') + '</span></div>' +
    '<div class="flex justify-between"><span class="mu">Free attempts left</span><span>' + user.attempts + '</span></div></div></div>' +
    '<div class="space-y-5"><form id="pf" class="panel p-5 space-y-4 hidden" novalidate><h2 class="text-lg font-semibold">Edit profile</h2>' +
    '<div class="grid sm:grid-cols-2 gap-4">' +
    '<div><label for="pname" class="text-sm mu">Full name</label><input id="pname" class="inp mt-1" value="' + esc(user.name) + '"></div>' +
    '<div><label for="pmail" class="text-sm mu">Email (cannot be changed)</label><input id="pmail" class="inp mt-1" value="' + esc(user.email) + '" disabled></div>' +
    '<div><label for="pphone" class="text-sm mu">Phone</label><input id="pphone" class="inp mt-1" inputmode="tel" placeholder="98XXXXXXXX" value="' + esc(user.phone || '') + '"></div>' +
    '<div><label for="pdist" class="text-sm mu">District</label><input id="pdist" class="inp mt-1" placeholder="Dang" value="' + esc(user.district || '') + '"></div>' +
    '<div><label for="ptarget" class="text-sm mu">Target program</label><select id="ptarget" class="inp mt-1">' +
    TARGETS.map(function (t) { return '<option' + ((user.target || 'Not decided') === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select></div>' +
    '<div><label for="pyear" class="text-sm mu">Exam year (BS)</label><input id="pyear" class="inp mt-1" inputmode="numeric" placeholder="2083" value="' + esc(user.year || '') + '"></div></div>' +
    '<p id="perr" class="text-sm" style="color:var(--bad)" role="alert"></p>' +
    '<div class="flex items-center gap-3"><button class="btn" type="submit">Save changes</button>' + '</div></form>' +
    '<div class="panel p-5"><h2 class="text-lg font-semibold mb-4">Performance</h2><div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">' +
    stat('Tests taken', st.n) + stat('Best score', st.n ? st.best.toFixed(2) : '–') + stat('Average score', st.n ? st.avg.toFixed(2) : '–') + stat('Accuracy', st.n ? st.acc + '%' : '–', 'Right of answered') + stat('Questions attempted', st.attempted) + stat('Rank', rankTxt(st), 'Among sample peers') + '</div>';
  var subs = Object.keys(st.subj);
  if (!subs.length) h += '<p class="mu">Take a test and your subject strengths will show here.</p>';
  else {
    h += '<div class="space-y-3">';
    subs.forEach(function (k) {
      var o = st.subj[k], pc = Math.round(o.c / o.n * 100);
      h += '<div><div class="flex justify-between text-sm mb-1"><span>' + k + '</span><span class="mu">' + o.c + ' of ' + o.n + ' correct (' + pc + '%)</span></div><div class="bar"><i style="width:' + pc + '%"></i></div></div>';
    });
    h += '</div>';
  }
  h += '</div></div></div><div class="mt-6">' + trend() + '<h2 class="sec">Score history</h2>' + historyTable() + '</div>' + footerLinks();
  $app.innerHTML = h + navBar('me');
  document.getElementById('pf').addEventListener('submit', saveProfile);
}
function toggleEdit() { var f = document.getElementById('pf'); f.classList.toggle('hidden'); if (!f.classList.contains('hidden')) f.scrollIntoView({ behavior: 'smooth' }); }
function saveProfile(e) {
  e.preventDefault();
  var name = document.getElementById('pname').value.trim(), phone = document.getElementById('pphone').value.trim();
  var year = document.getElementById('pyear').value.trim(), err = document.getElementById('perr');
  if (name.length < 2) { err.textContent = 'Enter your full name.'; return; }
  if (phone && !/^(\+977)?9\d{9}$/.test(phone.replace(/[\s-]/g, ''))) { err.textContent = 'Enter a valid Nepali mobile number, like 98XXXXXXXX.'; return; }
  if (year && !/^20\d{2}$/.test(year)) { err.textContent = 'Enter the exam year as four digits, like 2083.'; return; }
  user.name = name; user.phone = phone; user.year = year;
  user.district = document.getElementById('pdist').value.trim();
  user.target = document.getElementById('ptarget').value;
  saveUser(); showProfile(true);
}

function showResult(id) {
  syncAttempts();
  var x = user.history.filter(function (e) { return e.id === id; })[0];
  if (!x) { showDash(); return; }
  var t = TESTS.filter(function (e) { return e.id === x.testId; })[0];
  if (!t) { showDash(); return; }
  var pct = Math.round(Math.max(0, x.score) / x.max * 100);
  var omrRows = t.qs.map(function (q, i) { return { num: i + 1, pick: x.answers[i], ans: q[3] }; });
  var h = header() +
    '<button class="ghost text-sm mb-4" onclick="showDash()">Back to dashboard</button>' + payNudge() +
    '<div class="panel p-5 mb-6"><div class="mu text-sm">' + esc(x.testName) + (x.auto ? ', submitted automatically when time ran out' : '') + '</div>' +
    '<div class="text-4xl font-bold mt-1">' + x.score.toFixed(2) + ' <span class="mu text-xl font-normal">out of ' + x.max + ' (' + pct + '%)</span></div>' +
    '<div class="flex flex-wrap gap-5 mt-3 text-sm"><span style="color:var(--ok)">' + x.right + ' right (+' + x.right + ')</span><span style="color:var(--bad)">' + x.wrong + ' wrong (−' + (x.wrong * 0.25).toFixed(2) + ')</span><span class="mu">' + x.skipped + ' skipped (0)</span></div>' +
    (x.setsLeft == null ? '' : '<p class="mu text-sm mt-3">Deducted for this submission: ' + deductTxt(x) + '. Balance now: ' + balTxt(x) + '.</p>') + '</div>' +
    '<div class="mb-6">' + omrSheet(omrRows, x.max) + '</div>' +
    '<h2 class="text-xl font-semibold mb-3">Answer review</h2><div class="space-y-4">';
  t.qs.forEach(function (q, i) {
    var a = x.answers[i], verdict = a < 0 ? 'Skipped' : a === q[3] ? 'Correct (+1)' : 'Wrong (−0.25)';
    var vc = a < 0 ? 'var(--mu)' : a === q[3] ? 'var(--ok)' : 'var(--bad)';
    h += '<div class="panel p-5"><div class="flex justify-between gap-3 mb-2"><span class="mu text-sm">Q' + (i + 1) + ', ' + q[0] + '</span><span class="flex items-center gap-3"><span class="text-sm font-semibold" style="color:' + vc + '">' + verdict + '</span>' + markBtn(x.testId + ':' + i) + '</span></div>' +
      '<p class="font-medium mb-3">' + esc(q[1]) + '</p><div class="space-y-2">';
    q[2].forEach(function (o, k) {
      var cls = k === q[3] ? ' ok' : (k === a ? ' no' : '');
      var tag = k === q[3] ? ' <span class="text-xs" style="color:var(--ok)">Correct answer</span>' : (k === a ? ' <span class="text-xs" style="color:var(--bad)">Your answer</span>' : '');
      h += '<div class="opt' + cls + '"><span class="mu font-semibold">' + 'ABCD'[k] + '</span><span>' + esc(o) + tag + '</span></div>';
    });
    h += '</div><p class="mt-3 text-sm"><span class="font-semibold" style="color:var(--ac)">Explanation:</span> <span class="mu">' + esc(q[4]) + '</span></p></div>';
  });
  $app.innerHTML = h + '</div>';
  window.scrollTo(0, 0);
}

function readAuthError() {
  var q = new URLSearchParams(location.search);
  var h = new URLSearchParams((location.hash || '').replace(/^#/, ''));
  var desc = q.get('error_description') || h.get('error_description') || q.get('error') || h.get('error');
  return desc ? desc.replace(/\+/g, ' ') : '';
}

// ---------- boot ----------
(function init() {
  if (/[?&]admin\b/.test(location.search)) { showAdmin(); return; }
  var authErr = readAuthError();
  if (sb) {
    sb.auth.onAuthStateChange(function (event, session) {
      if (event === 'SIGNED_IN' && session && (!sbUser || sbUser.id !== session.user.id)) {
        applySupabaseSession(session);
      } else if (event === 'SIGNED_OUT') {
        sbUser = null; sbProfileSynced = false; user = null; store.set('cee_cur', null); showLogin();
      }
    });
    sb.auth.getSession().then(function (res) {
      var session = res && res.data && res.data.session;
      if (session) return applySupabaseSession(session);
      showLogin();
      if (authErr) { var e = document.getElementById('lerr'); if (e) e.textContent = authErr; }
    }).catch(function () {
      showLogin();
      if (authErr) { var e = document.getElementById('lerr'); if (e) e.textContent = authErr; }
    });
    return;
  }
  var cur = store.get('cee_cur');
  if (isDevMode() && cur && users[cur]) { user = users[cur]; showDash(); } else showLogin();
})();
