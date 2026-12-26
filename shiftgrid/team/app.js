// ShiftGrid employee web page.
// Employees join with an invite code (anonymous sign-in, no account), tap "This is me",
// then see their week, call in sick (goes straight onto the schedule) and send time-off
// and swap requests (the manager approves them in the ShiftGrid app).
// Data layout and permissions: firebase/firestore.rules.
import { firebaseConfig, vapidKey } from "./config.js";
import {
  initializeApp, getAuth, signInAnonymously, onAuthStateChanged, signOut, deleteUser, connectAuthEmulator,
  getFirestore, connectFirestoreEmulator, doc, collection, getDoc, setDoc, addDoc, updateDoc,
  deleteDoc, onSnapshot, query, where, serverTimestamp,
  getMessaging, getToken, deleteToken, isSupported,
} from "./firebase.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const params = new URLSearchParams(location.search);
if (params.has("emulator") && ["localhost", "127.0.0.1"].includes(location.hostname)) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

const $ = (id) => document.getElementById(id);
const TEAM_KEY = "shiftgrid.teamId";
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

const DEFAULT_SHIFTS = [
  { id: "Early", name: "Early", start: 420, end: 900 },
  { id: "Regular", name: "Regular", start: 540, end: 1020 },
  { id: "Late", name: "Late", start: 780, end: 1260 },
];
const MODE_LABEL = { Office: "In the office", Remote: "Working from home", Off: "Day off", PTO: "Time off", Sick: "Out sick" };
const MODE_SHORT = { Office: "Office", Remote: "WFH", Off: "Off", PTO: "PTO", Sick: "Sick" };
const STATUS_LABEL = {
  pending: "Waiting for manager", awaitingCoworker: "Waiting for coworker", approved: "Approved",
  declined: "Declined", declinedByCoworker: "Coworker declined", withdrawn: "Withdrawn",
};

const state = {
  user: null, teamId: null, person: null, members: new Map(), shifts: DEFAULT_SHIFTS,
  assignments: new Map(), mine: [], incoming: [], weekOffset: 0, tab: "week", scheduleError: null,
};
let unsubs = [];
let scheduleUnsubs = [];

// ---- Dates (day keys are "yyyy-MM-dd" in local time, never UTC) ----------------------------

