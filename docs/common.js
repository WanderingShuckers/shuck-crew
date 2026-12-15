// Shared helpers for the crew app and the admin dashboard.
const C = window.CREW_CONFIG;
const sb = supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const t12 = (t) => { if (!t) return "TBD"; const [h, m] = t.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const day = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const ago = (ts) => { const s = (Date.now() - new Date(ts)) / 1000; if (s < 60) return "Just now"; if (s < 3600) return Math.floor(s / 60) + "m ago"; if (s < 86400) return Math.floor(s / 3600) + "h ago"; return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" }); };
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
// iPhone: Apple Maps (opens the Maps app). Android and others: Google Maps (opens the Maps app if installed).
const mapsUrl = (a) => (isIOS() ? "https://maps.apple.com/?q=" : "https://www.google.com/maps/search/?api=1&query=") + encodeURIComponent(a);

let toastTimer;
function toast(title, body) {
  let el = $("#toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; el.setAttribute("role", "status"); document.body.append(el); }
  el.className = "toast";
  el.innerHTML = `<div class="ic" aria-hidden="true">W</div><div><b>${esc(title)}</b><div class="muted" style="font-size:13px">${esc(body || "")}</div></div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 4000);
}

function urlB64ToUint8(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
// Android/Chrome: hold the browser's install prompt so we can offer a one-tap "Install" button.
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; document.dispatchEvent(new Event("installready")); });
window.addEventListener("appinstalled", () => { installPrompt = null; document.dispatchEvent(new Event("installready")); });
async function promptInstall() { if (!installPrompt) return false; installPrompt.prompt(); const r = await installPrompt.userChoice; installPrompt = null; return r.outcome === "accepted"; }
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function registerSW() {
  if (!("serviceWorker" in navigator)) return null;
  try { return await navigator.serviceWorker.register("sw.js"); } catch { return null; }
}

// Ask for permission and save this device so the server can push to it. Must run from a tap.
async function enablePush(userId) {
  if (!pushSupported()) throw new Error(isIOS() && !isStandalone() ? "On iPhone, add this app to your Home Screen first, then open it from there." : "This browser can't receive notifications.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications are blocked. Turn them on in your phone's settings for this app.");
  const reg = (await navigator.serviceWorker.getRegistration()) || (await registerSW());
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(C.VAPID_PUBLIC_KEY) });
  const j = sub.toJSON();
  const { error } = await sb.from("push_subscriptions").upsert({ endpoint: j.endpoint, user_id: userId, p256dh: j.keys.p256dh, auth: j.keys.auth });
  if (error) throw error;
  return true;
}

async function pushIsOn() {
  if (!pushSupported() || Notification.permission !== "granted") return false;
  const reg = await navigator.serviceWorker.getRegistration();
  return !!(reg && (await reg.pushManager.getSubscription()));
}

// "Brooklyn, NY" from a full venue address (addresses in the dispatch sheet vary a lot).
function cityOf(v) {
  const s = String(v || "").replace(/\s*\b\d{5}(-\d{4})?\s*$/, "").trim();
  const parts = s.split(",").map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return "";
  const last = parts[parts.length - 1];
  if (/^nyc$/i.test(last)) return "New York, NY";
  const town = (t) => (/\d/.test(t || "") ? t.split(/\s+/).pop() : t || "").replace(/^.*\.\s*/, "");
  if (/^[A-Za-z]{2}$/.test(last)) return parts.length > 1 ? `${town(parts[parts.length - 2])}, ${last.toUpperCase()}` : last.toUpperCase();
  const m = last.match(/^(.*\S)\s+([A-Z]{2})$/);
  if (m) return `${town(m[1])}, ${m[2]}`;
  return parts.length > 1 ? last : s;
}
