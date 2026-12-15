// Crew app: sign up / sign in, New gigs, Your gigs, Alerts, swaps, notifications.
const S = { session: null, me: null, tab: "new", authMode: "signup", gigs: [], recent: [], reported: new Set(), rate: {}, assigns: [], fill: {}, avail: new Set(), swaps: [], people: [], notes: [], swapFor: null, open: new Set(), shut: new Set(), mate: null, team: {}, pushOn: false, busy: false };
const root = $("#root");
let channel;

const LS_TAB = "crew_tab";
try { S.tab = localStorage.getItem(LS_TAB) || "new"; } catch {}

registerSW();
init();

async function init() {
  const { data } = await sb.auth.getSession();
  S.session = data.session;
  sb.auth.onAuthStateChange((_e, session) => {
    const changed = (session && session.user.id) !== (S.session && S.session.user.id);
    S.session = session;
    if (changed) boot();
  });
  boot();
}

async function boot() {
  if (channel) { sb.removeChannel(channel); channel = null; }
  if (!S.session) return renderAuth();
  const { data: me } = await sb.from("profiles").select("*").eq("id", S.session.user.id).single();
  S.me = me;
  if (!me) return renderAuth("We couldn't find your crew profile. Try signing up again.");
  if (me.status === "pending") { S.hist = []; S.credits = []; return renderPending(); }
  if (me.status === "inactive" || me.status === "removed") return renderInactive(me.status === "removed");
  S.pushOn = await pushIsOn();
  await Promise.all([load(), loadProfile()]);
  try { if (!localStorage.getItem("crew_profile_seen_" + me.id)) { S.tab = "profile"; localStorage.setItem("crew_profile_seen_" + me.id, "1"); } } catch {}
  render();
  channel = sb.channel("crew")
    .on("postgres_changes", { event: "*", schema: "public", table: "gigs" }, reload)
    .on("postgres_changes", { event: "*", schema: "public", table: "assignments" }, reload)
    .on("postgres_changes", { event: "*", schema: "public", table: "swap_requests" }, reload)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${me.id}` }, (p) => { toast(p.new.title, p.new.body); reload(); })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${me.id}` }, boot)
    .subscribe();
}

let reloadT;
function reload() { clearTimeout(reloadT); reloadT = setTimeout(async () => { await load(); render(); }, 250); }
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.me && S.me.status === "approved") reload(); });