const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
function weekStart(offset) {
  const today = startOfToday();
  const mondayIndex = (today.getDay() + 6) % 7;
  return addDays(today, -mondayIndex + offset * 7);
}
const weekDays = () => Array.from({ length: 7 }, (_, i) => addDays(weekStart(state.weekOffset), i));
const fmt = (d, o) => d.toLocaleDateString(undefined, o);
function time(minutes) {
  const m = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), mm = m % 60, h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${mm ? ":" + pad(mm) : ""}${h < 12 ? "am" : "pm"}`;
}

// ---- Screens -------------------------------------------------------------------------------

function show(id) {
  for (const s of document.querySelectorAll(".screen")) s.hidden = s.id !== id;
}
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 3500);
}
function friendly(error) {
  if (error?.code === "permission-denied") return "That isn't allowed. If this keeps happening, ask your manager.";
  if (error?.code === "unavailable") return "You're offline. Try again when you have a connection.";
  return "Something went wrong. Please try again.";
}
function stopAll() {
  [...unsubs, ...scheduleUnsubs].forEach((u) => u());
  unsubs = [];
  scheduleUnsubs = [];
  weekUnsub = null;
}

// ---- Joining -------------------------------------------------------------------------------

const normalizeCode = (raw) => raw.toUpperCase().replace(/[^A-Z0-9]/g, "");

$("joinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = normalizeCode($("code").value);
  const err = $("joinError");
  err.hidden = true;
  if (code.length < 8) { err.textContent = "Invite codes are 8 letters and numbers."; err.hidden = false; return; }
  const button = e.submitter || e.target.querySelector("button");
  button.disabled = true;
  try {
    const user = auth.currentUser || (await signInAnonymously(auth)).user;
    const invite = await getDoc(doc(db, "invites", code));
    if (!invite.exists()) throw Object.assign(new Error(), { code: "bad-code" });
    const { teamId, expiresAt } = invite.data();
    if (expiresAt?.toMillis && expiresAt.toMillis() < Date.now()) throw Object.assign(new Error(), { code: "expired" });
    const personRef = doc(db, "teams", teamId, "people", user.uid);
    const existing = await getDoc(personRef).catch(() => null);
    if (!existing?.exists()) {
      await setDoc(personRef, {
        role: "employee", memberId: null, confirmed: false, inviteCode: code, displayName: "", joinedAt: serverTimestamp(),
      });
    }
    store.set(TEAM_KEY, teamId);
    history.replaceState(null, "", location.pathname + (params.has("emulator") ? "?emulator" : ""));
    enterTeam(teamId);
  } catch (error) {
    err.textContent = error.code === "bad-code" ? "That code didn't work. Check it with your manager."
      : error.code === "expired" ? "That code has expired. Ask your manager for a new one."
      : friendly(error);
    err.hidden = false;
  } finally {
    button.disabled = false;
  }
});

function showJoin() {
  stopAll();
  state.teamId = null;
  $("who").textContent = "";
  const fromLink = params.get("code") || (location.hash.length > 1 ? location.hash.slice(1) : "");
  if (fromLink) $("code").value = normalizeCode(fromLink);
  // The Home Screen copy of the page has its own storage, so joining in Safari wouldn't carry over.
  $("iosTip").hidden = !(vapidKey && isIOS && !isStandalone);
  show("join");
}

// ---- Team membership -----------------------------------------------------------------------

function enterTeam(teamId) {
  stopAll();
  state.teamId = teamId;
  const personRef = doc(db, "teams", teamId, "people", state.user.uid);
  unsubs.push(onSnapshot(personRef, (snap) => {
    if (!snap.exists()) {
      // Removed by the manager, or left on another tab.
      store.set(TEAM_KEY, null);
      toast("You're no longer on this team.");
      showJoin();
      return;
    }
    state.person = snap.data();
    startSchedule();
    route();
  }, () => { store.set(TEAM_KEY, null); showJoin(); }));
}

function startSchedule() {
  if (scheduleUnsubs.length) return;
  const t = state.teamId;
  const onErr = (error) => { state.scheduleError = error; route(); };
  scheduleUnsubs.push(onSnapshot(collection(db, "teams", t, "members"), (snap) => {
    state.scheduleError = null;
    state.members = new Map(snap.docs.map((d) => [d.id, d.data()]));
    route();
  }, onErr));
  scheduleUnsubs.push(onSnapshot(doc(db, "teams", t, "settings", "shiftHours"), (snap) => {
    const data = snap.data();
    if (data?.shifts?.length) state.shifts = data.shifts;
    else if (data?.shiftHours) {
      state.shifts = DEFAULT_SHIFTS.map((s) => ({ ...s, ...(data.shiftHours[s.id] || {}) }));
    }
    render();
  }, () => {}));
  listenWeek();
}

let weekUnsub = null;
function listenWeek() {
  // One query for the visible week; the team view needs everyone's days anyway.
  if (weekUnsub) { weekUnsub(); scheduleUnsubs = scheduleUnsubs.filter((u) => u !== weekUnsub); }
  const days = weekDays();
  const q = query(collection(db, "teams", state.teamId, "assignments"),
    where("dayKey", ">=", dayKey(days[0])), where("dayKey", "<=", dayKey(days[6])));
  const unsub = onSnapshot(q, (snap) => {
    state.assignments = new Map(snap.docs.map((d) => [d.id, d.data()]));
    render();
  }, (error) => { state.scheduleError = error; route(); });
  weekUnsub = unsub;
  scheduleUnsubs.push(unsub);
}

function listenRequests() {
  if (unsubs.some((u) => u.requests)) return;
  const reqs = collection(db, "teams", state.teamId, "requests");
  const me = state.person.memberId;
  const a = onSnapshot(query(reqs, where("memberId", "==", me)), (snap) => {
    state.mine = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, () => {});
  const b = onSnapshot(query(reqs, where("swapWithMemberId", "==", me)), (snap) => {
    state.incoming = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  }, () => {});
  a.requests = b.requests = true;
  unsubs.push(a, b);
}

function route() {
  const p = state.person;
  if (!p) return show("loading");
  if (state.scheduleError?.code === "permission-denied") return show("off");
  if (!p.memberId) return renderPick();
  const me = state.members.get(p.memberId);
  $("who").textContent = me?.name || p.displayName || "";
  if (!p.confirmed) {
    $("waitingText").textContent = `You picked ${me?.name || p.displayName || "a name"}. Your manager needs to confirm it's you. This page updates by itself once they do.`;
    return show("waiting");
  }
  listenRequests();
  show("main");
  render();
  renderAlertsCard();
}

