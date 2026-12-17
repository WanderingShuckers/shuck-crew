-- The Wandering Shuckers · Crew app database
-- Run once in Supabase > SQL Editor. Safe to re-run: it drops nothing that holds data.

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- ───────────── Tables ─────────────
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  full_name text not null default '',
  phone text not null default '',
  email text not null default '',
  role text not null default 'crew' check (role in ('crew','admin')),
  status text not null default 'pending' check (status in ('pending','approved','inactive')),
  created_at timestamptz not null default now()
);
alter table public.profiles drop constraint if exists profiles_status_check;
alter table public.profiles add constraint profiles_status_check check (status in ('pending','approved','inactive','removed'));
-- Each shucker's notification choices (set in the app's profile screen).
alter table public.profiles add column if not exists notify_new_gigs boolean not null default true;
alter table public.profiles add column if not exists notify_weekly boolean not null default true;
alter table public.profiles add column if not exists notify_day boolean not null default true;
alter table public.profiles add column if not exists avatar_url text not null default '';
alter table public.profiles add column if not exists transport text not null default '';
alter table public.profiles add column if not exists bio text not null default '';

create table if not exists public.gigs (
  id bigint generated always as identity primary key,
  client text not null,
  venue text not null,
  gig_date date not null,
  setup_time time not null,
  service_start time not null,
  service_end time not null,
  oysters int,
  shuckers_needed int not null default 1 check (shuckers_needed between 1 and 30),
  details text not null default '',
  pay text not null default '',
  onsite_contact text not null default '',
  status text not null default 'open' check (status in ('open','cancelled')),
  created_at timestamptz not null default now()
);
-- Times can be TBD for gigs booked far ahead.
alter table public.gigs alter column setup_time drop not null, alter column service_start drop not null, alter column service_end drop not null;

create table if not exists public.availability (
  gig_id bigint references public.gigs on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (gig_id, user_id)
);

create table if not exists public.assignments (
  gig_id bigint references public.gigs on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (gig_id, user_id)
);
alter table public.assignments add column if not exists checked_in_at timestamptz;


create table if not exists public.swap_requests (
  id bigint generated always as identity primary key,
  gig_id bigint not null references public.gigs on delete cascade,
  from_user uuid not null references public.profiles on delete cascade,
  to_user uuid not null references public.profiles on delete cascade,
  status text not null default 'pending' check (status in ('pending','approved','declined','cancelled')),
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles on delete cascade,
  gig_id bigint references public.gigs on delete cascade,
  kind text not null default 'info',
  title text not null,
  body text not null default '',
  read boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references public.profiles on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.reminders_sent (
  gig_id bigint references public.gigs on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  kind text not null,
  primary key (gig_id, user_id, kind)
);

-- Pay is private to Rutvik: a default rate per shucker, plus per-gig amounts and paid status. Crew never see these.
create table if not exists public.crew_rates (
  user_id uuid primary key references public.profiles on delete cascade,
  rate numeric(10,2) not null check (rate >= 0)
);
create table if not exists public.crew_pay (
  gig_id bigint references public.gigs on delete cascade,
  user_id uuid references public.profiles on delete cascade,
  amount numeric(10,2) check (amount is null or amount >= 0),
  paid_at timestamptz,
  primary key (gig_id, user_id)
);
-- Extra money Rutvik owes a shucker outside gig pay, e.g. a referral commission.
create table if not exists public.crew_credits (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles on delete cascade,
  amount numeric(10,2) not null check (amount >= 0),
  kind text not null default 'referral',
  note text not null default '',
  created_at timestamptz not null default now(),
  paid_at timestamptz
);

-- Rutvik's private notes on a gig (client feedback, rebook, venue tips). Admin only.
create table if not exists public.gig_notes (
  gig_id bigint primary key references public.gigs on delete cascade,
  note text not null default '',
  updated_at timestamptz not null default now()
);

-- After-gig recap from each shucker: rating, oysters shucked, a note for Rutvik.
create table if not exists public.gig_reports (
  gig_id bigint references public.gigs on delete cascade,
  user_id uuid references public.profiles on delete cascade default auth.uid(),
  rating int not null check (rating between 1 and 5),
  oysters int check (oysters is null or oysters between 0 and 100000),
  note text not null default '',
  created_at timestamptz not null default now(),
  primary key (gig_id, user_id)
);

-- Private settings (push function URL + shared secret). No one but the database can read it.
create table if not exists public.app_settings (key text primary key, value text not null);
alter table public.app_settings enable row level security;

-- ───────────── Helpers ─────────────
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin' and status = 'approved');
$$;

create or replace function public.is_crew() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and status = 'approved');
$$;

