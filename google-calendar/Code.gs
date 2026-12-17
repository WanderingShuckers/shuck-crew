/**
 * Shuck Crew → Google Calendar.
 *
 * The crew app calls this script whenever crew are assigned or removed, or a gig
 * is edited or cancelled. The script keeps one event per gig on a "Shuck Crew Gigs"
 * calendar in Rutvik's Google account, with the assigned shuckers as guests.
 * Guests get a normal Google Calendar invite (works with Gmail, iCloud, Outlook…).
 * Pay is never included.
 *
 * Setup (once): Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.
 * Then run setup() and paste the line it prints into the Supabase SQL editor.
 */
const TZ = 'America/New_York';
const APP_URL = 'https://wanderingshuckers.github.io/shuck-crew/';
const props = PropertiesService.getScriptProperties();

function setup() {
  let calId = props.getProperty('CAL_ID');
  if (!calId || !CalendarApp.getCalendarById(calId)) {
    const cal = CalendarApp.createCalendar('Shuck Crew Gigs', { color: CalendarApp.Color.YELLOW, timeZone: TZ });
    calId = cal.getId();
    props.setProperty('CAL_ID', calId);
  }
  let secret = props.getProperty('SECRET');
  if (!secret) {
    secret = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('SECRET', secret);
  }
  // Use the deployed Web app link (ends in /exec), not the /dev test link that only works for you.
  const url = (ScriptApp.getService().getUrl() || '').replace(/\/dev$/, '/exec');
  if (!url) throw new Error('Deploy the script as a Web app first (Deploy → New deployment → Web app), then run setup again.');
  const sql = "insert into public.app_settings (key, value) values ('cal_url', '" + url + "'), ('cal_secret', '" + secret + "') " +
              "on conflict (key) do update set value = excluded.value; select public.cal_sync_all() as gigs_synced;";
  console.log('Copy this whole line into the Supabase SQL editor and press Run:\n\n' + sql);
  return sql;
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'bad json' }); }
  if (!body || body.secret !== props.getProperty('SECRET')) return out({ ok: false, error: 'not allowed' });
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const res = body.action === 'delete' ? removeGig(body.gig_id) : syncGig(body.gig);
    return out({ ok: true, result: res });
  } catch (err) {
    console.error(err);
    return out({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
const key = (id) => 'gig_' + id;

function removeGig(gigId) {
  const calId = props.getProperty('CAL_ID'), evId = props.getProperty(key(gigId));
  if (!evId) return 'nothing to remove';
  try { Calendar.Events.remove(calId, evId, { sendUpdates: 'all' }); } catch (err) { /* already gone */ }
  props.deleteProperty(key(gigId));
  return 'removed';
}

function syncGig(g) {
  if (!g || !g.id) throw new Error('missing gig');
  // Cancelled, or nobody booked: no event (guests get a cancellation).
  if (g.status !== 'open' || !g.emails || !g.emails.length) return removeGig(g.id);
  const calId = props.getProperty('CAL_ID');
  const resource = eventFor(g);
  const evId = props.getProperty(key(g.id));
  if (evId) {
    try {
      // Keep each guest's yes/no answer when the guest list or details change.
      const old = Calendar.Events.get(calId, evId);
      if (old.status === 'cancelled') throw new Error('gone');
      const answered = {};
      (old.attendees || []).forEach((a) => (answered[String(a.email).toLowerCase()] = a.responseStatus));
      resource.attendees.forEach((a) => { const r = answered[a.email.toLowerCase()]; if (r) a.responseStatus = r; });
      Calendar.Events.patch(resource, calId, evId, { sendUpdates: 'all' });
      return 'updated';
    } catch (err) { /* deleted by hand: make a new one */ }
  }
  const ev = Calendar.Events.insert(resource, calId, { sendUpdates: 'all' });
  props.setProperty(key(g.id), ev.id);
  return 'created';
}

const t12 = (t) => { if (!t) return 'TBD'; const [h, m] = t.split(':').map(Number); return ((h + 11) % 12 + 1) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' AM' : ' PM'); };
function addDays(d, n) { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }

function eventFor(g) {
  const start = g.setup_time || g.service_start;
  let when;
  if (start) {
    let endDate = g.gig_date, end = g.service_end;
    if (!end) { const [h, m] = start.split(':').map(Number); end = String(Math.min(h + 4, 23)).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':00'; }
    if (end <= start) endDate = addDays(g.gig_date, 1); // runs past midnight
    when = { start: { dateTime: g.gig_date + 'T' + start.slice(0, 8), timeZone: TZ }, end: { dateTime: endDate + 'T' + end.slice(0, 8), timeZone: TZ } };
  } else {
    when = { start: { date: g.gig_date }, end: { date: addDays(g.gig_date, 1) } }; // times not set yet
  }
  const lines = [
    'Setup ' + t12(g.setup_time) + ' · Service ' + t12(g.service_start) + '–' + t12(g.service_end),
    g.oysters ? g.oysters + ' oysters' : '',
    'Crew: ' + (g.names || []).join(', '),
    g.onsite_contact ? 'On-site contact: ' + g.onsite_contact : '',
    g.details ? '\n' + g.details : '',
    '\nFull details, check-in and swaps: ' + APP_URL,
  ].filter(Boolean);
  return Object.assign(when, {
    summary: 'Shucking: ' + g.client,
    location: g.venue || '',
    description: lines.join('\n'),
    attendees: g.emails.map((email) => ({ email })),
    guestsCanSeeOtherGuests: true,
    guestsCanInviteOthers: false,
    guestsCanModify: false,
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 24 * 60 }, { method: 'popup', minutes: 120 }] },
    extendedProperties: { private: { shuckCrewGig: String(g.id) } },
  });
}
