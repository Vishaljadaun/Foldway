begin;
create table foldway_private.activity (
 id bigint generated always as identity primary key,
 actor uuid, username text, action text not null, detail text, bytes bigint,
 at timestamptz not null default clock_timestamp()
);
create index activity_actor_page on foldway_private.activity(actor,id desc);
create table foldway_private.pending (
 actor uuid not null, object_key text not null, title text not null, bytes bigint,
 action text not null check (action in ('upload','delete')), started timestamptz not null default now(),
 primary key(actor,object_key)
);
create table foldway_private.recovery (
 actor uuid primary key references auth.users(id) on delete cascade, digest text not null,
 claim uuid, claimed_at timestamptz
);
create table foldway_private.password_resets (
 actor uuid primary key references auth.users(id) on delete cascade, changed_at timestamptz not null
);
alter table foldway_private.password_resets enable row level security;
revoke all on foldway_private.activity,foldway_private.pending,foldway_private.recovery,foldway_private.password_resets from public,anon,authenticated;
alter table foldway_private.activity enable row level security;
alter table foldway_private.pending enable row level security;
alter table foldway_private.recovery enable row level security;
grant select,insert,update,delete on all tables in schema foldway_private to service_role;
grant usage,select on all sequences in schema foldway_private to service_role;

create function foldway_private.title_for(k text) returns text language plpgsql immutable set search_path='' as $$
declare encoded text;
begin
 encoded:=translate(substr(split_part(k,'/',2),38),'-_','+/');
 if encoded='' then return split_part(k,'/',2); end if;
 return convert_from(decode(rpad(encoded,((length(encoded)+3)/4)*4,'='),'base64'),'UTF8');
exception when others then return split_part(k,'/',2); end;
$$;

create function foldway_private.auth_event() returns trigger language plpgsql security definer set search_path='' as $$
declare u uuid; e text; n text;
begin
 if tg_table_name='users' then
   u:=new.id; n:=split_part(new.email,'@',1);
   if tg_op='INSERT' then e:='Account created'; else
     e:='Password changed';
     delete from foldway_private.recovery where actor=u;
     insert into foldway_private.password_resets values(u,clock_timestamp()) on conflict(actor) do update set changed_at=excluded.changed_at;
   end if;
 elsif tg_op='INSERT' then u:=new.user_id; e:='Signed in';
 else u:=old.user_id; e:='Session ended'; end if;
 insert into foldway_private.activity(actor,username,action) values(u,n,e);
 return null;
end;
$$;
revoke all on function foldway_private.auth_event() from public,anon,authenticated;
create trigger foldway_account_created after insert on auth.users for each row execute function foldway_private.auth_event();
create trigger foldway_password_changed after update of encrypted_password on auth.users for each row when(old.encrypted_password is distinct from new.encrypted_password) execute function foldway_private.auth_event();
create trigger foldway_session_start after insert on auth.sessions for each row execute function foldway_private.auth_event();
create trigger foldway_session_end after delete on auth.sessions for each row execute function foldway_private.auth_event();

create function foldway_private.sync_files(u uuid) returns void language plpgsql security invoker set search_path='' as $$
begin
 with resolved as (
  delete from foldway_private.pending p where p.actor=u and (
   (p.action='upload' and exists(select 1 from storage.objects o where o.bucket_id='foldway-files' and o.name=p.object_key and o.owner_id=u::text))
   or (p.action='delete' and not exists(select 1 from storage.objects o where o.bucket_id='foldway-files' and o.name=p.object_key))
  ) returning *)
 insert into foldway_private.activity(actor,action,detail,bytes)
 select u,case r.action when 'upload' then 'File uploaded' else 'File deleted' end,r.title,
 case when r.action='upload' then (select (o.metadata->>'size')::bigint from storage.objects o where o.bucket_id='foldway-files' and o.name=r.object_key) else r.bytes end from resolved r;
 with expired as (delete from foldway_private.pending where actor=u and started<now()-interval '1 hour' returning *)
 insert into foldway_private.activity(actor,action,detail,bytes) select u,'Transfer expired',title,bytes from expired;
