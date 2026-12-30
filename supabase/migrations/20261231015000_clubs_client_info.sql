begin;
-- Some Supabase browser builds prepend the SDK identifier to x-client-info.
-- Accept the club token by itself or as a single comma-separated component.
-- Ambiguous, malformed or repeated scope tokens always select the empty scope.
create or replace function public.club_id() returns bigint
language sql stable set search_path='' as $$
 with header as (
   select coalesce(nullif(current_setting('request.headers',true),'')::jsonb->>'x-client-info','') as h
 ), scopes as (
   select btrim(part) as tag from header, lateral string_to_table(h,',') part
   where lower(part) like '%yarka-club%'
 )
 select case when count(*)=0 then 1
             when count(*)=1 and min(tag) ~ '^yarka-club/[1-9][0-9]{0,14}$'
             then split_part(min(tag),'/',2)::bigint
             else 0 end
 from scopes
$$;
do $$
declare saved text:=current_setting('request.headers',true);
begin
 perform set_config('request.headers','{"x-client-info":"supabase-js/2.121.0; platform=browser, yarka-club/2"}',true);
 if public.club_id()<>2 then raise exception 'Browser scope'; end if;
 perform set_config('request.headers','{"x-client-info":"yarka-club/3"}',true);
 if public.club_id()<>3 then raise exception 'Direct scope'; end if;
 perform set_config('request.headers','{"x-client-info":"yarka-club/1, yarka-club/3"}',true);
 if public.club_id()<>0 then raise exception 'Ambiguous scope'; end if;
 perform set_config('request.headers','{"x-client-info":"yarka-club/0"}',true);
 if public.club_id()<>0 then raise exception 'Invalid scope'; end if;
 perform set_config('request.headers','{}',true);
 if public.club_id()<>1 then raise exception 'Legacy scope'; end if;
 perform set_config('request.headers',coalesce(saved,''),true);
end $$;
commit;
