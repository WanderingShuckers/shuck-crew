// Admin dashboard: post/edit gigs, assign crew, approve swaps and sign-ups.
const A = { session: null, me: null, rates: {}, pay: [], credits: [], reports: [], gigs: [], avail: [], assigns: [], swaps: [], people: [], view: "upcoming", editing: null, fold: {}, openGig: null, pastQ: "", notes: {}, pushOn: false };
const root = $("#root");
let channel;
const blank = { client: "", venue: "", gig_date: "", setup_time: "", service_start: "", service_end: "", oysters: "", shuckers_needed: 1, pay: "", onsite_contact: "", details: "" };
let draft = { ...blank };
try { const d = JSON.parse(localStorage.getItem("crew_admin_draft") || "null"); if (d) draft = { ...blank, ...d }; } catch {}

registerSW();
(async () => {
  A.session = (await sb.auth.getSession()).data.session;
  sb.auth.onAuthStateChange((_e, s) => { const ch = (s && s.user.id) !== (A.session && A.session.user.id); A.session = s; if (ch) boot(); });
  boot();
})();

async function boot() {
  if (channel) { sb.removeChannel(channel); channel = null; }
  if (!A.session) return renderLogin();
  const { data: me } = await sb.from("profiles").select("*").eq("id", A.session.user.id).single();
  A.me = me;
  if (!me || me.role !== "admin" || me.status !== "approved") {
    root.innerHTML = `<div class="login"><h1>Admins only</h1><p class="muted">This account isn't an admin. Crew members use the app instead.</p><a class="btn" style="text-align:center;text-decoration:none" href="./">Open the crew app</a><button class="btn ghost" id="out">Sign out</button></div>`;
    $("#out").onclick = () => sb.auth.signOut(); return;
  }
  A.pushOn = await pushIsOn();
  await load(); render();
  channel = sb.channel("admin");
  ["gigs", "availability", "assignments", "swap_requests", "profiles", "gig_reports"].forEach((t) => channel.on("postgres_changes", { event: "*", schema: "public", table: t }, reload));
  channel.on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${me.id}` }, (p) => toast(p.new.title, p.new.body));
  channel.subscribe();
}
let rt; function reload() { clearTimeout(rt); rt = setTimeout(async () => { await load(); render(); }, 250); }
document.addEventListener("visibilitychange", () => { if (!document.hidden && A.me) reload(); });

async function load() {
  const [g, v, a, s, p, r, rt, py, cr, gn] = await Promise.all([
    sb.from("gigs").select("*").order("gig_date").order("setup_time"),
    sb.from("availability").select("gig_id,user_id,created_at").order("created_at"),
    sb.from("assignments").select("gig_id,user_id,checked_in_at"),
    sb.from("swap_requests").select("*").eq("status", "pending").order("created_at"),
    sb.from("profiles").select("*").order("full_name"),
    sb.from("gig_reports").select("*").order("created_at"),
    sb.from("crew_rates").select("*"),
    sb.from("crew_pay").select("*"),
    sb.from("crew_credits").select("*").order("created_at"),
    sb.from("gig_notes").select("*"),
  ]);
  A.notes = Object.fromEntries((gn.data || []).map((x) => [x.gig_id, x.note]));
  A.credits = cr.data || [];
  A.rates = Object.fromEntries((rt.data || []).map((x) => [x.user_id, +x.rate]));
  A.pay = py.data || [];
  A.reports = r.data || [];
  A.gigs = g.data || []; A.avail = v.data || []; A.assigns = a.data || []; A.swaps = s.data || []; A.people = p.data || [];
}
const person = (id) => A.people.find((p) => p.id === id) || { full_name: "Unknown" };
const nm = (id) => person(id).full_name || person(id).email;

function renderLogin(msg) {
  root.innerHTML = `<form class="login" id="lf"><h1 style="font-size:40px">Shuck Crew backend</h1><p class="muted">Sign in with your admin account.</p>
    <label>Email<input name="email" type="email" autocomplete="email" required></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <div class="err" id="le">${esc(msg || "")}</div><button class="btn y">Sign in</button>
    <p class="muted" style="font-size:13px">First time? Create your account in the <a href="./">crew app</a>. The first account ever created becomes the admin.</p></form>`;
  $("#lf").onsubmit = async (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    const { error } = await sb.auth.signInWithPassword({ email: f.email.trim(), password: f.password });
    if (error) $("#le").textContent = error.message;
  };
}

function render() {
  const today = todayISO();
  const pending = A.people.filter((p) => p.status === "pending");
  const crew = A.people.filter((p) => p.status !== "pending" && p.status !== "removed" && p.id !== A.me.id);
  const list = A.gigs.filter((g) => (A.view === "upcoming" ? g.gig_date >= today && g.status === "open" : A.view === "past" ? g.gig_date < today : g.status === "cancelled"));
  if (A.view === "past") list.reverse();
  const openSpots = A.gigs.filter((g) => g.gig_date >= today && g.status === "open").reduce((n, g) => n + Math.max(0, g.shuckers_needed - crewOn(g.id).length), 0);
  const f = A.editing ? A.gigs.find((g) => g.id === A.editing) : draft;
  root.innerHTML = `
  <header class="bar"><div class="in"><div><div style="color:var(--y);font-weight:700;font-size:14px">The Wandering Shuckers · Crew backend</div><h1>Gig board</h1></div>
    <div class="row">${A.pushOn ? "" : `<button class="btn ghost-l sm" id="push">Notify me on this device</button>`}<a class="btn ghost-l sm" style="text-decoration:none" href="./">Crew app</a><button class="btn ghost-l sm" id="out">Sign out</button></div></div></header>
  <div class="wrap">
    <div class="side">
      ${A.swaps.length ? `<section class="box alert"><h2>Swap requests</h2>${A.swaps.map(swapRow).join("")}</section>` : ""}
      ${pending.length ? `<section class="box alert"><h2>New sign-ups</h2>${pending.map((p) => `<div class="person"><div><b>${esc(p.full_name || p.email)}</b><div class="muted" style="font-size:13px">${esc(p.phone)} · ${esc(p.email)}</div></div><div class="row"><button class="btn sm" data-approve="${p.id}">Approve</button><button class="btn ghost sm" data-reject="${p.id}">Decline</button></div></div>`).join("")}</section>` : ""}
      <details class="box fold" data-fold="gig" ${A.fold.gig || A.editing ? "open" : ""}><summary><span><h2>${A.editing ? "Edit gig" : "Add a gig"}</h2><small class="muted">${A.editing ? esc(f.client) : "Post a new gig and notify the crew"}</small></span><span class="chev" aria-hidden="true"></span></summary>
      <form id="gf" class="fbody" novalidate>
        ${A.editing ? `<button type="button" class="btn ghost sm" style="align-self:flex-start" id="cancelEdit">Stop editing</button>` : ""}
        <div class="grid">
          <label class="span">Client name<input name="client" value="${esc(f.client)}" required></label>
          <label class="span">Venue address<input name="venue" value="${esc(f.venue)}" required></label>
          <label>Date<input name="gig_date" type="date" value="${esc(f.gig_date)}" required></label>
          <label>Shuckers needed<input name="shuckers_needed" type="number" min="1" max="30" value="${esc(f.shuckers_needed)}" required></label>
          <label>Setup time<input name="setup_time" type="time" value="${esc((f.setup_time || "").slice(0, 5))}" required></label>
          <label>Service starts<input name="service_start" type="time" value="${esc((f.service_start || "").slice(0, 5))}" required></label>
          <label>Service ends<input name="service_end" type="time" value="${esc((f.service_end || "").slice(0, 5))}" required></label>
          <label>Oysters<input name="oysters" type="number" min="0" inputmode="numeric" value="${esc(f.oysters ?? "")}"></label>
          <label>On-site contact<input name="onsite_contact" value="${esc(f.onsite_contact)}" placeholder="Name + phone"></label>
          <label class="span">Event details<textarea name="details" placeholder="Varieties, stations, dress code, parking, load-in…">${esc(f.details)}</textarea></label>
        </div>
        <div class="err" id="ge"></div>
        <div class="row"><button class="btn y">${A.editing ? "Save changes" : "Post + notify crew"}</button>${A.editing ? `<span class="muted" style="font-size:13px">Booked crew are told if the time or venue changes.</span>` : `<span class="muted" style="font-size:13px">Every approved crew member gets a notification.</span>`}</div>
      </form></details>
      <details class="box fold" data-fold="crew" ${A.fold.crew ? "open" : ""}><summary><span><h2>Crew (${crew.filter((p) => p.status === "approved").length})</h2><small class="muted">Rates, contact info, pause or remove</small></span><span class="chev" aria-hidden="true"></span></summary><div class="fbody">
        ${crew.length ? crew.map((p) => `<div class="person"><div style="display:flex;gap:10px;align-items:center">${p.avatar_url ? `<img src="${esc(p.avatar_url)}" alt="" style="width:36px;height:36px;border-radius:50%;object-fit:cover">` : ""}<div><b>${esc(p.full_name || p.email)}</b>${p.status === "inactive" ? ' <span class="muted">(paused)</span>' : ""}<div class="muted" style="font-size:13px">${esc(p.phone)} · ${esc(p.email)}${p.transport ? ` · ${esc(p.transport)}` : ""}</div>${p.bio ? `<div class="muted" style="font-size:12px;max-width:260px">${esc(p.bio)}</div>` : ""}</div></div><div class="row"><label class="rate" title="Default pay per gig (only you see this)">$<input type="number" min="0" step="1" inputmode="decimal" placeholder="Rate" value="${A.rates[p.id] ?? ""}" data-rate="${p.id}" aria-label="Default pay per gig for ${esc(p.full_name || p.email)}"><span>/gig</span></label>${p.status === "approved" ? `<button class="btn ghost sm" data-pause="${p.id}">Pause</button>` : `<button class="btn sm" data-approve="${p.id}">Reactivate</button>`}<button class="btn ghost sm danger" data-remove="${p.id}" data-name="${esc(p.full_name || p.email)}">Remove</button></div></div>`).join("") : `<p class="muted">No crew yet. Send them the app link to sign up.</p>`}
      </div></details>
    </div>
    <div class="main">
      <div class="row between"><div class="tabs2">${[["upcoming", "Upcoming"], ["past", "Past"], ["cancelled", "Cancelled"], ["pay", "Pay"]].map(([k, l]) => `<button aria-pressed="${A.view === k}" data-view="${k}">${l}</button>`).join("")}</div><b>${openSpots} open ${openSpots === 1 ? "spot" : "spots"} to fill</b></div>
      ${A.view === "pay" ? payView() : A.view === "past" ? (A.openGig ? pastDetail(A.gigs.find((g) => g.id === A.openGig)) : pastList(list)) : list.length ? list.map(gigCard).join("") : `<div class="empty">No ${A.view} gigs.</div>`}
    </div>
  </div>`;
  bind();
}

function checkedIn(gid, uid) {
  const a = A.assigns.find((x) => x.gig_id === gid && x.user_id === uid);
  return a && a.checked_in_at ? new Date(a.checked_in_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
}
function crewOn(gid) { return A.assigns.filter((a) => a.gig_id === gid).map((a) => a.user_id); }

function swapRow(s) {
  const g = A.gigs.find((x) => x.id === s.gig_id) || {};
  return `<div class="person"><div><b>${esc(nm(s.from_user))}</b> → <b>${esc(nm(s.to_user))}</b><div class="muted" style="font-size:13px">${esc(g.client)} · ${g.gig_date ? day(g.gig_date) : ""}</div></div><div class="row"><button class="btn sm" data-swapok="${s.id}">Approve</button><button class="btn ghost sm" data-swapno="${s.id}">Decline</button></div></div>`;
}

// ───────── Pay (admin only) ─────────
const payRow = (gid, uid) => A.pay.find((x) => x.gig_id === gid && x.user_id === uid);
function payFor(gid, uid) { const r = payRow(gid, uid); return r && r.amount != null ? +r.amount : A.rates[uid] ?? null; }
const money = (n) => (n == null ? "—" : "$" + (+n).toLocaleString(undefined, { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }));
function payLines() {
  const today = todayISO();
  return A.assigns.map((a) => ({ a, g: A.gigs.find((g) => g.id === a.gig_id) }))
    .filter(({ g }) => g && g.status === "open" && g.gig_date <= today)
    .map(({ a, g }) => { const r = payRow(g.id, a.user_id); return { g, uid: a.user_id, amount: payFor(g.id, a.user_id), paid: r && r.paid_at }; })
    .sort((x, y) => (x.g.gig_date < y.g.gig_date ? -1 : 1));
}
function payView() {
  const lines = payLines(), owed = lines.filter((l) => !l.paid);
  const by = {}; owed.forEach((l) => (by[l.uid] = by[l.uid] || []).push(l));
  const cOwed = A.credits.filter((c) => !c.paid_at);
  cOwed.forEach((c) => { by[c.user_id] = by[c.user_id] || []; });
  const credTotal = (uid) => cOwed.filter((c) => !uid || c.user_id === uid).reduce((n, c) => n + +c.amount, 0);
  const crewList = A.people.filter((p) => p.status === "approved" && p.role === "crew");
  const month = todayISO().slice(0, 7);
  const paidMonth = lines.filter((l) => l.paid && l.paid.slice(0, 7) === month);
  const total = (ls) => ls.reduce((n, l) => n + (l.amount || 0), 0);
  const paidMonthCredits = A.credits.filter((c) => c.paid_at && c.paid_at.slice(0, 7) === month).reduce((n, c) => n + +c.amount, 0);
  const people = Object.keys(by).sort((a, b) => nm(a).localeCompare(nm(b)));
  return `<section class="gig"><div class="row between"><div><div class="lbl" style="font-weight:700;color:var(--mute);font-size:12px">OWED FOR GIGS WORKED</div><div style="font-family:Anton,sans-serif;font-size:34px">${money(total(owed) + credTotal())}</div></div>
      <div style="text-align:right"><div class="muted" style="font-size:13px">Paid this month</div><b>${money(total(paidMonth) + paidMonthCredits)}</b><div><button class="btn ghost sm" id="csv" style="margin-top:6px">Download for accountant (CSV)</button></div></div></div>
      ${owed.some((l) => l.amount == null) ? `<div class="muted" style="font-size:13px">Some gigs have no pay set. Add a rate next to each person in the Crew list, or type the amount on the gig.</div>` : ""}
      <form class="row" id="cf" style="border-top:1px solid var(--line);padding-top:12px;align-items:flex-end">
        <label style="flex:1 1 160px">Referral commission for<select name="user_id" required><option value="">Choose crew…</option>${crewList.map((p) => `<option value="${p.id}">${esc(p.full_name || p.email)}</option>`).join("")}</select></label>
        <label style="flex:0 1 110px">Amount ($)<input name="amount" type="number" min="0" step="1" inputmode="decimal" required></label>
        <label style="flex:2 1 200px">What for<input name="note" placeholder="e.g. Referred the Smith wedding"></label>
        <button class="btn sm">Add</button>
      </form></section>
    ${people.length ? people.map((uid) => `<section class="gig"><div class="row between"><div><b style="font-size:18px">${esc(nm(uid))}</b><div class="muted" style="font-size:13px">${by[uid].length ? `${by[uid].length} gig${by[uid].length > 1 ? "s" : ""} unpaid` : "Commission only"}</div></div><div class="row"><b style="font-size:18px">${money(total(by[uid]) + credTotal(uid))}</b><button class="btn sm" data-paidall="${uid}">Mark all paid</button></div></div>
      ${by[uid].map((l) => `<div class="person"><div>${esc(day(l.g.gig_date))} · ${esc(l.g.client)}</div><div class="row"><label class="rate">$<input type="number" min="0" step="1" inputmode="decimal" value="${l.amount ?? ""}" placeholder="—" data-pay="${l.g.id}:${uid}" aria-label="Pay"></label><button class="btn ghost sm" data-paid="${l.g.id}:${uid}">Paid</button></div></div>`).join("")}
      ${cOwed.filter((c) => c.user_id === uid).map((c) => `<div class="person"><div>Commission · ${esc(c.note || "Referral")}</div><div class="row"><b>${money(c.amount)}</b><button class="btn ghost sm" data-cpaid="${c.id}">Paid</button><button class="btn ghost sm" data-cdel="${c.id}" aria-label="Remove commission">×</button></div></div>`).join("")}</section>`).join("")
      : `<div class="empty">Nobody is owed anything right now.</div>`}`;
}
async function setPay(gid, uid, patch) {
  const cur = payRow(gid, uid) || {};
  const row = { gig_id: gid, user_id: uid, amount: cur.amount ?? payFor(gid, uid), paid_at: cur.paid_at ?? null, ...patch };
  return sb.from("crew_pay").upsert(row);
}
function payCsv() {
  const rows = [["Date", "Client", "Venue", "Shucker", "Email", "Amount", "Status", "Paid on"]];
  payLines().forEach((l) => rows.push([l.g.gig_date, l.g.client, l.g.venue, nm(l.uid), person(l.uid).email || "", l.amount ?? "", l.paid ? "Paid" : "Owed", l.paid ? l.paid.slice(0, 10) : ""]));
  A.credits.forEach((c) => rows.push([c.created_at.slice(0, 10), "Referral commission", c.note || "", nm(c.user_id), person(c.user_id).email || "", c.amount, c.paid_at ? "Paid" : "Owed", c.paid_at ? c.paid_at.slice(0, 10) : ""]));
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `shuck-crew-pay-${todayISO()}.csv`; a.click();
}

// ───────── Past gigs: a list, and a detail page per gig ─────────
const stars = (n) => `<span class="stars-s">${"★".repeat(Math.round(n))}${"☆".repeat(5 - Math.round(n))}</span>`;
function gigStats(g) {
  const crew = crewOn(g.id), rs = A.reports.filter((r) => r.gig_id === g.id);
  const avg = rs.length ? rs.reduce((n, r) => n + r.rating, 0) / rs.length : null;
  const oy = rs.reduce((n, r) => n + (r.oysters || 0), 0);
  const pay = crew.reduce((n, id) => n + (payFor(g.id, id) || 0), 0);
  const unpaid = crew.filter((id) => !(payRow(g.id, id) || {}).paid_at).length;
  return { crew, rs, avg, oy, pay, unpaid };
}
function pastList(list) {
  const q = A.pastQ.trim().toLowerCase();
  const shown = q ? list.filter((g) => [g.client, g.venue, g.details, ...crewOn(g.id).map(nm)].join(" ").toLowerCase().includes(q)) : list;
  return `<input class="search" id="pastQ" type="search" placeholder="Search past gigs by client, venue or shucker" value="${esc(A.pastQ)}">
    ${shown.length ? `<section class="gig" style="padding:6px 0">${shown.map((g) => { const s = gigStats(g); return `<button class="prow" data-open="${g.id}">
      <div class="pd"><b>${esc(day(g.gig_date))}</b><small>${g.gig_date.slice(0, 4)}</small></div>
      <div class="pm"><b>${esc(g.client)}</b><small>${esc(g.venue)}</small><small>${s.crew.length ? esc(s.crew.map(nm).join(", ")) : "No crew assigned"}</small></div>
      <div class="pr">${s.avg != null ? stars(s.avg) : `<small class="muted">No recap</small>`}${s.rs.some((r) => r.note) ? `<small>💬 ${s.rs.filter((r) => r.note).length}</small>` : ""}${s.unpaid && s.pay ? `<small class="owe">${money(s.pay)} unpaid</small>` : ""}</div>
    </button>`; }).join("")}</section>` : `<div class="empty">${q ? "No past gigs match that search." : "No past gigs yet."}</div>`}`;
}
function pastDetail(g) {
  if (!g) { A.openGig = null; return ""; }
  const s = gigStats(g);
  const row = (id) => { const a = A.assigns.find((x) => x.gig_id === g.id && x.user_id === id) || {}; const r = s.rs.find((x) => x.user_id === id); const pr = payRow(g.id, id) || {};
    return `<div class="crewrow">
      <div class="who">${person(id).avatar_url ? `<img src="${esc(person(id).avatar_url)}" alt="">` : `<span class="ini">${esc((nm(id) || "?")[0])}</span>`}<div><b>${esc(nm(id))}</b><small>${a.checked_in_at ? `Checked in ${new Date(a.checked_in_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "No check-in"}</small></div></div>
      <div class="rec">${r ? `${stars(r.rating)}${r.oysters != null ? ` · ${r.oysters.toLocaleString()} oysters` : ""}${r.note ? `<p>“${esc(r.note)}”</p>` : ""}` : `<small class="muted">No recap sent</small>`}</div>
      <div class="pp"><label class="rate">$<input type="number" min="0" step="1" inputmode="decimal" value="${payFor(g.id, id) ?? ""}" placeholder="—" data-pay="${g.id}:${id}" aria-label="Pay for ${esc(nm(id))}"></label>${pr.paid_at ? `<small class="ok">Paid ${new Date(pr.paid_at).toLocaleDateString([], { month: "short", day: "numeric" })}</small>` : `<button class="btn ghost sm" data-paid="${g.id}:${id}">Mark paid</button>`}</div>
    </div>`; };
  return `<button class="btn ghost sm" id="back" style="align-self:flex-start">← All past gigs</button>
  <article class="gig">
    <div><div class="kick">${day(g.gig_date)}, ${g.gig_date.slice(0, 4)} · setup ${t12(g.setup_time)} · service ${t12(g.service_start)}–${t12(g.service_end)}</div><div class="title" style="font-size:24px">${esc(g.client)}</div>
    <a href="${mapsUrl(g.venue)}" target="_blank" rel="noopener" class="muted" style="font-size:14px">${esc(g.venue)}</a></div>
    <div class="kpis"><div><b>${s.crew.length}/${g.shuckers_needed}</b><small>Crew</small></div><div><b>${g.oysters ?? "—"}</b><small>Oysters booked</small></div><div><b>${s.oy ? s.oy.toLocaleString() : "—"}</b><small>Shucked (reported)</small></div><div><b>${s.avg != null ? s.avg.toFixed(1) + " ★" : "—"}</b><small>Crew rating</small></div><div><b>${money(s.pay)}</b><small>Crew pay${s.unpaid && s.pay ? ` · ${s.unpaid} unpaid` : ""}</small></div></div>
    ${g.details ? `<div class="pane"><div class="lbl">Event details</div><div style="white-space:pre-line;font-size:14px">${esc(g.details)}</div></div>` : ""}
    ${g.onsite_contact ? `<div style="font-size:14px"><b>On-site contact:</b> ${esc(g.onsite_contact)}</div>` : ""}
    <div class="pane"><div class="lbl">Crew, check-ins, recaps and pay</div>${s.crew.length ? s.crew.map(row).join("") : `<span class="muted">Nobody was assigned.</span>`}</div>
    <div class="pane"><div class="lbl">Your private notes (only you see these)</div><textarea id="gnote" placeholder="Client feedback, rebook?, venue tips, what to change next time…">${esc(A.notes[g.id] || "")}</textarea><div class="row"><button class="btn sm" id="saveNote">Save note</button></div></div>
  </article>`;
}

