"use strict";
/* برنامج إدارة مزرعة حمام — PWA، البيانات على Supabase ونسخة محلية للشغل أوفلاين */

const LS_KEY = "pigeonFarmApp.v1";
const SESSION_KEY = "pigeonFarmApp.supabaseSession";
const SYNC_META_KEY = "pigeonFarmApp.syncMeta";
const SUPABASE_URL = "https://xaimobycfzzhowyxghsf.supabase.co";
const SUPABASE_KEY = "sb_publishable_M5wLODBQv0DFAvTIL3Ftrg_KH5P9MYr";

/* ---------- أدوات عامة ---------- */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (v) => String(v == null ? "" : v)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const todayISO = () => {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
};
const addDays = (iso, days) => {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + Number(days || 0));
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
};
const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 86400000);
const fmtDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso + "T12:00:00");
  return isNaN(d) ? iso : d.toLocaleDateString("ar-EG", { day: "numeric", month: "long", year: "numeric" });
};
const money = (n) => (Number(n) || 0).toLocaleString("ar-EG", { maximumFractionDigits: 2 }) + " جنيه";
const num = (n) => (Number(n) || 0).toLocaleString("ar-EG");

let toastTimer = null;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- البيانات ---------- */
function emptyCage(no) {
  return {
    id: uid(), no: no, type: "", maleRing: "", femaleRing: "",
    status: "فاضية", pairSince: "", notes: "",
    cycles: [] /* كل دورة: {id, laidDate, eggCount, hatchDate, hatchedCount, weanDate, weanedCount, status} */
  };
}
function defaultData() {
  const cages = [];
  for (let i = 1; i <= 30; i++) cages.push(emptyCage(i));
  return {
    version: 1,
    settings: { incubationDays: 18, weaningDays: 28, squabPrice: 150, candlingDays: 4, cleaningPerDay: 5 },
    cages: cages,
    movements: [],     /* {id,type,count,date,cageId,amount,notes} */
    transactions: [],  /* {id,type,category,amount,date,cageId,notes} */
    consultations: [], /* {id,date,symptoms,photoName,results:[{name,score}]} */
    doneTasks: {}      /* مهام منجزة: {taskKey: تاريخ الإنجاز} */
  };
}
function normalizeData(d) {
  const base = defaultData();
  if (!d || typeof d !== "object") return base;
  const out = Object.assign(base, d, {
    settings: Object.assign(base.settings, d.settings || {}),
    cages: Array.isArray(d.cages) && d.cages.length ? d.cages : base.cages,
    movements: Array.isArray(d.movements) ? d.movements : [],
    transactions: Array.isArray(d.transactions) ? d.transactions : [],
    consultations: Array.isArray(d.consultations) ? d.consultations : [],
    doneTasks: (d.doneTasks && typeof d.doneTasks === "object") ? d.doneTasks : {}
  });
  delete out.pinHash; /* بقايا نسخة الرقم السري القديمة */
  return out;
}
let DB = load();
function load() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return defaultData();
    return normalizeData(JSON.parse(raw));
  } catch (e) { return defaultData(); }
}
/* الحفظ المحلي فوري، والمزامنة للسيرفر بعد مهلة قصيرة (debounce) */
function save() {
  localStorage.setItem(LS_KEY, JSON.stringify(DB));
  markDirty();
  scheduleSync();
}
function saveLocalOnly() { localStorage.setItem(LS_KEY, JSON.stringify(DB)); }
const cageById = (id) => DB.cages.find((c) => c.id === id) || null;
const cageLabel = (c) => c ? "عين " + c.no : "المزرعة كلها";

/* الحالة الحالية الموجودة أصلًا في العين (أم معاها بيض أو زغاليل بعمر معين):
   من العدد والعمر بالأيام نحسب تواريخ الدورة، فتشتغل التنبيهات ومهام اليوم عليها.
   state: "فاضية" | "بيض" | "زغاليل" — وترجع حقول الدورة أو null لو فاضية. */
function cycleFromCurrentState(state, count, ageDays, today, settings, existing) {
  const n = Math.max(1, Math.round(Number(count) || 0));
  const age = Math.max(0, Math.round(Number(ageDays) || 0));
  const incubation = Math.max(1, Number(settings && settings.incubationDays) || 18);
  const weaning = Math.max(1, Number(settings && settings.weaningDays) || 28);
  if (state === "بيض") {
    const laidDate = addDays(today, -age);
    return {
      laidDate: laidDate, eggCount: n,
      hatchDate: addDays(laidDate, incubation), hatchedCount: 0,
      weanDate: "", weanedCount: 0, status: "حضانة"
    };
  }
  if (state === "زغاليل") {
    const hatchDate = addDays(today, -age);
    return {
      laidDate: addDays(hatchDate, -incubation),
      eggCount: Math.max(n, Number(existing && existing.eggCount) || 0),
      hatchDate: hatchDate, hatchedCount: n,
      weanDate: addDays(hatchDate, weaning), weanedCount: 0, status: "زغاليل"
    };
  }
  return null;
}
/* الدورة الشغالة دلوقتي في العين وحالتها الحالية لملء النموذج */
function activeCycle(cage) {
  return (cage.cycles || []).find((cy) => cy.status === "حضانة" || cy.status === "زغاليل") || null;
}
function currentStateOf(cage, today) {
  const cy = activeCycle(cage);
  if (!cy) return { state: "فاضية", count: 2, age: 0 };
  if (cy.status === "حضانة") {
    return { state: "بيض", count: Number(cy.eggCount) || 2, age: Math.max(0, daysBetween(cy.laidDate, today)) };
  }
  return { state: "زغاليل", count: Number(cy.hatchedCount) || 2, age: Math.max(0, daysBetween(cy.hatchDate, today)) };
}

/* ---------- Supabase: تسجيل الدخول والمزامنة ---------- */
let session = loadSession();       /* {access_token, refresh_token, expires_at, user:{id,email}} */
let authMode = "login";            /* login | signup */
let syncState = "offline";         /* synced | syncing | offline | pending */
let syncTimer = null;
let syncInFlight = false;
let initialSyncDone = false;

function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)) || null; }
  catch (e) { return null; }
}
function storeSession(s) {
  session = s;
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  else localStorage.removeItem(SESSION_KEY);
}
function loadSyncMeta() {
  try { return JSON.parse(localStorage.getItem(SYNC_META_KEY)) || {}; }
  catch (e) { return {}; }
}
function storeSyncMeta(patch) {
  const meta = Object.assign(loadSyncMeta(), patch);
  localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta));
  return meta;
}
function markDirty() {
  if (!session || !session.user) return;
  storeSyncMeta({ userId: session.user.id, dirty: true });
  if (syncState === "synced") setSyncState(navigator.onLine ? "pending" : "offline");
}
function setSyncState(state) {
  syncState = state;
  const labels = {
    synced: "متزامن",
    syncing: "بيزامن…",
    pending: "فيه تعديلات هتتزامن",
    offline: "غير متصل — محفوظ على الجهاز"
  };
  const el = $("#syncStatus");
  if (el) el.textContent = labels[state] || state;
  const el2 = $("#syncStatusSettings");
  if (el2) el2.textContent = labels[state] || state;
}