-- True when the signed-in person is booked on this gig (used so crew only see their own crewmates).
create or replace function public.is_on_gig(p_gig bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from assignments where gig_id = p_gig and user_id = auth.uid());
$$;

-- Spots filled per upcoming gig, without names, so the app can show "2 spots left".
create or replace function public.gig_fill() returns table (gig_id bigint, filled int)
language sql stable security definer set search_path = public as $$
  select a.gig_id, count(*)::int from assignments a
  join gigs g on g.id = a.gig_id
  where is_crew() and g.gig_date >= (now() at time zone 'America/New_York')::date
  group by a.gig_id;
$$;

create or replace function public.fmt_gig(g public.gigs) returns text
language sql immutable as $$
  select to_char(g.gig_date, 'Dy, Mon FMDD') || ' · setup ' || coalesce(to_char(g.setup_time, 'FMHH12:MI AM'), 'time TBD');
$$;

-- New sign-up → profile row (waits for approval). The very first account becomes the admin.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare first boolean;
begin
  select not exists (select 1 from profiles) into first;
  insert into profiles (id, full_name, phone, email, role, status)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'full_name',''),
          coalesce(new.raw_user_meta_data->>'phone',''),
          coalesce(new.email,''),
          case when first then 'admin' else 'crew' end,
          case when first then 'approved' else 'pending' end);
  if not first then
    insert into notifications (user_id, kind, title, body)
    select id, 'signup', 'New crew sign-up', coalesce(new.raw_user_meta_data->>'full_name', new.email) || ' is waiting for approval.'
    from profiles where role = 'admin' and status = 'approved';
  end if;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Crew can only change their own name/phone; role and status are admin-only.
create or replace function public.guard_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not is_admin() and (new.role <> old.role or new.status <> old.status or new.id <> old.id) then
    raise exception 'Only an admin can change role or status';
  end if;
  return new;
end $$;
drop trigger if exists guard_profile on public.profiles;
create trigger guard_profile before update on public.profiles
  for each row execute function public.guard_profile();

-- New gig → notify every approved crew member.
create or replace function public.on_gig_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Bulk imports (e.g. from the dispatch sheet) don't blast the crew.
  if current_setting('crew.importing', true) = 'on' then return new; end if;
  insert into notifications (user_id, gig_id, kind, title, body)
  select p.id, new.id, 'new_gig', 'New gig: ' || new.client,
         fmt_gig(new) || ' · ' || new.shuckers_needed || case when new.shuckers_needed = 1 then ' shucker needed' else ' shuckers needed' end
  from profiles p where p.status = 'approved' and p.role = 'crew';
  return new;
end $$;
drop trigger if exists gig_created on public.gigs;
create trigger gig_created after insert on public.gigs
  for each row execute function public.on_gig_created();

-- Cancelled gig → tell the assigned crew.
create or replace function public.on_gig_updated() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    insert into notifications (user_id, gig_id, kind, title, body)
    select a.user_id, new.id, 'cancelled', 'Gig cancelled: ' || new.client, fmt_gig(new)
    from assignments a where a.gig_id = new.id;
  elsif (new.gig_date, new.setup_time, new.service_start, new.service_end, new.venue)
     is distinct from (old.gig_date, old.setup_time, old.service_start, old.service_end, old.venue) then
    insert into notifications (user_id, gig_id, kind, title, body)
    select a.user_id, new.id, 'changed', 'Gig updated: ' || new.client, 'Check the new details · ' || fmt_gig(new)
    from assignments a where a.gig_id = new.id;
    delete from reminders_sent where gig_id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists gig_updated on public.gigs;