function reportsBlock(g) {
  const rs = (A.reports || []).filter((r) => r.gig_id === g.id);
  if (!rs.length) return "";
  const avg = rs.reduce((n, r) => n + r.rating, 0) / rs.length;
  const total = rs.reduce((n, r) => n + (r.oysters || 0), 0);
  return `<div class="pane"><div class="lbl">Crew recaps · ${avg.toFixed(1)} ★ average${total ? ` · ${total.toLocaleString()} oysters` : ""}</div>
    ${rs.map((r) => `<div style="font-size:14px"><b>${esc(nm(r.user_id))}</b> <span style="color:#b8912f">${"★".repeat(r.rating)}${"☆".repeat(5 - r.rating)}</span>${r.oysters != null ? ` · ${r.oysters.toLocaleString()} oysters` : ""}${r.note ? `<div class="muted">${esc(r.note)}</div>` : ""}</div>`).join("")}
  </div>`;
}

function gigCard(g) {
  const crew = crewOn(g.id), full = crew.length >= g.shuckers_needed;
  const av = A.avail.filter((a) => a.gig_id === g.id && !crew.includes(a.user_id)).map((a) => a.user_id);
  const others = A.people.filter((p) => p.status === "approved" && p.role === "crew" && !crew.includes(p.id) && !av.includes(p.id));
  return `<article class="gig ${full ? "full" : ""} ${g.status === "cancelled" ? "cancel" : ""}">
    <div class="row between" style="align-items:flex-start">
      <div><div class="kick">${day(g.gig_date)} · setup ${t12(g.setup_time)} · service ${t12(g.service_start)}–${t12(g.service_end)}</div><div class="title" style="font-size:19px">${esc(g.client)}</div>
      <div class="muted" style="font-size:14px">${esc(g.venue)}</div>
      <div style="font-size:14px">${esc([g.oysters ? g.oysters + " oysters" : "", g.details].filter(Boolean).join(" · "))}</div></div>
      <div class="row"><div class="dots" aria-hidden="true">${Array.from({ length: g.shuckers_needed }, (_, i) => `<i class="${i < crew.length ? "on" : ""}"></i>`).join("")}</div><b style="font-size:14px">${full ? "Crew full" : `${crew.length} of ${g.shuckers_needed} filled`}</b></div>
    </div>
    <div class="cols">
      <div class="pane"><div class="lbl">Available (${av.length}) · tap or swipe right to assign</div>
        <div class="row">${av.length ? av.map((id) => `<button class="chip av" data-assign="${g.id}:${id}" ${full ? "disabled" : ""}>${esc(nm(id))} <span>+ Assign</span></button>`).join("") : `<span class="muted" style="font-size:14px">No one yet</span>`}</div>
        ${!full && others.length && g.status === "open" ? `<label style="font-weight:600;font-size:12px;color:var(--mute)">Assign someone else<select data-other="${g.id}"><option value="">Choose crew…</option>${others.map((p) => `<option value="${p.id}">${esc(p.full_name)}</option>`).join("")}</select></label>` : ""}
      </div>
      <div class="pane dk"><div class="lbl">Assigned crew · tap to remove · ✓ checked in</div>
        <div class="row">${crew.length ? crew.map((id) => { const ci = checkedIn(g.id, id); return ci ? `<span class="chip cr in" title="Checked in">✓ ${esc(nm(id))} · ${ci}</span>` : `<button class="chip cr" data-unassign="${g.id}:${id}" aria-label="Remove ${esc(nm(id))}">${esc(nm(id))} ×</button>`; }).join("") : `<span style="font-size:14px;color:var(--soft)">Nobody assigned</span>`}</div>
        ${crew.length ? `<div class="payrow">${crew.map((id) => `<label>${esc(nm(id).split(" ")[0])} $<input type="number" min="0" step="1" inputmode="decimal" value="${payFor(g.id, id) ?? ""}" placeholder="—" data-pay="${g.id}:${id}" aria-label="Pay for ${esc(nm(id))}"></label>`).join("")}<span>pay · only you see this</span></div>` : ""}
      </div>
    </div>
    ${reportsBlock(g)}
    <div class="row">${g.status === "open" ? `<button class="btn ghost sm" data-edit="${g.id}">Edit</button><button class="btn ghost sm" data-cancelgig="${g.id}">Cancel gig</button>` : `<button class="btn ghost sm" data-reopen="${g.id}">Reopen</button>`}</div>
  </article>`;
}