async function sbFetch(path, opts, retry) {
  opts = opts || {};
  const headers = Object.assign({
    "apikey": SUPABASE_KEY,
    "Content-Type": "application/json"
  }, opts.headers || {});
  if (session && session.access_token && !opts.anon) {
    headers["Authorization"] = "Bearer " + session.access_token;
  }
  const res = await fetch(SUPABASE_URL + path, {
    method: opts.method || "GET",
    headers: headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  if (res.status === 401 && !retry && session && session.refresh_token && !opts.anon) {
    if (await refreshSession()) return sbFetch(path, opts, true);
  }
  let data = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
  if (!res.ok) {
    const msg = (data && (data.msg || data.message || data.error_description || data.error)) || ("HTTP " + res.status);
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}
function sessionFromAuthResponse(data) {
  if (!data) return null;
  const src = data.access_token ? data : data.session; /* إنشاء الحساب ممكن يرجّع الجلسة متداخلة */
  if (!src || !src.access_token) return null;
  const u = data.user || src.user;
  return {
    access_token: src.access_token,
    refresh_token: src.refresh_token,
    expires_at: src.expires_at || (Math.floor(Date.now() / 1000) + (src.expires_in || 3600)),
    user: u ? { id: u.id, email: u.email } : null
  };
}
async function refreshSession() {
  if (!session || !session.refresh_token) return false;
  try {
    const data = await sbFetch("/auth/v1/token?grant_type=refresh_token", {
      method: "POST", anon: true, body: { refresh_token: session.refresh_token }
    }, true);
    const s = sessionFromAuthResponse(data);
    if (!s) return false;
    if (!s.user && session.user) s.user = session.user;
    storeSession(s);
    return true;
  } catch (e) {
    storeSession(null);
    return false;
  }
}
async function ensureFreshSession() {
  if (!session) return false;
  const now = Math.floor(Date.now() / 1000);
  if (session.expires_at && session.expires_at - now < 60) {
    if (!navigator.onLine) return true; /* أوفلاين: اشتغل بالمحلي، التجديد عند رجوع النت */
    return refreshSession();
  }
  return true;
}

async function fetchServerRow() {
  const rows = await sbFetch(
    "/rest/v1/pigeon_farm_data?user_id=eq." + encodeURIComponent(session.user.id) +
    "&select=data,updated_at");
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}
async function pushToServer() {
  const updatedAt = new Date().toISOString();
  await sbFetch("/rest/v1/pigeon_farm_data?on_conflict=user_id", {
    method: "POST",
    headers: { "Prefer": "resolution=merge-duplicates,return=minimal" },
    body: [{ user_id: session.user.id, data: DB, updated_at: updatedAt }]
  });
  storeSyncMeta({ userId: session.user.id, dirty: false, serverUpdatedAt: updatedAt });
}
function scheduleSync() {
  if (!session || !initialSyncDone) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncNow(false); }, 900);
}
async function syncNow(manual) {
  if (!session || syncInFlight) return;
  if (!navigator.onLine) { setSyncState("offline"); return; }
  syncInFlight = true;
  setSyncState("syncing");
  try {
    if (!(await ensureFreshSession()) || !session) throw new Error("session-expired");
    const meta = loadSyncMeta();
    if (meta.dirty && meta.userId === session.user.id) {
      await pushToServer();
    } else if (manual) {
      /* مفيش تعديلات محلية: هات أحدث نسخة من السيرفر لو اتغيّرت */
      const row = await fetchServerRow();
      if (row && row.data && row.updated_at !== meta.serverUpdatedAt) {
        DB = normalizeData(row.data);
        saveLocalOnly();
        storeSyncMeta({ userId: session.user.id, dirty: false, serverUpdatedAt: row.updated_at });
        renderAll();
      } else if (!row) {
        await pushToServer();
      }
    }
    setSyncState("synced");
    if (manual) toast("تمت المزامنة مع السيرفر");
  } catch (e) {
    setSyncState(navigator.onLine ? "pending" : "offline");
    if (manual) toast("المزامنة ما كملتش، جرّب تاني لما النت يرجع");
  } finally {
    syncInFlight = false;
  }
}
/* أول مزامنة بعد الدخول: السيرفر هو المرجع، إلا لو فيه تعديلات محلية لسه ما اترفعتش
   والسيرفر ما اتغيّرش من آخر مزامنة — ساعتها نرفع المحلي بدل ما نضيّعه. */
async function initialSync() {
  initialSyncDone = false;
  if (!navigator.onLine) {
    setSyncState("offline");
    initialSyncDone = true;
    return;
  }
  setSyncState("syncing");
  try {
    if (!(await ensureFreshSession()) || !session) throw new Error("session-expired");
    const meta = loadSyncMeta();
    const row = await fetchServerRow();
    if (row && row.data) {
      const localNewer = meta.dirty && meta.userId === session.user.id &&
        meta.serverUpdatedAt === row.updated_at;
      if (localNewer) {
        await pushToServer();
      } else {
        DB = normalizeData(row.data);
        saveLocalOnly();
        storeSyncMeta({ userId: session.user.id, dirty: false, serverUpdatedAt: row.updated_at });
      }
    } else {
      await pushToServer(); /* أول مرة: ارفع الحالة الحالية (محلية أو 30 عين افتراضية) */
    }
    setSyncState("synced");
  } catch (e) {
    setSyncState(navigator.onLine ? "pending" : "offline");
  } finally {
    initialSyncDone = true;
    const meta = loadSyncMeta();
    if (meta.dirty && navigator.onLine) scheduleSync();
  }
}

function authErrorArabic(err) {
  const m = String((err && err.message) || err || "");
  if (/invalid login credentials/i.test(m)) return "البريد أو كلمة المرور غلط، جرّب تاني.";
  if (/already registered|already exists/i.test(m)) return "البريد ده مسجّل أصلًا، سجّل دخول بدل إنشاء حساب.";
  if (/email not confirmed/i.test(m)) return "الحساب لسه ما اتأكدش، افتح بريدك ودوس رابط التأكيد وبعدين سجّل دخول.";
  if (/password/i.test(m) && /(short|weak|least)/i.test(m)) return "كلمة المرور قصيرة، اعملها 6 حروف على الأقل.";
  if (/failed to fetch|network/i.test(m)) return "مفيش اتصال بالإنترنت، وصّل النت وجرّب تاني.";
  return "حصلت مشكلة: " + m;
}
function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  $("#passwordConfirmWrap").hidden = !signup;
  $("#passwordInput").autocomplete = signup ? "new-password" : "current-password";
  $("#authSubmit").textContent = signup ? "إنشاء الحساب" : "دخول";
  $("#authToggle").textContent = signup ? "عندي حساب — تسجيل دخول" : "إنشاء حساب جديد";
  $("#authHint").textContent = signup
    ? "اعمل حساب ببريدك وكلمة مرور، وبيانات مزرعتك هتتحفظ على السيرفر."
    : "سجّل دخولك عشان بيانات مزرعتك تتزامن على السيرفر وتفتحها من أي جهاز.";
  $("#authError").textContent = "";
}
function setupAuth() {
  setAuthMode("login");
  $("#authToggle").addEventListener("click", () => {
    setAuthMode(authMode === "login" ? "signup" : "login");
  });
  $("#authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("#emailInput").value.trim();
    const password = $("#passwordInput").value;
    const err = $("#authError");
    err.textContent = "";
    if (authMode === "signup" && password !== $("#passwordConfirm").value) {
      err.textContent = "تأكيد كلمة المرور مش زي كلمة المرور، جرّب تاني.";
      return;
    }
    const submitBtn = $("#authSubmit");
    submitBtn.disabled = true;
    submitBtn.textContent = "استنى شوية…";
    try {
      const data = authMode === "signup"
        ? await sbFetch("/auth/v1/signup", { method: "POST", anon: true, body: { email: email, password: password } })
        : await sbFetch("/auth/v1/token?grant_type=password", { method: "POST", anon: true, body: { email: email, password: password } });
      const s = sessionFromAuthResponse(data);
      if (!s) {
        /* إنشاء حساب بيحتاج تأكيد بريد */
        setAuthMode("login");
        err.textContent = "اتعمل الحساب. افتح بريدك ودوس رابط التأكيد، وبعدين سجّل دخول من هنا.";
        return;
      }
      storeSession(s);
      await enterApp();
    } catch (ex) {
      err.textContent = authErrorArabic(ex);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = authMode === "signup" ? "إنشاء الحساب" : "دخول";
    }
  });
  $("#logoutBtn").addEventListener("click", async () => {
    if (session && navigator.onLine) {
      try { await sbFetch("/auth/v1/logout", { method: "POST", body: {} }); } catch (e) {}
    }
    storeSession(null);
    initialSyncDone = false;
    showAuthScreen();
    $("#passwordInput").value = "";
    $("#passwordConfirm").value = "";
    setAuthMode("login");
  });
  window.addEventListener("online", () => { if (session) syncNow(false); });
  window.addEventListener("offline", () => setSyncState("offline"));
}
function showAuthScreen() {
  document.documentElement.classList.remove("logged-in");
  document.documentElement.classList.add("logged-out");
  document.body.classList.remove("logged-in");
  const auth = $("#authScreen");
  auth.hidden = false;
  auth.style.display = "";
  const app = $("#app");
  app.hidden = true;
  app.style.display = "";
}
async function enterApp() {
  /* إخفاء فعلي ونهائي لشاشة الدخول قبل أي شغل تاني */
  document.documentElement.classList.remove("logged-out");
  document.documentElement.classList.add("logged-in");
  document.body.classList.add("logged-in");
  const auth = $("#authScreen");
  auth.hidden = true;
  auth.style.display = "none";
  const app = $("#app");
  app.hidden = false;
  app.style.display = "block";
  $("#passwordInput").value = "";
  $("#passwordConfirm").value = "";
  $("#authError").textContent = "";
  const emailEl = $("#accountEmail");
  if (emailEl) emailEl.textContent = (session && session.user && session.user.email) || "—";
  try { renderAll(); } catch (e) {}
  try { await initialSync(); } catch (e) {}
  try { renderAll(); } catch (e) {}
}

