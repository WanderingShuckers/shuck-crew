# Google Calendar backup for Shuck Crew

When you assign someone to a gig, they get a Google Calendar invite from a "Shuck Crew Gigs" calendar in your Google account. The invite has the date, times, venue, oysters, crewmates, on-site contact and details. It never includes pay. The invite updates when you edit the gig or change the crew, and it's cancelled when you cancel the gig or take someone off it.

## One-time setup (about 5 minutes)
1. Go to https://script.google.com and click **New project**. Name it "Shuck Crew Calendar".
2. Replace everything in `Code.gs` with the contents of `Code.gs` from this folder.
3. Click the gear (**Project Settings**), tick **Show "appsscript.json" manifest file in editor**, go back to the editor, and replace `appsscript.json` with the one from this folder.
4. Click **Deploy → New deployment**, choose type **Web app**. Set *Execute as*: **Me**, *Who has access*: **Anyone**. Click **Deploy**, then **Authorize access** and allow it with your Google account.
5. In the editor pick `setup` in the function menu and click **Run**. It creates the calendar and prints one line in the log.
6. Copy that line into the Supabase SQL editor and press **Run**. It turns the sync on and sends invites for every upcoming gig that already has crew.