function bind() {
  $("#out").onclick = () => sb.auth.signOut();
  const pb = $("#push"); if (pb) pb.onclick = async () => { try { await enablePush(A.me.id); A.pushOn = true; render(); toast("Notifications on", "You'll hear about sign-ups and swap requests."); } catch (e) { toast("Notifications not on", e.message); } };
  root.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => { A.view = b.dataset.view; A.openGig = null; render(); }));
  const gf = $("#gf");
  gf.oninput = () => { if (!A.editing) { draft = Object.fromEntries(new FormData(gf)); try { localStorage.setItem("crew_admin_draft", JSON.stringify(draft)); } catch {} } };
  gf.onsubmit = saveGig;
  const ce = $("#cancelEdit"); if (ce) ce.onclick = () => { A.editing = null; A.fold.gig = false; render(); };
  root.querySelectorAll("details[data-fold]").forEach((d) => d.addEventListener("toggle", () => { A.fold[d.dataset.fold] = d.open; }));
  root.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => { A.editing = +b.dataset.edit; render(); $("#gf").scrollIntoView({ behavior: "smooth" }); }));
  root.querySelectorAll("[data-cancelgig]").forEach((b) => (b.onclick = () => confirmBtn(b, "Tap again to cancel gig", () => sb.from("gigs").update({ status: "cancelled" }).eq("id", +b.dataset.cancelgig))));
  root.querySelectorAll("[data-reopen]").forEach((b) => (b.onclick = () => act(sb.from("gigs").update({ status: "open" }).eq("id", +b.dataset.reopen))));
  root.querySelectorAll("[data-assign]").forEach((b) => { const [g, u] = b.dataset.assign.split(":"); b.onclick = () => assign(+g, u); swipe(b, () => assign(+g, u)); });
  root.querySelectorAll("[data-other]").forEach((s) => (s.onchange = () => s.value && assign(+s.dataset.other, s.value)));
  root.querySelectorAll("[data-unassign]").forEach((b) => { const [g, u] = b.dataset.unassign.split(":"); b.onclick = () => act(sb.from("assignments").delete().eq("gig_id", +g).eq("user_id", u)); });
  root.querySelectorAll("[data-rate]").forEach((i) => (i.onchange = () => { const v = i.value.trim(); act(v === "" ? sb.from("crew_rates").delete().eq("user_id", i.dataset.rate) : sb.from("crew_rates").upsert({ user_id: i.dataset.rate, rate: Math.max(0, +v) }), "Rate saved"); }));
  root.querySelectorAll("[data-pay]").forEach((i) => (i.onchange = () => { const [g, u] = i.dataset.pay.split(":"); act(setPay(+g, u, { amount: i.value.trim() === "" ? null : Math.max(0, +i.value) }), "Pay saved"); }));
  root.querySelectorAll("[data-paid]").forEach((b) => (b.onclick = () => { const [g, u] = b.dataset.paid.split(":"); act(setPay(+g, u, { paid_at: new Date().toISOString() }), "Marked paid"); }));
  root.querySelectorAll("[data-paidall]").forEach((b) => (b.onclick = () => confirmBtn(b, "Tap again to confirm", () => Promise.all(payLines().filter((l) => !l.paid && l.uid === b.dataset.paidall).map((l) => setPay(l.g.id, l.uid, { paid_at: new Date().toISOString() })).concat(A.credits.some((c) => !c.paid_at && c.user_id === b.dataset.paidall) ? [sb.from("crew_credits").update({ paid_at: new Date().toISOString() }).eq("user_id", b.dataset.paidall).is("paid_at", null)] : [])).then((rs) => rs.find((r) => r.error) || {}))));
  root.querySelectorAll("[data-cpaid]").forEach((b) => (b.onclick = () => act(sb.from("crew_credits").update({ paid_at: new Date().toISOString() }).eq("id", +b.dataset.cpaid), "Marked paid")));
  root.querySelectorAll("[data-cdel]").forEach((b) => (b.onclick = () => confirmBtn(b, "Remove?", () => sb.from("crew_credits").delete().eq("id", +b.dataset.cdel))));
  const cf = $("#cf"); if (cf) cf.onsubmit = (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(cf)); if (!f.user_id || f.amount === "") return toast("Pick a person and amount", ""); act(sb.from("crew_credits").insert({ user_id: f.user_id, amount: Math.max(0, +f.amount), note: f.note.trim() }), "Commission added"); };
  const csv = $("#csv"); if (csv) csv.onclick = payCsv;
  root.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => { A.openGig = +b.dataset.open; render(); scrollTo(0, 0); }));
  const back = $("#back"); if (back) back.onclick = () => { A.openGig = null; render(); };
  const pq = $("#pastQ"); if (pq) pq.oninput = () => { A.pastQ = pq.value; const pos = pq.selectionStart; render(); const n = $("#pastQ"); n.focus(); n.setSelectionRange(pos, pos); };
  const sn = $("#saveNote"); if (sn) sn.onclick = () => { const v = $("#gnote").value.trim(); A.notes[A.openGig] = v; act(sb.from("gig_notes").upsert({ gig_id: A.openGig, note: v, updated_at: new Date().toISOString() }), "Note saved"); };
  root.querySelectorAll("[data-swapok]").forEach((b) => (b.onclick = () => act(sb.rpc("decide_swap", { p_id: +b.dataset.swapok, p_approve: true }), "Swap approved")));
  root.querySelectorAll("[data-swapno]").forEach((b) => (b.onclick = () => act(sb.rpc("decide_swap", { p_id: +b.dataset.swapno, p_approve: false }), "Swap declined")));
  root.querySelectorAll("[data-approve]").forEach((b) => (b.onclick = () => act(sb.from("profiles").update({ status: "approved" }).eq("id", b.dataset.approve), "Approved")));
  // Remove takes two taps so nobody gets removed by accident.
  root.querySelectorAll("[data-remove]").forEach((b) => (b.onclick = async () => {
    if (!b.classList.contains("sure")) { b.classList.add("sure"); b.textContent = "Tap again to remove"; setTimeout(() => { if (b.isConnected) { b.classList.remove("sure"); b.textContent = "Remove"; } }, 4000); return; }
    b.disabled = true;
    const { data, error } = await sb.rpc("remove_crew", { p_user: b.dataset.remove });
    if (error) { b.disabled = false; return toast("Couldn't remove", error.message); }
    toast(`${b.dataset.name} removed`, data ? `${data} upcoming ${data === 1 ? "spot is" : "spots are"} open again. Past gigs and pay are kept.` : "Past gigs and pay are kept.");
    reload();
  }));
  root.querySelectorAll("[data-reject],[data-pause]").forEach((b) => (b.onclick = () => act(sb.from("profiles").update({ status: "inactive" }).eq("id", b.dataset.reject || b.dataset.pause))));
}