/* ---------- التنقل بين الأقسام ---------- */
let currentCageId = null;
function showPage(name) {
  $$(".tab-page").forEach((p) => { p.hidden = p.dataset.page !== name; });
  const tabName = name === "cageDetail" ? "cages" : name;
  $$(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
  window.scrollTo(0, 0);
}
function setupTabs() {
  $$(".tabbar button").forEach((b) => b.addEventListener("click", () => {
    showPage(b.dataset.tab);
    renderAll();
  }));
  $("#backToCages").addEventListener("click", () => { showPage("cages"); renderCages(); });
}

/* ---------- حسابات الإنتاج والعائد ---------- */
function cageStats(cage) {
  const cycles = cage.cycles || [];
  let eggs = 0, hatched = 0, weaned = 0;
  cycles.forEach((cy) => {
    eggs += Number(cy.eggCount) || 0;
    hatched += Number(cy.hatchedCount) || 0;
    weaned += Number(cy.weanedCount) || 0;
  });
  const tx = DB.transactions.filter((t) => t.cageId === cage.id);
  const income = tx.filter((t) => t.type === "إيراد").reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const expense = tx.filter((t) => t.type === "مصروف").reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const estimatedProductionValue = weaned * (Number(DB.settings.squabPrice) || 0);
  /* إنتاج سنوي تقديري من تاريخ أول دورة أو دخول الزوج */
  let annualSquabs = null;
  const start = cage.pairSince || (cycles.length ? cycles.map((c) => c.laidDate).sort()[0] : "");
  if (start && weaned > 0) {
    const days = Math.max(daysBetween(start, todayISO()), 1);
    annualSquabs = weaned * 365 / days;
  }
  return {
    cycles: cycles.length, eggs, hatched, weaned,
    hatchRate: eggs ? hatched / eggs : null,
    weanRate: hatched ? weaned / hatched : null,
    income, expense, net: income - expense,
    estimatedProductionValue, annualSquabs
  };
}
/* درجة من 100: إنتاج سنوي 40 + نسبة فقس 25 + نجاح فطام 20 + صافي عائد 15 */
function cageScore(cage) {
  const s = cageStats(cage);
  const parts = [];
  let score = 0, maxPossible = 0;
  if (s.annualSquabs != null) {
    const p = Math.min(s.annualSquabs / 12, 1) * 40; /* 12 زغلول/سنة = كامل (المعيار 10–14) */
    score += p; maxPossible += 40;
    parts.push({ label: "الإنتاج السنوي التقديري", value: s.annualSquabs.toFixed(1) + " زغلول/سنة (المعيار العالمي 10–14)", points: p, of: 40 });
  } else {
    parts.push({ label: "الإنتاج السنوي التقديري", value: "لسه مفيش زغاليل مفطومة مسجلة", points: 0, of: 40 });
    maxPossible += 40;
  }
  if (s.hatchRate != null) {
    const p = s.hatchRate * 25;
    score += p; maxPossible += 25;
    parts.push({ label: "نسبة الفقس", value: Math.round(s.hatchRate * 100) + "% من البيض", points: p, of: 25 });
  } else { maxPossible += 25; parts.push({ label: "نسبة الفقس", value: "لسه مفيش بيض مسجل", points: 0, of: 25 }); }
  if (s.weanRate != null) {
    const p = s.weanRate * 20;
    score += p; maxPossible += 20;
    parts.push({ label: "نجاح الفطام", value: Math.round(s.weanRate * 100) + "% من اللي فقس اتفطم", points: p, of: 20 });
  } else { maxPossible += 20; parts.push({ label: "نجاح الفطام", value: "لسه مفيش فقس مسجل", points: 0, of: 20 }); }
  const netBasis = s.net + s.estimatedProductionValue;
  const pNet = netBasis > 0 ? Math.min(netBasis / 1000, 1) * 15 : 0;
  score += pNet; maxPossible += 15;
  parts.push({ label: "العائد (صافي + قيمة الإنتاج التقديرية)", value: money(netBasis), points: pNet, of: 15 });

  const total = Math.round(score);
  const hasData = s.cycles > 0;
  const verdict = !hasData ? "لسه مفيش بيانات"
    : total >= 70 ? "احتفظ" : total >= 45 ? "راقب" : "استبعد";
  return { total, verdict, parts, stats: s };
}
function verdictBadge(v) {
  const cls = v === "احتفظ" ? "ok" : v === "راقب" ? "mid" : v === "استبعد" ? "bad" : "grey";
  return '<span class="badge ' + cls + '">' + esc(v) + "</span>";
}
function upcomingAlerts() {
  const alerts = [];
  const today = todayISO();
  DB.cages.forEach((cage) => {
    (cage.cycles || []).forEach((cy) => {
      if (cy.status === "حضانة" && cy.hatchDate) {
        const d = daysBetween(today, cy.hatchDate);
        if (d <= 3) alerts.push({ date: cy.hatchDate, text: "عين " + cage.no + ": فقس متوقع " + (d < 0 ? "من " + Math.abs(d) + " يوم (متأخر)" : d === 0 ? "النهاردة" : "بعد " + d + " يوم") + " (" + fmtDate(cy.hatchDate) + ")" });
      }
      if (cy.status === "زغاليل" && cy.weanDate) {
        const d = daysBetween(today, cy.weanDate);
        if (d <= 3) alerts.push({ date: cy.weanDate, text: "عين " + cage.no + ": فطام متوقع " + (d < 0 ? "من " + Math.abs(d) + " يوم (متأخر)" : d === 0 ? "النهاردة" : "بعد " + d + " يوم") + " (" + fmtDate(cy.weanDate) + ")" });
      }
    });
  });
  return alerts.sort((a, b) => a.date < b.date ? -1 : 1);
}


/* ---------- مهام اليوم ---------- */
const TASK_ICONS = {
  candle: '<svg class="task-svg" viewBox="0 0 24 24" aria-hidden="true"><path class="b" d="M12 2.4c3.4 0 6.8 5.4 6.8 10.6a6.8 6.8 0 1 1-13.6 0C5.2 7.8 8.6 2.4 12 2.4Z"/><path class="a" d="M12 8.2c1.5 1.8 2.4 3.4 2.4 5a2.4 2.4 0 1 1-4.8 0c0-1.6.9-3.2 2.4-5Z"/></svg>',
  wean: '<svg class="task-svg" viewBox="0 0 24 24" aria-hidden="true"><path class="b" d="M5 15.5c-1.8-.4-3.2-1.6-4-3.4 1.7.1 3.2.7 4.4 1.7-.6-3.6.7-7 3.4-9.4C11 2.5 13.8 1.7 16.4 2l2.2-2a.9.9 0 0 1 1.4.7l.4 1.5c.9.3 1.7.8 2.4 1.6l2.9.7a.9.9 0 0 1 0 1.7l-2.9.8c-.3 2.7-1.8 5-4 6.5.4 1.8-.2 3.7-1.5 5-1.8 1.8-4.4 2.5-6.8 1.8l-4.7 1.5a.9.9 0 0 1-.9-1.4l2.3-2.2c-.7-.6-1.3-1.4-1.7-2.3Z"/><circle class="c" cx="17.6" cy="5.6" r=".95"/><path class="a" d="M9 14.6c2.3-2.7 5.8-3.9 9.3-3.2-1.4 2.3-3.8 3.8-6.6 4-1.1.1-2-.2-2.7-.8Z"/></svg>',
  hatch: '<svg class="task-svg" viewBox="0 0 24 24" aria-hidden="true"><path class="b" d="M12 2.4c3.4 0 6.8 5.4 6.8 10.6a6.8 6.8 0 1 1-13.6 0C5.2 7.8 8.6 2.4 12 2.4Z"/><path class="a" d="m6 13.5 2.4-1.8 2.2 2 2.4-2.2 2.2 2 2.4-1.8c-.3 3.4-2.8 6-5.8 6S6.3 16.9 6 13.5Z"/></svg>',
  clean: '<svg class="task-svg" viewBox="0 0 24 24" aria-hidden="true"><path class="a" d="M13.6 2.6 15 6l3.4 1.4L15 8.8l-1.4 3.4L12.2 8.8 8.8 7.4 12.2 6Z"/><path class="b" d="M5.4 11.6c3 .8 5 2.8 5.8 5.8l-2.6 4.2a1.6 1.6 0 0 1-2.2.5l-3.2-2a1.6 1.6 0 0 1-.5-2.2Z"/><path class="a" d="M18.6 13.2l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9Z"/></svg>'
};
/* عيون نظافة النهارده: توزيع ثابت بالتناوب حسب رقم اليوم */
function cleaningCagesForDay(iso, cages, perDay) {
  const list = (cages || []).slice().sort((a, b) => (Number(a.no) || 0) - (Number(b.no) || 0));
  if (!list.length) return [];
  const n = Math.max(1, Math.min(Number(perDay) || 5, list.length));
  const dayIndex = Math.floor(new Date(iso + "T12:00:00Z").getTime() / 86400000);
  const start = ((dayIndex * n) % list.length + list.length) % list.length;
  const out = [];
  for (let i = 0; i < n; i++) out.push(list[(start + i) % list.length]);
  return out;
}
function todayTasks() {
  const today = todayISO();
  const groups = [
    { key: "candle", title: "الكشف على خصوبة البيض بالكشاف", items: [] },
    { key: "hatch", title: "فقس متوقع", items: [] },
    { key: "wean", title: "فطم الزغاليل", items: [] },
    { key: "clean", title: "نظافة العيون", items: [] }
  ];
  const byKey = {}; groups.forEach((g) => { byKey[g.key] = g; });
  const candlingDays = Math.max(1, Number(DB.settings.candlingDays) || 4);
  DB.cages.forEach((cage) => {
    (cage.cycles || []).forEach((cy) => {
      if (cy.status === "حضانة" && cy.laidDate) {
        const due = addDays(cy.laidDate, candlingDays);
        if (due <= today) byKey.candle.items.push({
          key: "candle:" + cy.id, due: due,
          text: "عين " + cage.no + " — بيض اتحط " + fmtDate(cy.laidDate) +
            (due < today ? " (الكشف متأخر من " + fmtDate(due) + ")" : " (النهاردة يوم " + candlingDays + ")")
        });
        if (cy.hatchDate && cy.hatchDate <= today) byKey.hatch.items.push({
          key: "hatch:" + cy.id, due: cy.hatchDate,
          text: "عين " + cage.no + " — فقس متوقع " + (cy.hatchDate < today ? "من " + fmtDate(cy.hatchDate) + " (متأخر)" : "النهاردة")
        });
      }
      if (cy.status === "زغاليل" && cy.weanDate && cy.weanDate <= today) byKey.wean.items.push({
        key: "wean:" + cy.id, due: cy.weanDate,
        text: "عين " + cage.no + " — فطم " + num(cy.hatchedCount) + " زغلول" +
          (cy.weanDate < today ? " (متأخر من " + fmtDate(cy.weanDate) + ")" : " النهاردة")
      });
    });
  });
  cleaningCagesForDay(today, DB.cages, DB.settings.cleaningPerDay).forEach((cage) => {
    byKey.clean.items.push({
      key: "clean:" + today + ":" + cage.id, due: today,
      text: "نظافة عين " + cage.no + (cage.type ? " (" + cage.type + ")" : "")
    });
  });
  groups.forEach((g) => g.items.sort((a, b) => a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
  return groups;
}
function renderTodayTasks() {
  const box = $("#todayTasks");
  if (!box) return;
  const groups = todayTasks();
  let total = 0, done = 0;
  groups.forEach((g) => g.items.forEach((it) => { total++; if (DB.doneTasks[it.key]) done++; }));
  const head = '<div class="tasks-progress"><span>أنجزت ' + num(done) + " من " + num(total) + ' مهمة النهاردة</span>' +
    '<span class="tasks-bar"><span style="width:' + (total ? Math.round(done / total * 100) : 100) + '%"></span></span></div>';
  box.innerHTML = head + groups.filter((g) => g.items.length).map((g) =>
    '<div class="task-group"><h4 class="task-group-title"><span class="task-chip">' + TASK_ICONS[g.key] + "</span>" + esc(g.title) +
    ' <span class="muted">(' + num(g.items.filter((i) => DB.doneTasks[i.key]).length) + "/" + num(g.items.length) + ")</span></h4>" +
    g.items.map((it) => {
      const isDone = !!DB.doneTasks[it.key];
      return '<div class="card task-card' + (isDone ? " done" : "") + '"><span class="task-text">' + esc(it.text) + "</span>" +
        (isDone
          ? '<button class="btn small-btn ghost" data-task-undo="' + esc(it.key) + '">تراجع</button>'
          : '<button class="btn small-btn primary" data-task-done="' + esc(it.key) + '">تم</button>') +
        "</div>";
    }).join("") + "</div>"
  ).join("");
  $$("#todayTasks [data-task-done]").forEach((el) => el.addEventListener("click", () => {
    DB.doneTasks[el.dataset.taskDone] = todayISO();
    save(); renderTodayTasks(); toast("تمام، اتعلّمت منجزة");
  }));
  $$("#todayTasks [data-task-undo]").forEach((el) => el.addEventListener("click", () => {
    delete DB.doneTasks[el.dataset.taskUndo];
    save(); renderTodayTasks();
  }));
}

/* ---------- الرئيسية ---------- */
function renderHome() {
  const occupied = DB.cages.filter((c) => c.status !== "فاضية").length;
  const incubating = DB.cages.reduce((s, c) => s + (c.cycles || []).filter((cy) => cy.status === "حضانة").length, 0);
  const squabs = DB.cages.reduce((s, c) => s + (c.cycles || []).filter((cy) => cy.status === "زغاليل")
    .reduce((a, cy) => a + (Number(cy.hatchedCount) || 0), 0), 0);
  const income = DB.transactions.filter((t) => t.type === "إيراد").reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const expense = DB.transactions.filter((t) => t.type === "مصروف").reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const STAT_ICONS = {
    "cages": '<svg class="stat-svg" viewBox="0 0 24 24" aria-hidden="true"><rect class="b" x="2.6" y="3.4" width="18.8" height="17.2" rx="3"/><path class="a" d="M2.6 9.1h18.8v2.2H2.6Zm0 5.7h18.8v2.2H2.6ZM8.3 3.4h2.2v17.2H8.3Zm5.2 0h2.2v17.2h-2.2Z"/><circle class="a" cx="5.5" cy="6.2" r="1.15"/><circle class="a" cx="18.5" cy="17.8" r="1.15"/></svg>',
    "occupied": '<svg class="stat-svg" viewBox="0 0 24 24" aria-hidden="true"><path class="b" d="M12 21.4S4 15.6 4 9.6A4.6 4.6 0 0 1 12 6a4.6 4.6 0 0 1 8 3.6c0 6-8 11.8-8 11.8Z"/><path class="a" d="M12 18.6S6.8 14.4 6.8 10a2.9 2.9 0 0 1 5.2-1.8A2.9 2.9 0 0 1 17.2 10c0 4.4-5.2 8.6-5.2 8.6Z"/></svg>',
    "egg": '<svg class="stat-svg" viewBox="0 0 24 24" aria-hidden="true"><path class="b" d="M12 2.4c3.4 0 6.8 5.4 6.8 10.6a6.8 6.8 0 1 1-13.6 0C5.2 7.8 8.6 2.4 12 2.4Z"/><path class="a" d="M8.2 13.4c1.2-1 2.4-1 3.8 0s2.6 1 3.8 0c-.4 3-1.9 4.8-3.8 4.8s-3.4-1.8-3.8-4.8Z"/></svg>',
    "squab": '<svg class="stat-svg" viewBox="0 0 24 24" aria-hidden="true"><path class="b" d="M5 15.5c-1.8-.4-3.2-1.6-4-3.4 1.7.1 3.2.7 4.4 1.7-.6-3.6.7-7 3.4-9.4C11 2.5 13.8 1.7 16.4 2l2.2-2a.9.9 0 0 1 1.4.7l.4 1.5c.9.3 1.7.8 2.4 1.6l2.9.7a.9.9 0 0 1 0 1.7l-2.9.8c-.3 2.7-1.8 5-4 6.5.4 1.8-.2 3.7-1.5 5-1.8 1.8-4.4 2.5-6.8 1.8l-4.7 1.5a.9.9 0 0 1-.9-1.4l2.3-2.2c-.7-.6-1.3-1.4-1.7-2.3Z"/><circle class="c" cx="17.6" cy="5.6" r=".95"/><path class="a" d="M9 14.6c2.3-2.7 5.8-3.9 9.3-3.2-1.4 2.3-3.8 3.8-6.6 4-1.1.1-2-.2-2.7-.8Z"/></svg>',
    "money": '<svg class="stat-svg" viewBox="0 0 24 24" aria-hidden="true"><circle class="b" cx="12" cy="12" r="9.4"/><circle class="a" cx="12" cy="12" r="7.2"/><path class="c" d="M14.9 9.1a3.4 3.4 0 1 0 0 5.8h1.6v-1.9h-1.9a1.5 1.5 0 1 1 0-3h1.9V8.1h-1.6Z" transform="translate(-1.4 .4)"/></svg>'
  };
  $("#homeStats").innerHTML = [
    [num(DB.cages.length), "عين سلاكة", "cages"],
    [num(occupied), "عين مشغولة", "occupied"],
    [num(incubating), "دورة حضانة شغالة", "egg"],
    [num(squabs), "زغلول في العش", "squab"],
    [money(income - expense), "صافي المزرعة", "money"]
  ].map((x) => '<div class="stat"><span class="stat-icon">' + STAT_ICONS[x[2]] + '</span><div class="num">' + x[0] + '</div><div class="lbl">' + x[1] + "</div></div>").join("");
  const alerts = upcomingAlerts();
  $("#homeAlerts").innerHTML = alerts.length
    ? alerts.map((a) => '<div class="card alert-card"><span class="alert-chip"><svg class="alert-icon" viewBox="0 0 24 24" aria-hidden="true"><path class="a" d="M12 2.6a6.6 6.6 0 0 1 6.6 6.6c0 4.6 1.5 6.3 2.4 7.2a1.3 1.3 0 0 1-.9 2.2H3.9a1.3 1.3 0 0 1-.9-2.2c.9-.9 2.4-2.6 2.4-7.2A6.6 6.6 0 0 1 12 2.6Z"/><path class="b" d="M9.4 20.6a2.7 2.7 0 0 0 5.2 0Z"/><circle class="c" cx="12" cy="5.4" r="1.2"/></svg></span><span>' + esc(a.text) + "</span></div>").join("")
    : '<div class="card muted">مفيش فقس أو فطام قريب في الـ3 أيام الجاية.</div>';
  renderTodayTasks();
}

/* ---------- العيون ---------- */
function cageStatusBadge(cage) {
  const active = (cage.cycles || []).find((cy) => cy.status === "حضانة" || cy.status === "زغاليل");
  if (active) return '<span class="badge ok">' + (active.status === "حضانة" ? "حضانة" : "زغاليل") + "</span>";
  if (cage.status === "فاضية") return '<span class="badge grey">فاضية</span>';
  return '<span class="badge mid">' + esc(cage.status) + "</span>";
}
function renderCages() {
  const q = ($("#cageSearch").value || "").trim();
  const list = DB.cages.filter((c) => !q ||
    String(c.no).includes(q) || (c.maleRing || "").includes(q) ||
    (c.femaleRing || "").includes(q) || (c.type || "").includes(q));
  $("#cageGrid").innerHTML = list.length ? list.map((c) => {
    const s = cageStats(c);
    return '<button class="cage-card" data-cage="' + c.id + '">' +
      '<div class="no">عين ' + c.no + "</div>" +
      "<div>" + cageStatusBadge(c) + "</div>" +
      '<div class="meta">' + esc(c.type || "النوع مش متسجل") + "</div>" +
      '<div class="meta">دكر: ' + esc(c.maleRing || "—") + " · نتاية: " + esc(c.femaleRing || "—") + "</div>" +
      '<div class="meta">زغاليل مفطومة: ' + num(s.weaned) + "</div></button>";
  }).join("") : '<p class="muted">مفيش عيون مطابقة للبحث.</p>';
  $$("#cageGrid [data-cage]").forEach((el) => el.addEventListener("click", () => openCage(el.dataset.cage)));
}
function openCage(id) {
  currentCageId = id;
  renderCageDetail();
  showPage("cageDetail");
}
function cycleRow(cage, cy) {
  const hatchInfo = cy.status === "حضانة"
    ? "عمر البيض: " + num(Math.max(0, daysBetween(cy.laidDate, todayISO()))) + " يوم · الكشف بالكشاف: " +
      fmtDate(addDays(cy.laidDate, DB.settings.candlingDays)) + " · الفقس المتوقع: " + fmtDate(cy.hatchDate)
    : "فقس: " + num(cy.hatchedCount) + " من " + num(cy.eggCount) + " بيضة (" + fmtDate(cy.hatchDate) + ")";
  const weanInfo = cy.status === "زغاليل"
    ? "عمر الزغاليل: " + num(Math.max(0, daysBetween(cy.hatchDate, todayISO()))) + " يوم · الفطام المتوقع: " + fmtDate(cy.weanDate)
    : cy.status === "مفطومة" ? "اتفطم: " + num(cy.weanedCount) + " زغلول (" + fmtDate(cy.weanDate) + ")" : "";
  let actions = "";
  if (cy.status === "حضانة") {
    actions = '<div class="row"><label>عدد اللي فقس <input type="number" min="0" max="' + (cy.eggCount || 9) +
      '" value="' + (cy.eggCount || 2) + '" id="hatchCount-' + cy.id + '" style="width:6em"></label>' +
      '<button class="btn small-btn primary" data-act="hatch" data-cy="' + cy.id + '">تسجيل الفقس</button>' +
      '<button class="btn small-btn danger" data-act="fail" data-cy="' + cy.id + '">بيض فاسد/فشل</button></div>';
  } else if (cy.status === "زغاليل") {
    actions = '<div class="row"><label>عدد اللي اتفطم <input type="number" min="0" max="' + (cy.hatchedCount || 9) +
      '" value="' + (cy.hatchedCount || 0) + '" id="weanCount-' + cy.id + '" style="width:6em"></label>' +
      '<button class="btn small-btn primary" data-act="wean" data-cy="' + cy.id + '">تسجيل الفطام</button></div>';
  }
  return '<div class="card"><div class="kv"><span>وضع البيض: ' + fmtDate(cy.laidDate) + " (" + num(cy.eggCount) + ' بيضة)</span>' +
    '<span class="badge ' + (cy.status === "مفطومة" ? "ok" : cy.status === "فشلت" ? "bad" : "mid") + '">' + esc(cy.status) + "</span></div>" +
    '<div class="muted">' + esc(hatchInfo) + (weanInfo ? " · " + esc(weanInfo) : "") + "</div>" + actions + "</div>";
}
function renderCageDetail() {
  const cage = cageById(currentCageId);
  if (!cage) { showPage("cages"); return; }
  const sc = cageScore(cage);
  const s = sc.stats;
  const statuses = ["فاضية", "زوج مقيم", "راحة", "علاج", "مستبعدة"];
  const cur = currentStateOf(cage, todayISO());
  $("#cageDetailBody").innerHTML =
    "<h2>عين " + cage.no + " " + cageStatusBadge(cage) + " " + verdictBadge(sc.verdict) + "</h2>" +
    '<form id="cageForm" class="card form-card">' +
    '<label>النوع/السلالة <input id="cgType" value="' + esc(cage.type) + '" placeholder="مثال: بلدي، لاحم، زاجل"></label>' +
    '<label>حالة العين <select id="cgStatus">' +
      statuses.map((st) => '<option' + (st === cage.status ? " selected" : "") + ">" + st + "</option>").join("") + "</select></label>" +
    '<label>دبلة الدكر <input id="cgMale" value="' + esc(cage.maleRing) + '"></label>' +
    '<label>دبلة النتاية <input id="cgFemale" value="' + esc(cage.femaleRing) + '"></label>' +
    '<label>الزوج دخل العين من <input id="cgSince" type="date" value="' + esc(cage.pairSince) + '"></label>' +
    '<label>ملاحظات <input id="cgNotes" value="' + esc(cage.notes) + '"></label>' +
    '<h3 class="wide" style="margin:.4em 0 0">الحالة الحالية في العين</h3>' +
    '<p class="muted wide" style="margin:0">لو الأم معاها بيض أو زغاليل موجودة أصلًا، سجّلهم هنا بعددهم وعمرهم، ' +
    'والبرنامج هيحسب الكشف بالكشاف والفقس والفطام والتنبيهات على أساس العمر ده.</p>' +
    '<label>معاها إيه دلوقتي؟ <select id="cgCurrent">' +
      ["فاضية", "بيض", "زغاليل"].map((st) =>
        '<option value="' + st + '"' + (st === cur.state ? " selected" : "") + ">" +
        (st === "فاضية" ? "فاضية (مفيش بيض ولا زغاليل)" : st === "بيض" ? "بيض تحت الحضانة" : "زغاليل في العش") +
        "</option>").join("") + "</select></label>" +
    '<label id="cgCountWrap">العدد <input id="cgCount" type="number" min="1" max="6" value="' + cur.count + '"></label>' +
    '<label id="cgAgeWrap">عمرهم كام يوم؟ <input id="cgAge" type="number" min="0" max="60" value="' + cur.age + '"></label>' +
    '<p class="muted wide" id="cgCurrentHint" style="margin:0"></p>' +
    '<button class="btn primary" type="submit">حفظ بيانات العين</button></form>' +

    '<div class="card"><h3>ملخص العين</h3>' +
    '<div class="kv"><span>دورات مسجلة</span><b>' + num(s.cycles) + "</b></div>" +
    '<div class="kv"><span>بيض / فقس / مفطوم</span><b>' + num(s.eggs) + " / " + num(s.hatched) + " / " + num(s.weaned) + "</b></div>" +
    '<div class="kv"><span>إيرادات العين</span><b>' + money(s.income) + "</b></div>" +
    '<div class="kv"><span>مصروفات العين</span><b>' + money(s.expense) + "</b></div>" +
    '<div class="kv"><span>صافي العين</span><b>' + money(s.net) + "</b></div>" +
    '<div class="kv"><span>درجة التقييم</span><b>' + sc.total + " / 100</b></div></div>" +

    '<form id="cycleForm" class="card form-card"><h3 class="wide" style="margin:0">تسجيل وضع بيض جديد</h3>' +
    '<label>تاريخ وضع البيض <input id="cyLaid" type="date" value="' + todayISO() + '" required></label>' +
    '<label>عدد البيض <input id="cyEggs" type="number" min="1" max="6" value="2" required></label>' +
    '<p class="muted wide" style="margin:0">الفقس المتوقع بعد ' + DB.settings.incubationDays +
    " يوم، والفطام بعد " + DB.settings.weaningDays + " يوم من الفقس (تقدر تغيّرهم من الإعدادات).</p>" +
    '<button class="btn primary" type="submit">بدء دورة حضانة</button></form>' +

    "<h3>دورات الإنتاج</h3>" +
    ((cage.cycles || []).length
      ? cage.cycles.slice().reverse().map((cy) => cycleRow(cage, cy)).join("")
      : '<div class="card muted">لسه مفيش دورات مسجلة للعين دي.</div>') +
    '<div class="row" style="margin-top:1em"><button class="btn danger" id="deleteCageBtn">حذف العين دي</button></div>';

  const updateCurrentHint = () => {
    const state = $("#cgCurrent").value;
    const show = state !== "فاضية";
    $("#cgCountWrap").hidden = !show;
    $("#cgAgeWrap").hidden = !show;
    const hint = $("#cgCurrentHint");
    if (!show) { hint.textContent = ""; return; }
    const fields = cycleFromCurrentState(state, $("#cgCount").value, $("#cgAge").value, todayISO(), DB.settings, activeCycle(cage));
    hint.textContent = state === "بيض"
      ? "الكشف بالكشاف: " + fmtDate(addDays(fields.laidDate, DB.settings.candlingDays)) +
        " · الفقس المتوقع: " + fmtDate(fields.hatchDate)
      : "الفقس كان: " + fmtDate(fields.hatchDate) + " · الفطام المتوقع: " + fmtDate(fields.weanDate);
  };
  ["cgCurrent", "cgCount", "cgAge"].forEach((id) =>
    $("#" + id).addEventListener("input", updateCurrentHint));
  updateCurrentHint();

  $("#cageForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const state = $("#cgCurrent").value;
    const active = activeCycle(cage);
    if (state === "فاضية" && active &&
        !confirm("العين مسجل فيها " + (active.status === "حضانة" ? "بيض" : "زغاليل") +
          " شغالة. اختيار «فاضية» هيمسح الدورة دي من السجل. متأكد؟")) return;
    cage.type = $("#cgType").value.trim();
    cage.status = $("#cgStatus").value;
    cage.maleRing = $("#cgMale").value.trim();
    cage.femaleRing = $("#cgFemale").value.trim();
    cage.pairSince = $("#cgSince").value;
    cage.notes = $("#cgNotes").value.trim();
    if (state === "فاضية") {
      if (active) cage.cycles = cage.cycles.filter((cy) => cy.id !== active.id);
    } else {
      const fields = cycleFromCurrentState(state, $("#cgCount").value, $("#cgAge").value, todayISO(), DB.settings, active);
      if (active) Object.assign(active, fields); /* تعديل الدورة الشغالة نفسها من غير تكرار */
      else cage.cycles.push(Object.assign({ id: uid() }, fields));
      if (cage.status === "فاضية") cage.status = "زوج مقيم";
    }
    save();
    toast(state === "بيض" ? "اتسجل البيض، الفقس المتوقع " + fmtDate(addDays(addDays(todayISO(), -Math.max(0, Number($("#cgAge").value) || 0)), DB.settings.incubationDays))
      : state === "زغاليل" ? "اتسجلت الزغاليل، الفطام المتوقع " + fmtDate(addDays(addDays(todayISO(), -Math.max(0, Number($("#cgAge").value) || 0)), DB.settings.weaningDays))
      : "اتحفظت بيانات عين " + cage.no);
    renderCageDetail();
  });
  $("#cycleForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const laid = $("#cyLaid").value;
    cage.cycles.push({
      id: uid(), laidDate: laid, eggCount: Number($("#cyEggs").value) || 2,
      hatchDate: addDays(laid, DB.settings.incubationDays), hatchedCount: 0,
      weanDate: "", weanedCount: 0, status: "حضانة"
    });
    if (cage.status === "فاضية") cage.status = "زوج مقيم";
    save(); toast("بدأت دورة حضانة، الفقس المتوقع " + fmtDate(addDays(laid, DB.settings.incubationDays)));
    renderCageDetail();
  });
  $$("#cageDetailBody [data-act]").forEach((btn) => btn.addEventListener("click", () => {
    const cy = cage.cycles.find((x) => x.id === btn.dataset.cy);
    if (!cy) return;
    if (btn.dataset.act === "hatch") {
      cy.hatchedCount = Math.max(0, Number($("#hatchCount-" + cy.id).value) || 0);
      cy.hatchDate = todayISO();
      cy.weanDate = addDays(cy.hatchDate, DB.settings.weaningDays);
      cy.status = cy.hatchedCount > 0 ? "زغاليل" : "فشلت";
      toast(cy.hatchedCount > 0 ? "مبروك الفقس! الفطام المتوقع " + fmtDate(cy.weanDate) : "اتسجلت الدورة كفاشلة");
    } else if (btn.dataset.act === "fail") {
      cy.status = "فشلت"; cy.hatchedCount = 0;
      toast("اتسجل فشل الدورة");
    } else if (btn.dataset.act === "wean") {
      cy.weanedCount = Math.max(0, Number($("#weanCount-" + cy.id).value) || 0);
      cy.weanDate = todayISO();
      cy.status = "مفطومة";
      toast("اتفطم " + cy.weanedCount + " زغلول من عين " + cage.no);
    }
    save(); renderCageDetail();
  }));
  $("#deleteCageBtn").addEventListener("click", () => {
    if (!confirm("متأكد إنك عايز تحذف عين " + cage.no + " بكل بياناتها؟")) return;
    DB.cages = DB.cages.filter((c) => c.id !== cage.id);
    save(); showPage("cages"); renderCages(); toast("اتحذفت العين");
  });
}
function setupCages() {
  $("#cageSearch").addEventListener("input", renderCages);
  $("#addCageBtn").addEventListener("click", () => {
    const nextNo = DB.cages.reduce((m, c) => Math.max(m, c.no), 0) + 1;
    const cage = emptyCage(nextNo);
    DB.cages.push(cage);
    save(); toast("اتضافت عين " + nextNo + "، املأ بياناتها وحالتها الحالية");
    openCage(cage.id);
  });
}
function fillCageSelects() {
  const opts = '<option value="">المزرعة كلها (من غير عين)</option>' +
    DB.cages.map((c) => '<option value="' + c.id + '">عين ' + c.no + (c.type ? " — " + esc(c.type) : "") + "</option>").join("");
  $("#mvCage").innerHTML = opts;
  $("#txCage").innerHTML = opts;
}

/* ---------- الحركة ---------- */
const IN_TYPES = ["شراء", "هدية واردة"];
function setupMovements() {
  $("#mvDate").value = todayISO();
  $("#movementForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const mv = {
      id: uid(), type: $("#mvType").value,
      count: Math.max(1, Number($("#mvCount").value) || 1),
      date: $("#mvDate").value || todayISO(),
      cageId: $("#mvCage").value || "",
      amount: Number($("#mvAmount").value) || 0,
      notes: $("#mvNotes").value.trim()
    };
    DB.movements.push(mv);
    if (mv.amount > 0 && $("#mvToAccounts").checked) {
      DB.transactions.push({
        id: uid(),
        type: mv.type === "بيع" ? "إيراد" : "مصروف",
        category: mv.type === "بيع" ? "بيع حمام/زغاليل" : "شراء حمام",
        amount: mv.amount, date: mv.date, cageId: mv.cageId,
        notes: mv.type + " " + mv.count + (mv.notes ? " — " + mv.notes : "")
      });
    }
    save();
    e.target.reset();
    $("#mvDate").value = todayISO();
    $("#mvToAccounts").checked = true;
    fillCageSelects();
    renderMovements(); renderHome();
    toast("اتسجلت حركة " + mv.type);
  });
}
function renderMovements() {
  const totalIn = DB.movements.filter((m) => IN_TYPES.includes(m.type)).reduce((s, m) => s + m.count, 0);
  const totalOut = DB.movements.filter((m) => !IN_TYPES.includes(m.type)).reduce((s, m) => s + m.count, 0);
  const byType = {};
  DB.movements.forEach((m) => { byType[m.type] = (byType[m.type] || 0) + m.count; });
  $("#movementSummary").innerHTML =
    '<div class="stat"><div class="num">' + num(totalIn) + '</div><div class="lbl">دخول (شراء/هدايا)</div></div>' +
    '<div class="stat"><div class="num">' + num(totalOut) + '</div><div class="lbl">خروج (بيع/نفوق/استبعاد)</div></div>' +
    '<div class="stat"><div class="num">' + num(totalIn - totalOut) + '</div><div class="lbl">الصافي</div></div>' +
    Object.keys(byType).map((t) =>
      '<div class="stat"><div class="num">' + num(byType[t]) + '</div><div class="lbl">' + esc(t) + "</div></div>").join("");
  const list = DB.movements.slice().sort((a, b) => a.date < b.date ? 1 : -1);
  $("#movementList").innerHTML = list.length ? list.map((m) =>
    '<div class="card"><div class="kv"><span><b>' + esc(m.type) + "</b> — " + num(m.count) + " حمامة</span><span>" + fmtDate(m.date) + "</span></div>" +
    '<div class="muted">' + esc(cageLabel(cageById(m.cageId))) +
    (m.amount ? " · " + money(m.amount) : "") + (m.notes ? " · " + esc(m.notes) : "") + "</div>" +
    '<button class="btn small-btn danger" data-del-mv="' + m.id + '">حذف</button></div>').join("")
    : '<div class="card muted">لسه مفيش حركة مسجلة.</div>';
  $$("[data-del-mv]").forEach((b) => b.addEventListener("click", () => {
    DB.movements = DB.movements.filter((m) => m.id !== b.dataset.delMv);
    save(); renderMovements();
  }));
}

