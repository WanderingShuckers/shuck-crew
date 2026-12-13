// Admin dashboard: post/edit gigs, assign crew, approve swaps and sign-ups.
const A = { session: null, me: null, gigs: [], avail: [], assigns: [], swaps: [], people: [], view: "upcoming", editing: null, pushOn: false };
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
  const [g, v, a, s, p, r] = await Promise.all([
    sb.from("gigs").select("*").order("gig_date").order("setup_time"),
    sb.from("availability").select("gig_id,user_id,created_at").order("created_at"),
    sb.from("assignments").select("gig_id,user_id,checked_in_at"),
    sb.from("swap_requests").select("*").eq("status", "pending").order("created_at"),
    sb.from("profiles").select("*").order("full_name"),
    sb.from("gig_reports").select("*").order("created_at"),
  ]);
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
  const crew = A.people.filter((p) => p.status !== "pending" && p.id !== A.me.id);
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
      <form class="box" id="gf" novalidate>
        <div class="row between"><h2>${A.editing ? "Edit gig" : "Post a new gig"}</h2>${A.editing ? `<button type="button" class="btn ghost sm" id="cancelEdit">Stop editing</button>` : ""}</div>
        <div class="grid">
          <label class="span">Client name<input name="client" value="${esc(f.client)}" required></label>
          <label class="span">Venue address<input name="venue" value="${esc(f.venue)}" required></label>
          <label>Date<input name="gig_date" type="date" value="${esc(f.gig_date)}" required></label>
          <label>Shuckers needed<input name="shuckers_needed" type="number" min="1" max="30" value="${esc(f.shuckers_needed)}" required></label>
          <label>Setup time<input name="setup_time" type="time" value="${esc((f.setup_time || "").slice(0, 5))}" required></label>
          <label>Service starts<input name="service_start" type="time" value="${esc((f.service_start || "").slice(0, 5))}" required></label>
          <label>Service ends<input name="service_end" type="time" value="${esc((f.service_end || "").slice(0, 5))}" required></label>
          <label>Oysters<input name="oysters" type="number" min="0" inputmode="numeric" value="${esc(f.oysters ?? "")}"></label>
          <label>Pay (shown to crew)<input name="pay" value="${esc(f.pay)}" placeholder="e.g. $40/hr"></label>
          <label>On-site contact<input name="onsite_contact" value="${esc(f.onsite_contact)}" placeholder="Name + phone"></label>
          <label class="span">Event details<textarea name="details" placeholder="Varieties, stations, dress code, parking, load-in…">${esc(f.details)}</textarea></label>
        </div>
        <div class="err" id="ge"></div>
        <div class="row"><button class="btn y">${A.editing ? "Save changes" : "Post + notify crew"}</button>${A.editing ? `<span class="muted" style="font-size:13px">Booked crew are told if the time or venue changes.</span>` : `<span class="muted" style="font-size:13px">Every approved crew member gets a notification.</span>`}</div>
      </form>
      <section class="box"><h2>Crew (${crew.filter((p) => p.status === "approved").length})</h2>
        ${crew.length ? crew.map((p) => `<div class="person"><div><b>${esc(p.full_name || p.email)}</b>${p.status === "inactive" ? ' <span class="muted">(paused)</span>' : ""}<div class="muted" style="font-size:13px">${esc(p.phone)} · ${esc(p.email)}</div></div>${p.status === "approved" ? `<button class="btn ghost sm" data-pause="${p.id}">Pause</button>` : `<button class="btn sm" data-approve="${p.id}">Reactivate</button>`}</div>`).join("") : `<p class="muted">No crew yet. Send them the app link to sign up.</p>`}
      </section>
    </div>
    <div class="main">
      <div class="row between"><div class="tabs2">${[["upcoming", "Upcoming"], ["past", "Past"], ["cancelled", "Cancelled"]].map(([k, l]) => `<button aria-pressed="${A.view === k}" data-view="${k}">${l}</button>`).join("")}</div><b>${openSpots} open ${openSpots === 1 ? "spot" : "spots"} to fill</b></div>
      ${list.length ? list.map(gigCard).join("") : `<div class="empty">No ${A.view} gigs.</div>`}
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
      <div style="font-size:14px">${esc([g.oysters ? g.oysters + " oysters" : "", g.pay ? "Pay " + g.pay : "", g.details].filter(Boolean).join(" · "))}</div></div>
      <div class="row"><div class="dots" aria-hidden="true">${Array.from({ length: g.shuckers_needed }, (_, i) => `<i class="${i < crew.length ? "on" : ""}"></i>`).join("")}</div><b style="font-size:14px">${full ? "Crew full" : `${crew.length} of ${g.shuckers_needed} filled`}</b></div>
    </div>
    <div class="cols">
      <div class="pane"><div class="lbl">Available (${av.length}) · tap or swipe right to assign</div>
        <div class="row">${av.length ? av.map((id) => `<button class="chip av" data-assign="${g.id}:${id}" ${full ? "disabled" : ""}>${esc(nm(id))} <span>+ Assign</span></button>`).join("") : `<span class="muted" style="font-size:14px">No one yet</span>`}</div>
        ${!full && others.length && g.status === "open" ? `<label style="font-weight:600;font-size:12px;color:var(--mute)">Assign someone else<select data-other="${g.id}"><option value="">Choose crew…</option>${others.map((p) => `<option value="${p.id}">${esc(p.full_name)}</option>`).join("")}</select></label>` : ""}
      </div>
      <div class="pane dk"><div class="lbl">Assigned crew · tap to remove · ✓ checked in</div>
        <div class="row">${crew.length ? crew.map((id) => { const ci = checkedIn(g.id, id); return ci ? `<span class="chip cr in" title="Checked in">✓ ${esc(nm(id))} · ${ci}</span>` : `<button class="chip cr" data-unassign="${g.id}:${id}" aria-label="Remove ${esc(nm(id))}">${esc(nm(id))} ×</button>`; }).join("") : `<span style="font-size:14px;color:var(--soft)">Nobody assigned</span>`}</div>
      </div>
    </div>
    ${reportsBlock(g)}
    <div class="row">${g.status === "open" ? `<button class="btn ghost sm" data-edit="${g.id}">Edit</button><button class="btn ghost sm" data-cancelgig="${g.id}">Cancel gig</button>` : `<button class="btn ghost sm" data-reopen="${g.id}">Reopen</button>`}</div>
  </article>`;
}

function bind() {
  $("#out").onclick = () => sb.auth.signOut();
  const pb = $("#push"); if (pb) pb.onclick = async () => { try { await enablePush(A.me.id); A.pushOn = true; render(); toast("Notifications on", "You'll hear about sign-ups and swap requests."); } catch (e) { toast("Notifications not on", e.message); } };
  root.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => { A.view = b.dataset.view; render(); }));
  const gf = $("#gf");
  gf.oninput = () => { if (!A.editing) { draft = Object.fromEntries(new FormData(gf)); try { localStorage.setItem("crew_admin_draft", JSON.stringify(draft)); } catch {} } };
  gf.onsubmit = saveGig;
  const ce = $("#cancelEdit"); if (ce) ce.onclick = () => { A.editing = null; render(); };
  root.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => { A.editing = +b.dataset.edit; render(); $("#gf").scrollIntoView({ behavior: "smooth" }); }));
  root.querySelectorAll("[data-cancelgig]").forEach((b) => (b.onclick = () => confirmBtn(b, "Tap again to cancel gig", () => sb.from("gigs").update({ status: "cancelled" }).eq("id", +b.dataset.cancelgig))));
  root.querySelectorAll("[data-reopen]").forEach((b) => (b.onclick = () => act(sb.from("gigs").update({ status: "open" }).eq("id", +b.dataset.reopen))));
  root.querySelectorAll("[data-assign]").forEach((b) => { const [g, u] = b.dataset.assign.split(":"); b.onclick = () => assign(+g, u); swipe(b, () => assign(+g, u)); });
  root.querySelectorAll("[data-other]").forEach((s) => (s.onchange = () => s.value && assign(+s.dataset.other, s.value)));
  root.querySelectorAll("[data-unassign]").forEach((b) => { const [g, u] = b.dataset.unassign.split(":"); b.onclick = () => act(sb.from("assignments").delete().eq("gig_id", +g).eq("user_id", u)); });
  root.querySelectorAll("[data-swapok]").forEach((b) => (b.onclick = () => act(sb.rpc("decide_swap", { p_id: +b.dataset.swapok, p_approve: true }), "Swap approved")));
  root.querySelectorAll("[data-swapno]").forEach((b) => (b.onclick = () => act(sb.rpc("decide_swap", { p_id: +b.dataset.swapno, p_approve: false }), "Swap declined")));
  root.querySelectorAll("[data-approve]").forEach((b) => (b.onclick = () => act(sb.from("profiles").update({ status: "approved" }).eq("id", b.dataset.approve), "Approved")));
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
  A.editing = null; reload();
}
