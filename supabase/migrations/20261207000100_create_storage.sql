begin;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('foldway-files', 'foldway-files', false, 50000000, null)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = null;

drop policy if exists foldway_upload on storage.objects;
create policy foldway_upload on storage.objects for insert to authenticated with check (
  bucket_id = 'foldway-files' and (storage.foldername(name))[1] = (select auth.uid()::text)
  and cardinality(storage.foldername(name)) = 1 and owner_id = (select auth.uid()::text)
);
drop policy if exists foldway_read on storage.objects;
create policy foldway_read on storage.objects for select to authenticated using (
  bucket_id = 'foldway-files' and owner_id = (select auth.uid()::text)
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);
drop policy if exists foldway_delete on storage.objects;
create policy foldway_delete on storage.objects for delete to authenticated using (
  bucket_id = 'foldway-files' and owner_id = (select auth.uid()::text)
  and (storage.foldername(name))[1] = (select auth.uid()::text)
);

create schema if not exists foldway_private;
revoke all on schema foldway_private from public, anon, authenticated;
grant usage on schema foldway_private to service_role;
create table if not exists foldway_private.signup_windows (
  window_start timestamptz primary key,
  attempts integer not null
);
alter table foldway_private.signup_windows enable row level security;
revoke all on foldway_private.signup_windows from public, anon, authenticated;
grant select, insert, update, delete on foldway_private.signup_windows to service_role;
create or replace function public.foldway_allow_signup() returns boolean
language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  delete from foldway_private.signup_windows where window_start < now() - interval '2 hours';
  insert into foldway_private.signup_windows as w (window_start, attempts)
  values (date_trunc('hour', now()), 1)
  on conflict (window_start) do update set attempts = w.attempts + 1
  where w.attempts < 30 returning attempts into n;
  return n is not null;
end;
$$;
revoke all on function public.foldway_allow_signup() from public, anon, authenticated;
grant execute on function public.foldway_allow_signup() to service_role;
commit;