/* ---------- الحسابات ---------- */
function setupAccounts() {
  $("#txDate").value = todayISO();
  $("#txForm").addEventListener("submit", (e) => {
    e.preventDefault();
    DB.transactions.push({
      id: uid(), type: $("#txType").value, category: $("#txCategory").value,
      amount: Number($("#txAmount").value) || 0,
      date: $("#txDate").value || todayISO(),
      cageId: $("#txCage").value || "",
      notes: $("#txNotes").value.trim()
    });
    save();
    e.target.reset();
    $("#txDate").value = todayISO();
    fillCageSelects();
    renderAccounts(); renderHome();
    toast("اتسجلت الحركة المالية");
  });
}
function renderAccounts() {
  const income = DB.transactions.filter((t) => t.type === "إيراد").reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const expense = DB.transactions.filter((t) => t.type === "مصروف").reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const generalExpense = DB.transactions.filter((t) => t.type === "مصروف" && !t.cageId)
    .reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const sharePerCage = DB.cages.length ? generalExpense / DB.cages.length : 0;
  $("#accountSummary").innerHTML = [
    [money(income), "إجمالي الإيرادات"],
    [money(expense), "إجمالي المصروفات"],
    [money(income - expense), "صافي المزرعة"],
    [money(sharePerCage), "نصيب العين من المصروفات العامة"]
  ].map((x) => '<div class="stat"><div class="num">' + x[0] + '</div><div class="lbl">' + x[1] + "</div></div>").join("");

  $("#cageReturns").innerHTML = DB.cages.map((c) => {
    const s = cageStats(c);
    const netAfterShare = s.net - sharePerCage;
    return { c, s, netAfterShare };
  }).sort((a, b) => b.netAfterShare - a.netAfterShare).map((r) =>
    '<div class="card"><div class="kv"><span><b>عين ' + r.c.no + "</b>" + (r.c.type ? " — " + esc(r.c.type) : "") +
    '</span><b>' + money(r.netAfterShare) + "</b></div>" +
    '<div class="muted">إيرادات ' + money(r.s.income) + " · مصروفات مباشرة " + money(r.s.expense) +
    " · نصيب مصروفات عامة " + money(sharePerCage) +
    " · قيمة إنتاج تقديرية " + money(r.s.estimatedProductionValue) +
    " (" + num(r.s.weaned) + " زغلول مفطوم)</div></div>").join("");

  const list = DB.transactions.slice().sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 60);
  $("#txList").innerHTML = list.length ? list.map((t) =>
    '<div class="card"><div class="kv"><span><b>' + esc(t.type) + "</b> — " + esc(t.category) + "</span><b>" +
    (t.type === "إيراد" ? "+" : "−") + money(t.amount) + "</b></div>" +
    '<div class="muted">' + fmtDate(t.date) + " · " + esc(cageLabel(cageById(t.cageId))) +
    (t.notes ? " · " + esc(t.notes) : "") + "</div>" +
    '<button class="btn small-btn danger" data-del-tx="' + t.id + '">حذف</button></div>').join("")
    : '<div class="card muted">لسه مفيش حركات مالية مسجلة.</div>';
  $$("[data-del-tx]").forEach((b) => b.addEventListener("click", () => {
    DB.transactions = DB.transactions.filter((t) => t.id !== b.dataset.delTx);
    save(); renderAccounts(); renderHome();
  }));
}

