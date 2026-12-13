# Shuck Crew

The Wandering Shuckers crew app: freelancers sign up, get notified of new gigs, tap "I'm available", see their booked gigs and crewmates, get a Monday rundown of the week plus a reminder a day before each gig, check in on gig day, send a quick recap after, and request swaps. Rutvik posts gigs, assigns crew, and approves swaps and sign-ups from the backend.

- `docs/` the app (plain HTML/JS, no build step). `index.html` is the crew app, `admin.html` is the backend.
- `supabase/schema.sql` database, rules, notifications and reminders.
- `supabase/functions/send-push` phone push notifications.

Setup steps: see [SETUP.md](SETUP.md).
