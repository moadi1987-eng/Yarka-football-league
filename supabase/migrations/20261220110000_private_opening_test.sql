-- Only privileged database operators can insert these one-off manager tests.
-- Their game reference is independent of the unique, scheduled opening alert.
begin;
set local lock_timeout='5s';
alter table public.admin_alerts
  drop constraint admin_alerts_kind_check,
  add constraint admin_alerts_kind_check check (
    kind in ('member','booking','player','signup','opening')
    or (kind='opening_test' and game_id is not null and player_id is null and member_id is null and booking_id is null)
  );
commit;