/* ---------- التقرير ---------- */
function renderReport() {
  const rows = DB.cages.map((c) => ({ cage: c, score: cageScore(c) }))
    .sort((a, b) => b.score.total - a.score.total);
  const keep = rows.filter((r) => r.score.verdict === "احتفظ").length;
  const watch = rows.filter((r) => r.score.verdict === "راقب").length;
  const cull = rows.filter((r) => r.score.verdict === "استبعد").length;
  const totalWeaned = rows.reduce((s, r) => s + r.score.stats.weaned, 0);
  $("#reportSummary").innerHTML = [
    [num(keep), "عيون احتفظ بيها"],
    [num(watch), "عيون تحت المراقبة"],
    [num(cull), "عيون مرشحة للاستبعاد"],
    [num(totalWeaned), "إجمالي زغاليل مفطومة"]
  ].map((x) => '<div class="stat"><div class="num">' + x[0] + '</div><div class="lbl">' + x[1] + "</div></div>").join("");

  $("#reportList").innerHTML = rows.map((r) => {
    const cls = r.score.total >= 70 ? "" : r.score.total >= 45 ? "mid" : "bad";
    return '<div class="card"><div class="kv"><span><b>عين ' + r.cage.no + "</b>" +
      (r.cage.type ? " — " + esc(r.cage.type) : "") + "</span>" + verdictBadge(r.score.verdict) + "</div>" +
      '<div class="score-bar"><i class="' + cls + '" style="width:' + r.score.total + '%"></i></div>' +
      "<div><b>الدرجة: " + r.score.total + " / 100</b></div>" +
      r.score.parts.map((p) =>
        '<div class="kv"><span>' + esc(p.label) + '<br><span class="muted">' + esc(p.value) + "</span></span><b>" +
        Math.round(p.points) + " / " + p.of + "</b></div>").join("") +
      '<div class="muted">خلّصت إنتاج: ' + num(r.score.stats.weaned) + " زغلول مفطوم · عائدها الصافي: " +
      money(r.score.stats.net) + "</div></div>";
  }).join("");
}

