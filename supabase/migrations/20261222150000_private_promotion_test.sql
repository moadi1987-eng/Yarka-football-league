-- Only database operators can issue these private tests. A test has no
-- signup, player or promotion and never enters the bench dispatch queue.
begin;
set local lock_timeout='5s';
alter table public.admin_alerts
  drop constraint admin_alerts_kind_check,
  add constraint admin_alerts_kind_check check (
    kind in ('member','booking','player','signup','opening')
    or (kind in ('opening_test','promotion_test') and game_id is not null and player_id is null and member_id is null and booking_id is null)
    or (kind='promotion' and game_id is not null and player_id is not null and member_id is null and booking_id is null)
  );
commit;
