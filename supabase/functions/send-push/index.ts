// Sends a phone push notification to every device a crew member has turned notifications on for.
// Called by the database (push_notification trigger) with a shared secret.
// Secrets to set in Supabase > Edge Functions > Secrets:
//   PUSH_SECRET        same value as app_settings.push_secret
//   VAPID_PUBLIC_KEY   VAPID_PRIVATE_KEY   VAPID_SUBJECT (e.g. mailto:you@yourdomain)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.
// Deploy with "Verify JWT" turned OFF (the secret header protects it instead).
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

webpush.setVapidDetails(
  Deno.env.get("VAPID_SUBJECT")!,
  Deno.env.get("VAPID_PUBLIC_KEY")!,
  Deno.env.get("VAPID_PRIVATE_KEY")!,
);
const db = createClient(Deno.env.get("SUPABASE_URL")!, (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY"))!);

Deno.serve(async (req) => {
  if (req.headers.get("x-push-secret") !== Deno.env.get("PUSH_SECRET")) {
    return new Response("forbidden", { status: 403 });
  }
  const { user_id, title, body, tag, url } = await req.json();
  const { data: subs } = await db.from("push_subscriptions").select("*").eq("user_id", user_id);
  const payload = JSON.stringify({ title, body, tag, url: url || "/" });
  let sent = 0;
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 24 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
    }
  }
  return Response.json({ sent });
});
