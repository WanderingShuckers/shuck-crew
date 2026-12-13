# Shuck Crew app: setup

Freelancer app (`docs/index.html`) + admin backend (`docs/admin.html`), on Supabase (free plan).
No build step: `docs/` is plain static files that can be hosted anywhere (Vercel, Netlify, GitHub Pages).

## 1. Supabase project
1. supabase.com → New project (Free). Region: East US. Save the database password somewhere safe.
2. SQL Editor → paste all of `supabase/schema.sql` → Run.
3. Authentication → Sign In / Providers → Email: turn **Confirm email OFF** (you approve every sign-up in the backend instead, and the free plan's built-in email only sends a few emails an hour).
4. Authentication → URL Configuration → Site URL = the app's web address once it's hosted.

## 2. Push notifications
1. Edge Functions → Deploy a new function → name `send-push` → paste `supabase/functions/send-push/index.ts` → turn **Verify JWT off** → Deploy.
2. Edge Functions → Secrets → add:
   - `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (from `SECRET-vapid-keys.json`)
   - `VAPID_SUBJECT` = `mailto:` + an email you check
   - `PUSH_SECRET` = any long random string
3. SQL Editor:
   ```sql
   insert into app_settings values
     ('push_url', 'https://<project-ref>.supabase.co/functions/v1/send-push'),
     ('push_secret', '<same PUSH_SECRET>')
   on conflict (key) do update set value = excluded.value;
   ```

## 3. App config
Edit `docs/config.js`: Project URL + anon (publishable) key from Project Settings → API, and the VAPID **public** key.

## 4. Host `docs/` and go
1. Deploy the `docs/` folder to any static host (HTTPS required for notifications).
2. Open the app and sign up first. **The first account becomes the admin.**
3. Send the crew the link. On iPhone they tap Share → Add to Home Screen, open it from there, then Turn on notifications.

## How it works
- Every alert is a row in `notifications`; a trigger sends it to the person's phones through `send-push`.
- New gig → all approved crew. Assigned → that person. Swap request → admins + the person asked. Swap decided → requester (+ "You're booked" for the new person).
- Reminders: `pg_cron` runs `send_reminders()` every 15 minutes; it sends 7-day and 24-hour reminders (New York time) once per person per gig.
- A gig can never have more people assigned than spots (database rule), and stays in New gigs until it's full.

## Later: custom address

Point **crew.wanderingshuckers.com** at the app (it goes with the business's move to wanderingshuckers.com):
1. At the domain's DNS provider, add a CNAME record: `crew` → `wanderingshuckers.github.io`.
2. In GitHub → shuck-crew → Settings → Pages → Custom domain, enter `crew.wanderingshuckers.com` and turn on Enforce HTTPS.
3. In Supabase → Authentication → URL Configuration, change Site URL to `https://crew.wanderingshuckers.com/`.
4. Shuckers re-add the app to their Home Screen from the new address and turn notifications on again.