async function load() {
  const uid = S.me.id;
  const weekAgo = (() => { const d = new Date(); d.setDate(d.getDate() - 7); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
  const [g, a, f, v, s, p, n, rg, rp] = await Promise.all([
    sb.from("gigs").select("*").eq("status", "open").gte("gig_date", todayISO()).order("gig_date").order("setup_time"),
    sb.from("assignments").select("gig_id,user_id,checked_in_at"),
    sb.rpc("gig_fill"),
    sb.from("availability").select("gig_id").eq("user_id", uid),
    sb.from("swap_requests").select("*").eq("status", "pending"),
    sb.from("profiles").select("id,full_name,status,role,avatar_url,transport,bio,created_at").eq("status", "approved").order("full_name"),
    sb.from("notifications").select("*").eq("user_id", uid).order("created_at", { ascending: false }).limit(60),
    sb.from("gigs").select("*").eq("status", "open").gte("gig_date", weekAgo).lte("gig_date", todayISO()).order("gig_date"),
    sb.from("gig_reports").select("gig_id").eq("user_id", uid),
  ]);
  S.recent = rg.data || [];
  S.reported = new Set((rp.data || []).map((x) => x.gig_id));
  S.gigs = g.data || [];
  S.assigns = a.data || []; // only rows for gigs you're on (database rule)
  S.fill = Object.fromEntries((f.data || []).map((x) => [x.gig_id, x.filled]));
  S.avail = new Set((v.data || []).map((x) => x.gig_id));
  S.swaps = s.data || [];
  S.people = p.data || [];
  S.notes = n.data || [];
}

const nameOf = (id) => (S.people.find((p) => p.id === id) || {}).full_name || "Crew member";
const crewOn = (gid) => S.assigns.filter((a) => a.gig_id === gid).map((a) => a.user_id);
const filled = (gid) => S.fill[gid] || 0;

// ───────── Screens ─────────
function renderAuth(msg) {
  const up = S.authMode === "signup";
  root.innerHTML = `<form class="hero" id="authForm" novalidate>
    <h1>${up ? "Join the<br>shucking crew" : "Welcome<br>back"}</h1>
    <p style="color:var(--soft);margin:0 0 6px">${up ? "Sign up once. After that, one tap tells Rutvik you're free for a gig." : "Sign in to see new gigs and your bookings."}</p>
    ${installBanner().replace('class="banner"', 'class="banner onhero"')}
    ${up ? `<label>Full name<input name="full_name" autocomplete="name" required></label>
    <label>Mobile<input name="phone" type="tel" autocomplete="tel" required></label>` : ""}
    <label>Email<input name="email" type="email" autocomplete="email" required></label>
    <label>Password<input name="password" type="password" autocomplete="${up ? "new-password" : "current-password"}" minlength="8" required></label>
    <div class="err" id="authErr">${esc(msg || "")}</div>
    <div style="flex:1"></div>
    <button class="btn y full" type="submit">${up ? "Join the crew" : "Sign in"}</button>
    <div class="row" style="justify-content:center">
      <button type="button" class="linkbtn" id="swapMode">${up ? "Already on the crew? Sign in" : "New here? Sign up"}</button>
      ${up ? "" : `<button type="button" class="linkbtn" id="forgot">Forgot password</button>`}
    </div>
  </form>`;
  bindInstall(root);
  $("#swapMode").onclick = () => { S.authMode = up ? "signin" : "signup"; renderAuth(); };
  if (!up) $("#forgot").onclick = async () => {
    const email = $("[name=email]").value.trim();
    if (!email) return ($("#authErr").textContent = "Type your email above first.");
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    $("#authErr").textContent = error ? error.message : "Check your email for a reset link.";
  };
  $("#authForm").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const err = $("#authErr");
    if (up && (!f.full_name.trim() || !f.phone.trim())) return (err.textContent = "Add your name and mobile.");
    if (!f.email || (f.password || "").length < 8) return (err.textContent = "Use your email and a password of at least 8 characters.");
    e.target.querySelector("[type=submit]").disabled = true;
    const res = up
      ? await sb.auth.signUp({ email: f.email.trim(), password: f.password, options: { data: { full_name: f.full_name.trim(), phone: f.phone.trim() } } })
      : await sb.auth.signInWithPassword({ email: f.email.trim(), password: f.password });
    e.target.querySelector("[type=submit]").disabled = false;
    if (res.error) return (err.textContent = res.error.message);
    if (up) { S.tab = "profile"; try { localStorage.setItem(LS_TAB, "profile"); } catch {} }
    if (up && !res.data.session) err.textContent = "Check your email to confirm your address, then sign in.";
  };
}

function renderPending() {
  root.innerHTML = `<header class="top"><div><div class="muted" style="font-size:13px">Welcome to the crew</div><h1>Your profile</h1></div></header>
    <div class="banner"><b>You're on the list</b><span>Rutvik will approve your account, then gigs show up here. Meanwhile, set up your profile.</span></div>
    ${installBanner()}
    <main class="list">${profileBody()}</main>`;
  bindProfile(root); bindInstall(root);
  if (!channel) channel = sb.channel("pending").on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${S.me.id}` }, (p) => { if (p.new.status !== "pending") { S.tab = "profile"; boot(); } }).subscribe();
}

function renderInactive(removed) {
  root.innerHTML = `<div class="hero"><h1>${removed ? "No longer on the crew" : "Account paused"}</h1><p style="color:var(--soft)">${removed ? "This account has been taken off the Wandering Shuckers crew." : "Your crew account isn't active right now."} Reach out to Rutvik if that's a mistake.</p><div style="flex:1"></div><button class="btn ghost-l full" id="out">Sign out</button></div>`;
  $("#out").onclick = () => sb.auth.signOut();
}

function render() {
  const uid = S.me.id;
  const mine = S.gigs.filter((g) => crewOn(g.id).includes(uid));
  const open = S.gigs.filter((g) => !crewOn(g.id).includes(uid) && filled(g.id) < g.shuckers_needed);
  const unread = S.notes.filter((n) => !n.read).length;
  const titles = { profile: "Profile", new: "New gigs", mine: "Your gigs", alerts: "Alerts", team: "The team" };
  let body = "";
  if (S.tab === "new") body = open.length ? open.map(newCard).join("") : `<div class="empty">No open gigs right now. You'll get a notification when one is posted.</div>`;
  const recaps = S.recent.filter((g) => crewOn(g.id).includes(uid) && !S.reported.has(g.id) && ended(g));
  if (S.tab === "mine") body = recaps.map(recapCard).join("") + (mine.length ? mine.filter((g) => !ended(g)).map(mineCard).join("") : recaps.length ? "" : `<div class="empty">Nothing booked yet. Gigs you're assigned to show up here.</div>`);
  if (S.tab === "profile") body = profileBody();
  if (S.tab === "team") body = S.mate ? mateView(S.mate) : teamGrid();
  if (S.tab === "alerts") body = S.notes.length ? S.notes.map(noteCard).join("") : `<div class="empty">No alerts yet.</div>`;
  root.innerHTML = `
    <header class="top"><div>${S.tab === "team" ? `<button class="back" id="back">‹ ${S.mate ? "The team" : "Your profile"}</button>` : `<div class="muted" style="font-size:13px">Hey ${esc(S.me.full_name.split(" ")[0])}</div>`}<h1>${S.tab === "team" && S.mate ? "Crew" : titles[S.tab]}</h1></div>
      <div class="row"><span class="pill" style="background:var(--ink);color:var(--y);border:0">${mine.filter((g) => !ended(g)).length} booked</span>
      <button class="iconbtn avbtn" id="menu" aria-label="Your profile">${S.me.avatar_url ? avatar(S.me, 40) : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>`}</button></div></header>
    ${pushBanner()}
    <main class="list">${body}</main>
    <nav class="tabs">${["profile", "new", "mine", "alerts"].map((k) => `<button data-tab="${k}" ${S.tab === k ? 'aria-current="page"' : ""}>${titles[k]}${k === "alerts" && unread ? `<span class="dot">${unread}</span>` : ""}</button>`).join("")}</nav>`;
  root.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; S.mate = null; try { localStorage.setItem(LS_TAB, S.tab); } catch {} S.swapFor = null; render(); scrollTo(0, 0); if (S.tab === "alerts") markRead(); if (S.tab === "profile") loadProfile().then(() => S.tab === "profile" && render()); }));
  root.querySelectorAll("[data-avail]").forEach((b) => (b.onclick = () => toggleAvail(+b.dataset.avail)));
  root.querySelectorAll("[data-star]").forEach((b) => (b.onclick = () => {
    const [gid, n] = b.dataset.star.split(":").map(Number); S.rate[gid] = n;
    const card = b.closest("[data-recap]");
    card.querySelectorAll("[data-star]").forEach((x, i) => { x.classList.toggle("on", i < n); x.setAttribute("aria-checked", String(i + 1 === n)); });
    card.querySelector("[data-sendrecap]").disabled = false;
  }));
  root.querySelectorAll("[data-sendrecap]").forEach((b) => (b.onclick = () => sendRecap(+b.dataset.sendrecap, b)));
  root.querySelectorAll("[data-checkin]").forEach((b) => (b.onclick = () => checkIn(+b.dataset.checkin, b)));
  root.querySelectorAll("[data-swap]").forEach((b) => (b.onclick = () => { S.swapFor = +b.dataset.swap; render(); }));
  root.querySelectorAll("[data-swapcancel]").forEach((b) => (b.onclick = () => cancelSwap(+b.dataset.swapcancel)));
  root.querySelectorAll("[data-closepick]").forEach((b) => (b.onclick = () => { S.swapFor = null; render(); }));
  root.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => requestSwap(S.swapFor, b.dataset.pick, b.dataset.name)));
  root.querySelectorAll("[data-ics]").forEach((b) => (b.onclick = () => downloadIcs(S.gigs.find((g) => g.id === +b.dataset.ics))));
  root.querySelectorAll("details[data-g]").forEach((d) => d.addEventListener("toggle", () => { const id = +d.dataset.g; if (d.open) { S.open.add(id); S.shut.delete(id); } else { S.open.delete(id); S.shut.add(id); } }));
  root.querySelectorAll("details[data-sec]").forEach((d) => d.addEventListener("toggle", () => { S.secs = S.secs || {}; S.secs[d.dataset.sec] = d.open; }));
  root.querySelectorAll("[data-team]").forEach((b) => (b.onclick = () => openTeam()));
  root.querySelectorAll("[data-mate]").forEach((b) => (b.onclick = () => { S.mate = b.dataset.mate; render(); scrollTo(0, 0); }));
  const bk = $("#back"); if (bk) bk.onclick = () => { if (S.mate) S.mate = null; else S.tab = "profile"; render(); scrollTo(0, 0); };
  $("#menu").onclick = () => { S.tab = "profile"; S.mate = null; try { localStorage.setItem(LS_TAB, S.tab); } catch {} render(); scrollTo(0, 0); };
  bindProfile(root);
  const pb = $("#pushOn"); if (pb) pb.onclick = turnOnPush;
  bindInstall(root);
  if (S.tab === "alerts" && unread) markRead();
}

const shareIcon = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px" aria-label="Share"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>`;
// "Put the app on your Home Screen": one tap on Android, three quick steps on iPhone (Apple doesn't allow one tap).
function installBanner() {
  if (isStandalone()) return "";
  if (installPrompt) return `<div class="banner"><b>Put Shuck Crew on your Home Screen</b><span>It opens like an app and gets gig alerts.</span><button type="button" class="btn sm" data-install>Install the app</button></div>`;
  if (isIOS()) return `<div class="banner"><b>Put Shuck Crew on your Home Screen</b><ol class="steps"><li>Tap ${shareIcon} <b>Share</b> at the bottom of Safari</li><li>Scroll down, tap <b>Add to Home Screen</b>, then <b>Add</b></li><li>Open Shuck Crew from your Home Screen and turn on notifications</li></ol></div>`;
  return "";
}
function bindInstall(scope) {
  scope.querySelectorAll("[data-install]").forEach((b) => (b.onclick = async () => { if (await promptInstall()) toast("Installed", "Open Shuck Crew from your Home Screen."); }));
}
document.addEventListener("installready", () => { if (S.me && S.me.status === "approved") render(); else if (!S.session) renderAuth(); });

function pushBanner() {
  if (S.pushOn) return "";
  const ib = installBanner(); if (ib) return ib;
  if (!pushSupported()) return "";
  if (Notification.permission === "denied") return `<div class="banner"><b>Notifications are blocked</b><span>Turn them on for this app in your phone's settings so you don't miss gigs.</span></div>`;
  return `<div class="banner"><b>Don't miss a gig</b><span>Turn on notifications for new gigs and reminders.</span><button class="btn sm" id="pushOn">Turn on notifications</button></div>`;
}

function timesBlock(g) {
  return `<div class="times"><div><small>Setup</small><b>${t12(g.setup_time)}</b></div><div><small>Service</small><b>${t12(g.service_start)}</b></div><div><small>Ends</small><b>${t12(g.service_end)}</b></div></div>`;
}
function facts(g) {
  const bits = [g.oysters ? `${g.oysters} oysters` : "", `${g.shuckers_needed} ${g.shuckers_needed === 1 ? "shucker" : "shuckers"}`].filter(Boolean);
  return `<div style="font-size:14px">${esc(bits.join(" · "))}</div>${g.details ? `<div style="font-size:14px;white-space:pre-line">${esc(g.details)}</div>` : ""}`;
}

// Collapsed gig bar: date, time and town. Tap to open the full details.
const isOpen = (g, dflt) => S.open.has(g.id) || (dflt && !S.shut.has(g.id));
function gigSummary(g, badge) {
  const when = g.setup_time ? `${t12(g.setup_time)} setup` : g.service_start ? t12(g.service_start) : "Time TBD";
  return `<summary><span class="sumtxt"><b>${day(g.gig_date)}</b><span>${esc(when)} · ${esc(cityOf(g.venue) || "Place TBD")}</span></span>${badge || ""}<span class="chev" aria-hidden="true"></span></summary>`;
}

function newCard(g) {
  const left = g.shuckers_needed - filled(g.id), on = S.avail.has(g.id);
  return `<details class="card gig" data-g="${g.id}" ${isOpen(g) ? "open" : ""}>
    ${gigSummary(g, on ? `<span class="pill in">You're in</span>` : `<span class="pill">${left} ${left === 1 ? "spot" : "spots"} left</span>`)}
    <div class="gbody">
    <div class="title">${esc(g.client)}</div>
    <a class="muted" style="font-size:14px" href="${mapsUrl(g.venue)}" target="_blank" rel="noopener">${esc(g.venue)}</a>
    ${timesBlock(g)}${facts(g)}
    ${on ? `<button class="btn sea full" data-avail="${g.id}">You're on the list · tap to undo</button>` : `<button class="btn full" data-avail="${g.id}">I'm available</button>`}
    </div>
  </details>`;
}

// A gig counts as done one hour after service ends (phone's clock; crew are in New York).
const ended = (g) => new Date(`${g.gig_date}T${g.service_end}`).getTime() + 3600e3 <= Date.now();

function recapCard(g) {
  const r = S.rate[g.id] || 0;
  return `<article class="card recap" data-recap="${g.id}">
    <div><div class="kick">${day(g.gig_date)} · after the gig</div><div class="title">How did ${esc(g.client)} go?</div></div>
    <div class="stars" role="radiogroup" aria-label="Rate the gig">${[1, 2, 3, 4, 5].map((n) => `<button type="button" role="radio" aria-checked="${n === r}" aria-label="${n} star${n > 1 ? "s" : ""}" data-star="${g.id}:${n}" class="${n <= r ? "on" : ""}">★</button>`).join("")}</div>
    <label>About how many oysters did you shuck?<input type="number" inputmode="numeric" min="0" max="100000" name="oysters" placeholder="e.g. 300"></label>
    <label>Anything Rutvik should know? <span class="muted" style="font-weight:400">(optional)</span><textarea name="note" placeholder="Ran short on ice, great client, venue tips…"></textarea></label>
    <button class="btn full" data-sendrecap="${g.id}" ${r ? "" : "disabled"}>Send recap</button>
  </article>`;
}

function checkInUI(g) {
  if (g.gig_date !== todayISO()) return "";
  const mine = S.assigns.find((a) => a.gig_id === g.id && a.user_id === S.me.id);
  if (mine && mine.checked_in_at) return `<div class="checked">✓ Checked in at ${new Date(mine.checked_in_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div>`;
  return `<button class="btn y full" data-checkin="${g.id}">I'm here · check in</button>`;
}

function mineCard(g) {
  const uid = S.me.id, mateIds = crewOn(g.id).filter((id) => id !== uid), mates = mateIds.map(nameOf);
  const sw = S.swaps.find((s) => s.gig_id === g.id && s.from_user === uid);
  const options = S.people.filter((p) => p.role === "crew" && !crewOn(g.id).includes(p.id));
  let swapUI = "";
  if (sw) swapUI = `<div style="background:var(--ink2);border-radius:12px;padding:10px 12px;font-size:14px">Swap with ${esc(nameOf(sw.to_user))} is waiting for Rutvik's OK. <button class="linkbtn" style="padding:0;color:var(--y)" data-swapcancel="${sw.id}">Cancel request</button></div>`;
  else if (S.swapFor === g.id) swapUI = `<div style="display:flex;flex-direction:column;gap:8px"><div style="font-size:14px;color:var(--soft)">Who can take your spot? Rutvik approves every swap.</div>
      <div class="row">${options.length ? options.map((p) => `<button class="btn y sm" data-pick="${p.id}" data-name="${esc(p.full_name)}">${esc(p.full_name)}</button>`).join("") : `<span style="color:var(--soft)">No one else is on the crew list yet.</span>`}</div>
      <button class="linkbtn" style="align-self:flex-start;color:var(--y)" data-closepick>Never mind</button></div>`;
  else swapUI = `<button class="btn ghost-l full" data-swap="${g.id}">Request a swap</button>`;
  const today = g.gig_date === todayISO();
  return `<details class="card dark gig" data-g="${g.id}" ${isOpen(g, today || S.swapFor === g.id || !!sw) ? "open" : ""}>
    ${gigSummary(g, today ? `<span class="pill now">Today</span>` : "")}
    <div class="gbody">
    <div class="title">${esc(g.client)}</div>
    <a href="${mapsUrl(g.venue)}" target="_blank" rel="noopener" style="font-size:14px">${esc(g.venue)}</a>
    ${timesBlock(g)}${facts(g)}
    ${g.onsite_contact ? `<div style="font-size:14px">On-site contact: ${esc(g.onsite_contact)}</div>` : ""}
    <div style="font-size:14px">Working with: ${mateIds.length ? `<span class="mates">${mateIds.map((id) => `<span class="mate">${avatar(S.people.find((p) => p.id === id) || { full_name: nameOf(id) }, 26)}<b>${esc(nameOf(id))}</b></span>`).join("")}</span>` : `<b style="color:var(--y)">just you</b>`}</div>
    ${checkInUI(g)}
    <div class="row"><a class="btn sm y" style="text-decoration:none" href="${mapsUrl(g.venue)}" target="_blank" rel="noopener">Directions</a><button class="btn sm ghost-l" data-ics="${g.id}">Add to calendar</button></div>
    ${swapUI}
    </div>
  </details>`;
}

function noteCard(n) {
  return `<article class="card" style="gap:2px;${n.read ? "" : "border-color:var(--y);background:var(--ok)"}"><div class="row between"><b style="font-size:15px">${esc(n.title)}</b><span class="muted" style="font-size:12px">${ago(n.created_at)}</span></div><div class="muted" style="font-size:14px">${esc(n.body)}</div></article>`;
}

// ───────── Actions ─────────
async function toggleAvail(gid) {
  if (S.busy) return; S.busy = true;
  const on = S.avail.has(gid);
  on ? S.avail.delete(gid) : S.avail.add(gid); render();
  const { error } = on
    ? await sb.from("availability").delete().eq("gig_id", gid).eq("user_id", S.me.id)
    : await sb.from("availability").insert({ gig_id: gid, user_id: S.me.id });
  S.busy = false;
  if (error) { on ? S.avail.add(gid) : S.avail.delete(gid); render(); return toast("Didn't save", error.message); }
  toast(on ? "Taken off the list" : "Rutvik can see you're free", on ? "" : "You'll get a notification if you're booked.");
}

async function sendRecap(gid, btn) {
  const card = btn.closest("[data-recap]");
  const oy = card.querySelector("[name=oysters]").value.trim();
  const row = { gig_id: gid, user_id: S.me.id, rating: S.rate[gid], oysters: oy === "" ? null : Math.max(0, Math.round(+oy) || 0), note: card.querySelector("[name=note]").value.trim() };
  btn.disabled = true;
  const { error } = await sb.from("gig_reports").insert(row);
  if (error) { btn.disabled = false; return toast("Didn't send", error.message); }
  S.reported.add(gid); render(); toast("Thanks!", "Rutvik got your recap.");
}

async function checkIn(gid, btn) {
  btn.disabled = true;
  const { data, error } = await sb.rpc("check_in", { p_gig: gid });
  if (error) { btn.disabled = false; return toast("Didn't check in", error.message); }
  const mine = S.assigns.find((a) => a.gig_id === gid && a.user_id === S.me.id);
  if (mine) mine.checked_in_at = data;
  render(); toast("You're checked in", "Rutvik can see you've arrived.");
}

async function requestSwap(gid, to, name) {
  const { error } = await sb.rpc("request_swap", { p_gig: gid, p_to: to });
  if (error) return toast("Swap not sent", error.message);
  S.swapFor = null; toast("Swap requested", `${name} and Rutvik have been notified.`); reload();
}
async function cancelSwap(id) {
  const { error } = await sb.rpc("cancel_swap", { p_id: id });
  if (error) return toast("Couldn't cancel", error.message);
  reload();
}
async function markRead() {
  const ids = S.notes.filter((n) => !n.read).map((n) => n.id);
  if (!ids.length) return;
  await sb.from("notifications").update({ read: true }).in("id", ids);
  setTimeout(() => { S.notes.forEach((n) => (n.read = true)); if (S.tab !== "alerts") render(); }, 1500);
}
async function turnOnPush() {
  try { await enablePush(S.me.id); S.pushOn = true; render(); toast("Notifications on", "You'll hear about new gigs and reminders."); }
  catch (e) { toast("Notifications not on", e.message); }
}

function downloadIcs(g) {
  const dt = (d, t) => d.replace(/-/g, "") + "T" + t.slice(0, 5).replace(":", "") + "00";
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Wandering Shuckers//Crew//EN", "BEGIN:VEVENT",
    `UID:gig-${g.id}@shuck-crew`, ...(g.setup_time && g.service_end
      ? [`DTSTART;TZID=America/New_York:${dt(g.gig_date, g.setup_time)}`, `DTEND;TZID=America/New_York:${dt(g.gig_date, g.service_end)}`]
      : [`DTSTART;VALUE=DATE:${g.gig_date.replace(/-/g, "")}`]),
    `SUMMARY:Shucking: ${g.client}`, `LOCATION:${g.venue.replace(/[,;]/g, "\\$&")}`,
    `DESCRIPTION:Setup ${t12(g.setup_time)}\\, service ${t12(g.service_start)}-${t12(g.service_end)}. ${(g.details || "").replace(/\n/g, "\\n").replace(/[,;]/g, "\\$&")}`,
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
  a.download = `shuck-${g.gig_date}.ics`; a.click();
}

const initials = (n) => (n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");
const avatar = (p, size = 44) => p && p.avatar_url
  ? `<img class="av" src="${esc(p.avatar_url)}" alt="" width="${size}" height="${size}" style="width:${size}px;height:${size}px">`
  : `<span class="av" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px">${esc(initials(p && p.full_name))}</span>`;
const usd = (n) => "$" + (+n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });

// Shrink a photo to a 512px square JPEG before upload.
async function squareJpeg(file) {
  const img = await createImageBitmap(file);
  const s = Math.min(img.width, img.height), c = document.createElement("canvas");
  c.width = c.height = 512;
  c.getContext("2d").drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 512, 512);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.85));
}
async function uploadAvatar(file) {
  const blob = await squareJpeg(file);
  const path = `${S.me.id}/avatar.jpg`;
  const up = await sb.storage.from("avatars").upload(path, blob, { upsert: true, contentType: "image/jpeg", cacheControl: "60" });
  if (up.error) throw up.error;
  const url = sb.storage.from("avatars").getPublicUrl(path).data.publicUrl + "?v=" + Date.now();
  const { error } = await sb.from("profiles").update({ avatar_url: url }).eq("id", S.me.id);
  if (error) throw error;
  S.me.avatar_url = url;
}