function initials(name = "") {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
}
const activeMembers = () => [...state.members.entries()]
  .filter(([, m]) => m.isActive !== false)
  .sort((a, b) => a[1].name.localeCompare(b[1].name));

function renderPick() {
  const list = $("pickList");
  list.replaceChildren(...activeMembers().map(([id, m]) => {
    const b = document.createElement("button");
    b.className = "item";
    const av = document.createElement("span");
    av.className = "avatar";
    av.style.background = m.colorHex || "#3B82F6";
    av.textContent = initials(m.name);
    const name = document.createElement("span");
    name.className = "grow";
    name.textContent = m.name;
    const role = document.createElement("span");
    role.className = "sub";
    role.textContent = m.roleTitle || "";
    b.append(av, name, role);
    b.addEventListener("click", async () => {
      try {
        await updateDoc(doc(db, "teams", state.teamId, "people", state.user.uid), { memberId: id, displayName: m.name });
      } catch (error) { toast(friendly(error)); }
    });
    return b;
  }));
  if (!list.children.length) list.textContent = "Your manager hasn't added anyone to the team yet.";
  show("pick");
}

$("repick").addEventListener("click", async () => {
  // memberId must be a string in the rules, so clear by re-opening the picker locally.
  state.person = { ...state.person, memberId: null };
  renderPick();
});

// ---- Rendering the schedule ----------------------------------------------------------------

function shiftFor(record, member) {
  const id = record?.shiftTier || member?.defaultShiftTier || "Regular";
  const def = state.shifts.find((s) => s.id === id) || DEFAULT_SHIFTS.find((s) => s.id === id) || DEFAULT_SHIFTS[1];
  let { start, end } = def;
  if (id === member?.defaultShiftTier && member?.customStartMinutes != null && member?.customEndMinutes != null) {
    start = member.customStartMinutes;
    end = member.customEndMinutes;
  }
  return { id, name: def.name || id, start, end };
}
const assignment = (memberId, d) => state.assignments.get(`${memberId}_${dayKey(d)}`);

function render() {
  if ($("main").hidden || !state.person?.memberId) return;
  const days = weekDays();
  const end = days[6];
  $("weekLabel").textContent = `${fmt(days[0], { month: "short", day: "numeric" })} – ${fmt(end, { month: days[0].getMonth() === end.getMonth() ? undefined : "short", day: "numeric" })}`;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", b.dataset.tab === state.tab);
  for (const t of ["week", "team", "requests"]) $(`tab-${t}`).hidden = state.tab !== t;
  const waiting = state.incoming.filter((r) => r.status === "awaitingCoworker").length;
  $("reqBadge").hidden = !waiting;
  $("reqBadge").textContent = waiting;
  renderMyWeek(days);
  renderTeam(days);
  renderRequests();
}

function renderMyWeek(days) {
  const meId = state.person.memberId;
  const me = state.members.get(meId);
  const today = startOfToday();
  $("myDays").replaceChildren(...days.map((d) => {
    const rec = assignment(meId, d);
    const mode = rec?.workMode || "None";
    const row = document.createElement("div");
    row.className = `day m-${mode}` + (d.getTime() === today.getTime() ? " today" : "");
    const date = document.createElement("div");
    date.className = "date";
    date.innerHTML = "<span></span><b></b>";
    date.firstChild.textContent = fmt(d, { weekday: "short" });
    date.lastChild.textContent = d.getDate();
    const body = document.createElement("div");
    body.className = "grow";
    const label = document.createElement("div");
    label.className = "mode";
    label.innerHTML = '<span class="dot"></span><span></span>';
    label.lastChild.textContent = rec ? (MODE_LABEL[mode] || mode) : "Not scheduled";
    const sub = document.createElement("div");
    sub.className = "sub";
    if (rec && (mode === "Office" || mode === "Remote")) {
      const s = shiftFor(rec, me);
      sub.textContent = `${s.name} shift · ${time(s.start)}–${time(s.end)}`;
    }
    if (rec?.notes) sub.textContent += (sub.textContent ? " · " : "") + rec.notes;
    body.append(label, sub);
    row.append(date, body);
    if (d >= today && mode !== "Sick" && mode !== "Off" && mode !== "PTO") {
      const b = document.createElement("button");
      b.textContent = d.getTime() === today.getTime() ? "I'm sick today" : "Sick";
      b.addEventListener("click", () => openSick(d, rec, me));
      row.append(b);
    }
    return row;
  }));
}

