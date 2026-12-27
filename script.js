/* =====================================================================
   AGENT GUIDE (read first)
   Single-file CEE mock-test portal: Tailwind CDN + vanilla JS + localStorage.
   Mobile-first: one 480px column, bottom tab bar (Home, Practice, Ask, Me).

   FILE MAP (search for the "// ----------" banners)
     storage      store.get/set (localStorage, memory fallback)
     data         PLANS (set packs + prices), TESTS (questions)
     state        users{}, user, T (running test), P (practice run)
     auth         login/logout, per-device free attempts
     views        showLogin, showDash (Home), showPractice, showPackages, showAsk, showProfile (Me),
                  renderTest, showResult, showAdmin (?admin)
     ui kit       ic() icons, navBar(), statCard(), testCard(), subjectBars()
     features     practice, streak, bookmarks, autosave/resume, payments, Q&A

   RULES
     * View functions build an HTML string and set $app.innerHTML. Tab views end with
       navBar(tab); full-screen views (test, result, practice run) have no nav.
     * Handlers are global functions called from inline onclick="...".
     * Colours live in the CSS :root tokens. Do not hardcode new colours.
     * User data model (localStorage "cee_users"[email]):
       { name,email,phone,district,target,year, attempts(free, max 5 per device),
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
// Animations play once per device. m = login and screen-enter motion, p = payment motion.
// After the first time, <html> gets m-off / p-off and CSS switches those animations off.
var anim = store.get('cee_anim') || { m: 0, p: 0 };
(function () { var r = document.documentElement; if (anim.m) r.classList.add('m-off'); if (anim.p) r.classList.add('p-off'); })();
function markMain() { if (anim.m) return; anim.m = 1; store.set('cee_anim', anim); setTimeout(function () { document.documentElement.classList.add('m-off'); }, 1800); }
function markPay() { if (anim.p) return; anim.p = 1; store.set('cee_anim', anim); setTimeout(function () { document.documentElement.classList.add('p-off'); }, 4500); }

// ---------- data ----------
var PLANS = [
  { id: 'pkg1', code: 'pkg1', name: '90 Sets', sets: 90, price: 1199 },
  { id: 'pkg2', code: 'pkg2', name: '180 Sets', sets: 180, price: 1899 },
  { id: 'pkg3', code: 'pkg3', name: '360 Sets', sets: 360, price: 3499 }
];
// Client holds prompts/options ONLY; answers & explanations are fetched/scored server-side via RPC.
var TESTS = [
  { id: 't1', name: 'Full CEE Mock Test #1', mins: 20, qs: [] }
];
var entitlement = { plan: 'trial', status: 'trial', trial_attempts_used: 0, trial_left: 5, next_free_in: 0, is_paid_active: false, can_take_test: true, expires_at: null };
var paidRank = { eligible: false, rank: null, total: 0, avg_pct: null };

// ---------- state ----------
var users = store.get('cee_users') || {};
var user = null;
var T = null; // active test state
var timerId = null;

// Free attempts are counted per device, so a new name/email cannot restart them.
function syncAttempts() {
  user.sets = user.sets || 0; user.setsTotal = user.setsTotal || 0;
  if (entitlement && sbUser) {
    user.plan = entitlement.plan || 'trial';
    user.sets = Number(entitlement.sets_remaining || 0);
    user.setsTotal = Number(entitlement.sets_total || 0);
    user.attempts = entitlement.is_paid_active ? 0 : Math.max(0, entitlement.trial_left || 0);
    return;
  }
  if (!PLANS.some(function (p) { return p.id === user.plan; })) user.plan = 'trial';
  var used = store.get('cee_free_used') || 0;
  user.attempts = Math.max(0, Math.min(5, 5 - used));
}
var nextFreeAt = 0; // when the daily free test unlocks, from the server's remaining seconds
function setNextFree(secs) { nextFreeAt = secs > 0 ? Date.now() + secs * 1000 : 0; }
function fmtHMS(ms) { var s = Math.max(0, Math.ceil(ms / 1000)); return [s / 3600, s / 60 % 60, s % 60].map(function (n) { return String(Math.floor(n)).padStart(2, '0'); }).join(':'); }
function cdHtml() { return '<b class="cd tabular-nums">' + fmtHMS(nextFreeAt - Date.now()) + '</b>'; }
setInterval(function () {
  if (!nextFreeAt || !sbUser) return;
  var els = document.querySelectorAll('.cd');
  if (Date.now() < nextFreeAt) { Array.prototype.forEach.call(els, function (e) { e.textContent = fmtHMS(nextFreeAt - Date.now()); }); return; }
  nextFreeAt = 0;
  refreshEntitlement(els.length && !T ? 'home' : 'quiet');
}, 1000);
function saveUser() { users[user.email] = user; store.set('cee_users', users); }
function isPaidActive() { return !!(entitlement && entitlement.is_paid_active); }
function planActive(u) { return isPaidActive() || (u && (u.sets || 0) > 0); }
function planLabel(u) {
  var id = (entitlement && sbUser) ? entitlement.plan : (u && u.plan);
  var p = PLANS.filter(function (x) { return x.id === id; })[0];
  return p ? p.name : 'Trial';
}
function locked(u) {
  if (entitlement && sbUser) return !entitlement.can_take_test;
  return !planActive(u) && u.attempts <= 0;
}
function fmtDate(ts) { return new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }); }
function fmtDT(ts) { return new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }); }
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
var sessionHydration = null;

function logSupabaseFailure(action, error) {
  console.error('[Supabase] ' + action + ' failed:', error);
  return error;
}
function supabaseResult(result, action) {
  if (result.error) throw result.error;
  return result.data;
}
function newClientId() {
  return window.crypto && window.crypto.randomUUID
    ? window.crypto.randomUUID()
    : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}
function trackPaidEvent(event) {
  if (!sb || !sbUser || !isPaidActive()) return Promise.resolve(false);
  return sb.from('user_tracked_items').upsert({
    user_id: sbUser.id,
    client_event_id: event.id,
    form_id: event.formId,
    source_type: event.source,
    status: event.status,
    metric_value: event.value,
    payload: event.payload || {}
  }, { onConflict: 'user_id,client_event_id' }).then(function (res) {
    supabaseResult(res, 'save tracked event ' + event.id);
    return true;
  });
}
function loadTestHistory() {
  if (!sb || !sbUser) return Promise.resolve();
  return sb.from('test_attempts').select('id,test_id,score,max_score,payload,created_at')
    .eq('user_id', sbUser.id).order('created_at', { ascending: true })
    .then(function (res) {
      var rows = supabaseResult(res, 'load test_attempts');
      if (!Array.isArray(rows)) throw new Error('test_attempts returned invalid data');
      user.history = rows.map(function (row) {
        var payload = row.payload || {};
        return {
          id: row.id, date: new Date(row.created_at).getTime(), testId: row.test_id,
          testName: (TESTS.filter(function (x) { return x.id === row.test_id; })[0] || { name: row.test_id }).name,
          score: Number(row.score), max: Number(row.max_score),
          right: payload.right || 0, wrong: payload.wrong || 0, skipped: payload.skipped || 0,
          answers: payload.answers || [], source: payload.source || 'paid', review: payload.review || null
        };
      });
    });
}
function loadTrackedQuestions() {
  if (!sb || !sbUser || !isPaidActive()) return Promise.resolve();
  return sb.from('user_tracked_items')
    .select('client_event_id,form_id,source_type,status,payload,created_at')
    .eq('user_id', sbUser.id)
    .in('source_type', ['form_submission', 'function_output'])
    .then(function (res) {
      var rows = supabaseResult(res, 'load tracked questions and outputs');
      if (!Array.isArray(rows)) throw new Error('user_tracked_items returned invalid data');
      var all = store.get('cee_qa') || [];
      var mine = all.filter(function (row) { return row.email === user.email; });
      rows.forEach(function (row) {
        if (row.source_type !== 'form_submission' || row.form_id !== 'ask-question') return;
        var payload = row.payload || {};
        var id = Number(String(row.client_event_id).slice(4));
        if (!id || !payload.question) return;
        var saved = mine.filter(function (question) { return question.id === id; })[0];
        if (!saved) {
          saved = {
            id: id, email: user.email, name: user.name, to: payload.recipient,
            subject: payload.subject, text: payload.question,
            date: new Date(payload.submitted_at || row.created_at).getTime(),
            status: 'pending', answers: [], note: ''
          };
          mine.push(saved);
        }
        var output = rows.filter(function (item) { return item.client_event_id === 'answer:' + id; })[0];
        if (output && output.payload && output.payload.answer && !saved.answers.length) {
          saved.status = 'answered';
          saved.answers.push({ by: 'Teaching assistant', text: output.payload.answer });
        }
      });
      store.set('cee_qa', all.filter(function (row) { return row.email !== user.email; }).concat(mine));
    });
}

function isDevMode() { return /[?&]dev\b/.test(location.search); }

function googleSignIn() {
  var b = document.getElementById('gbtn'), err = document.getElementById('lerr');
  if (err) err.textContent = '';
  if (b) { b.disabled = true; b.classList.add('busy'); b.querySelector('span').textContent = 'Connecting to Google...'; }
  function fail(m) {
    if (err) err.textContent = m || 'Google sign-in failed. Please try again.';
    if (b) { b.disabled = false; b.classList.remove('busy'); b.querySelector('span').textContent = 'Continue with Google'; }
  }
  if (!sb) { fail('Google sign-in via Supabase is not configured yet.'); return; }
  sb.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: location.origin + location.pathname,
      queryParams: { prompt: 'select_account' }
    }
  }).then(function (res) {
    if (res && res.error) {
      logSupabaseFailure('Google sign-in', res.error);
      fail(res.error.message || 'Google sign-in failed. Please try again.');
    }
  }).catch(function (error) {
    logSupabaseFailure('Google sign-in', error);
    fail('Could not reach Google. Check your internet connection and try again.');
  });
}

function applySupabaseSession(session) {
  if (!session || !session.user || !session.user.email) return Promise.resolve(false);
  if (sbUser && sbUser.id === session.user.id && user && sbProfileSynced) return Promise.resolve(true);
  if (sessionHydration) return sessionHydration;
  sbUser = session.user;
  sbProfileSynced = false;
  var email = session.user.email.toLowerCase();
  var meta = session.user.user_metadata || {};
  var displayName = meta.full_name || meta.name || email.split('@')[0];
  user = users[email] || { name: displayName, email: email, plan: null, sets: 0, setsTotal: 0, attempts: 5, history: [] };
  if (!user.name && displayName) user.name = displayName;
  store.set('cee_cur', email);
  var hydration = syncProfileFromSupabase().then(function () {
    syncAttempts(); saveUser(); window.showDash();
    return true;
  }).catch(function (error) {
    sbUser = null; sbProfileSynced = false; user = null;
    showLogin();
    throw error;
  });
  sessionHydration = hydration;
  return hydration.then(function (value) {
    if (sessionHydration === hydration) sessionHydration = null;
    return value;
  }, function (error) {
    if (sessionHydration === hydration) sessionHydration = null;
    throw error;
  });
}

function loadMcqSet(setCode) {
  if (!sb || !sbUser) return Promise.resolve();
  return sb.rpc('get_mcq_set', { p_set_code: setCode }).then(function (res) {
    var rows = supabaseResult(res, 'get_mcq_set(' + setCode + ')');
    if (!Array.isArray(rows)) throw new Error('get_mcq_set(' + setCode + ') returned invalid data');
    if (!rows.length) throw new Error('get_mcq_set(' + setCode + ') returned no questions');
    var t = TESTS.filter(function (x) { return x.id === setCode; })[0];
    if (!t) return;
    t.qs = rows.map(function (q) {
      return [q.subject, q.prompt, q.options, null, '', q.id];
    });
  });
}

function refreshEntitlement(rerender) {
  if (!sb || !sbUser) return Promise.resolve();
  return sb.rpc('get_my_entitlement').then(function (res) {
    entitlement = supabaseResult(res, 'get_my_entitlement');
    if (!entitlement) throw new Error('get_my_entitlement returned no data');
    sbProfileSynced = true;
    setNextFree(entitlement.next_free_in);
    user.plan = entitlement.plan || 'trial';
    user.attempts = entitlement.is_paid_active ? 0 : Math.max(0, entitlement.trial_left || 0);
    saveUser();
    var jobs = [loadMcqSet('t1'), loadTestHistory()];
    if (isPaidActive()) {
      jobs.push(sb.rpc('get_my_leaderboard_rank').then(function (r) {
        paidRank = supabaseResult(r, 'get_my_leaderboard_rank');
        if (!paidRank) throw new Error('get_my_leaderboard_rank returned no data');
      }));
      jobs.push(sb.from('saved_questions').select('question_id').eq('user_id', sbUser.id).then(function (r) {
        var rows = supabaseResult(r, 'load saved_questions');
        if (!Array.isArray(rows)) throw new Error('saved_questions returned invalid data');
        user.marks = rows.map(function (x) { return x.question_id; });
      }));
      jobs.push(loadTrackedQuestions());
    } else {
      paidRank = { eligible: false, rank: null, total: 0, avg_pct: null };
    }
    return Promise.all(jobs);
  }).then(function () {
    if (rerender === 'me') window.showProfile();
    else if (rerender === 'plans') window.showPackages();
    else if (rerender === 'home') window.showDash();
  }).catch(function (error) {
    logSupabaseFailure('refresh entitlement and user data', error);
    if (!rerender) throw error;
    alert('Could not refresh account data. Check the Console and try again.');
    return false;
  });
}

function syncProfileFromSupabase() {
  if (!sb || !sbUser) return Promise.resolve();
  return sb.from('profiles').select('*').eq('id', sbUser.id).maybeSingle().then(function (res) {
    var profile = supabaseResult(res, 'load profile');
    if (profile) return profile;
    var metadata = sbUser.user_metadata || {};
    return sb.from('profiles').insert({
      id: sbUser.id,
      email: sbUser.email.toLowerCase(),
      name: metadata.full_name || metadata.name || sbUser.email.split('@')[0]
    }).select('*').single().then(function (inserted) {
      return supabaseResult(inserted, 'create missing profile');
    });
  }).then(function (profile) {
    if (!profile) throw new Error('Profile lookup returned no row for authenticated user');
    sbProfileSynced = true;
    user.name = profile.name || user.name;
    user.phone = profile.phone || '';
    user.district = profile.district || '';
    user.target = profile.target || 'Not decided';
    user.year = profile.year || '';
    if (profile.streak_last) user.streak = { last: profile.streak_last, count: profile.streak_count || 0 };
    return refreshEntitlement();
  });
}

function logout() {
  stopTimer(); T = null; user = null; sbUser = null; sbProfileSynced = false; store.set('cee_cur', null);
  if (sb) {
    sb.auth.signOut().then(function (res) {
      if (res.error) throw res.error;
      showLogin();
    }).catch(function (error) {
      logSupabaseFailure('sign out', error);
      alert('Could not sign out cleanly. Check the Console and reload.');
    });
  }
  else showLogin();
}
function resetDemo() { store.set('cee_free_used', 0); user.plan = null; user.sets = 0; user.setsTotal = 0; user.attempts = 5; user.history = []; saveUser(); window.showDash(); }

// ---------- views ----------
function showLogin() {
  var rows = [['B', 'g', '+1', 'var(--ok)'], ['D', 'r', '\u22120.25', 'var(--bad)'], [null, '', '0', 'var(--mu)'], ['A', 'g', '+1', 'var(--ok)']];
  var sheet = rows.map(function (r, k) {
    var d = (1.1 + k * 0.9).toFixed(2);
    return '<div class="sh-row"><span class="sh-n">' + (k + 1) + '</span><div class="sh-b">' +
      'ABCD'.split('').map(function (L) { return '<i' + (L === r[0] ? ' class="' + r[1] + '" style="--d:' + d + 's"' : '') + '>' + L + '</i>'; }).join('') +
      '</div><span class="sh-r" style="color:' + r[3] + ';--d:' + (+d + 0.4).toFixed(2) + 's">' + r[2] + '</span></div>';
  }).join('');
  $app.innerHTML =
    '<div class="lines" aria-hidden="true"></div>' +
    '<div class="lg">' +
    '<div class="lg-brand"><b></b>CEE Mock Portal <span class="mu font-normal text-sm">Nepal</span></div>' +
    '<h1 class="lg-h"><span class="ln"><span style="--d:.05s">Sit the CEE</span></span><span class="ln"><span style="--d:.18s">before the</span></span><span class="ln"><span style="--d:.31s">real CEE.</span></span></h1>' +
    '<p class="lg-p fade" style="--d:.5s">Full timed mock tests in Physics, Chemistry, Biology and MAT, with negative marking like the real exam and every answer explained.</p>' +
    '<div class="sheet2 fade" style="--d:.7s" aria-hidden="true">' + sheet +
    '<div class="sh-t" style="--d:.7s"><span>Your score</span><div><b id="lscore">1.75</b> <small>out of 4</small></div></div></div>' +
    '<div class="cta mt-auto fade" style="--d:.9s">' +
    '<button id="gbtn" class="gbtn" type="button" onclick="googleSignIn()"><svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.600 0 6.500 5.400 2.600 13.200l7.900 6.100C12.400 13.600 17.700 9.500 24 9.500z"/><path fill="#4285F4" d="M46.500 24.500c0-1.600-.1-3.100-.4-4.500H24v9h12.700c-.6 3-2.300 5.500-4.800 7.200l7.600 5.900c4.400-4.100 7-10.100 7-17.600z"/><path fill="#FBBC05" d="M10.500 28.700A14.500 14.500 0 0 1 9.500 24c0-1.600.3-3.200.8-4.700l-7.900-6.100A24 24 0 0 0 0 24c0 3.900.9 7.500 2.600 10.800l7.900-6.100z"/><path fill="#34A853" d="M24 48c6.500 0 11.900-2.100 15.900-5.800l-7.600-5.900c-2.100 1.400-4.900 2.300-8.300 2.300-6.300 0-11.600-4.100-13.500-9.800l-7.900 6.100C6.500 42.600 14.600 48 24 48z"/></svg><div><span>Continue with Google</span><small>5 free tests, then 1 every 24 hours</small></div></button>' +
    '<p id="lerr" class="text-sm mt-3" style="color:var(--bad)" role="alert"></p>' +
    '<p class="mu mt-3 text-center" style="font-size:.85rem">New accounts get 5 free tests, then 1 free test every 24 hours.</p></div></div>';
  runScore();
}
// Running score on the login answer sheet, timed to each mark appearing.
function runScore() {
  var el = document.getElementById('lscore');
  if (!el || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  el.textContent = '0.00';
  [[1500, '1.00'], [2400, '0.75'], [4200, '1.75']].forEach(function (s) {
    setTimeout(function () { el.textContent = s[1]; }, s[0]);
  });
}

function header() {
  return '<header class="flex items-center justify-between mb-5"><div class="font-bold">CEE Mock Portal <span class="mu font-normal text-sm">Nepal</span></div>' +
    '<button class="ghost text-sm" onclick="logout()">Sign out</button></header>';
}

function stat(label, val, sub) {
  return '<div class="panel p-4"><div class="mu text-sm">' + label + '</div><div class="text-2xl font-semibold mt-1">' + val + '</div>' +
    (sub ? '<div class="mu text-xs mt-1">' + sub + '</div>' : '') + '</div>';
}

function statusBarHtml(showBalance) {
  if (isPaidActive()) {
    var exp = entitlement.expires_at ? ' · until ' + fmtDate(entitlement.expires_at) : ' · no expiry';
    var balance = Number(entitlement.sets_remaining || 0) + ' of ' + Number(entitlement.sets_total || 0) + ' sets left';
    return '<span><span class="mu">Plan</span> <b style="color:var(--ok)">Active</b> · ' + esc(planLabel(user)) + (showBalance ? ' · ' + balance : '') + '<span class="mu text-xs">' + esc(exp) + '</span></span>';
  }
  if (user.attempts > 0) return '<span><span class="mu">Free tests left</span> <b>' + user.attempts + '</b> of 5</span>';
  if (nextFreeAt) return '<span><span class="mu">Next free test in</span> ' + cdHtml() + '</span>';
  return '<span><b style="color:var(--ok)">Daily free test ready</b></span>';
}

function showDash() {
  stopTimer(); T = null; syncAttempts();
  var act = planActive(user), lk = locked(user), st = profileStats();
  var h = header() +
    '<h1 class="text-2xl font-bold">' + greeting() + ', ' + esc(user.name.split(' ')[0]) + '</h1>' +
    '<p class="mu mb-5">Your preparation journey continues.</p>' +
    '<div class="grid grid-cols-2 gap-3 mb-3">' + statCard('clip', st.n, 'Tests completed') + statCard('target', st.n ? st.acc + '%' : '–', 'Average accuracy') + '</div>' +
    '<div class="panel p-4 mb-2 flex items-center justify-between gap-3 text-sm">' + statusBarHtml(false) + '<button class="ghost text-xs" style="min-height:36px;padding:.25rem .75rem" onclick="showTab(\'plans\')">Packages</button></div>' +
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
    '<h2 class="text-xl font-semibold"><span class="dot"></span>' + (soft ? '4 of 5 free tests used' : nextFreeAt ? 'Next free test in ' + cdHtml() : 'Your package sets are not available') + '</h2>' +
    '<p class="mu mt-1 mb-5">' + (soft ? 'After your last free test you get 1 free test every 24 hours. Buy a set pack to practise without waiting.' : nextFreeAt ? 'Wait for the timer, or buy a set pack to practise now. Each submitted test uses 1 set.' : 'Choose a set pack. Each submitted test uses 1 set.') + '</p><div class="grid gap-4 mb-6">';
  PLANS.forEach(function (p) {
    h += '<div class="panel plan-card p-4" data-id="' + p.id + '" onclick="selPlan(\'' + p.id + '\')" style="background:var(--panel2)"><i class="tick" aria-hidden="true"></i>' + (p.id === '180' ? '<span class="badge">Most popular</span>' : '') + '<div class="font-semibold">' + p.name + '</div>' +
      '<div class="price text-3xl font-bold my-2">Rs <span data-count="' + p.price + '">' + p.price.toLocaleString('en-US') + '</span></div>' +
      '<div class="mu text-sm mb-4">1 set per submitted test. No expiry. About Rs ' + (p.price / p.sets).toFixed(1) + ' per set.</div>' +
      '<button class="btn shine w-full" onclick="demoUnlock(\'' + p.id + '\')">Demo Unlock ' + p.sets + ' sets</button></div>';
  });
  h += '</div>' + payHow() + '</section>';
  return h;
}
// Shared "how to pay" block (QR + steps + "Already paid?" form). Used by the paywall and the Packages tab.
function payHow() {
  var steps = ['Open eSewa and scan the QR code (this one is a placeholder; replace it with your real eSewa QR).',
    'Pay <span id="payamt">the exact plan amount</span>.',
    'Take a screenshot of the payment success screen.',
    'Send the screenshot, with your name and email, on WhatsApp or by email (buttons below).',
    'We add the sets to your account after we verify the payment.'];
  return '<div id="payhow" class="reveal grid gap-6 items-center"><div class="qrw">' + qrSvg() + '</div>' +
    '<div><h3 class="text-lg font-semibold mb-4">How to pay with eSewa</h3><ol class="tl">' +
    steps.map(function (s, i) { return '<li style="--i:' + i + '">' + s + '</li>'; }).join('') + '</ol>' +
    '<button class="cbtn btn w-full mt-2 flex items-center justify-center gap-2" style="background:var(--ok);color:#06241a;animation-delay:1.5s" onclick="payWhatsApp()">' + ic('chat', 20) + 'WhatsApp +977 ' + WA.suzal.num.slice(3) + '</button>' +
    '<a id="paymailbtn" class="cbtn ghost block w-full mt-3 text-center text-sm break-all" style="animation-delay:1.65s" href="' + payMail() + '">Or email ' + WA.suzal.email + '</a>' +
    '<p class="cbtn mu text-xs mt-3 text-center" style="animation-delay:1.8s">Contact Suzal Adhikari for payment help.</p></div></div>';
}
// Highlights the picked pack and writes its price into step 2.
function selPlan(id) {
  chosenPlan = id;
  var p = PLANS.filter(function (x) { return x.id === id; })[0];
  Array.prototype.forEach.call(document.querySelectorAll('.plan-card'), function (c) {
    var on = c.getAttribute('data-id') === id; c.classList.toggle('sel', on); c.classList.toggle('dim', !on);
  });
  var a = document.getElementById('payamt');
  if (a && p) { a.innerHTML = '<span class="amt">Rs ' + p.price.toLocaleString('en-US') + '</span> for the ' + p.name + ' pack'; a.classList.remove('flash'); void a.offsetWidth; a.classList.add('flash'); }
  var ml = document.getElementById('paymailbtn');
  if (ml) ml.href = payMail();
}
// Fade-in when a block scrolls into view, and a count-up on prices.
var revIO = null;
function revealWatch() {
  var els = document.querySelectorAll('.reveal:not(.in)');
  if (anim.p || !('IntersectionObserver' in window)) { Array.prototype.forEach.call(els, function (e) { e.classList.add('in'); }); if (els.length) markPay(); return; }
  if (!revIO) revIO = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); revIO.unobserve(e.target); markPay(); } }); }, { threshold: 0.25 });
  Array.prototype.forEach.call(els, function (e) { revIO.observe(e); });
}
function countUp() {
  if (anim.p || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
  Array.prototype.forEach.call(document.querySelectorAll('[data-count]'), function (el, k) {
    var to = +el.getAttribute('data-count'), t0 = null, delay = 200 + k * 140;
    el.textContent = '0';
    function step(ts) {
      if (t0 === null) t0 = ts;
      var p = Math.min(1, Math.max(0, (ts - t0 - delay) / 900)), e = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(to * e).toLocaleString('en-US');
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  });
}
// Pack the student picked (set by choosePlan); included in the WhatsApp and email message.
var chosenPlan = null;
function payText() {
  var p = PLANS.filter(function (x) { return x.id === chosenPlan; })[0];
  var pkg = p ? (p.name + ', Rs ' + p.price) : 'the selected package';
  var mail = (sbUser && sbUser.email) ? sbUser.email : (user ? user.email : '');
  return 'Hi Suzal, I paid for ' + pkg + ' on CEE Mock Test Portal. Gmail: ' + mail + '. Screenshot attached.';
}
function payWhatsApp() {
  var url = 'https://wa.me/' + WA.suzal.num + '?text=' + encodeURIComponent(payText());
  var w = window.open(url, '_blank', 'noopener'); if (!w) location.href = url;
}
function payMail() { return 'mailto:' + WA.suzal.email + '?subject=' + encodeURIComponent('CEE Mock Test Portal payment') + '&body=' + encodeURIComponent(payText()); }

// ---------- packages tab: always available, even before free attempts run out ----------
function showPackages() {
  stopTimer(); T = null; syncAttempts();
  var h = header() + '<h1 class="text-2xl font-bold">Packages</h1>' +
    '<p class="mu mb-4">Buy a set pack for more mock tests. Each submitted test uses 1 set, and sets never expire.</p>' +
    '<div class="panel p-4 mb-5 flex items-center justify-between gap-3 text-sm">' + statusBarHtml(true) + '<button class="ghost text-xs" style="min-height:36px;padding:.25rem .75rem" onclick="refreshEntitlement(\'plans\')">Refresh</button></div>' +
    '<div class="grid gap-4 mb-6">';
  PLANS.forEach(function (p) {
    var mine = user.plan === p.id, badge = mine ? 'Your current pack' : p.id === '180' ? 'Most popular' : '';
    h += '<div class="panel plan-card p-4" data-id="' + p.id + '" onclick="selPlan(\'' + p.id + '\')" style="background:var(--panel2)"><i class="tick" aria-hidden="true"></i>' + (badge ? '<span class="badge">' + badge + '</span>' : '') +
      '<div class="font-semibold">' + p.name + '</div><div class="price text-3xl font-bold my-2">Rs <span data-count="' + p.price + '">' + p.price.toLocaleString('en-US') + '</span></div>' +
      '<ul class="text-sm mb-4 space-y-1"><li class="flex gap-2"><span style="color:var(--ok)">&#10003;</span>' + p.sets + ' full mock tests</li>' +
      '<li class="flex gap-2"><span style="color:var(--ok)">&#10003;</span>No expiry</li>' +
      '<li class="flex gap-2"><span style="color:var(--ok)">&#10003;</span>About Rs ' + (p.price / p.sets).toFixed(1) + ' per set</li></ul>' +
      '<button class="btn shine w-full" onclick="choosePlan(\'' + p.id + '\')">Pay for ' + p.name + '</button>' +
      '<button class="ghost w-full mt-2 text-sm" onclick="demoUnlock(\'' + p.id + '\')">Demo unlock ' + p.sets + ' sets</button></div>';
  });
  $app.innerHTML = h + '</div><section class="panel p-5 mb-8">' + payHow() + '</section>' + navBar('plans');
  var pf = document.getElementById('payf'); if (pf) pf.addEventListener('submit', sendPay);
}
// Remembers the chosen pack for the contact message and jumps to the payment steps.
function choosePlan(id) {
  selPlan(id);
  var el = document.getElementById('payhow'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function demoUnlock(id) {
  if (!isDevMode()) { alert('Manual verification required. Send payment screenshot with your Gmail & package code.'); return; }
  var p = PLANS.filter(function (x) { return x.id === id; })[0];
  if (!p) return;
  user.plan = p.id; user.sets += p.sets; user.setsTotal += p.sets; saveUser(); showDash();
}

function historyTable() {
  if (!user.history.length) return '<div class="panel p-5 mu">No attempts yet. Take a mock test and your scores will appear here.<button class="ghost w-full mt-3" onclick="loadSample()">Load sample report</button></div>';
  var list = user.history.slice().reverse(), h = '<div class="space-y-3">';
  list.forEach(function (x, i) {
    h += '<div class="panel p-4 hx"' + (i >= 3 ? ' hidden' : '') + '>' +
      '<div class="flex justify-between items-start gap-3"><div class="min-w-0"><div class="font-semibold">' + esc(x.testName) + '</div><div class="mu text-sm">' + fmtDT(x.date) + '</div></div>' +
      '<div class="text-right shrink-0"><div class="text-2xl font-bold leading-none">' + x.score.toFixed(2) + '</div><div class="mu text-sm">out of ' + x.max + '</div></div></div>' +
      '<div class="flex flex-wrap gap-2 mt-3 text-sm"><span class="pill">' + x.right + ' right</span><span class="pill lock">' + x.wrong + ' wrong</span><span class="chip" style="padding:.15rem .75rem">' + x.skipped + ' skipped</span></div>' +
      '<p class="mu text-sm mt-3">Deducted: ' + deductTxt(x) + '. Balance after: ' + balTxt(x) + '.</p>' +
      '<button class="ghost w-full mt-3" onclick="showResult(' + x.id + ')">Review answers</button></div>';
  });
  h += '</div>';
  if (list.length > 3) h += '<button id="hmore" class="ghost w-full mt-3" onclick="showAllHistory()">Show ' + (list.length - 3) + ' older attempt' + (list.length - 3 > 1 ? 's' : '') + '</button>';
  return h;
}
function showAllHistory() {
  document.querySelectorAll('.hx').forEach(function (e) { e.hidden = false; e.style.animation = 'vin .35s ease backwards'; });
  var b = document.getElementById('hmore'); if (b) b.remove();
}

function deductTxt(x) { return x.source === 'paid' ? '1 package set' : x.source === 'trial' ? '1 free test' : x.source === 'sample' ? 'Sample' : x.source === 'set' ? '1 set' : x.source === 'free' ? '1 free attempt' : 'None'; }
function balTxt(x) { return x.source === 'paid' ? x.setsLeft + ' sets' : x.source === 'trial' ? x.freeLeft + ' free tests left' : x.setsLeft == null ? '-' : x.freeLeft + ' free, ' + x.setsLeft + ' sets'; }

// ---------- test ----------
// Entry point from "Start Mock Test": shows the pre-test sheet. beginTest() starts the clock.
function startTest(id) {
  refreshUser(); syncAttempts();
  if (locked(user)) { showDash(); return; }
  if (store.get(runKey())) { resumeTest(); return; }
  var t = TESTS.filter(function (x) { return x.id === id; })[0];
  if (!t) return;
  if (!t.qs.length && sb && sbUser) {
    loadMcqSet(id).then(function () { if (t.qs.length) startTest(id); }).catch(function (error) {
      logSupabaseFailure('load test questions', error);
      alert(error.message || 'Could not load test questions. Check the Console.');
    });
    return;
  }
  var pf = user.prefs || {};
  $app.insertAdjacentHTML('beforeend', '<div class="sheet-bg" id="sheet" role="dialog" aria-modal="true" aria-label="Before you begin"><div class="sheet">' +
    '<div class="text-xl font-bold">' + esc(t.name) + '</div><p class="mu text-sm mb-2">' + t.qs.length + ' questions · ' + t.mins + ' minutes</p>' +
    '<label class="tg"><span><b>Shuffle options</b><br><span class="mu text-sm">New A to D order for each question</span></span><input type="checkbox" id="pfShuffle"' + (pf.shuffleOpts ? ' checked' : '') + '></label>' +
    '<label class="tg"><span><b>Elimination mode</b><br><span class="mu text-sm">Strike out options you rule out</span></span><input type="checkbox" id="pfElim"' + (pf.elimMode ? ' checked' : '') + '></label>' +
    '<p class="text-sm my-3" style="color:var(--ac)">Negative marking: +1 right, −0.25 wrong, 0 skipped.</p>' +
    '<button class="btn w-full" onclick="beginTest(\'' + t.id + '\')">Begin</button><button class="ghost w-full mt-2" onclick="closeSheet()">Cancel</button></div></div>');
}
// Re-read the account from storage so a second tab cannot reuse stale balances.
function refreshUser() { var f = (store.get('cee_users') || {})[user.email]; if (f) { users[user.email] = f; user = f; } }
function closeSheet() { var s = document.getElementById('sheet'); if (s) s.remove(); }
function beginTest(id) {
  refreshUser(); syncAttempts();
  if (locked(user)) { closeSheet(); showDash(); return; }
  var t = TESTS.filter(function (x) { return x.id === id; })[0];
  if (!t) return;
  if (!t.qs.length && sb && sbUser) {
    loadMcqSet(id).then(function () { if (t.qs.length) startTest(id); }).catch(function (error) {
      logSupabaseFailure('load test questions', error);
      alert(error.message || 'Could not load test questions. Check the Console.');
    });
    return;
  }
  user.prefs = { shuffleOpts: document.getElementById('pfShuffle').checked, elimMode: document.getElementById('pfElim').checked }; saveUser();
  var seed = Date.now() % 9973;
  T = {
    t: t, i: 0, flt: 'all', prefs: user.prefs, end: Date.now() + t.mins * 60000, submissionId: newClientId(),
    ans: t.qs.map(function () { return -1; }), flag: t.qs.map(function () { return false; }),
    elim: t.qs.map(function () { return []; }), qSec: t.qs.map(function () { return 0; }),
    optMap: t.qs.map(function (q, i) { var a = q[2].map(function (_, k) { return k; }); return user.prefs.shuffleOpts ? seedShuffle(a, seed + i * 7 + 1) : a; })
  };
  closeSheet(); stopTimer();
  timerId = setInterval(tick, 1000);
  persist();
  renderTest();
}
function tick() {
  if (!T) { stopTimer(); return; }
  var left = Math.round((T.end - Date.now()) / 1000);
  T.qSec[T.i] = (T.qSec[T.i] || 0) + 1; if (T.qSec[T.i] % 5 === 0) persist();
  var el = document.getElementById('timer');
  if (el) { el.textContent = fmtTime(left); el.style.color = left < 60 ? 'var(--bad)' : 'var(--tx)'; }
  if (left <= 0) submitTest(true);
}
function renderTest() {
  var q = T.t.qs[T.i], n = T.t.qs.length, answered = T.ans.filter(function (a) { return a >= 0; }).length;
  // Compact focus bar: Q number, subject, answered count, timer, submit.
  var h = '<div class="flex items-center justify-between gap-2 mb-3 sticky top-0 z-20 py-2" style="background:var(--bg)"><div class="text-sm"><b>Q' + (T.i + 1) + '/' + n + '</b> <span class="mu">· ' + q[0] + ' · ' + answered + ' done</span></div>' +
    '<div class="flex items-center gap-2"><span class="panel px-3 py-1 font-semibold tabular-nums" id="timer" aria-label="Time left">' + fmtTime(Math.round((T.end - Date.now()) / 1000)) + '</span>' +
    '<button class="btn" style="padding:.4rem .9rem" onclick="submitTest(false)">Submit</button></div></div>' +
    '<div class="grid gap-4"><div class="panel p-5">' +
    '<p class="text-lg font-medium mb-4">' + esc(q[1]) + '</p><div class="space-y-2">';
  // k = displayed position, oi = original option index (answers and scoring always use oi).
  T.optMap[T.i].forEach(function (oi, k) {
    var struck = T.elim[T.i].indexOf(oi) >= 0, elimOn = T.prefs && T.prefs.elimMode;
    h += '<div class="flex gap-2 items-stretch"><button class="opt' + (T.ans[T.i] === oi ? ' s' : '') + (struck ? ' x' : '') + '" onclick="pick(' + k + ')"><span class="mu font-semibold">' + 'ABCD'[k] + '</span><span>' + esc(q[2][oi]) + '</span></button>' +
      (elimOn ? '<button class="ghost" style="padding:.4rem .8rem" onclick="toggleElim(' + k + ')" aria-label="Strike out option ' + 'ABCD'[k] + '">' + (struck ? '↺' : '✕') + '</button>' : '') + '</div>';
  });
  h += '</div><div class="flex flex-wrap gap-2 mt-5">' +
    '<button class="ghost" onclick="go(-1)"' + (T.i === 0 ? ' disabled' : '') + '>Previous</button>' +
    '<button class="ghost" onclick="go(1)"' + (T.i === n - 1 ? ' disabled' : '') + '>Next</button>' +
    '<button class="ghost" onclick="clearAns()">Clear answer</button>' +
    '<button class="ghost" onclick="flagQ()">' + (T.flag[T.i] ? 'Remove review mark' : 'Mark for review') + '</button></div></div>' +
    '<aside class="panel p-4 h-fit"><div class="flex gap-2 mb-3">' + ['all', 'flagged', 'unanswered'].map(function (f) { return '<button class="chip' + (T.flt === f ? ' on' : '') + '" onclick="setFlt(\'' + f + '\')">' + f.charAt(0).toUpperCase() + f.slice(1) + '</button>'; }).join('') + '</div><div class="grid grid-cols-6 gap-2">';
  for (var i = 0; i < n; i++) {
    if (!palShow(i)) continue;
    h += '<button class="pal' + (T.flag[i] ? ' f' : T.ans[i] >= 0 ? ' a' : '') + (i === T.i ? ' c' : '') + '" onclick="jump(' + i + ')" aria-label="Question ' + (i + 1) + '">' + (i + 1) + '</button>';
  }
  h += '</div><div class="mu text-xs mt-4 space-y-1"><div><span style="color:var(--ok)">■</span> Answered</div><div><span style="color:#7c5cff">■</span> Marked for review</div><div>□ Not answered</div></div></aside></div>';
  $app.innerHTML = h;
}
function pick(k) { var oi = T.optMap[T.i][k], e = T.elim[T.i], p = e.indexOf(oi); if (p >= 0) e.splice(p, 1); T.ans[T.i] = oi; persist(); renderTest(); }
function toggleElim(k) { var oi = T.optMap[T.i][k], e = T.elim[T.i], p = e.indexOf(oi); if (p >= 0) e.splice(p, 1); else { e.push(oi); if (T.ans[T.i] === oi) T.ans[T.i] = -1; } persist(); renderTest(); }
function setFlt(f) { T.flt = f; renderTest(); }
function palShow(i) { return T.flt === 'flagged' ? T.flag[i] : T.flt === 'unanswered' ? T.ans[i] < 0 : true; }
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
    answers: T.ans.slice(), auto: !!auto, optMap: T.optMap, elim: T.elim, qSec: T.qSec.slice(), prefs: T.prefs
  };
  if (sb && sbUser) {
    sb.rpc('submit_and_score_test', {
      p_test_id: entry.testId,
      p_answers: entry.answers,
      p_payload: { auto: entry.auto, qSec: entry.qSec, client_submission_id: T.submissionId }
    }).then(function (res) {
      if (res && !res.error && res.data) {
        var d = res.data;
        entry.id = d.id;
        entry.score = Number(d.score);
        entry.max = Number(d.max_score);
        entry.right = d.right;
        entry.wrong = d.wrong;
        entry.skipped = d.skipped;
        entry.source = d.source;
        entry.freeLeft = d.trial_left;
        entry.setsLeft = Number(d.sets_remaining || 0);
        entry.review = d.review || [];
        entitlement.is_paid_active = !!d.is_paid_active;
        entitlement.sets_remaining = Number(d.sets_remaining || 0);
        entitlement.sets_total = Number(d.sets_total || 0);
        entitlement.trial_left = d.trial_left;
        entitlement.trial_attempts_used = 5 - d.trial_left;
        setNextFree(d.next_free_in);
        user.sets = entitlement.sets_remaining;
        user.setsTotal = entitlement.sets_total;
        entitlement.can_take_test = !!d.can_take_test;
        user.attempts = d.is_paid_active ? 0 : d.trial_left;
        user.history.push(entry); saveUser(); store.set(runKey(), null); T = null;
        window.showResult(entry.id);
      } else {
        if (res && res.error) logSupabaseFailure('submit_and_score_test', res.error);
        alert((res && res.error && res.error.message) || 'Could not submit test. Check subscription status.');
        store.set(runKey(), null); T = null; window.showDash();
      }
    }).catch(function (error) {
      logSupabaseFailure('submit_and_score_test', error);
      alert('Network error submitting test. Try again.');
    });
    return;
  }
  alert('Please sign in with Google to submit and score tests.');
}

// ---------- review helpers: time leaks, error tags, mistake drill, sample report ----------
function testOf(x) { return TESTS.filter(function (e) { return e.id === x.testId; })[0]; }
function qAvg(x) { var s = 0; (x.qSec || []).forEach(function (v) { s += v; }); return x.qSec && x.qSec.length ? s / x.qSec.length : 0; }
function timeChip(x, i) {
  if (!x.qSec) return '';
  var v = x.qSec[i] || 0;
  return ' <span class="chip" style="' + (v > qAvg(x) ? 'color:var(--ac)' : '') + '">' + v + 's</span>';
}
function leakLine(x) {
  var t = testOf(x); if (!x.qSec || !t) return '';
  var avg = qAvg(x), qs = [], tot = 0;
  x.answers.forEach(function (a, i) { if (a >= 0 && a !== t.qs[i][3] && x.qSec[i] > avg) { qs.push('Q' + (i + 1)); tot += x.qSec[i]; } });
  return '<div class="panel p-4 mb-4 text-sm">' + (qs.length
    ? '<b style="color:var(--ac)">Time leak:</b> ' + qs.join(', ') + ' took longer than your ' + Math.round(avg) + 's average and were still wrong (' + tot + 's in total).'
    : '<b style="color:var(--ok)">No time leaks:</b> none of your wrong answers took longer than your ' + Math.round(avg) + 's average.') + '</div>';
}
function tagChips(id, show) {
  if (!show) return '';
  var cur = (user.errTag || {})[id];
  return '<div class="flex flex-wrap items-center gap-2 mt-3"><span class="mu text-xs">Why?</span>' + ['Silly', 'Forgot', 'Misread', 'Guess'].map(function (t) {
    return '<button class="chip' + (cur === t ? ' on' : '') + '" onclick="tagErr(\'' + id + '\',\'' + t + '\',this)">' + t + '</button>';
  }).join('') + '</div>';
}
// Updates chips in place (no re-render) so the scroll position is kept.
function tagErr(id, tag, btn) {
  var m = user.errTag || (user.errTag = {});
  if (m[id] === tag) delete m[id]; else m[id] = tag;
  saveUser();
  Array.prototype.forEach.call(btn.parentNode.querySelectorAll('button'), function (b) { b.classList.toggle('on', m[id] === b.textContent); });
}
function mistakeItems() {
  var seen = {}, out = [];
  user.history.slice().reverse().forEach(function (x) {
    var t = testOf(x); if (!t) return;
    x.answers.forEach(function (a, i) { var id = x.testId + ':' + i; if (a >= 0 && a !== t.qs[i][3] && !seen[id]) { seen[id] = 1; out.push(byId(id)); } });
  });
  return out.filter(Boolean);
}
function drillCta() { var n = mistakeItems().length; return n ? '<button class="btn w-full mb-6" onclick="startPractice(\'mistakes\')">Drill mistakes (' + n + ') →</button>' : ''; }
function mistakeCard() {
  var n = mistakeItems().length, c = {};
  Object.keys(user.errTag || {}).forEach(function (k) { var v = user.errTag[k]; c[v] = (c[v] || 0) + 1; });
  var tags = Object.keys(c).map(function (k) { return k + ' ' + c[k]; }).join(' · ');
  return '<div class="panel p-5 mb-6"><div class="font-semibold">Your mistakes</div><p class="mu text-sm mt-1 mb-3">' +
    (n ? n + ' questions you got wrong.' + (tags ? ' Tagged: ' + tags + '.' : '') : 'No mistakes yet. Take a mock test first.') + '</p>' +
    (n ? '<button class="btn w-full" onclick="startPractice(\'mistakes\')">Drill mistakes →</button>' : '') + '</div>';
}
function payStepBar(r) {
  var cur = r.status === 'approved' ? 3 : 1, names = ['Sent', 'Verifying', 'Credited'];
  return '<div class="panel p-4 mb-4"><div class="text-sm mb-3">Payment for the ' + esc(r.plan) + ' set pack</div><div class="steps">' + names.map(function (s, i) {
    return '<span class="st ' + (i < cur ? 'd' : i === cur ? 'a' : '') + '">' + (i < cur ? '✓ ' : '') + s + '</span>' + (i < 2 ? '<i class="' + (i < cur ? 'd' : '') + '"></i>' : '');
  }).join('') + '</div></div>';
}
// Demo data for empty accounts. source "sample" never uses attempts or sets.
function loadSample() {
  var t = TESTS[0], secs = [28, 64, 35, 22, 71, 30, 26, 58, 33, 40, 12, 45], wrong = [1, 4, 7, 9], skip = [10], r = 0, w = 0, s = 0;
  var answers = t.qs.map(function (q, i) { if (skip.indexOf(i) >= 0) { s++; return -1; } if (wrong.indexOf(i) >= 0) { w++; return (q[3] + 1) % q[2].length; } r++; return q[3]; });
  var now = Date.now();
  user.history.push({ id: now, date: now - 864e5, testId: t.id, testName: t.name, score: r - w * 0.25, max: t.qs.length, right: r, wrong: w, skipped: s, answers: answers, auto: false,
    qSec: t.qs.map(function (q, i) { return secs[i % secs.length]; }), source: 'sample' });
  saveUser(); showResult(now);
}

// ---------- result & review ----------
function payNudge() {
  if (planActive(user) || user.attempts > 1) return '';
  var msg = user.attempts === 1 ? '4 of 5 free tests used.' : nextFreeAt ? 'Next free test in ' + cdHtml() : 'Your daily free test is ready.';
  return '<div class="nudge mb-4"><span><span class="dot"></span>' + msg + '</span><button class="btn shine" onclick="goPay()">See plans</button></div>';
}
function goPay() { showDash(); var el = document.getElementById('paywall'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }

// ---------- ui kit: icons, nav, cards ----------
var ICON = {
  home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
  book: '<path d="M2 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H2z"/><path d="M22 4h-7a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h8z"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-5.4A8 8 0 1 1 21 12z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  pack: '<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5"/><path d="M12 13v8"/>',
  clip: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9z"/><path d="M9 14l2 2 4-4"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  cap: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2 9 2 12 0v-5"/>'
};
function ic(k, size) { var z = size || 22; return '<svg viewBox="0 0 24 24" width="' + z + '" height="' + z + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[k] + '</svg>'; }
var TABS = [['home', 'Home', 'home'], ['practice', 'Practice', 'book'], ['plans', 'Packages', 'pack'], ['ask', 'WhatsApp', 'chat'], ['me', 'Me', 'user']];
function navBar(tab) {
  return '<nav class="nav" aria-label="Main"><div class="nav-in">' + TABS.map(function (t) {
    return '<button class="' + (t[0] === tab ? 'on' : '') + '" onclick="showTab(\'' + t[0] + '\')"' + (t[0] === tab ? ' aria-current="page"' : '') + '>' + ic(t[2]) + '<span>' + t[1] + '</span></button>';
  }).join('') + '</div></nav>';
}
// ---------- WhatsApp support ----------
// num = country code 977 (Nepal) + mobile number, digits only. Add Suzal's number below.
var WA = {
  zenoth: { name: 'Zenoth', letter: 'Z', img: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUEBAQEAwUEBAQGBQUGCA0ICAcHCBALDAkNExAUExIQEhIUFx0ZFBYcFhISGiMaHB4fISEhFBkkJyQgJh0gISD/2wBDAQUGBggHCA8ICA8gFRIVICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICD/wAARCADcANwDASIAAhEBAxEB/8QAHQABAAICAwEBAAAAAAAAAAAAAAYHBQgBAwQCCf/EAFgQAAEDAwEDBgcKBwwHCQAAAAEAAgMEBREGEiExBxNBUWGRFBUicYGx0TI0UlRVkpOhwdIIF0JTYnKUFhgjM0RWdYKissLwJSdjlbPT4SQ2N0NFZHOD8f/EABsBAQACAwEBAAAAAAAAAAAAAAADBQIEBgEH/8QAPBEAAgIBAQUDBwgLAQAAAAAAAAECAxEEBRIhMUETUWEUMlNxgaGxBiMkkcHR4fAVFiI1QkNSYnKi8TT/2gAMAwEAAhEDEQA/ANy0REAREQBERAEREAREQBERAEREAREQBERAEREAREQBERAEREAREQBERAEREAREQBERAFxkZx0qD8qHKJQcm2jZL1Uwmqq5XiCjpQ7Z56UgneehoAJJ6h1kLTfUnKhr/VYqaq8akrIYi7ZZRUErqaFvUMNIJ4/lElZxg5G7p9JO9ZXBH6AZHb3LnIK/NaG43ChnaW3m6GsO8+D1cjSD5w5WFpzlm17YXsjrbjWXugBw6nuD9p4H6Mo8oH9baCz7JmxZs2yKzB59xvPkDicLjab1hUzpHXFk1va3VtoqnmSLAnpZjiWA9Th1dRG4/UpHkjgSPSs1RnqUc7JQluyjhliZRV+yoqIzmOeRnmcV7Ib1cYv5Rzg6ngFeOiXRnivXVE0RR+n1IwkNqoC39JhyO5ZinrKarbmnlbJ1gHePQoZQlHmiWM4y5M9CIixMwiIgCIiAIiIAiIgCIiAIiIAiIgCwWrdUUGj9KXLUNxy6GhgdMY2Hy5McGjtJIHpXrud1joI9luHzuHkt6u0qoOVhlRdOSvU+24yS+BOk+a4O7sBTQrcuPQxjOPaRg+rRrFymcrN/5Ta+iF3pKShpaLnDTQU20cF+M7TifKdho34HTuUYgrKd8REztkOILh1OGN/mOAvboPS8esdZigqQ40NKznZtlxaXE7mtyOG/f6Cp9X8h1SyV3iy7TCPobPAJcf1mkHvCinq6qZ7kng7KmtxjiC4FWz1wbJKaY+XK7LpOnHQAuqOpY3G1E5x6XCVwKt6z8h7vCGvu9zkliByWRR80D5yST3YU7dyVaLdbjSyWaLBGOca3Dx2h/us+la89pVRfDibCrmyhrBqiv0tfqTUVsmLpITh2Tjn2flQyDpyOB6DgrdO3V1PdLVSXKkcXU9XCyeMn4Lmhw+orRzU1jn0rqm5afkldKymkBjkcMGSIgOY49uDg9oK3D5OYZafkt0vFN7sW6En0tyPqIVrVNTW8uTOY2zCO7GzHHkSlERTnNhfTHvjeHxuLHDgWnBXyi8wDPUOoJIyGVg5xv5wDePOOlSOKaKeJssMgex3AhV8vVR11RRS7cL9x90w8HLXnSnxiTwua4SJ2i8VvuMFfFtRnZePdMPEe0L2rUaa4M2001lBEReHoREQBERAEREAREQBeC6XFlBTZGHSu3Mb9p7F655mQQPmkdssYMkqD1tVJW1b55Onc1vwR1KWqG8+PIhtnurhzOmSSSaV0sri57jkkrF3xlNPYK+jq5o4oqqnkgJecA7TCPtWRVccos1aK2kipy5o2Mgg46yfUFLqruwq30smez9L5VqFW3jr9RSPI1HXW2C+uZTA3jnRHHBO17cljSDtBoLtkF2/d2dKmc+lNWXCobWXzXV6iIcHbFHbpI4W784AB4ehZmyVxZqWKaZ26ppGNjzwwHO2wPS5riO3KytLpyvg5Uq/UBq82aajEdPSCZ+3FP5OXOHBwyHnJ6HAYGFz8rYucpt4bSf4I7R9pUowSzxa4dPF8TPMutsljbKy4UpY9peDzzRlo4nj0Y9GFXEuj7xU3eovNp1/fmOnldKzm6R74WgnIaAXYLQN3DBWTls1orbPdKkWemqKqsdUXBkzoQ6QtbMNnBxne0Ejz9qzNfYpblr626iir5JLKKFzX0sdXJEef3lkw2dz24LfJ3cOnpwioVN7ssc+aXTp+ccg7reGY5zjl49enL28ym+VOyXar1DYZ6oCprqymFFPNDTvha97ZMMOy7gS1+8AnGD0LbGjo20tDT0lOzMNPG2FmyN2GgNGO5VdqpjJbjapiSX2vnbls9GQ0MZnsLnH5p6lm4NbVGmbVTGSjFY6qBdsmXY2cdPA8chb+l1U8QqrjltPr4v7Co2tSuylfdPEYPu78faT3m5Pzbu5Obk/Nu7lAvxwS/IDP2o/dT8cEvyAz9qP3VafTPRe9HH+V6D0vuZPeak/Nu7k5uT827uUC/HBL8gM/aj91PxwS/wA32ftJ+6n0z0XvQ8r0Hpf9WT3mpPzbu5Oak/Nu7lAvxwTfzfZ+0n7qfjgl+QGftJ+6n0z0XvR75XoPS/6ssGF1TTzNmhD2PacggKX0Fxjq6YOk/gpBuc127uVH/jgl+QGftR+6n44Jf5vs/aT91Rzr1c/5XvRJDXaGH833MvznoRxlZ84L7BBGQchUzpHlEk1RqeayutDaQR0xqOdExfnDgMY2R1q3qH3lF5lqJ2RsddkcMsYTqtrVtUso9CIilAREQBERAERdc8rYIHzP9yxpcUBHtRVu09tEw7h5T8fUPtUfXZNK+ed8zz5T3bRXWrKEd2OCunLelkLF3mzQXimYx7ubljOY34zjsI6llEXllcbIuM1lMyqtnTNWVvDRUt3sUdvqG26oayQRgSRuZluznpaeIPFZuhoDX00LJaqqqxK3Z8HL8h+Acggb3cDuWZ1ba31VKyvgYXSQAh4A3lnHPoPrUMloPHlhqbSyrko6kET0tTE4tdBK3e1wI3jB6uglcnqqnRbuco9D6Fob46zTqx43uT9ZLDaj4VFP4FK2aFuwwtY5uy34OBux2LyyWttNUPpY5qiheAJHU8btnZDs4OyR5IODwxneohGzleipPA36+u734xzjOac35zhtenIKzek7DV2O2TeM7hJcrrWymoq6uR7nukdjAGXbyAABv7VDZGNccxlnJvumyOHY4+x5/wCHbc5bdYbRNVTU7qgSva2TbftPlOdxLjxwOjo6Fhq+SK6TNnlia5oaBGOgNWL1teY62tjt1NIHxUxLnkcC/hj0D6yV1WKr5+i8Hcf4SHd529HsXXbI0ca61dYv238D5H8pdqzvvelql83Hour6/n2nu8Bo/i7O5PAaP4uzuXpRdAccebwGj+LM7l7YrVQhgL6SMuPYvqnj25NojLW+te1Yszgup4/Fdu+Jx9xXjmoqEyHYpYwB1DisnPJsR4Bw525eONhe8NCIS7kfNPa6JzS99Kw54Deu42q3HjRx/WvaAAABwC4c4NaXHgF4ZpJI7OT2GKm5W6yKCMRs8VZwP12rYeh94xeZa8cnri7larXnibWT/bar9tNUJY5ac+6hdj0Hh9q5jVr6ZL1I7XZbXkUfWzJoiLAsAiIgCIiALC6iqOboGwtODK7B8w3+xZpRPUUu3cWxDhGz6z/kKWpZmiK14iYZERWBohFyuIdqpqPB6VjqiUcWx79nzngPSV5kHKrrXUUul73QVEVAYI6qMybtw2g7fjoG4jI7VbfgD7TFFca5ge1kjdtjN4jafyienG5Ze92C16jt7ae408c7GnnI3FoJY7HugqzWxV0N1Fxsy56W7fly6ooOi1QbhhlLaKmaXp2S0MH9Y8F3X2i1XW2KSWz020Iml1WymdtSNYeGzwJHHOBlTiTTRp7/AA2KOvomzyxGaOPb2Xc20gF2x2Z6PsU+s1jpLLSubG4vlfgySu3E44eYKn0lE4XKc48F3l/tTVVXaaVVUmnLquZpgvRR1T6OrZOzfg4cOsdIV86s5EorpcKu6WK6CmnqZHSmmnjHNAk5IaW72jPYVUF/0RqjTTnG62iZkA/lEQ5yI/1hw9OF21eohPk+J8hv0V1Le9Hh3mbilZNCyWN20x4yCvsAuIAGSVFrNcvBpPB5nfwDz5J+CfYpnTR7udPTwW4nwK/d44O+NgYwNC+iQBknAReapkwBGDvO8rzmSt4R0SP5x+13Beqnj2WbR4u9S80EfOSb/cjipHS0VPLZ6ipkB5xhOyc8MDqUOo1EaIqUurS+sn0eknqpuMMZSb4+Bi15amTJ5sdG8r0SP2GkgZPADrK8s9LVwMbLUU8kbXnc5wxlS70U0m+LIXGcotxWUufge3k7P+tms/or/G1XLb6nwe/4JwyQ7B9PD61TXJ4COVmsBGD4qPH9dqtWpcW1r3NO8OyFz9y3tbNf2nW7Pe7oIP8AuZPUXXTyiemimHB7Q7vC7FrFuEREAREQA8FB7q/nLvUuzwds925TgqAVLtqsnd1yOP1rZo5s17+SOlEWMvlX4JbHBpxJL5DezrPct2MXJpI028LJh6u8Gpu0cZcfAWytDmA45xud+SN/WrppKSloqZsFHBHBC3g2MYC15xkY4Z3K+rBWeH6doKrOS+Fu0e0DB+sJr4bsY45EmkllvJkJY2TQvikaHseNlzTwIWCZUz2O2V0EkMlUKKJ0tOAcGZmDhmTuDs+Tv6wVIF8SsZJC9kjQ5jgQQekKrTxwZvtdTRSt5RL1NeKjWtwqX018gqHHmuBp5GkhsIHwQN2OkZzxK3L01eanUOnbZV1lJ4FWSQMlq6XOeYkwCWd/1BaZGltldyl1txq6SOcNvAdl+cFol6R07gt7msYwuc1rWlxy4gYye1bN/BJFnrcYhhY/PI+lw5ocCHDIO4jrXOR1rgkY4rUK0orlh0FTQsj1PZaSOCNpEdbFEwNaM8JMDt3HzgqAWe7BgZR1Rw3cGPPR2H2raU08Fwo66kqoxLBM98b2O3hzSMELVnVmnZ9L6mqrTLtOjYduCQ/+ZGfcn7D2gq40d2VuPmjk9raXs5K6C4Pn6/xJC9wY0uJ4LHkue4k7ySo/TX90Tm0tSS+Fu4PG8t9oUkojHO0VDHB8Z9y4HcSrNMo3ls9tNATzcLcbbyB6SpfBb4YaE0jsyMdvcTuyVHrdSTVNU10R2WxuDnP6lLVyG3dVJTjVCXLi8d/Q+h/JbQxdc7rIc+Cb5Ndfx/6edsNJRt2mRMi34BDckn1r4eGF/PvhGI8kPnIAYOsDoX1UV1JStLp6hkY6id59CjV01AaqJ9NSMLIXDDnu4uHYOhVGk0mp1c8rOOrf3nQa/aGi2fU4yxlcorv6cOnrONGTtqeWu5zMfttfbTsuxjI22qyqr33J51VnJ5/4r1f9FH/iNVp1XvuTzro9xQ1bguSikchprJW6NWS5uTf1krsUnOWiIH8glvcVk1g9NOzQys+DJ6wFnFFNYkyxreYoIiLAzCIiAFV9N74l/XPrVglQGsbsV9Qzqkd61s6fmzWv6HQofqGq5+5mEHyYBs+niVLKiZtPSyzu4RtLlXr3ukkdI85c4kk9qt9NHLcivsfQ+ScNJ6grb5Oavn9LeDl2XU8rm+g4cPWVUFQ/m6WWQ9DT6lYPJjV7FbW0JP8AGRMkA7WnB9YXuthvUt9xlppYsXiWguisfzdDPJ8GNzu4LvWK1HN4Ppa6z5xsUkrv7BXPrmi3ZorQTF1TW1XSah0v1kreutqnu01LWRPLXmn5xrmneMtzlaGWjy6SY/CP2LeK2OfcOTWgfC0yPqLbGQB0kxhb1/KLLXaS4Ih/jq7/AClUfPWW07c7jU36CGorZpY3NdlrnZB8lR2aGWnkMc8T4nj8l4wfrWf0rQ1hvMNYaaQU7Q7MhGBvGB51s2RgoN4RzcG95Ets04m8PAP8XWSsPoI9qhnK3pR990u650Me1cba10jQBvkj4vb5920PN2rKaQuAk1BqKhc7f4W6do7Mlp9QUxmfHHC+SVzWsa0lzncAOklV8t6mzK8CWdcdRU4S5M0c4gdSlGkLLd7lWc7RzPpKJpxLMRlrv0QDucfUrCuvJRbmXqe9R1jhZ5p9plGIyx7S4bWyT0N6unBxuws/DBDTU7IKeJsUMY2WsYMBoUe0NrqldnT5z6934mtsj5Oyvl2up8xPkuv3L3nzDDDSwCOMBjGD/JKgeqtVU8Vz8XN5wiPe90Z9yegd29ZrVWoo7TbXOjcDPJ5MLet3wj2BU4975JHSSOLnvJc5x4kniVp7G0krLHqrePdnq+/89Sz+Um0YaelaCjg3zx0XRe34esmMV1oJ94qmgn4fkn617Gua/exwcP0TlQBGkt9yS3zHC7FSPmziWtydj/WtV/0Uf+I1WlVe+5POqY5HpC7lErHSSE/6OcMud+mzrVzVWDVyEHIyqGf/ALpeo7LQrGgj62SDTPvao/XHqWfWD003FFM7rk+wLOKCzz2WdfmIIiKMkCIiAKFXmPm7xUDocQ4ekKaqL6kh2aqGcDc9pafOP/1T0vEiC5ZiQfUlTzdAynB8qZ2/9Uf9cKJqwanRlzvlRHVeEw09NsAM2gXOPWcD2rz1PJdcXRuFNf4mO6NqmPr2lcVaimEVFy4lfKmyTykVrXl9TNDbKcbU072tIHn3ZUx0XVeCavocnyZSYT27Q3fWAvu16BuWnry6vu0sE7QCIHxOJ2nEbyQRkYHrWCp5zSV8VS04MMoePQ7P2LYlON0ZRg8rHxI0nXJNmwyjHKDP4NybainJxs0E390qSxvbJG2Rpy1wyD2FQTlhqPB+R/UTvhUxZ3kBc3BftIvYLMkjTay+9nj9Iepbs8mk5qOS/T0hOcUbGfNy37FpPZ/e8n6/2Lcbkdl53kns4znm+dZ3SuW7qF82i42guGfEnckMMoAliZJg5G00HC+8ADcuUPBV5SlGae1HBT6wfc45DzBqpYZweLQXkHI7Nx9Ct65OFRNQ0G5zKiQvf1OYwbWPSdkLUGG7TUF6qaqFwc18zy9hO542ir70BrGnvFRb4p6gbNPBJEx7zvGSzDXdRAaRnp3K41VO8lYuiKPQ6xWZrfMn94oZJ9P1UTBtS7TpmgdJDs47tyqa8Xmmt9vkqZ3lkLfnPPQ0DrVtVd7pLfcHQVkoEb4w9jm+Vg8CDj0Fa4cqstvk1UJLdXPfE9uTSOAHMHpIxwDuODv9GFRvZz1VsZS4LqdBLa3kGnnurMung/Eh11udTd7i+sqTgncxg4Mb0ALyMillzzUT5McdhpdjuXXkdYWYs2qL/p5kzLLdpqFs5BkEezhxG4HeCunjBQgo1rgj53Kx3WOy5tt8W+pj/Aq08KKoP/0u9i4dSVbAS+knaB0mJw+xSb8Zeuv501X9j7q4fyla5exzHaoqsOGD7j7q8+c7l9f4GWKO9/UvvPvk1/76VJ/9i7++1XfT+92Kj+TUg61qQDn/ALC7++1XhTgmBgA3n2qjn+8Zf4r7DsdH+6Yf5Mmthj5u0xn4Zc761lF0UkIgo4YfgMAK71HJ5bZtxWEkERFiZBERAFi77Tc/a3uAy6I7Y+1ZRcPa17C1wy0jBC9i8PJjJZWDFx3W22+zUs1bWw00ZYGh0rw0EgbwMrFS8oOlYnbLbkZz/sYnvHeAovqy0PmoamiAzJA7nYu3HtGQoxQTNnoo5GtDTjBAGN4WjrL50TSiuDLjZujp1VblJvKeGkWPV6jtN9og23Tve+KRpc18TmEAg9YVTyjE8jepzh9alVpk2a7YJ923Hp4qMVY2a6ob1SO9ZV9sa7tanJ8yj2vp1p79yPLHAu7S9UazStunJy7mQx3nb5J9S6tX6bptW6VrbDVSOjiqmYLmnBBG8fWsHycXKOW0TW1zgJaeQva3PFjunvz3qdLVui67WvEyqlmCkjSuHkh1wzXZ0vS072xuO064FpELYwfduPXv9zxPRu3rbbSOmKLR+l6SxUMss0cAJdLKcukeTlzj1ZPQNwWd2RnOBlcrCdjn6jdu1M7klLoF8Su2IXuPANJ+pfa65/e8mRkbJ9SjNY1mOoqAu2vCYd+/+KHsX3FqWhhlbIKiI4O8c3jPcFZHim1YH+i6T6BnsTxTavkyk+gZ7FRV/J++uashdhouJ7conFwlTlP1EBm1hRPGIp2Rk8Tgk+peI6ioSS41URJ3k81x+pWX4otJ42uj+gZ7E8T2j5Ko/oGexTanY2r1Ut66/Ps+zkYUbX0tEd2unHtK0/dDQH+UxfQj2Lj90Fv+MQ/Qj2KzPE9o+SqP6BnsTxPaPkqj+gZ7Fq/q3Z6Un/T9PovgVn4/t/xiD6EexPH9v+MQ/Qj2KzPE9o+SqP6BnsTxRavkuj+gZ7E/Vuz0o/T9XovgVqzUVFG7ajq42HhlseD6l2DVMI4XED0H2Kx/FNqH/plH9Az2KTWTS9ldRGeps1C8ynLQ6mYcN7ulYT+Ts4LLs9xnDb1cnuqoxnJfdpLtZK2R1W+pjinDGF2cN8kEgZ86ny6aalpqOAQUtPHBEODImBrR6Au5XmmpdNUa284KfUWq22ViWMhERbBAEREAREQGC1BRGWBtZG3y4vddrf8AoqmraXxTenBoxR1h2mdTH9I/z9ivUgOBBGQegqBalsMbo5KWQHwebfG/pY7o7vUsLqVqK+z6rkT6TUvSXdp/C+D+/wBhEIpDDMyUcWEFVZqXlW0vY9c3SyXMVcLaeoLPC2R85ESQCQdk7QwTjgeCsmB0rXyUdWMVMB2X/pDocOwha2cs+nza9dvuTI8Ut2ZzwON3OjDZB/dP9ZRbFulXbKl8G/iiz27RG2qF64pfB8vz4lzWHlD01NVxVlj1XQeEM3tHPhjvMWuwfRhXXYuUa018LI7jIymmxjnGHbid2gjh6e9fnPBZKStY58sTWtBwC0cSu2HTvgtTHPSVb4zG8PaMkbwcjPcumuplasyjl+DwcpW1B8JH6exXm0ztDoblSvB6pm+1fb7pbY2bclfTMaPynStA9a0eh5Y9RwERmx2qTay7POShV9rSruWuNQ+N7g+KjxC2FsFM5xYGtzv38SclUlOm1k54sq3V37yf2FlbPTxjmuzef+LRv7eeVLk60/G5931naabZ4t8Ja93zW5KrCf8ACi0Rc9X2vSumKSsuslyqWUhrHt5iGLaONobXlO82AO1aYxaWo2HL3lx7BhZigpILXURVVFEI54HiSN/SHA5B7wrOGgl1NOV66G+IGAAi8Nnucd5sNvu0WNitp2TjHRtNBI9ByF7srHka4RMplegImUQBEXZFFJPM2KJpc9xwAF43gHot1G6urWxb9geU89QU4Y1rGBrRhoGAB0Lx22gZQU3NjBe7e93WfYvaq+ye+zerhuriERFGShERAEREAREQBeespIq2lfTzZ2XjGWnBHaD1r0InI8ayUXq+irtM3OGtulTt07pGwRVLhhsgccBhPQ7J4FUjyrawsmoaVum7WyOvMEwlkrwcthcPyYz+U45wTwA6zwuf8K+qNPyMU8IOBU3eljI6wNt/+ELT22zbcHMnjHw8y3tNo67r1qZ813dX3mU9dZXpvJVy+zuPa1rWMDGDDQMAL6RF0RTHWffDf1T6wuxdZ99N/UPrC7F4AiIvQbAcmWobi7QNJTR1bmtpJJIA3AOBtbQ6P0lMvHd1+OO+aPYqo5Jpi60XSDO5lQx/ezH+FWMo9yPcQybyZHx3dfjjvmj2J47uvxx3zR7FjkJA4nCbke48yzI+PLr8cd80exPHd1+OO+aPYuaCx3e5keBW+aVp/L2dlvedymVp5N3ktlvNUAOJhg+1x+zvWvZbRX52CaFdkvNI3a5dSXirFNQSvkd+U7ZAawdZONyteyWfxXSAT1Bqqlw8uVwA9AHQF7aKgo7dTNpqKnZBE3g1g+s9Z7SvSqa/UdrwisIsaqdzi+LCIi1DYCIiAIiIAiIgCIiAIiICt+WDkxk5VNLUNiZexaRS1rawymn57b2WObs42m491nOehU/T/gjSQTNk/d9nHQLbxH0i2oRTQvsrWIswlXGXM1qH4KsfTrl/+7x/zFz+9Vi/nxJ/u8f8xbKIpfLL/wCr4GHYQ7jWn96lAZQ865l3Ajdbx2f7TsXaPwVaXp1vP6KBv31siieWX/1fAdjDuNb/AN6tQ9Otqr9hZ99cj8Fag6da1X7Ez7y2PRPLL/6vgOxh3FN6Q5BrfpUVodqOqrRUlh/iGR7OzntOeKlsfJrZm/xlZWP/AKzR9im6LF6q5/xDsK+4ikOgNORHL6eWf/5JnfZhZik0/ZaLBprXTRuH5XNgnvO9ZNFFK2cvOkzNVxXJHAAHALlEUZmEREAREQBERAEREAREQBERAEREAREQBERAEREAREQBERAEREAREQBERAEREAREQBERAf/Z', role: 'Doubts, question sets and CEE help', num: '9779705775079', email: 'cmadhikari.rahs@gmail.com',
    msg: 'Hi Zenoth, I have a CEE question.',
    list: ['Doubts and CEE questions', 'Question sets', 'Anything about CEE preparation'] },
  suzal: { name: 'Suzal Adhikari', letter: 'S', img: 'data:image/jpeg;base64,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', role: 'Payment and account help', num: '9779810145197', email: 'suzaladhikari12345@gmail.com',
    msg: 'Hi Suzal, I need help with the CEE Mock Test Portal.',
    list: ['Payment and plans', 'Problems with your account', 'Get added to the CEE Aspirant Students group'] }
};
function openWhatsApp(k) {
  var c = WA[k]; if (!c || !c.num) return;
  var who = user ? ' My name is ' + user.name + ' (' + user.email + ').' : '';
  var url = 'https://wa.me/' + c.num + '?text=' + encodeURIComponent(c.msg + who);
  var w = window.open(url, '_blank', 'noopener');
  if (!w) location.href = url;
}
function showTab(t) { ({ home: showDash, practice: showPractice, plans: showPackages, ask: showWhatsApp, me: showProfile })[t](); window.scrollTo(0, 0); }
function waCard(k) {
  var c = WA[k];
  return '<div class="panel p-5 mb-4"><div class="flex items-center gap-4"><span class="avatar">' + (c.img ? '<img src="' + c.img + '" alt="' + c.name + '">' : c.letter) + '</span>' +
    '<div><div class="font-semibold text-lg">' + c.name + '</div><div class="mu text-sm">' + c.role + '</div>' +
    (c.num ? '<div class="mu text-sm">+977 ' + c.num.slice(3) + '</div>' : '') + '</div></div>' +
    '<ul class="mt-5 space-y-2 text-sm">' + c.list.map(function (x) { return '<li class="flex gap-2"><span style="color:var(--ok)">&#10003;</span>' + x + '</li>'; }).join('') + '</ul>' +
    '<button class="btn w-full mt-5 flex items-center justify-center gap-2" style="background:var(--ok);color:#06241a"' + (c.num ? '' : ' disabled') + ' onclick="openWhatsApp(\'' + k + '\')">' + ic('chat', 20) + 'Message ' + c.name.split(' ')[0] + '</button>' +
    (c.email ? '<a class="ghost block w-full mt-3 text-center text-sm break-all" href="mailto:' + c.email + '?subject=CEE%20Mock%20Test%20Portal%20help">Or email ' + c.email + '</a>' : '') +
    '<p class="mu text-xs mt-3 text-center">' + (c.num ? 'Opens WhatsApp with a message ready to send.' : 'WhatsApp number coming soon.') + '</p></div>';
}
function showWhatsApp() {
  stopTimer(); T = null;
  $app.innerHTML = header() +
    '<h1 class="text-2xl font-bold">WhatsApp support</h1>' +
    '<p class="mu mb-4">Pick who you need and message them directly on WhatsApp.</p>' +
    waCard('zenoth') + waCard('suzal') + navBar('ask');
}
function greeting() { var h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; }
function statCard(icon, val, label) { return '<div class="panel p-4"><div class="mu mb-2">' + ic(icon, 26) + '</div><div class="text-4xl font-bold">' + val + '</div><div class="mu text-sm mt-3">' + label + '</div></div>'; }
function testCard(t, lk) {
  var cost = isPaidActive()
    ? (Number(entitlement.sets_remaining || 0) > 0 ? 'Uses 1 package set when submitted' : 'Package sets used; renew to continue')
    : user.attempts > 0 ? 'Uses 1 free test when submitted' : 'Uses today\u2019s free test when submitted';
  return '<div class="panel p-5 mb-3"><div class="text-xl font-bold">' + t.name + '</div>' +
    '<div class="mu text-sm mt-2">Timed examination · Negative marking · Performance report</div>' +
    '<div class="mu text-sm">' + t.qs.length + ' questions · ' + t.mins + ' minutes</div>' +
    '<div class="my-3"><span class="pill' + (lk ? ' lock">Locked' : '">Available') + '</span></div>' +
    (lk ? '<button class="btn w-full" disabled>' + (nextFreeAt ? 'Unlocks in&nbsp;' + cdHtml() : 'Choose a pack to unlock') + '</button>'
        : '<button class="btn w-full" onclick="startTest(\'' + t.id + '\')">Start Mock Test →</button><div class="mu text-xs mt-2 text-center">' + cost + '</div>') + '</div>';
}
function subjectBars(st) {
  var h = '<h2 class="sec">Your subject performance</h2><div class="space-y-4">';
  ['Physics', 'Chemistry', 'Biology', 'MAT'].forEach(function (k) {
    var o = st.subj[k], pc = o ? Math.round(o.c / o.n * 100) : 0;
    var col = !o ? 'var(--line)' : pc >= 70 ? 'var(--ok)' : pc >= 50 ? 'var(--ac)' : 'var(--bad)';
    h += '<div><div class="flex justify-between text-lg mb-1"><span class="font-semibold">' + k + '</span><span>' + (o ? pc + '%' : '–') + '</span></div><div class="bar"><i style="width:' + pc + '%;background:' + col + '"></i></div></div>';
  });
  return h + '</div>' + (st.n ? '' : '<p class="mu text-sm mt-3">Take a mock test to see your subject performance.</p><button class="ghost w-full mt-3" onclick="loadSample()">Load sample report</button>');
}
function askCard() {
  return '<button class="panel p-5 mt-6 w-full text-left" onclick="showTab(\'ask\')"><div class="flex items-center gap-3 text-xl font-bold">' + ic('chat', 28) + 'Contact us on WhatsApp</div>' +
    '<p class="mu mt-2">Doubts, question sets, payment or account help. Message our team on WhatsApp.</p></button>';
}
var PEERS = [88, 81, 76, 72, 69, 64, 58, 52, 45]; // sample peer average scores (%), concept only
function rankTxt(st) {
  if (!isPaidActive()) return 'Paid only';
  if (!paidRank || !paidRank.eligible || !paidRank.rank) return '–';
  return '#' + paidRank.rank + ' of ' + paidRank.total;
}
function footerLinks() {
  var h = '';
  if (/[?&]dev\b/.test(location.search)) h += '<div class="mt-4 text-center"><button class="ghost text-sm" onclick="resetDemo()">Dev: reset demo (5 attempts, no sets, clear history)</button></div>';
  return h;
}

// When free attempts and sets are both 0, every feature except Home, history and profile is locked.
function showLocked(tab, title) {
  stopTimer(); T = null;
  $app.innerHTML = header() + '<h1 class="text-2xl font-bold">' + title + '</h1><p class="mu mb-4">' + (nextFreeAt ? 'This unlocks with your next free test, or buy a set pack now.' : 'Buy a set pack to unlock everything.') + '</p>' + paywall(false) + navBar(tab);
  var pf = document.getElementById('payf'); if (pf) pf.addEventListener('submit', sendPay);
}

// ---------- practice tab ----------
function showPractice() {
  syncAttempts(); if (locked(user)) { showLocked('practice', 'Personalised practice'); return; }
  stopTimer(); T = null;
  var wk = weakest(), st = profileStats(), o = wk && st.subj[wk];
  var h = header() + '<h1 class="text-2xl font-bold">Personalised practice</h1><p class="mu mb-5">Questions chosen from your own results.</p>' +
    '<div class="panel p-5 mb-6" style="border-color:var(--ac)"><div class="flex items-center gap-2 mu text-sm mb-2">' + ic('target', 18) + 'Recommended for you</div>' +
    (wk ? '<div class="text-lg font-semibold">' + wk + ' needs work: ' + Math.round(o.c / o.n * 100) + '% correct</div><p class="mu text-sm mt-1 mb-4">You keep missing these, so here are 6 more ' + wk + ' questions.</p><button class="btn w-full" onclick="startPractice(\'weak\')">Practise ' + wk + ' →</button>'
        : '<div class="text-lg font-semibold">Take a mock test first</div><p class="mu text-sm mt-1">After your first result we recommend questions from your weakest subject.</p>') + '</div>' + mistakeCard() + practiceSection();
  $app.innerHTML = h + navBar('practice');
}

// ---------- ask tab (Q&A and mentorship concept) ----------
var ASK_SUBJECTS = ['Physics', 'Chemistry', 'Biology', 'MAT', 'General'];
function showAsk() {
  syncAttempts(); if (locked(user)) { showLocked('ask', 'Ask and learn'); return; }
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
  syncAttempts(); if (locked(user)) { showAsk(); return; }
  var text = document.getElementById('asktxt').value.trim(), err = document.getElementById('askerr');
  if (text.length < 8) { err.textContent = 'Write your question in a few words (at least 8 characters).'; return; }
  var r = { id: Date.now() + Math.floor(Math.random() * 1000), email: user.email, name: user.name, to: document.getElementById('askto').value, subject: document.getElementById('asksub').value, text: text, date: Date.now(), status: 'pending', answers: [], note: '' };
  if (r.to === 'ta') {
    var m = autoAnswer(text);
    if (m) { r.status = 'answered'; r.answers.push({ by: 'Teaching assistant', text: m.q[4] + ' Related practice question: ' + m.q[1] }); }
    else r.note = 'No quick answer found, so this was passed to an MBBS mentor.';
  } else r.note = 'An MBBS mentor will reply here.';
  var qa = store.get('cee_qa') || []; qa.push(r); store.set('cee_qa', qa);
  var submitButton = e.submitter || document.querySelector('#askf button[type="submit"]');
  if (submitButton) submitButton.disabled = true;
  var events = [{
    id: 'ask:' + r.id,
    formId: 'ask-question',
    source: 'form_submission',
    status: 'completed',
    value: 1,
    payload: { subject: r.subject, recipient: r.to, question: r.text, submitted_at: new Date(r.date).toISOString() }
  }];
  if (r.answers.length) events.push({
    id: 'answer:' + r.id,
    formId: 'auto-answer',
    source: 'function_output',
    status: 'completed',
    value: 1,
    payload: { answer: r.answers[0].text }
  });
  Promise.all(events.map(trackPaidEvent)).then(function () {
    showAsk();
  }).catch(function (error) {
    logSupabaseFailure('save question submission', error);
    if (submitButton) submitButton.disabled = false;
    err.textContent = 'Your question is saved on this device, but cloud sync failed. Check the Console and try again.';
  });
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
  if (!isPaidActive()) {
    alert('Cloud bookmarks require an active paid subscription.');
    return;
  }
  var m = user.marks || [], k = m.indexOf(id), adding = k < 0;
  if (adding) m.push(id); else m.splice(k, 1);
  user.marks = m; saveUser();
  if (btn) btn.textContent = isMarked(id) ? 'Saved' : 'Save question';
  var save = adding
    ? sb.from('saved_questions').upsert({ user_id: sbUser.id, question_id: id }, { onConflict: 'user_id,question_id' })
    : sb.from('saved_questions').delete().eq('user_id', sbUser.id).eq('question_id', id);
  save.then(function (res) {
    supabaseResult(res, adding ? 'save bookmark' : 'remove bookmark');
    return trackPaidEvent({
      id: 'bookmark:' + id,
      formId: id,
      source: 'bookmark',
      status: adding ? 'saved' : 'deleted',
      value: adding ? 1 : 0,
      payload: { question_id: id }
    });
  }).catch(function (error) {
    logSupabaseFailure(adding ? 'save bookmark' : 'remove bookmark', error);
    if (adding) m.splice(m.indexOf(id), 1); else m.push(id);
    user.marks = m; saveUser();
    if (btn) btn.textContent = isMarked(id) ? 'Saved' : 'Save question';
  });
}
function dailyDone() { return !!(user.streak && user.streak.last === today()); }
function updateStreak() {
  var st = user.streak || { last: '', count: 0 };
  if (st.last === today()) return;
  st.count = st.last === today(new Date(Date.now() - 864e5)) ? st.count + 1 : 1; st.last = today();
  user.streak = st; saveUser();
  if (sb && sbUser) {
    sb.from('profiles').update({ streak_last: st.last, streak_count: st.count }).eq('id', sbUser.id)
      .then(function (res) { supabaseResult(res, 'update profile streak'); })
      .catch(function (error) { logSupabaseFailure('update profile streak', error); });
    trackPaidEvent({
      id: 'streak:' + st.last,
      formId: 'daily-practice',
      source: 'streak',
      status: 'completed',
      value: 1,
      payload: { count: st.count, date: st.last }
    }).catch(function (error) { logSupabaseFailure('save streak metric', error); });
  }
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
  syncAttempts(); if (locked(user)) { showTab('practice'); return; }
  var items, title;
  if (kind === 'daily') { items = seedShuffle(pool(), parseInt(today().replace(/-/g, ''), 10)).slice(0, 5); title = 'Daily 5'; }
  else if (kind === 'weak') { var w = weakest(); if (!w) return; items = seedShuffle(pool().filter(function (e) { return e.q[0] === w; }), Date.now() % 1000 + 1).slice(0, 6); title = w + ' drill'; }
  else if (kind === 'mistakes') { items = mistakeItems().slice(0, 8); title = 'Mistake drill'; }
  else { items = (user.marks || []).map(byId).filter(Boolean); title = 'Saved questions'; }
  if (!items.length) return;
  P = { id: newClientId(), kind: kind, title: title, items: items, i: 0, pick: -1, right: 0, tracked: false };
  renderPractice();
}
function renderPractice() {
  var h = header() + '<button class="ghost text-sm mb-4" onclick="showDash()">Exit practice</button>';
  if (P.i >= P.items.length) {
    if (P.kind === 'daily') updateStreak();
    var st = user.streak ? user.streak.count : 0;
    if (!P.tracked) {
      P.tracked = true;
      trackPaidEvent({
        id: 'practice:' + P.id,
        formId: P.kind,
        source: 'function_output',
        status: 'completed',
        value: P.right,
        payload: { title: P.title, correct: P.right, total: P.items.length }
      }).catch(function (error) { logSupabaseFailure('save practice result', error); });
    }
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
function persist() { if (T) store.set(runKey(), { id: T.t.id, i: T.i, ans: T.ans, flag: T.flag, end: T.end, submissionId: T.submissionId, optMap: T.optMap, elim: T.elim, qSec: T.qSec, prefs: T.prefs }); }
function resumeTest() {
  var r = store.get(runKey()), t = r && TESTS.filter(function (e) { return e.id === r.id; })[0];
  if (!t) { showDash(); return; }
  var idm = t.qs.map(function (q) { return q[2].map(function (_, k) { return k; }); });
  T = { t: t, i: r.i, ans: r.ans, flag: r.flag, end: r.end, submissionId: r.submissionId || newClientId(), flt: 'all', prefs: r.prefs || {}, optMap: r.optMap || idm,
    elim: r.elim || t.qs.map(function () { return []; }), qSec: r.qSec || t.qs.map(function () { return 0; }) };
  if (T.end <= Date.now()) { submitTest(true); return; }
  stopTimer(); timerId = setInterval(tick, 1000); renderTest();
}
function dashExtras() {
  var h = '', run = store.get(runKey()), t = run && TESTS.filter(function (e) { return e.id === run.id; })[0];
  if (t) {
    var left = Math.round((run.end - Date.now()) / 1000);
    h += '<div class="nudge mb-4"><span><span class="dot"></span>Unfinished test: ' + t.name + '. ' + (left > 0 ? fmtTime(left) + ' left.' : 'Time is up.') + '</span><button class="btn" onclick="resumeTest()">' + (left > 0 ? 'Resume test' : 'Submit answers') + '</button></div>';
  }
  var mine = (store.get('cee_pay') || []).filter(function (r) { return r.email === user.email; }).pop();
  if (mine && (mine.status === 'pending' || (mine.status === 'approved' && Date.now() - mine.date < 864e5))) h += payStepBar(mine);
  return h;
}
function trend() {
  var all = user.history, hs = all.slice(-8), n = hs.length; if (n < 2) return '';
  var W = 320, H = 150, L = 32, R = 14, T = 18, B = 24, iw = W - L - R, ih = H - T - B;
  var pc = hs.map(function (x) { return Math.round(Math.max(0, x.score) / x.max * 100); });
  var X = function (i) { return L + i * iw / (n - 1); }, Y = function (v) { return T + ih * (1 - v / 100); };
  var line = pc.map(function (v, i) { return X(i).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' ');
  var area = X(0).toFixed(1) + ',' + Y(0) + ' ' + line + ' ' + X(n - 1).toFixed(1) + ',' + Y(0);
  var d = pc[n - 1] - pc[n - 2], last = pc[n - 1];
  var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="w-full" role="img" aria-label="Score trend across your last ' + n + ' attempts">';
  [0, 50, 100].forEach(function (g) {
    svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(g) + '" y2="' + Y(g) + '" style="stroke:var(--line)" stroke-width="1"' + (g === 50 ? ' stroke-dasharray="3 4"' : '') + '/>' +
      '<text x="' + (L - 6) + '" y="' + (Y(g) + 3) + '" text-anchor="end" font-size="9" style="fill:var(--mu)">' + g + '%</text>';
  });
  svg += '<polygon points="' + area + '" class="tr-area"/>' +
    '<polyline pathLength="1" points="' + line + '" fill="none" class="tr-line" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>';
  pc.forEach(function (v, i) {
    var isLast = i === n - 1, dl = (0.9 + i * 0.1).toFixed(2) + 's';
    svg += '<g class="tr-pt" style="animation-delay:' + dl + '">' +
      '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(v).toFixed(1) + '" r="' + (isLast ? 5 : 3.5) + '" class="' + (isLast ? 'tr-dot last' : 'tr-dot') + '"/>' +
      '<text x="' + X(i).toFixed(1) + '" y="' + (Y(v) - 9).toFixed(1) + '" text-anchor="middle" font-size="' + (isLast ? 10 : 9) + '" font-weight="' + (isLast ? 700 : 500) + '" style="fill:' + (isLast ? 'var(--ac)' : 'var(--mu)') + '">' + v + '</text>' +
      '<text x="' + X(i).toFixed(1) + '" y="' + (H - 7) + '" text-anchor="middle" font-size="9" style="fill:var(--mu)">#' + (all.length - n + i + 1) + '</text></g>';
  });
  svg += '</svg>';
  return '<div class="panel p-5 mb-6"><div class="flex items-end justify-between gap-3 mb-3"><div><div class="font-semibold">Score trend</div><div class="mu text-sm">Your last ' + n + ' attempts</div></div>' +
    '<div class="text-right"><div class="text-2xl font-bold leading-none">' + last + '%</div><div class="text-sm mt-1" style="color:' + (d > 0 ? 'var(--ok)' : d < 0 ? 'var(--bad)' : 'var(--mu)') + '">' + (d > 0 ? 'Up ' + d + ' points' : d < 0 ? 'Down ' + (-d) + ' points' : 'No change') + '</div></div></div>' +
    svg + '<div class="mu text-xs mt-1">Each number is the percentage of full marks in that attempt.</div></div>';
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
  var h = '<div class="flex flex-wrap items-center justify-between gap-3 mb-4"><h1 class="text-2xl font-bold">Admin: unlock subscription</h1><a class="ghost text-sm" href="' + location.pathname + '">Back to portal</a></div>';
  if (!sb) {
    $app.innerHTML = h + '<div class="panel p-5 mu">Supabase is not configured.</div>';
    return;
  }
  $app.innerHTML = h + '<div class="panel p-5 mu">Checking admin session…</div>';
  sb.auth.getSession().then(function (r) {
    if (r.error) throw r.error;
    var session = r && r.data && r.data.session;
    if (!session) {
      $app.innerHTML = h + '<div class="panel p-5 space-y-3"><p class="mu text-sm">Sign in with your admin Google account first.</p><button id="gbtn" class="btn w-full" onclick="googleSignIn()">Continue with Google</button><p id="lerr" class="text-sm" style="color:var(--bad)"></p></div>';
      return;
    }
    var opts = PLANS.map(function (p) { return '<option value="' + p.code + '" data-price="' + p.price + '">' + p.code + ' — ' + p.name + ' (Rs ' + p.price + ')</option>'; }).join('');
    $app.innerHTML = h +
      '<form id="admf" class="panel p-5 space-y-3" novalidate>' +
      '<div class="text-xs mu">Signed in as ' + esc(session.user.email) + ' (requires <code>profiles.is_admin = true</code>)</div>' +
      '<div><label class="text-sm mu" for="admmail">Student Gmail</label><input id="admmail" class="inp mt-1" type="email" placeholder="student@gmail.com"></div>' +
      '<div><label class="text-sm mu" for="admpkg">Package</label><select id="admpkg" class="inp mt-1">' + opts + '</select></div>' +
      '<div class="grid grid-cols-2 gap-3">' +
      '<div><label class="text-sm mu" for="admamt">Amount (Rs)</label><input id="admamt" class="inp mt-1" type="number" value="' + PLANS[0].price + '"></div>' +
      '<div><label class="text-sm mu" for="admdays">Days (0 = no expiry)</label><input id="admdays" class="inp mt-1" type="number" value="90"></div></div>' +
      '<div><label class="text-sm mu" for="admref">eSewa reference / note</label><input id="admref" class="inp mt-1" placeholder="TXN-12345"></div>' +
      '<p id="admmsg" class="text-sm" role="alert"></p>' +
      '<button id="admbtn" class="btn w-full" type="submit">Unlock subscription</button></form>';
    document.getElementById('admpkg').addEventListener('change', function () {
      var sel = this.options[this.selectedIndex];
      document.getElementById('admamt').value = sel.getAttribute('data-price') || 0;
    });
    document.getElementById('admf').addEventListener('submit', adminUnlockSubmit);
  }).catch(function (error) {
    logSupabaseFailure('load admin session', error);
    $app.innerHTML = h + '<div class="panel p-5 text-sm" role="alert">Could not load the admin session. Check the Console and reload.</div>';
  });
}
function adminUnlockSubmit(e) {
  e.preventDefault();
  var email = document.getElementById('admmail').value.trim().toLowerCase();
  var pkg = document.getElementById('admpkg').value;
  var amt = Number(document.getElementById('admamt').value || 0);
  var days = Number(document.getElementById('admdays').value || 0);
  var ref = document.getElementById('admref').value.trim();
  var msg = document.getElementById('admmsg'), btn = document.getElementById('admbtn');
  if (!email || email.indexOf('@') < 1) { msg.style.color = 'var(--bad)'; msg.textContent = 'Enter a valid student Gmail.'; return; }
  msg.textContent = ''; btn.disabled = true; btn.textContent = 'Unlocking…';
  sb.rpc('admin_unlock_subscription', {
    p_email: email,
    p_package_code: pkg,
    p_amount: amt,
    p_payment_ref: ref,
    p_days: days > 0 ? days : null
  }).then(function (res) {
    btn.disabled = false; btn.textContent = 'Unlock subscription';
    if (res.error) {
      logSupabaseFailure('admin_unlock_subscription', res.error);
      msg.style.color = 'var(--bad)'; msg.textContent = res.error.message || 'Unlock failed.'; return;
    }
    var d = res.data || {};
    msg.style.color = 'var(--ok)';
    msg.textContent = d.already_granted
      ? 'This payment reference was already recorded; no additional sets were added.'
      : 'Unlocked ' + (d.email || email) + ' → ' + (d.plan || pkg) + ' (+' + (d.sets_granted || 0) + ' sets; active' + (d.expires_at ? ', until ' + fmtDate(d.expires_at) : ', no expiry') + ').';
    document.getElementById('admmail').value = '';
    document.getElementById('admref').value = '';
  }).catch(function (error) {
    logSupabaseFailure('admin_unlock_subscription', error);
    btn.disabled = false; btn.textContent = 'Unlock subscription';
    msg.style.color = 'var(--bad)'; msg.textContent = error.message || 'Network error. Check the Console and try again.';
  });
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
      var ok = (x.review && x.review[i]) ? !!x.review[i].is_correct : (q[3] != null && x.answers[i] === q[3]);
      o.n++; if (ok) o.c++;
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
    '<div class="panel p-5 h-fit"><div class="flex items-start gap-3"><span class="avatar">' + initials(user.name) + '</span>' +
    '<div class="min-w-0 flex-1"><div class="font-semibold text-lg">' + esc(user.name) + '</div><div class="mu text-sm break-all">' + esc(user.email) + '</div></div>' +
    '<button id="editbtn" class="ghost shrink-0" style="min-height:36px;padding:.25rem .75rem;font-size:.85rem" onclick="toggleEdit()">' + (saved ? 'Close' : 'Edit profile') + '</button></div>' +
    '<div class="mt-5 space-y-2 text-sm">' +
    '<div class="flex justify-between"><span class="mu">Plan</span><span>' + esc(planLabel(user)) + '</span></div>' +
    '<div class="flex justify-between"><span class="mu">Status</span><span style="color:' + (isPaidActive() ? 'var(--ok)' : 'var(--ac)') + '">' + esc((entitlement && entitlement.status) || 'trial') + '</span></div>' +
    (isPaidActive()
      ? '<div class="flex justify-between"><span class="mu">Sets remaining</span><span>' + Number(entitlement.sets_remaining || 0) + ' of ' + Number(entitlement.sets_total || 0) + '</span></div><div class="flex justify-between"><span class="mu">Expires</span><span>' + (entitlement.expires_at ? fmtDate(entitlement.expires_at) : 'No expiry') + '</span></div>'
      : '<div class="flex justify-between"><span class="mu">Free tests</span><span>' + (user.attempts > 0 ? user.attempts + ' of 5 left' : nextFreeAt ? 'Next in ' + cdHtml() : 'Daily test ready') + '</span></div>') +
    '<button class="ghost w-full mt-3 text-sm" onclick="refreshEntitlement(\'me\')">Refresh status</button></div></div>' +
    '<div class="space-y-5"><div id="pfwrap" class="panel"' + (saved ? '' : ' hidden') + '><form id="pf" class="p-5 space-y-4" novalidate><h2 class="text-lg font-semibold">Edit profile</h2>' +
    '<div class="grid sm:grid-cols-2 gap-4">' +
    '<div><label for="pname" class="text-sm mu">Full name</label><input id="pname" class="inp mt-1" value="' + esc(user.name) + '"></div>' +
    '<div><label for="pmail" class="text-sm mu">Email (cannot be changed)</label><input id="pmail" class="inp mt-1" value="' + esc(user.email) + '" disabled></div>' +
    '<div><label for="pphone" class="text-sm mu">Phone</label><input id="pphone" class="inp mt-1" inputmode="tel" placeholder="98XXXXXXXX" value="' + esc(user.phone || '') + '"></div>' +
    '<div><label for="pdist" class="text-sm mu">District</label><input id="pdist" class="inp mt-1" placeholder="Dang" value="' + esc(user.district || '') + '"></div>' +
    '<div><label for="ptarget" class="text-sm mu">Target program</label><select id="ptarget" class="inp mt-1">' +
    TARGETS.map(function (t) { return '<option' + ((user.target || 'Not decided') === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select></div>' +
    '<div><label for="pyear" class="text-sm mu">Exam year (BS)</label><input id="pyear" class="inp mt-1" inputmode="numeric" placeholder="2083" value="' + esc(user.year || '') + '"></div></div>' +
    '<p id="perr" class="text-sm" style="color:var(--bad)" role="alert"></p>' +
    '<div class="flex items-center gap-3"><button class="btn" type="submit">Save changes</button>' + (saved ? '<span class="text-sm" style="color:var(--ok)">Profile saved.</span>' : '') + '</div></form></div>' +
    '<div class="panel p-5"><h2 class="text-lg font-semibold mb-4">Performance</h2><div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-5">' +
    stat('Tests taken', st.n) + stat('Best score', st.n ? st.best.toFixed(2) : '–') + stat('Average score', st.n ? st.avg.toFixed(2) : '–') + stat('Accuracy', st.n ? st.acc + '%' : '–', 'Right of answered') + stat('Questions attempted', st.attempted) + stat('Rank', rankTxt(st), isPaidActive() ? 'Paid leaderboard' : 'Active plan required') + '</div>';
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
function toggleEdit() {
  var w = document.getElementById('pfwrap'), b = document.getElementById('editbtn');
  w.hidden = !w.hidden; b.textContent = w.hidden ? 'Edit profile' : 'Close';
  if (!w.hidden) w.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function saveProfile(e) {
  e.preventDefault();
  var name = document.getElementById('pname').value.trim(), phone = document.getElementById('pphone').value.trim();
  var year = document.getElementById('pyear').value.trim(), err = document.getElementById('perr');
  if (name.length < 2) { err.textContent = 'Enter your full name.'; return; }
  if (phone && !/^(\+977)?9\d{9}$/.test(phone.replace(/[\s-]/g, ''))) { err.textContent = 'Enter a valid Nepali mobile number, like 98XXXXXXXX.'; return; }
  if (year && !/^20\d{2}$/.test(year)) { err.textContent = 'Enter the exam year as four digits, like 2083.'; return; }
  var profile = {
    name: name,
    phone: phone,
    year: year,
    district: document.getElementById('pdist').value.trim(),
    target: document.getElementById('ptarget').value
  };
  var save = sb && sbUser
    ? sb.from('profiles').update(profile).eq('id', sbUser.id).select('id').single()
    : Promise.resolve({ data: { id: null }, error: null });
  save.then(function (res) {
    supabaseResult(res, 'update profile');
    user.name = profile.name; user.phone = profile.phone; user.year = profile.year;
    user.district = profile.district; user.target = profile.target;
    saveUser(); showProfile(true);
  }).catch(function (error) {
    logSupabaseFailure('update profile', error);
    err.textContent = error.message || 'Could not save your profile. Check the Console and try again.';
  });
}

function showResult(id) {
  syncAttempts();
  var x = user.history.filter(function (e) { return e.id === id; })[0];
  if (!x) { showDash(); return; }
  var t = TESTS.filter(function (e) { return e.id === x.testId; })[0];
  if (!t) { showDash(); return; }
  var pct = Math.round(Math.max(0, x.score) / x.max * 100);
  var h = header() +
    '<button class="ghost text-sm mb-4" onclick="showDash()">Back to dashboard</button>' + payNudge() +
    '<div class="panel p-5 mb-6"><div class="mu text-sm">' + esc(x.testName) + (x.auto ? ', submitted automatically when time ran out' : '') + '</div>' +
    '<div class="text-4xl font-bold mt-1">' + x.score.toFixed(2) + ' <span class="mu text-xl font-normal">out of ' + x.max + ' (' + pct + '%)</span></div>' +
    '<div class="flex flex-wrap gap-5 mt-3 text-sm"><span style="color:var(--ok)">' + x.right + ' right (+' + x.right + ')</span><span style="color:var(--bad)">' + x.wrong + ' wrong (−' + (x.wrong * 0.25).toFixed(2) + ')</span><span class="mu">' + x.skipped + ' skipped (0)</span></div>' +
    (x.setsLeft == null ? '' : '<p class="mu text-sm mt-3">Deducted for this submission: ' + deductTxt(x) + '. Balance now: ' + balTxt(x) + '.</p>') + '</div>' +
    '<h2 class="text-xl font-semibold mb-3">Answer review</h2><div class="space-y-4">';
  t.qs.forEach(function (q, i) {
    var rv = (x.review && x.review[i]) || null;
    var correctIdx = rv ? rv.correct_option : q[3];
    var expl = rv ? rv.explanation : q[4];
    var a = rv ? rv.selected_option : x.answers[i];
    var verdict = a < 0 ? 'Skipped' : a === correctIdx ? 'Correct (+1)' : 'Wrong (−0.25)';
    var vc = a < 0 ? 'var(--mu)' : a === correctIdx ? 'var(--ok)' : 'var(--bad)';
    h += '<div class="panel p-5"><div class="flex justify-between gap-3 mb-2"><span class="mu text-sm">Q' + (i + 1) + ', ' + q[0] + timeChip(x, i) + '</span><span class="flex items-center gap-3"><span class="text-sm font-semibold" style="color:' + vc + '">' + verdict + '</span>' + markBtn(x.testId + ':' + i) + '</span></div>' +
      '<p class="font-medium mb-3">' + esc(q[1]) + '</p><div class="space-y-2">';
    q[2].forEach(function (o, k) {
      var cls = k === correctIdx ? ' ok' : (k === a ? ' no' : '');
      var tag = k === correctIdx ? ' <span class="text-xs" style="color:var(--ok)">Correct answer</span>' : (k === a ? ' <span class="text-xs" style="color:var(--bad)">Your answer</span>' : '');
      h += '<div class="opt' + cls + '"><span class="mu font-semibold">' + 'ABCD'[k] + '</span><span>' + esc(o) + tag + '</span></div>';
    });
    h += '</div><p class="mt-3 text-sm"><span class="font-semibold" style="color:var(--ac)">Explanation:</span> <span class="mu">' + esc(expl || '') + '</span></p>' + tagChips(x.testId + ':' + i, a >= 0 && a !== correctIdx) + '</div>';
  });
  $app.innerHTML = h + '</div><div class="mt-6">' + leakLine(x) + drillCta() + '</div>';
  window.scrollTo(0, 0);
}

// ---------- page-enter motion: runs after a screen is drawn ----------
function animIn() {
  var n = 0;
  Array.prototype.forEach.call($app.children, function (el) {
    if (el.classList.contains('nav') || el.classList.contains('lines') || el.classList.contains('lg') || el.classList.contains('sheet-bg')) return;
    el.classList.add('vin'); el.style.animationDelay = Math.min(n++ * 60, 360) + 'ms';
  });
  revealWatch(); countUp(); markMain();
  if (chosenPlan && document.querySelector('.plan-card')) selPlan(chosenPlan);
}
['showDash', 'showPractice', 'showPackages', 'showWhatsApp', 'showProfile', 'showResult', 'showLocked'].forEach(function (nm) {
  var f = window[nm]; if (typeof f !== 'function') return;
  window[nm] = function () { var r = f.apply(this, arguments); animIn(); return r; };
});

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
        applySupabaseSession(session).catch(function (error) { logSupabaseFailure('auth state hydration', error); });
      } else if (event === 'SIGNED_OUT') {
        sbUser = null; sbProfileSynced = false; sessionHydration = null; user = null; store.set('cee_cur', null); showLogin();
      }
    });
    sb.auth.getSession().then(function (res) {
      if (res.error) throw res.error;
      var session = res && res.data && res.data.session;
      if (session) return applySupabaseSession(session);
      showLogin();
      if (authErr) { var e = document.getElementById('lerr'); if (e) e.textContent = authErr; }
    }).catch(function (error) {
      logSupabaseFailure('restore auth session', error);
      showLogin();
      var e = document.getElementById('lerr');
      if (e) e.textContent = authErr || 'Could not restore your sign-in session. Check the Console and reload.';
    });
    return;
  }
  var cur = store.get('cee_cur');
  if (isDevMode() && cur && users[cur]) { user = users[cur]; window.showDash(); } else showLogin();
})();