async function act(q, ok) { const { error } = await q; if (error) return toast("That didn't work", error.message); if (ok) toast(ok, ""); reload(); }
async function assign(gid, uid) { await act(sb.from("assignments").insert({ gig_id: gid, user_id: uid }), `${nm(uid)} assigned`); }
function confirmBtn(b, label, fn) { if (b.dataset.armed) return act(fn()); b.dataset.armed = 1; const t = b.textContent; b.textContent = label; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = t; } }, 3000); }

function swipe(el, done) {
  let x0 = null;
  el.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") x0 = e.clientX; });
  el.addEventListener("pointermove", (e) => { if (x0 === null) return; const dx = Math.max(0, e.clientX - x0); el.style.transform = `translateX(${Math.min(dx, 90)}px)`; });
  const end = (e) => { if (x0 === null) return; const dx = e.clientX - x0; x0 = null; el.style.transform = ""; if (dx > 70) { e.preventDefault(); el.onclick = null; done(); } };
  el.addEventListener("pointerup", end); el.addEventListener("pointercancel", () => { x0 = null; el.style.transform = ""; });
}

async function saveGig(e) {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const err = $("#ge");
  for (const [k, l] of [["client", "client name"], ["venue", "venue address"], ["gig_date", "date"], ["setup_time", "setup time"], ["service_start", "service start"], ["service_end", "service end"]]) if (!String(f[k] || "").trim()) return (err.textContent = `Add the ${l}.`);
  const row = { ...f, client: f.client.trim(), venue: f.venue.trim(), oysters: f.oysters === "" ? null : +f.oysters, shuckers_needed: Math.max(1, +f.shuckers_needed || 1) };
  e.target.querySelector("button.y").disabled = true;
  const { error } = A.editing ? await sb.from("gigs").update(row).eq("id", A.editing) : await sb.from("gigs").insert(row);
  e.target.querySelector("button.y").disabled = false;
  if (error) return (err.textContent = error.message);
  toast(A.editing ? "Gig updated" : "Gig posted", A.editing ? "" : "The crew has been notified.");
  if (!A.editing) { draft = { ...blank }; try { localStorage.removeItem("crew_admin_draft"); } catch {} }
  A.editing = null; A.fold.gig = false; reload();
}