function renderTeam(days) {
  const table = $("teamGrid");
  const head = document.createElement("tr");
  head.append(Object.assign(document.createElement("th"), { textContent: "Team" }));
  for (const d of days) head.append(Object.assign(document.createElement("th"), { textContent: `${fmt(d, { weekday: "narrow" })} ${d.getDate()}` }));
  const rows = activeMembers().map(([id, m]) => {
    const tr = document.createElement("tr");
    if (id === state.person.memberId) tr.className = "me";
    tr.append(Object.assign(document.createElement("td"), { textContent: m.name }));
    for (const d of days) {
      const mode = assignment(id, d)?.workMode || "None";
      const td = document.createElement("td");
      const cell = document.createElement("span");
      cell.className = `cell m-${mode}`;
      cell.textContent = mode === "None" ? "–" : (MODE_SHORT[mode] || mode);
      td.append(cell);
      tr.append(td);
    }
    return tr;
  });
  table.replaceChildren(head, ...rows);
}

function requestItem(r, actions) {
  const div = document.createElement("div");
  div.className = "item req";
  const body = document.createElement("div");
  body.className = "grow";
  const title = document.createElement("div");
  const sub = document.createElement("div");
  sub.className = "sub";
  const range = (a, b) => a === b ? fmt(fromKey(a), { weekday: "short", month: "short", day: "numeric" })
    : `${fmt(fromKey(a), { month: "short", day: "numeric" })} – ${fmt(fromKey(b), { month: "short", day: "numeric" })}`;
  if (r.type === "swap") {
    const from = state.members.get(r.memberId)?.name || "Someone";
    const to = state.members.get(r.swapWithMemberId)?.name || "a coworker";
    title.textContent = r.memberId === state.person.memberId ? `Swap with ${to}` : `${from} wants to swap`;
    sub.textContent = `${range(r.startDay, r.startDay)} for ${range(r.swapDay, r.swapDay)}`;
  } else {
    title.textContent = "Time off";
    sub.textContent = range(r.startDay, r.endDay);
  }
  if (r.note) sub.textContent += ` · ${r.note}`;
  body.append(title, sub);
  if (r.type === "swap" && r.status === "awaitingCoworker" && r.memberId === state.person.memberId) {
    actions = [...actions, actionButton("Text them", () => nudgeCoworker(r.swapWithMemberId), "link")];
  }
  const status = document.createElement("span");
  status.className = `status ${r.status}`;
  status.textContent = STATUS_LABEL[r.status] || r.status;
  div.append(body, status, ...actions);
  return div;
}

function actionButton(text, fn, cls = "") {
  const b = document.createElement("button");
  b.textContent = text;
  if (cls) b.className = cls;
  b.addEventListener("click", async () => {
    b.disabled = true;
    try { await fn(); } catch (error) { toast(friendly(error)); b.disabled = false; }
  });
  return b;
}

function renderRequests() {
  const reqRef = (id) => doc(db, "teams", state.teamId, "requests", id);
  const byNewest = (a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0);
  const incoming = state.incoming.filter((r) => r.status === "awaitingCoworker").sort(byNewest);
  $("incomingTitle").hidden = !incoming.length;
  $("incoming").replaceChildren(...incoming.map((r) => requestItem(r, [
    actionButton("Accept", () => updateDoc(reqRef(r.id), { status: "pending" }), "primary"),
    actionButton("Decline", () => updateDoc(reqRef(r.id), { status: "declinedByCoworker" })),
  ])));
  const mine = [...state.mine].sort(byNewest);
  $("mine").replaceChildren(...mine.map((r) => requestItem(r,
    ["pending", "awaitingCoworker"].includes(r.status)
      ? [actionButton("Withdraw", () => updateDoc(reqRef(r.id), { status: "withdrawn" }), "link")]
      : [])));
  if (!mine.length) $("mine").textContent = "No requests yet.";
}