create trigger gig_updated after update on public.gigs
  for each row execute function public.on_gig_updated();

-- Assignment: no more people than spots; notify the person.
create or replace function public.before_assign() returns trigger
language plpgsql security definer set search_path = public as $$
declare need int; have int;
begin
  select shuckers_needed into need from gigs where id = new.gig_id for update;
  select count(*) into have from assignments where gig_id = new.gig_id;
  if have >= need then raise exception 'All % spots on this gig are already filled', need; end if;
  return new;
end $$;
drop trigger if exists before_assign on public.assignments;
create trigger before_assign before insert on public.assignments
  for each row execute function public.before_assign();

create or replace function public.after_assign() returns trigger
language plpgsql security definer set search_path = public as $$
declare g gigs;
begin
  select * into g from gigs where id = new.gig_id;
  insert into notifications (user_id, gig_id, kind, title, body)
  values (new.user_id, g.id, 'assigned', 'You''re booked: ' || g.client,
          fmt_gig(g) || '. You''ll get a reminder 24 hours before.');
  return new;
end $$;
drop trigger if exists after_assign on public.assignments;
create trigger after_assign after insert on public.assignments
  for each row execute function public.after_assign();

create or replace function public.after_unassign() returns trigger
language plpgsql security definer set search_path = public as $$
declare g gigs;
begin
  if current_setting('crew.swapping', true) = 'on' then return old; end if;
  select * into g from gigs where id = old.gig_id;
  if g.id is not null then
    insert into notifications (user_id, gig_id, kind, title, body)
    values (old.user_id, g.id, 'unassigned', 'Removed from ' || g.client, fmt_gig(g));
  end if;
  return old;
end $$;
drop trigger if exists after_unassign on public.assignments;
create trigger after_unassign after delete on public.assignments
  for each row execute function public.after_unassign();

-- Swap request → notify admins and the person being asked.
create or replace function public.on_swap_requested() returns trigger
language plpgsql security definer set search_path = public as $$
declare g gigs; f text; t text;
begin
  select * into g from gigs where id = new.gig_id;
  select full_name into f from profiles where id = new.from_user;
  select full_name into t from profiles where id = new.to_user;
  insert into notifications (user_id, gig_id, kind, title, body)
  select id, g.id, 'swap_request', 'Swap request: ' || g.client, f || ' wants ' || t || ' to take their spot.'
  from profiles where role = 'admin' and status = 'approved';
  insert into notifications (user_id, gig_id, kind, title, body)
  values (new.to_user, g.id, 'swap_request', 'Swap proposed: ' || g.client,
          f || ' asked to swap this gig to you. Rutvik will confirm. ' || fmt_gig(g));
  return new;
end $$;
drop trigger if exists swap_requested on public.swap_requests;
create trigger swap_requested after insert on public.swap_requests
  for each row execute function public.on_swap_requested();

