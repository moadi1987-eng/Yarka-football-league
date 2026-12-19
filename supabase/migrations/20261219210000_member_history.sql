-- Keep booking snapshots and archive records when an administrator removes a member.
alter table public.registrations
  drop constraint registrations_member_id_fkey,
  add constraint registrations_member_id_fkey foreign key (member_id)
    references public.members(id) on delete set null;