end;
$$;
create function public.fw_drive(u uuid, op text, args jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path='' as $$
declare n int; occupied int; k text; title text; amount bigint; rec storage.objects%rowtype; items jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended(u::text,0));
 perform foldway_private.sync_files(u);
 if op='activity' then
   select coalesce(jsonb_agg(to_jsonb(t) order by t.id desc),'[]') into items from
    (select id,at,action,detail,bytes from foldway_private.activity where actor=u and id<coalesce((args->>'before')::bigint,9223372036854775807) order by id desc limit 30)t;
   return items;
 end if;
 if op in ('list','reserve') then
   select count(*) into n from storage.objects where bucket_id='foldway-files' and owner_id=u::text;
   select n+count(*) into occupied from foldway_private.pending where actor=u and action='upload';
   if op='list' then
     select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',split_part(name,'/',2),'title',foldway_private.title_for(name),'created_at',created_at,'metadata',jsonb_build_object('size',(metadata->>'size')::bigint)) order by created_at desc),'[]') into items
     from storage.objects where bucket_id='foldway-files' and owner_id=u::text;
     if args->>'reason' in ('open','refresh') then insert into foldway_private.activity(actor,action) values(u,case args->>'reason' when 'open' then 'Drive opened' else 'Drive refreshed' end); end if;
     return jsonb_build_object('files',items,'used',n,'pending',occupied-n,'maxFiles',10,'maxBytes',50000000,
       'hasRecovery',exists(select 1 from foldway_private.recovery where actor=u));
   end if;
   title:=args->>'title'; amount:=(args->>'size')::bigint;
   if title is null or length(title)=0 or octet_length(title)>512 or amount is null or amount<0 then return '{"error":"Invalid file details","status":400}'; end if;
   if amount>50000000 or occupied>=10 then
      insert into foldway_private.activity(actor,action,detail,bytes) values(u,case when amount>50000000 then 'Upload blocked by size limit' else 'Upload blocked by file limit' end,title,amount);
      if amount>50000000 then return '{"error":"This file exceeds 50 MB.","status":413}'; end if;
      return '{"error":"All 10 file slots are occupied. Delete a file or wait for a current upload to finish.","status":409}';
   end if;
   k:=u::text||'/'||gen_random_uuid()::text||'-'||rtrim(translate(replace(encode(convert_to(title,'UTF8'),'base64'),chr(10),''),'+/','-_'),'=');
   insert into foldway_private.pending(actor,object_key,title,bytes,action) values(u,k,title,amount,'upload');
   insert into foldway_private.activity(actor,action,detail,bytes) values(u,'Upload started',title,amount);
   return jsonb_build_object('key',split_part(k,'/',2));
 end if;
 if op in ('finish','cancel') then
   k:=u::text||'/'||(args->>'key');
   if exists(select 1 from storage.objects where bucket_id='foldway-files' and name=k and owner_id=u::text) then return '{"ok":true}'; end if;
   if op='cancel' then
    with failed as (delete from foldway_private.pending where actor=u and action='upload' and object_key=k returning *)
    insert into foldway_private.activity(actor,action,detail,bytes) select u,'Upload interrupted',title,bytes from failed;
    return '{"ok":true}';
   end if;
   return '{"error":"Upload is not available yet. Refresh your drive.","status":409}';
 end if;
 if op='search' then
   insert into foldway_private.activity(actor,action,detail) values(u,'Searched files',left(args->>'term',150)); return '{"ok":true}';
 end if;
 if op in ('lookup','download','remove','deleteComplete') then
   if op='deleteComplete' then return '{"ok":true}'; end if;
   select * into rec from storage.objects where id=(args->>'id')::uuid and bucket_id='foldway-files' and owner_id=u::text and split_part(name,'/',1)=u::text;
   if not found then return '{"error":"File unavailable.","status":404}'; end if;
   title:=foldway_private.title_for(rec.name);amount:=(rec.metadata->>'size')::bigint;
   if op='remove' then
     insert into foldway_private.pending(actor,object_key,title,bytes,action) values(u,rec.name,title,amount,'delete') on conflict do nothing;
   elsif op='download' then insert into foldway_private.activity(actor,action,detail,bytes) values(u,'Download started',title,amount);
   end if;
   return jsonb_build_object('key',rec.name,'title',title);
 end if;
 return '{"error":"Unknown operation.","status":400}';