-- Crew: request a swap (only for your own booked gig, to someone not already on it).
create or replace function public.request_swap(p_gig bigint, p_to uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_crew() then raise exception 'Not approved'; end if;
  if not exists (select 1 from assignments where gig_id = p_gig and user_id = auth.uid()) then
    raise exception 'You are not on this gig'; end if;
  if exists (select 1 from assignments where gig_id = p_gig and user_id = p_to) then
    raise exception 'They are already on this gig'; end if;
  if not exists (select 1 from profiles where id = p_to and status = 'approved') then
    raise exception 'Pick an active crew member'; end if;
  if exists (select 1 from swap_requests where gig_id = p_gig and from_user = auth.uid() and status = 'pending') then
    raise exception 'You already have a swap waiting on this gig'; end if;
  insert into swap_requests (gig_id, from_user, to_user) values (p_gig, auth.uid(), p_to);
end $$;

create or replace function public.cancel_swap(p_id bigint) returns void
language sql security definer set search_path = public as $$
  update swap_requests set status = 'cancelled' where id = p_id and from_user = auth.uid() and status = 'pending';
$$;

-- Admin: approve or decline a swap.
create or replace function public.decide_swap(p_id bigint, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare s swap_requests; g gigs; t text;
begin
  if not is_admin() then raise exception 'Admins only'; end if;
  select * into s from swap_requests where id = p_id and status = 'pending' for update;
  if s.id is null then raise exception 'That swap is no longer pending'; end if;
  select * into g from gigs where id = s.gig_id;
  select full_name into t from profiles where id = s.to_user;
  if p_approve then
    perform set_config('crew.swapping', 'on', true);
    delete from assignments where gig_id = s.gig_id and user_id = s.from_user;
    insert into assignments (gig_id, user_id) values (s.gig_id, s.to_user) on conflict do nothing;
    perform set_config('crew.swapping', 'off', true);
    update swap_requests set status = 'approved' where id = s.id;
    insert into notifications (user_id, gig_id, kind, title, body)
    values (s.from_user, g.id, 'swap_done', 'Swap approved', t || ' is taking your spot at ' || g.client || '.');
  else
    update swap_requests set status = 'declined' where id = s.id;
    insert into notifications (user_id, gig_id, kind, title, body)
    values (s.from_user, g.id, 'swap_done', 'Swap declined', 'You''re still on ' || g.client || ' · ' || fmt_gig(g));
  end if;
end $$;

-- Reminders: 7 days and 24 hours before setup time (New York time). Runs every 15 minutes.
create table if not exists public.weekly_digest_sent (
  user_id uuid references public.profiles on delete cascade,
  week_start date not null,
  primary key (user_id, week_start)
);

-- Reminders, run every 15 minutes:
--  * Monday 8 AM (New York): one push per shucker with their gigs for the week.
--  * 24 hours before setup: a confirmation push for each booked gig.
create or replace function public.send_reminders() returns void
language plpgsql security definer set search_path = public as $$
declare r record; local_now timestamp := now() at time zone 'America/New_York';
        wk date := date_trunc('week', now() at time zone 'America/New_York')::date;
begin
  if extract(isodow from local_now) = 1 and local_now::time >= time '08:00' then
    for r in
      select a.user_id, count(*)::int as n,
             string_agg(to_char(g.gig_date, 'Dy') || ' ' || g.client, ', ' order by g.gig_date, g.setup_time) as list
      from assignments a
      join gigs g on g.id = a.gig_id and g.status = 'open'
      join profiles p on p.id = a.user_id and p.notify_weekly
      where g.gig_date between wk and wk + 6
        and not exists (select 1 from weekly_digest_sent w where w.user_id = a.user_id and w.week_start = wk)
      group by a.user_id
    loop
      insert into weekly_digest_sent values (r.user_id, wk) on conflict do nothing;
      insert into notifications (user_id, gig_id, kind, title, body)
      values (r.user_id, null, 'reminder',
              'This week: ' || r.n || ' Wandering Shuckers gig' || case when r.n = 1 then '' else 's' end,
              r.list);
    end loop;
  end if;

  for r in
    select a.gig_id, a.user_id, g.client, g.venue, g
    from assignments a
    join gigs g on g.id = a.gig_id and g.status = 'open'
    join profiles p on p.id = a.user_id and p.notify_day
    where ((g.gig_date + g.setup_time) at time zone 'America/New_York') - interval '24 hours' <= now()
      and ((g.gig_date + g.setup_time) at time zone 'America/New_York') > now()
      and not exists (select 1 from reminders_sent s where s.gig_id = a.gig_id and s.user_id = a.user_id and s.kind = 'day')
  loop
    insert into reminders_sent values (r.gig_id, r.user_id, 'day') on conflict do nothing;
    insert into notifications (user_id, gig_id, kind, title, body)
    values (r.user_id, r.gig_id, 'reminder',
            case when (r.g).gig_date = local_now::date then 'Today: ' else 'Tomorrow: ' end
              || r.client || ' (you''re confirmed)',
            fmt_gig(r.g) || ' · ' || r.venue);
  end loop;

  -- One hour after service ends: ask each booked shucker how it went.
  for r in
    select a.gig_id, a.user_id, g.client
    from assignments a
    join gigs g on g.id = a.gig_id and g.status = 'open'
    where ((g.gig_date + g.service_end) at time zone 'America/New_York') + interval '1 hour' <= now()
      and ((g.gig_date + g.service_end) at time zone 'America/New_York') + interval '2 days' > now()
      and not exists (select 1 from reminders_sent s where s.gig_id = a.gig_id and s.user_id = a.user_id and s.kind = 'recap')
      and not exists (select 1 from gig_reports x where x.gig_id = a.gig_id and x.user_id = a.user_id)
  loop
    insert into reminders_sent values (r.gig_id, r.user_id, 'recap') on conflict do nothing;
    insert into notifications (user_id, gig_id, kind, title, body)
    values (r.user_id, r.gig_id, 'recap', 'How did ' || r.client || ' go?',
            'Tap to rate the gig and log your oysters. Takes 10 seconds.');
  end loop;
end $$;

do $$ begin
  perform cron.unschedule('crew-reminders');
exception when others then null; end $$;
select cron.schedule('crew-reminders', '*/15 * * * *', 'select public.send_reminders()');

-- Every notification row → phone push (through the send-push Edge Function).
create or replace function public.push_notification() returns trigger
language plpgsql security definer set search_path = public as $$
declare url text; secret text;
begin
  select value into url from app_settings where key = 'push_url';
  select value into secret from app_settings where key = 'push_secret';
  if url is null or secret is null then return new; end if;
  if not exists (select 1 from push_subscriptions where user_id = new.user_id) then return new; end if;
  -- New-gig alerts still land in the app's Alerts tab; only the phone push is skipped if they turned it off.
  if new.kind = 'new_gig' and exists (select 1 from profiles where id = new.user_id and not notify_new_gigs) then return new; end if;
  perform net.http_post(
    url := url,
    headers := jsonb_build_object('Content-Type','application/json','x-push-secret', secret),
    body := jsonb_build_object('user_id', new.user_id, 'title', new.title, 'body', new.body,
                               'tag', coalesce(new.gig_id::text, new.id::text),
                               'url', case when new.kind in ('signup','swap_request','checkin','report') and exists (select 1 from profiles where id = new.user_id and role = 'admin') then 'admin.html' else './' end)
  );
  return new;
end $$;
drop trigger if exists push_notification on public.notifications;
create trigger push_notification after insert on public.notifications
  for each row execute function public.push_notification();

-- Day-of check-in: a booked shucker taps "I'm here" on the gig date (New York time). Rutvik gets a notification.
create or replace function public.check_in(p_gig bigint) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare g gigs; t timestamptz;
begin
  select * into g from gigs where id = p_gig;
  if g.id is null or g.status <> 'open' then raise exception 'Gig not found'; end if;
  if g.gig_date <> (now() at time zone 'America/New_York')::date then raise exception 'Check-in opens on the day of the gig'; end if;
  update assignments set checked_in_at = coalesce(checked_in_at, now())
   where gig_id = p_gig and user_id = auth.uid() returning checked_in_at into t;
  if t is null then raise exception 'You''re not booked on this gig'; end if;
  if t = now() then
    insert into notifications (user_id, gig_id, kind, title, body)
    select p.id, g.id, 'checkin',
           (select coalesce(nullif(full_name, ''), email) from profiles where id = auth.uid()) || ' checked in',
           g.client || ' · ' || to_char(now() at time zone 'America/New_York', 'FMHH12:MI AM')
    from profiles p where p.role = 'admin' and p.status = 'approved';
  end if;
  return t;
end $$;

-- Tell Rutvik when a recap comes in.
create or replace function public.after_report() returns trigger
language plpgsql security definer set search_path = public as $$
declare g gigs;
begin
  select * into g from gigs where id = new.gig_id;
  insert into notifications (user_id, gig_id, kind, title, body)
  select p.id, g.id, 'report',
         (select coalesce(nullif(full_name, ''), email) from profiles where id = new.user_id) || ' rated ' || g.client || ' ' || repeat('★', new.rating),
         concat_ws(' · ', case when new.oysters is not null then new.oysters || ' oysters' end, nullif(new.note, ''))
  from profiles p where p.role = 'admin' and p.status = 'approved' and tg_op = 'INSERT';
  return new;
end $$;
drop trigger if exists after_report on public.gig_reports;
create trigger after_report after insert on public.gig_reports
  for each row execute function public.after_report();

-- A shucker's own history for their profile page: gigs worked, their pay and whether it's been paid.
create or replace function public.my_history()
returns table (gig_id bigint, gig_date date, client text, venue text, amount numeric, paid_at timestamptz, checked_in_at timestamptz, rating int, oysters int)
language sql stable security definer set search_path = public as $$
  select g.id, g.gig_date, g.client, g.venue, coalesce(p.amount, r.rate), p.paid_at, a.checked_in_at, gr.rating, gr.oysters
  from assignments a
  join gigs g on g.id = a.gig_id and g.status = 'open' and g.gig_date <= (now() at time zone 'America/New_York')::date
  left join crew_pay p on p.gig_id = a.gig_id and p.user_id = a.user_id
  left join crew_rates r on r.user_id = a.user_id
  left join gig_reports gr on gr.gig_id = a.gig_id and gr.user_id = a.user_id
  where a.user_id = auth.uid() and is_crew()
  order by g.gig_date desc;
$$;

-- Admin: take someone off the crew. Keeps their past gigs and pay records,
-- frees their spots on upcoming gigs, and stops their alerts. They can't use the app afterwards.
create or replace function public.remove_crew(p_user uuid) returns int
language plpgsql security definer set search_path = public as $$
declare freed int;
begin
  if not is_admin() then raise exception 'Only an admin can remove crew'; end if;
  if p_user = auth.uid() then raise exception 'You can''t remove yourself'; end if;
  perform set_config('crew.swapping', 'on', true);
  delete from assignments a using gigs g
   where a.gig_id = g.id and a.user_id = p_user and g.gig_date >= (now() at time zone 'America/New_York')::date;
  get diagnostics freed = row_count;
  perform set_config('crew.swapping', 'off', true);
  delete from availability v using gigs g where v.gig_id = g.id and v.user_id = p_user and g.gig_date >= (now() at time zone 'America/New_York')::date;
  update swap_requests set status = 'cancelled' where status = 'pending' and (from_user = p_user or to_user = p_user);
  delete from push_subscriptions where user_id = p_user;
  update profiles set status = 'removed' where id = p_user;
  return freed;
end $$;
revoke all on function public.remove_crew(uuid) from public, anon;

-- ───────── Google Calendar backup ─────────
-- Whenever crew are assigned or removed, or a gig changes, send the gig's final state to the
-- Google Apps Script in google-calendar/ (it keeps one invite per gig, with the booked crew as guests).
-- Runs at the end of each change (deferred), so a swap sends one clean update. Pay is never sent.
create or replace function public.cal_payload(p_gig bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', g.id, 'client', g.client, 'venue', g.venue, 'gig_date', g.gig_date,
    'setup_time', g.setup_time, 'service_start', g.service_start, 'service_end', g.service_end,
    'oysters', g.oysters, 'details', g.details, 'onsite_contact', g.onsite_contact, 'status', g.status,
    'emails', coalesce((select jsonb_agg(p.email order by p.full_name) from assignments a join profiles p on p.id = a.user_id
                         where a.gig_id = g.id and p.email <> ''), '[]'::jsonb),
    'names', coalesce((select jsonb_agg(p.full_name order by p.full_name) from assignments a join profiles p on p.id = a.user_id
                        where a.gig_id = g.id), '[]'::jsonb))
  from gigs g where g.id = p_gig;
$$;

create or replace function public.cal_send(p_gig bigint, p_delete boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare url text; secret text; body jsonb;
begin
  select value into url from app_settings where key = 'cal_url';
  select value into secret from app_settings where key = 'cal_secret';
  if url is null or secret is null then return; end if;
  -- Only gigs posted after the sync was switched on get invites (older gigs were already on everyone's calendar).
  if exists (select 1 from app_settings st join gigs g on g.id = p_gig where st.key = 'cal_since' and g.created_at < st.value::timestamptz) then return; end if;
  if p_delete then body := jsonb_build_object('secret', secret, 'action', 'delete', 'gig_id', p_gig);
  else
    body := jsonb_build_object('secret', secret, 'action', 'sync', 'gig', cal_payload(p_gig));
    if body->'gig' is null or body->'gig' = 'null'::jsonb then return; end if;
  end if;
  perform net.http_post(url := url, headers := jsonb_build_object('Content-Type','application/json'), body := body);
end $$;
revoke all on function public.cal_payload(bigint), public.cal_send(bigint, boolean) from public, anon, authenticated;

create or replace function public.cal_on_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('crew.importing', true) = 'on' then return null; end if;
  if tg_table_name = 'assignments' then
    perform cal_send(coalesce(new.gig_id, old.gig_id));
  elsif tg_op = 'DELETE' then
    perform cal_send(old.id, true);
  elsif (new.client, new.venue, new.gig_date, new.setup_time, new.service_start, new.service_end, new.oysters, new.details, new.onsite_contact, new.status)
        is distinct from (old.client, old.venue, old.gig_date, old.setup_time, old.service_start, old.service_end, old.oysters, old.details, old.onsite_contact, old.status) then
    perform cal_send(new.id);
  end if;
  return null;
end $$;
drop trigger if exists cal_assign on public.assignments;
create constraint trigger cal_assign after insert or delete on public.assignments
  deferrable initially deferred for each row execute function public.cal_on_change();
drop trigger if exists cal_gig on public.gigs;
create constraint trigger cal_gig after update or delete on public.gigs
  deferrable initially deferred for each row execute function public.cal_on_change();

-- Run once after setup (and any time you want to re-check): invites for every upcoming gig with crew.
create or replace function public.cal_sync_all() returns int
language plpgsql security definer set search_path = public as $$
declare n int := 0; r record;
begin
  if auth.uid() is not null and not is_admin() then raise exception 'Admins only'; end if;
  for r in select distinct g.id from gigs g join assignments a on a.gig_id = g.id
           where g.status = 'open' and g.gig_date >= (now() at time zone 'America/New_York')::date
             and g.created_at >= coalesce((select value::timestamptz from app_settings where key = 'cal_since'), '-infinity') loop
    perform cal_send(r.id); n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.cal_sync_all() from public, anon;

-- Team page: how many gigs each person has worked and oysters they reported. No pay, no gig names.
create or replace function public.team_stats()
returns table (user_id uuid, gigs int, oysters int)
language sql stable security definer set search_path = public as $$
  select a.user_id, count(*)::int, coalesce(sum(gr.oysters), 0)::int
  from assignments a
  join gigs g on g.id = a.gig_id and g.status = 'open' and g.gig_date <= (now() at time zone 'America/New_York')::date
  left join gig_reports gr on gr.gig_id = a.gig_id and gr.user_id = a.user_id
  where is_crew()
  group by a.user_id;
$$;
revoke all on function public.team_stats() from public, anon;

-- Profile photos: public bucket, each person can only write inside their own folder.
do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public) values ('avatars', 'avatars', true) on conflict (id) do nothing;
    drop policy if exists "avatar insert own" on storage.objects;
    drop policy if exists "avatar update own" on storage.objects;
    drop policy if exists "avatar delete own" on storage.objects;
    drop policy if exists "avatar read" on storage.objects;
    create policy "avatar read" on storage.objects for select to authenticated using (bucket_id = 'avatars');
    create policy "avatar insert own" on storage.objects for insert to authenticated
      with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
    create policy "avatar update own" on storage.objects for update to authenticated
      using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
      with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
    create policy "avatar delete own" on storage.objects for delete to authenticated
      using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
  end if;
end $$;

-- Internal functions are not callable from the app.
revoke execute on function public.send_reminders() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.push_notification() from public, anon, authenticated;
revoke execute on function public.after_report() from public, anon, authenticated;

-- ───────────── Row level security ─────────────
alter table public.profiles enable row level security;
alter table public.gigs enable row level security;
alter table public.availability enable row level security;
alter table public.assignments enable row level security;
alter table public.swap_requests enable row level security;
alter table public.notifications enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.reminders_sent enable row level security;
alter table public.gig_reports enable row level security;
alter table public.crew_rates enable row level security;
alter table public.crew_pay enable row level security;
alter table public.crew_credits enable row level security;
alter table public.gig_notes enable row level security;
alter table public.weekly_digest_sent enable row level security;

do $$ declare t text; p record; begin
  for p in select policyname, tablename from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- profiles: see yourself; approved crew see each other (names for crewmates and swaps); admin sees and edits all.
create policy "profiles read" on public.profiles for select using (id = auth.uid() or is_crew());
create policy "profiles self update" on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
create policy "profiles admin" on public.profiles for all using (is_admin()) with check (is_admin());

-- gigs: approved crew read; admin writes.
create policy "gigs read" on public.gigs for select using (is_crew());
create policy "gigs admin" on public.gigs for all using (is_admin()) with check (is_admin());

-- availability: crew add/remove their own; crew see their own; admin sees all.
create policy "avail read" on public.availability for select using (user_id = auth.uid() or is_admin());
create policy "avail add" on public.availability for insert with check (user_id = auth.uid() and is_crew());
create policy "avail remove" on public.availability for delete using (user_id = auth.uid() or is_admin());

-- assignments: you only see the crew on gigs you're booked on; admin sees all.
create policy "assign read" on public.assignments for select using (is_admin() or is_on_gig(gig_id));

-- gig reports: you file and edit your own for gigs you worked; admin sees all.
-- pay: admin only.
create policy "rates admin" on public.crew_rates for all using (is_admin()) with check (is_admin());
create policy "pay admin" on public.crew_pay for all using (is_admin()) with check (is_admin());
create policy "notes admin" on public.gig_notes for all using (is_admin()) with check (is_admin());
create policy "credits admin" on public.crew_credits for all using (is_admin()) with check (is_admin());
-- each shucker can read their own commissions (gig pay comes through my_history()).
create policy "credits own read" on public.crew_credits for select using (user_id = auth.uid());
create policy "report read" on public.gig_reports for select using (user_id = auth.uid() or is_admin());
create policy "report add" on public.gig_reports for insert with check (user_id = auth.uid() and is_on_gig(gig_id) and is_crew());
create policy "report edit" on public.gig_reports for update using (user_id = auth.uid()) with check (user_id = auth.uid() and is_on_gig(gig_id));
create policy "assign admin" on public.assignments for all using (is_admin()) with check (is_admin());

-- swaps: involved people and admin read; creation goes through request_swap().
create policy "swap read" on public.swap_requests for select using (from_user = auth.uid() or to_user = auth.uid() or is_admin());

-- notifications: your own.
create policy "notif read" on public.notifications for select using (user_id = auth.uid());
create policy "notif mark read" on public.notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());

-- push subscriptions: your own.
create policy "push own" on public.push_subscriptions for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Table access for signed-in users (row level security above decides which rows).
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.profiles, public.gigs, public.availability, public.assignments,
  public.swap_requests, public.notifications, public.push_subscriptions to authenticated;
grant select, insert, update on public.gig_reports to authenticated;
grant select, insert, update, delete on public.crew_rates, public.crew_pay, public.crew_credits, public.gig_notes to authenticated;
revoke all on public.crew_rates, public.crew_pay, public.crew_credits, public.gig_notes from anon;
revoke all on public.app_settings, public.reminders_sent, public.weekly_digest_sent from anon, authenticated;
grant execute on function public.my_history(), public.check_in(bigint), public.request_swap(bigint, uuid), public.cancel_swap(bigint), public.decide_swap(bigint, boolean),
  public.is_admin(), public.is_crew(), public.is_on_gig(bigint), public.gig_fill(), public.team_stats(), public.remove_crew(uuid) to authenticated;

-- Live updates in the app and dashboard.
do $$ begin
  alter publication supabase_realtime add table public.gigs, public.availability, public.assignments, public.swap_requests, public.notifications, public.profiles;
exception when others then null; end $$;