// ───────── Profile (a tab of its own; also the first screen after sign-up) ─────────
async function loadProfile() {
  const [h, c] = await Promise.all([sb.rpc("my_history"), sb.from("crew_credits").select("*").eq("user_id", S.me.id).order("created_at", { ascending: false })]);
  S.hist = h.data || []; S.credits = c.data || [];
}

function profileBody() {
  const hist = S.hist || [], credits = S.credits || [];
  const year = todayISO().slice(0, 4);
  const earnedYear = hist.filter((g) => g.gig_date.slice(0, 4) === year).reduce((n, g) => n + (+g.amount || 0), 0) + credits.filter((x) => x.created_at.slice(0, 4) === year).reduce((n, x) => n + +x.amount, 0);
  const owed = hist.filter((g) => !g.paid_at).reduce((n, g) => n + (+g.amount || 0), 0) + credits.filter((x) => !x.paid_at).reduce((n, x) => n + +x.amount, 0);
  const oysters = hist.reduce((n, g) => n + (g.oysters || 0), 0);
  const since = S.me.created_at ? new Date(S.me.created_at).toLocaleDateString([], { month: "long", year: "numeric" }) : "";
  const fresh = !S.me.avatar_url || !S.me.transport;
  const ok = S.me.status === "approved";
  const sec = (key, title, inner, dflt, sub) => `<details class="sec" data-sec="${key}" ${(S.secs && key in S.secs ? S.secs[key] : dflt) ? "open" : ""}><summary><span class="sumtxt"><b>${title}</b>${sub ? `<span>${sub}</span>` : ""}</span><span class="chev" aria-hidden="true"></span></summary><div class="sbody">${inner}</div></details>`;
  return `<form class="profile" id="pf">
    ${fresh ? `<div class="banner" style="margin:0"><b>Set up your profile</b><span>Add a photo so the crew knows who's who, and tell Rutvik how you get to gigs.</span></div>` : ""}
    <div class="phead">
      <label class="avpick" title="Change photo">${avatar(S.me, 84)}<span class="cam">${S.me.avatar_url ? "Edit" : "Add photo"}</span><input type="file" accept="image/*" id="pPhoto" hidden></label>
      <div><h2 style="font-size:28px">${esc(S.me.full_name || "Your profile")}</h2><div class="muted" style="font-size:13px">${since ? `Shucking with us since ${esc(since)}` : ""}</div></div>
    </div>
    ${S.me.status === "approved" ? `<div class="stats">
      <div><b>${hist.length}</b><span>Gigs worked</span></div>
      <div><b>${oysters ? oysters.toLocaleString() : "—"}</b><span>Oysters shucked</span></div>
      <div><b>${usd(earnedYear)}</b><span>Earned in ${year}</span></div>
      <div><b>${usd(owed)}</b><span>Not yet paid</span></div>
    </div>` : ""}
    ${ok ? `<button type="button" class="btn sea teambtn" data-team>${teamFaces()}<span>Check out the team</span></button>` : ""}
    ${sec("details", "Your details", `
      <label>Full name<input name="full_name" value="${esc(S.me.full_name)}" required></label>
      <label>Mobile<input name="phone" type="tel" value="${esc(S.me.phone)}"></label>
      <label>How do you get to gigs?<select name="transport">${["", "I drive", "Public transport", "Either"].map((v) => `<option value="${v}" ${S.me.transport === v ? "selected" : ""}>${v || "Choose…"}</option>`).join("")}</select></label>
      <label>About you <span class="muted" style="font-weight:400">(optional)</span><textarea name="bio" placeholder="Years shucking, favorite oysters, events you've worked…">${esc(S.me.bio || "")}</textarea></label>
      <div class="muted" style="font-size:13px">Signed in as ${esc(S.me.email)}. Your teammates see your photo, name, how you get to gigs and your About you. Never your number, email or pay.</div>
      <button class="btn y" type="submit">Save profile</button>`, fresh || !ok, "Photo, name, transport, about you")}
    ${ok ? sec("history", "Gig history", hist.length ? hist.map((g) => `<div class="hrow"><div><b>${esc(g.client)}</b><small>${esc(day(g.gig_date))}${g.oysters ? ` · ${g.oysters.toLocaleString()} oysters` : ""}${g.rating ? ` · ${"★".repeat(g.rating)}` : ""}</small></div><div class="amt">${g.amount != null ? usd(g.amount) : "—"}<small class="${g.paid_at ? "ok" : ""}">${g.amount == null ? "Pay pending" : g.paid_at ? "Paid" : "Owed"}</small></div></div>`).join("") : `<div class="muted" style="font-size:14px">Your finished gigs will show up here.</div>`, false, `${hist.length} ${hist.length === 1 ? "gig" : "gigs"}`) : ""}
    ${ok && credits.length ? sec("credits", "Referral commissions", credits.map((x) => `<div class="hrow"><div><b>${esc(x.note || "Referral")}</b><small>${new Date(x.created_at).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}</small></div><div class="amt">${usd(x.amount)}<small class="${x.paid_at ? "ok" : ""}">${x.paid_at ? "Paid" : "Owed"}</small></div></div>`).join(""), false, `${credits.length} ${credits.length === 1 ? "referral" : "referrals"}`) : ""}
    ${ok ? sec("notify", "Notifications", `
      <div class="muted" style="font-size:14px">This phone: <b style="color:var(--ink)">${S.pushOn ? "on" : "off"}</b></div>
      ${S.pushOn ? "" : `<button type="button" class="btn sea" id="sPush">Turn on notifications</button>`}
      <fieldset class="prefs"><legend>Notify me about</legend>
        <label class="pref"><span><b>New gigs</b><small>When Rutvik posts a gig</small></span><input type="checkbox" name="notify_new_gigs" ${S.me.notify_new_gigs !== false ? "checked" : ""}></label>
        <label class="pref"><span><b>Monday rundown</b><small>Your gigs for the week, Monday 8 AM</small></span><input type="checkbox" name="notify_weekly" ${S.me.notify_weekly !== false ? "checked" : ""}></label>
        <label class="pref"><span><b>24 hours before</b><small>Confirmation the day before each gig</small></span><input type="checkbox" name="notify_day" ${S.me.notify_day !== false ? "checked" : ""}></label>
        <small class="muted">Being booked, swaps and changes to your gigs always notify you.</small>
      </fieldset>
      <button class="btn y" type="submit">Save</button>`, false, S.pushOn ? "On for this phone" : "Off for this phone") : ""}
    ${S.me.role === "admin" ? `<a class="btn ghost" style="text-align:center;text-decoration:none" href="admin.html">Open the backend</a>` : ""}
    <button type="button" class="btn ghost" id="sOut">Sign out</button>
  </form>`;
}

function bindProfile(scope) {
  const f = $("#pf", scope); if (!f) return;
  $("#sOut", scope).onclick = () => sb.auth.signOut();
  const sp = $("#sPush", scope); if (sp) sp.onclick = turnOnPush;
  $("#pPhoto", scope).onchange = async (e) => {
    const file = e.target.files && e.target.files[0]; if (!file) return;
    const pick = $(".avpick", scope); pick.classList.add("busy");
    try { await uploadAvatar(file); toast("Photo saved", "Looking good."); }
    catch (err) { toast("Photo didn't upload", err.message || String(err)); }
    pick.classList.remove("busy"); rerender();
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    const upd = { full_name: d.full_name.trim(), phone: d.phone.trim(), transport: d.transport || "", bio: (d.bio || "").trim() };
    if (S.me.status === "approved") Object.assign(upd, { notify_new_gigs: "notify_new_gigs" in d, notify_weekly: "notify_weekly" in d, notify_day: "notify_day" in d });
    const { error } = await sb.from("profiles").update(upd).eq("id", S.me.id);
    if (error) return toast("Didn't save", error.message);
    Object.assign(S.me, upd); toast("Profile saved", S.me.status === "approved" ? "" : "Rutvik will approve you soon."); rerender();
  };
}
const rerender = () => (S.me.status === "pending" ? renderPending() : render());

// ───────── The team (view only) ─────────
const team = () => [...S.people].sort((a, b) => (a.role === "admin") - (b.role === "admin") || (a.full_name || "").localeCompare(b.full_name || ""));
function teamFaces() {
  const t = team().filter((p) => p.id !== S.me.id).slice(0, 3);
  return t.length ? `<span class="faces">${t.map((p) => avatar(p, 28)).join("")}</span>` : "";
}
async function openTeam() {
  S.tab = "team"; S.mate = null; render(); scrollTo(0, 0);
  const { data } = await sb.rpc("team_stats");
  S.team = Object.fromEntries((data || []).map((x) => [x.user_id, x]));
  if (S.tab === "team") render();
}
function teamGrid() {
  const t = team();
  return `<p class="muted" style="margin:0 4px">${t.length} on the crew. Tap anyone to see their profile.</p>
    <div class="teamgrid">${t.map((p) => `<button class="tm" data-mate="${p.id}">${avatar(p, 84)}<b>${esc(p.full_name || "Crew member")}</b>${p.id === S.me.id ? "<small>You</small>" : p.role === "admin" ? "<small>Owner</small>" : ""}</button>`).join("")}</div>`;
}
function mateView(id) {
  const p = S.people.find((x) => x.id === id); if (!p) return `<div class="empty">That profile isn't available.</div>`;
  const st = S.team[id] || {};
  const since = p.created_at ? new Date(p.created_at).toLocaleDateString([], { month: "long", year: "numeric" }) : "";
  return `<article class="profile mateview">
    <div class="mhead">${avatar(p, 128)}<h2>${esc(p.full_name || "Crew member")}</h2>
      <div class="muted" style="font-size:13px">${p.role === "admin" ? "Owner · " : ""}${since ? `Shucking with us since ${esc(since)}` : ""}</div></div>
    <div class="stats"><div><b>${st.gigs != null ? st.gigs : "—"}</b><span>Gigs worked</span></div><div><b>${st.oysters ? (+st.oysters).toLocaleString() : "—"}</b><span>Oysters shucked</span></div></div>
    ${p.transport ? `<div class="kv"><small>Gets to gigs by</small><b>${esc(p.transport === "I drive" ? "Driving" : p.transport)}</b></div>` : ""}
    <div class="kv"><small>About</small>${p.bio ? `<p style="margin:0;white-space:pre-line">${esc(p.bio)}</p>` : `<p class="muted" style="margin:0">${esc((p.full_name || "They").split(" ")[0])} hasn't written anything yet.</p>`}</div>
    ${p.id === S.me.id ? `<button class="btn ghost" data-tab="profile">Edit your profile</button>` : ""}
  </article>`;
}