// ---- Actions -------------------------------------------------------------------------------

let sickTarget = null;
function openSick(d, rec, me) {
  sickTarget = { d, rec, me };
  $("sickDay").textContent = fmt(d, { weekday: "long", month: "long", day: "numeric" });
  $("sickNote").value = "";
  $("sickDialog").showModal();
}
$("sickDialog").addEventListener("close", async () => {
  if ($("sickDialog").returnValue !== "ok" || !sickTarget) return;
  const { d, rec, me } = sickTarget;
  const memberID = state.person.memberId;
  const key = dayKey(d);
  try {
    await setDoc(doc(db, "teams", state.teamId, "assignments", `${memberID}_${key}`), {
      memberID, dayKey: key, shiftTier: rec?.shiftTier || me?.defaultShiftTier || "Regular",
      workMode: "Sick", notes: $("sickNote").value.trim().slice(0, 200),
    });
    toast("Marked as sick. Feel better!");
  } catch (error) { toast(friendly(error)); }
});

function openTimeOff() {
  const t = dayKey(startOfToday());
  $("toStart").value = t; $("toEnd").value = t; $("toStart").min = t; $("toEnd").min = t; $("toNote").value = "";
  $("timeOffDialog").showModal();
}
$("toStart").addEventListener("change", () => { if ($("toEnd").value < $("toStart").value) $("toEnd").value = $("toStart").value; $("toEnd").min = $("toStart").value; });
$("timeOffDialog").addEventListener("close", async () => {
  if ($("timeOffDialog").returnValue !== "ok") return;
  try {
    await addDoc(collection(db, "teams", state.teamId, "requests"), {
      memberId: state.person.memberId, type: "timeOff", status: "pending",
      startDay: $("toStart").value, endDay: $("toEnd").value, note: $("toNote").value.trim().slice(0, 200),
      createdBy: state.user.uid, createdAt: serverTimestamp(),
    });
    state.tab = "requests";
    render();
    toast("Request sent to your manager.");
  } catch (error) { toast(friendly(error)); }
});

function openSwap() {
  const t = dayKey(startOfToday());
  $("swMine").value = t; $("swTheirs").value = t; $("swMine").min = t; $("swTheirs").min = t; $("swNote").value = "";
  const sel = $("swWith");
  sel.replaceChildren(...activeMembers().filter(([id]) => id !== state.person.memberId)
    .map(([id, m]) => Object.assign(document.createElement("option"), { value: id, textContent: m.name })));
  $("swapDialog").showModal();
}
$("swapDialog").addEventListener("close", async () => {
  if ($("swapDialog").returnValue !== "ok" || !$("swWith").value) return;
  try {
    await addDoc(collection(db, "teams", state.teamId, "requests"), {
      memberId: state.person.memberId, type: "swap", status: "awaitingCoworker",
      startDay: $("swMine").value, endDay: $("swMine").value,
      swapWithMemberId: $("swWith").value, swapDay: $("swTheirs").value,
      note: $("swNote").value.trim().slice(0, 200), createdBy: state.user.uid, createdAt: serverTimestamp(),
    });
    state.tab = "requests";
    render();
    // Without alerts on, the coworker only sees it next time they open the page.
    toast("Sent. Tap Text them to give your coworker a heads-up.");
  } catch (error) { toast(friendly(error)); }
});

$("newTimeOff").addEventListener("click", openTimeOff);
$("newSwap").addEventListener("click", openSwap);
for (const b of document.querySelectorAll(".tabs button")) {
  b.addEventListener("click", () => { state.tab = b.dataset.tab; render(); });
}
$("prevWeek").addEventListener("click", () => { state.weekOffset -= 1; listenWeek(); render(); });
$("nextWeek").addEventListener("click", () => { state.weekOffset += 1; listenWeek(); render(); });
$("leave").addEventListener("click", async () => {
  if (!confirmLeave()) return;
  const teamId = state.teamId;
  stopAll();
  await alertsOffForThisBrowser();
  try { await deleteDoc(doc(db, "teams", teamId, "people", state.user.uid)); } catch {}
  store.set(TEAM_KEY, null);
  // Leaving deletes this browser's sign-in too, so nothing about the employee is kept.
  try { await deleteUser(state.user); } catch { await signOut(auth); }
});
// The page avoids browser confirm() so it also works inside embedded web views.
function confirmLeave() {
  const b = $("leave");
  if (b.dataset.armed) return true;
  b.dataset.armed = "1";
  b.textContent = "Tap again to leave the team";
  setTimeout(() => { delete b.dataset.armed; b.textContent = "Leave this team"; }, 4000);
  return false;
}