/* ---------- الدكتور: قاعدة أعراض مدمجة (من غير مفاتيح API) ---------- */
const SYMPTOMS = [
  "إسهال أخضر", "إسهال مائي", "إسهال دموي", "خمول وكششان", "فقدان شهية",
  "التواء رقبة", "شلل جناح أو رجل", "رعشة", "عطس", "إفرازات من الأنف أو العين",
  "صعوبة تنفس/نهجان", "بقع بيضاء أو صفراء في الفم", "ريحة وحشة من الفم",
  "بثور على الجلد أو المنقار", "نقص وزن واضح", "ريش منفوش",
  "حشرات أو قمل في الريش", "تورم مفاصل", "قيء أو ترجيع أكل", "زرق لونه غريب"
];
const DISEASES = [
  {
    name: "نيوكاسل (الروشة)", danger: "عالية جدًا — معدي وسريع الانتشار",
    keys: ["التواء رقبة", "رعشة", "شلل", "إسهال أخضر", "خمول", "عطس", "صعوبة تنفس", "نهجان"],
    action: "اعزل المصاب فورًا بعيد عن القطيع، وطهّر العين والأدوات. مفيش علاج مباشر للفيروس؛ الدعم بالفيتامينات والإلكتروليت في المية، والتحصين الوقائي لباقي القطيع السليم بعد مراجعة بيطري. لو ظهرت أعراض عصبية في أكتر من طائر، راجع بيطري أو مديرية الطب البيطري فورًا."
  },
  {
    name: "سالمونيلا (باراتيفويد)", danger: "عالية — معدية وممكن تنتقل للإنسان",
    keys: ["إسهال أخضر", "إسهال مائي", "تورم مفاصل", "شلل جناح", "خمول", "نقص وزن", "فقدان شهية"],
    action: "اعزل المصاب، ونضّف وطهّر المساقي والمعالف يوميًا، واغسل إيدك بعد التعامل. العلاج بيحتاج مضاد حيوي مناسب بجرعة بيطرية (زي إنروفلوكساسين) بعد تأكيد بيطري، مع فيتامينات وبروبيوتيك بعد العلاج. امنع القوارض والطيور البرية من العلف والمية."
  },
  {
    name: "كنكر (تريكوموناس)", danger: "متوسطة — شائع خصوصًا في الزغاليل",
    keys: ["بقع بيضاء", "بقع صفراء", "في الفم", "ريحة وحشة", "قيء", "ترجيع", "فقدان شهية", "نقص وزن"],
    action: "اعزل المصاب، ونضّف المية يوميًا لأن العدوى بتنتقل من المسقى المشتركة. العلاج الشائع مترونيدازول أو رونيدازول بجرعة بيطرية حسب الوزن، مع إزالة البقع بحذر لو بيطري وجّهك. عالج الزوج والزغاليل مع بعض لو الإصابة في عش."
  },
  {
    name: "كوكسيديا", danger: "متوسطة — خطيرة على الزغاليل",
    keys: ["إسهال دموي", "إسهال مائي", "خمول", "ريش منفوش", "نقص وزن", "فقدان شهية"],
    action: "نضّف الأرضية والسلاكات وجففها كويس، لأن الرطوبة بتزوّد الطفيلي. العلاج بمضاد كوكسيديا بيطري (زي أمبروليوم أو تولترازوريل) في مية الشرب بالجرعة المكتوبة، مع فيتامين ك و أ لدعم الأمعاء."
  },
  {
    name: "جدري الحمام", danger: "متوسطة — فيروسي بينتقل بالناموس والجروح",
    keys: ["بثور", "على الجلد", "المنقار", "بقع صفراء"],
    action: "اعزل المصاب وامنع الناموس بشبك، وطهّر البثور بمطهر خفيف من غير ما تشيلها بعنف. مفيش علاج مباشر؛ دعم بالفيتامينات، والتحصين الوقائي للسليم. لو البثور سدّت الفم أو العين، راجع بيطري."
  },
  {
    name: "مشكلة تنفسية (ميكوبلازما/كلاميديا)", danger: "متوسطة لعالية — معدية",
    keys: ["عطس", "إفرازات", "الأنف", "العين", "صعوبة تنفس", "نهجان", "خمول"],
    action: "حسّن التهوية وقلّل التراب والأمونيا، واعزل اللي بيكح أو يعطس. العلاج بيحتاج مضاد مناسب للتنفسي (زي دوكسيسيكلين أو تايلوزين) بجرعة بيطرية. الكلاميديا ممكن تنتقل للإنسان، فالبس كمامة واغسل إيدك."
  },
  {
    name: "ديدان معوية", danger: "منخفضة لمتوسطة",
    keys: ["نقص وزن", "إسهال مائي", "ريش منفوش", "فقدان شهية", "زرق"],
    action: "ادّي مضاد ديدان بيطري مناسب للحمام (زي ليفاميزول أو ألبيندازول بجرعة الطيور) وكرر حسب إرشاد البيطري، ونضّف الأرضية عشان بيض الديدان. راجع الجرعة بدقة لأن الزيادة مضرة."
  },
  {
    name: "قمل وفاش خارجي", danger: "منخفضة — بيضعف الطائر والزغاليل",
    keys: ["حشرات", "قمل", "الريش", "ريش منفوش", "خمول"],
    action: "رش الطائر والعش بمبيد طيور آمن مخصص (بودرة أو سبراي) بعيد عن العين والفم، وغيّر فرشة العش وطهّر العين. كرر بعد 7–10 أيام عشان البيض يفقس. وفّر حمام مية للحمام بانتظام."
  },
  {
    name: "إجهاد عام / نقص تغذية", danger: "منخفضة لو اتلحق بدري",
    keys: ["خمول", "كششان", "فقدان شهية", "ريش منفوش", "نقص وزن"],
    action: "راجع العلف: خليط حبوب متنوع + جريت وكالسيوم (صدف مطحون) ومية نضيفة كل يوم، وفيتامينات في المية 3 أيام. لو الخمول استمر أكتر من يومين أو ظهر إسهال، اعتبرها علامة مرض واعزل وراجع بيطري."
  }
];
function diagnose(text, checked) {
  const hay = (text + " " + checked.join(" ")).toLowerCase();
  return DISEASES.map((d) => {
    let hits = 0;
    const matched = [];
    d.keys.forEach((k) => {
      if (hay.includes(k.toLowerCase())) { hits++; matched.push(k); }
    });
    return { disease: d, hits, matched, score: d.keys.length ? hits / d.keys.length : 0 };
  }).filter((r) => r.hits > 0)
    .sort((a, b) => (b.hits - a.hits) || (b.score - a.score))
    .slice(0, 3);
}
let doctorPhotoData = "";
function setupDoctor() {
  $("#docChecks").innerHTML = SYMPTOMS.map((s) =>
    '<label><input type="checkbox" value="' + esc(s) + '"> ' + esc(s) + "</label>").join("");
  $("#docPhoto").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    doctorPhotoData = "";
    $("#docPhotoPreview").hidden = true;
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      /* تصغير الصورة قبل الحفظ عشان ما تملاش مساحة الجهاز */
      const img = new Image();
      img.onload = () => {
        const max = 640;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        doctorPhotoData = canvas.toDataURL("image/jpeg", 0.72);
        const prev = $("#docPhotoPreview");
        prev.src = doctorPhotoData;
        prev.hidden = false;
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
  $("#doctorForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = $("#docSymptoms").value.trim();
    const checked = $$("#docChecks input:checked").map((i) => i.value);
    if (!text && !checked.length) {
      $("#doctorResult").innerHTML = '<div class="card warn">اكتب الأعراض أو علّم على عرض واحد على الأقل عشان أقدر أشخّص مبدئيًا.</div>';
      return;
    }
    const results = diagnose(text, checked);
    if (!results.length) {
      $("#doctorResult").innerHTML = '<div class="card"><h3>مفيش تطابق واضح</h3>' +
        "<p>الأعراض المكتوبة مش مطابقة لقاعدة الأعراض المدمجة. جرّب توصف أكتر: لون الزرق، الأكل، الحركة، التنفس، شكل الفم والعين. " +
        "ولو الحالة بتسوء، اعزل الطائر وراجع بيطري.</p></div>";
      return;
    }
    $("#doctorResult").innerHTML =
      '<p class="warn">تشخيص مبدئي إرشادي بس، والعلاج النهائي لازم يتراجع مع طبيب بيطري، خصوصًا جرعات الأدوية.</p>' +
      results.map((r, i) => {
        const conf = r.hits >= 3 ? "عالية نسبيًا" : r.hits === 2 ? "متوسطة" : "ضعيفة";
        return '<div class="card"><div class="kv"><span><b>' + (i + 1) + ". " + esc(r.disease.name) +
          '</b></span><span class="badge ' + (i === 0 ? "mid" : "grey") + '">ثقة ' + conf + "</span></div>" +
          '<div class="muted">الخطورة: ' + esc(r.disease.danger) + "</div>" +
          '<div class="muted">الأعراض المطابقة: ' + esc(r.matched.join("، ")) + "</div>" +
          "<p><b>تتصرف إزاي:</b> " + esc(r.disease.action) + "</p></div>";
      }).join("");
    DB.consultations.unshift({
      id: uid(), date: todayISO(),
      symptoms: [text, checked.join("، ")].filter(Boolean).join(" | "),
      photo: doctorPhotoData,
      results: results.map((r) => r.disease.name)
    });
    DB.consultations = DB.consultations.slice(0, 50);
    try { save(); } catch (err) {
      /* لو الصور ملّت المساحة، احفظ من غير صورة */
      DB.consultations[0].photo = "";
      save();
      toast("اتحفظت الاستشارة من غير الصورة عشان مساحة الجهاز");
    }
    renderConsults();
  });
}
function renderConsults() {
  $("#consultList").innerHTML = DB.consultations.length ? DB.consultations.map((c) =>
    '<div class="card"><div class="kv"><span>' + fmtDate(c.date) + "</span><b>" +
    esc((c.results || []).join(" / ") || "من غير تطابق") + "</b></div>" +
    '<div class="muted">' + esc(c.symptoms) + "</div>" +
    (c.photo ? '<img class="photo-preview" src="' + c.photo + '" alt="صورة الاستشارة">' : "") +
    '<div><button class="btn small-btn danger" data-del-consult="' + c.id + '">حذف</button></div></div>').join("")
    : '<div class="card muted">لسه مفيش استشارات محفوظة.</div>';
  $$("[data-del-consult]").forEach((b) => b.addEventListener("click", () => {
    DB.consultations = DB.consultations.filter((c) => c.id !== b.dataset.delConsult);
    save(); renderConsults();
  }));
}