end;
$$;

-- The client can stream only to an outstanding reservation for its own account.
create function foldway_private.can_upload(k text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from foldway_private.pending where actor=(select auth.uid()) and action='upload' and object_key=k and started>now()-interval '1 hour')
 and exists(select 1 from auth.sessions s left join foldway_private.password_resets r on r.actor=s.user_id where s.id=nullif(auth.jwt()->>'session_id','')::uuid and s.user_id=(select auth.uid()) and (r.changed_at is null or s.created_at>r.changed_at))
$$;
grant usage on schema foldway_private to authenticated;
revoke all on function foldway_private.can_upload(text) from public,anon;
grant execute on function foldway_private.can_upload(text) to authenticated;
drop policy foldway_upload on storage.objects;
drop policy foldway_read on storage.objects;
drop policy foldway_delete on storage.objects;
create policy foldway_reserved_upload on storage.objects for insert to authenticated with check (
 bucket_id='foldway-files' and owner_id=(select auth.uid()::text) and foldway_private.can_upload(name)
);

-- Read access to session IDs is confined to a non-exposed helper owned by the database.
create function foldway_private.live_session(u uuid,s uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from auth.sessions a left join foldway_private.password_resets r on r.actor=a.user_id where a.id=s and a.user_id=u and (r.changed_at is null or a.created_at>r.changed_at))
$$;
revoke all on function foldway_private.live_session(uuid,uuid) from public,authenticated,anon;
grant execute on function foldway_private.live_session(uuid,uuid) to service_role;
create or replace function public.fw_session_active(u uuid,s uuid) returns boolean language sql stable security invoker set search_path='' as $$
 select foldway_private.live_session(u,s);
$$;

create function foldway_private.account_id(n text) returns uuid language sql stable security definer set search_path='' as $$
 select id from auth.users where email=n||'@accounts.foldway.invalid'
$$;
revoke all on function foldway_private.account_id(text) from public,anon,authenticated;
grant execute on function foldway_private.account_id(text) to service_role;
create function public.fw_account(op text,n text, h text default '',ticket uuid default null) returns jsonb language plpgsql security invoker set search_path='' as $$
declare u uuid:=foldway_private.account_id(n); nonce uuid; affected int;
begin
 if op='loginFailed' then
  insert into foldway_private.activity(actor,username,action) values(u,left(n,32),'Sign-in failed'); return '{}';
 end if;
 if u is null then return '{}'; end if;
 if op='issue' then
  insert into foldway_private.recovery(actor,digest) values(u,h) on conflict(actor) do update set digest=excluded.digest,claim=null,claimed_at=null;
  insert into foldway_private.activity(actor,action) values(u,'Recovery code generated'); return '{"ok":true}';
 elsif op='claim' then
  nonce:=gen_random_uuid();
  update foldway_private.recovery set claim=nonce,claimed_at=now() where actor=u and digest=h and (claim is null or claimed_at<now()-interval '5 minutes');
  get diagnostics affected=row_count;
  if affected=1 then return jsonb_build_object('user',u,'ticket',nonce); end if;
 elsif op='release' then
  update foldway_private.recovery set claim=null,claimed_at=null where actor=u and claim=ticket;
 elsif op='consume' then
  delete from foldway_private.recovery where actor=u and claim=ticket;
  insert into foldway_private.activity(actor,action) values(u,'Account recovered');
 end if;
 return '{}';
end;
$$;
revoke all on function foldway_private.sync_files(uuid),foldway_private.title_for(text) from public,anon,authenticated;
grant execute on function foldway_private.sync_files(uuid),foldway_private.title_for(text) to service_role;
revoke all on function public.fw_account(text,text,text,uuid),public.fw_drive(uuid,text,jsonb),public.fw_session_active(uuid,uuid) from public,anon,authenticated;
grant execute on function public.fw_account(text,text,text,uuid),public.fw_drive(uuid,text,jsonb),public.fw_session_active(uuid,uuid) to service_role;
commit;