// ---- Start ---------------------------------------------------------------------------------

onAuthStateChanged(auth, (user) => {
  state.user = user;
  const teamId = store.get(TEAM_KEY);
  if (user && teamId) enterTeam(teamId);
  else showJoin();
});

// ---- Alerts on this phone (web push) and nudging a coworker -----------------------------------

const ALERTS_DISMISSED = "shiftgrid.alertsDismissed";
const TOKEN_KEY = "shiftgrid.pushToken";
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
let alertsSupported = null;

async function renderAlertsCard() {
  const card = $("alertsCard");
  if (!vapidKey || store.get(ALERTS_DISMISSED)) { card.hidden = true; return; }
  if (alertsSupported === null) alertsSupported = await isSupported().catch(() => false);
  const tokens = state.person?.pushTokens || [];
  const permission = typeof Notification === "undefined" ? "default" : Notification.permission;
  if (permission === "granted" && tokens.length && store.get(TOKEN_KEY) && tokens.includes(store.get(TOKEN_KEY))) {
    card.hidden = true; return;
  }
  if (!alertsSupported) {
    if (isIOS && !isStandalone) {
      // iPhone and iPad only allow web alerts for pages added to the Home Screen.
      $("alertsText").textContent = "On iPhone: tap the Share button, then Add to Home Screen. Open ShiftGrid from your Home Screen, join with your invite code once more, and turn alerts on there.";
      $("alertsOn").hidden = true;
      card.hidden = false;
    } else {
      card.hidden = true;
    }
    return;
  }
  if (permission === "denied") {
    $("alertsText").textContent = "Alerts are blocked for this page. Allow notifications for this site in your browser settings to get them.";
    $("alertsOn").hidden = true;
  } else {
    $("alertsOn").hidden = false;
  }
  card.hidden = false;
}

async function turnOnAlerts() {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") { renderAlertsCard(); return; }
  const registration = await navigator.serviceWorker.register("firebase-messaging-sw.js");
  const token = await getToken(getMessaging(app), { vapidKey, serviceWorkerRegistration: registration });
  if (!token) throw new Error("no-token");
  const ref = doc(db, "teams", state.teamId, "people", state.user.uid);
  const others = (state.person.pushTokens || []).filter((t) => t !== token).slice(-4);
  await updateDoc(ref, { pushTokens: [...others, token] });
  store.set(TOKEN_KEY, token);
  toast("Alerts are on for this phone.");
}

async function alertsOffForThisBrowser() {
  const token = store.get(TOKEN_KEY);
  if (!token) return;
  store.set(TOKEN_KEY, null);
  try { await deleteToken(getMessaging(app)); } catch {}
}

$("alertsOn").addEventListener("click", async () => {
  const b = $("alertsOn");
  b.disabled = true;
  try { await turnOnAlerts(); } catch (error) { toast("Couldn't turn on alerts. Try again in a moment."); console.warn(error); }
  b.disabled = false;
  renderAlertsCard();
});
$("alertsDismiss").addEventListener("click", () => { store.set(ALERTS_DISMISSED, "1"); $("alertsCard").hidden = true; });

/** Opens the phone's share sheet (or Messages) so the employee can tell the coworker themselves. */
async function nudgeCoworker(memberId) {
  const name = state.members.get(memberId)?.name?.split(/\s+/)[0] || "";
  const text = `Hi${name ? " " + name : ""}, I sent you a shift swap request in ShiftGrid. Can you take a look? ${location.origin}/shiftgrid/team/`;
  if (navigator.share) {
    try { await navigator.share({ text }); } catch {}
  } else {
    location.href = `sms:?&body=${encodeURIComponent(text)}`;
  }
}