/* ---------- الإعدادات والنسخة الاحتياطية ---------- */
function setupSettings() {
  $("#exportBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(DB, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "pigeon-farm-backup-" + todayISO() + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    $("#backupMsg").textContent = "اتصدّرت النسخة الاحتياطية. احتفظ بالملف في مكان آمن، فيه بيانات مزرعتك.";
  });
  $("#importFile").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const d = JSON.parse(reader.result);
        if (!d || !Array.isArray(d.cages)) throw new Error("bad file");
        if (!confirm("استيراد النسخة دي هيستبدل البيانات الحالية كلها. متأكد؟")) return;
        DB = normalizeData(d);
        save(); /* بيتحفظ محليًا وبيتزامن للسيرفر */
        fillCageSelects(); renderAll(); syncSettingsForm();
        $("#backupMsg").textContent = "تم استيراد النسخة الاحتياطية، وهتتزامن على السيرفر.";
        toast("تم الاستيراد");
      } catch (err) {
        $("#backupMsg").textContent = "الملف ده مش نسخة احتياطية صحيحة من البرنامج.";
      }
      e.target.value = "";
    };
    reader.readAsText(file);
  });
  $("#syncNowBtn").addEventListener("click", async () => {
    const msg = $("#syncMsg");
    msg.textContent = "بيزامن…";
    await syncNow(true);
    msg.textContent = syncState === "synced"
      ? "تمام، بياناتك متزامنة على السيرفر."
      : "المزامنة ما كملتش، اتأكد من النت وجرّب تاني. تعديلاتك محفوظة على الجهاز.";
  });
  $("#prodSettingsForm").addEventListener("submit", (e) => {
    e.preventDefault();
    DB.settings.incubationDays = Math.max(10, Number($("#setIncubation").value) || 18);
    DB.settings.weaningDays = Math.max(14, Number($("#setWeaning").value) || 28);
    DB.settings.squabPrice = Math.max(0, Number($("#setSquabPrice").value) || 0);
    DB.settings.candlingDays = Math.max(1, Number($("#setCandling").value) || 4);
    DB.settings.cleaningPerDay = Math.max(1, Number($("#setCleaning").value) || 5);
    save();
    toast("اتحفظت إعدادات الإنتاج");
    renderAll();
  });
}
function syncSettingsForm() {
  $("#setIncubation").value = DB.settings.incubationDays;
  $("#setWeaning").value = DB.settings.weaningDays;
  $("#setSquabPrice").value = DB.settings.squabPrice;
  $("#setCandling").value = DB.settings.candlingDays;
  $("#setCleaning").value = DB.settings.cleaningPerDay;
}

/* ---------- تشغيل ---------- */
function renderAll() {
  fillCageSelects();
  renderHome();
  renderCages();
  renderMovements();
  renderAccounts();
  renderReport();
  renderConsults();
  syncSettingsForm();
}
document.addEventListener("DOMContentLoaded", () => {
  saveLocalOnly(); /* تثبيت الـ30 عين من أول تشغيل */
  setupAuth();
  setupTabs();
  setupCages();
  setupMovements();
  setupAccounts();
  setupDoctor();
  setupSettings();
  if (session && session.refresh_token) enterApp(); /* جلسة محفوظة: دخول على طول */
  else showAuthScreen();
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
});
