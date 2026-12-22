-- Super la Tif: run once in the Supabase SQL editor.
-- Tables live in a schema the Data API does not expose. Visitors can only call
-- the functions granted to "anon" at the end of this file.

begin;

create schema tif;
revoke all on schema tif from public;

create table tif.settings (
  only_row boolean primary key default true check (only_row),
  closes_at timestamptz not null
);
insert into tif.settings (closes_at) values ('2027-01-01 20:00 Europe/Paris');

create table tif.people (
  id bigint generated always as identity primary key,
  name text not null check (char_length(name) between 1 and 24),
  token_hash text not null unique,
  created_at timestamptz not null default now()
);
create unique index people_name_key on tif.people (lower(name));

create table tif.cuts (
  id int primary key,
  name text not null check (char_length(name) between 1 and 32),
  person_id bigint not null references tif.people,
  image text not null,
  hidden boolean not null default false, -- set to true to take down an abusive cut
  created_at timestamptz not null default now()
);

create table tif.votes (
  cut_id int not null references tif.cuts on delete cascade,
  person_id bigint not null references tif.people on delete cascade,
  amount int not null check (amount between 1 and 500),
  updated_at timestamptz not null default now(),
  primary key (cut_id, person_id)
);

-- Biggest pot first; on a tie the oldest cut wins.
create view tif.ranking as
select c.id, c.name, p.name as suggested_by,
       coalesce(sum(v.amount), 0)::int as total, count(v.amount)::int as votes
from tif.cuts c
join tif.people p on p.id = c.person_id
left join tif.votes v on v.cut_id = c.id
where not c.hidden
group by c.id, p.name
order by total desc, c.id;

-- For the owner: every pledge, and who owes what for the winning cut.
create view tif.pledges as
select c.id as cut_id, c.name as cut, c.hidden, p.name as person, v.amount, v.updated_at
from tif.votes v
join tif.cuts c on c.id = v.cut_id
join tif.people p on p.id = v.person_id
order by c.id, v.amount desc;

create view tif.to_collect as
select cut, person, amount from tif.pledges
where cut_id = (select id from tif.ranking where total > 0 limit 1);

create function tif.person_id(p_token text) returns bigint
language plpgsql stable set search_path = '' as $$
declare found_id bigint;
begin
  select id into found_id from tif.people
  where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if found_id is null then raise exception 'unknown_person'; end if;
  return found_id;
end $$;

create function tif.clean_name(p_name text, p_max int) returns text
language plpgsql immutable set search_path = '' as $$
declare cleaned text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if char_length(cleaned) not between 1 and p_max then raise exception 'bad_name'; end if;
  return cleaned;
end $$;

create function tif.check_open() returns void
language plpgsql stable set search_path = '' as $$
begin
  if now() >= (select closes_at from tif.settings) then raise exception 'closed'; end if;
end $$;

create function public.tif_state(p_token text default null) returns json
language sql stable security definer set search_path = '' as $$
  with me as (
    select id, name from tif.people
    where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  )
  select json_build_object(
    'closes_at', s.closes_at,
    'closed', now() >= s.closes_at,
    'me', (select name from me),
    'next_id', (select coalesce(max(id), 0) + 1 from tif.cuts),
    'cuts', (select coalesce(json_agg(json_build_object(
        'id', r.id, 'name', r.name, 'by', r.suggested_by, 'total', r.total, 'votes', r.votes,
        'mine', (select amount from tif.votes where cut_id = r.id and person_id = (select id from me))
      ) order by r.total desc, r.id), '[]') from tif.ranking r),
    'top', (select coalesce(json_agg(t), '[]') from (
        select p.name, sum(v.amount)::int as total
        from tif.votes v
        join tif.cuts c on c.id = v.cut_id and not c.hidden
        join tif.people p on p.id = v.person_id
        group by p.id order by total desc, p.id limit 5) t)
  ) from tif.settings s
$$;

create function public.tif_image(p_cut int) returns text
language sql stable security definer set search_path = '' as $$
  select image from tif.cuts where id = p_cut and not hidden
$$;

-- Returns the secret that proves who is voting. Only its hash is stored.
create function public.tif_sign(p_name text) returns text
language plpgsql security definer set search_path = '' as $$
declare token text := gen_random_uuid()::text;
begin
  perform tif.check_open();
  insert into tif.people (name, token_hash)
  values (tif.clean_name(p_name, 24), encode(sha256(convert_to(token, 'UTF8')), 'hex'));
  return token;
exception when unique_violation then raise exception 'name_taken';
end $$;

create function public.tif_rename(p_token text, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tif.check_open();
  update tif.people set name = tif.clean_name(p_name, 24) where id = tif.person_id(p_token);
exception when unique_violation then raise exception 'name_taken';
end $$;

-- An amount of 0 withdraws the vote.
create function public.tif_vote(p_token text, p_cut int, p_amount int) returns void
language plpgsql security definer set search_path = '' as $$
declare me bigint := tif.person_id(p_token);
begin
  perform tif.check_open();
  if p_amount is null or p_amount not between 0 and 500 then raise exception 'bad_amount'; end if;
  if not exists (select 1 from tif.cuts where id = p_cut and not hidden) then raise exception 'unknown_cut'; end if;
  if p_amount = 0 then
    delete from tif.votes where cut_id = p_cut and person_id = me;
  else
    insert into tif.votes (cut_id, person_id, amount) values (p_cut, me, p_amount)
    on conflict (cut_id, person_id) do update set amount = excluded.amount, updated_at = now();
  end if;
end $$;

create function public.tif_propose(p_token text, p_name text, p_image text) returns int
language plpgsql security definer set search_path = '' as $$
declare
  me bigint := tif.person_id(p_token);
  new_id int;
begin
  perform tif.check_open();
  if p_image is null or length(p_image) > 400000
     or p_image !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' then raise exception 'bad_image'; end if;
  lock table tif.cuts in share row exclusive mode; -- keeps sticker numbers gapless
  if (select count(*) from tif.cuts where person_id = me) >= 5 or (select count(*) from tif.cuts) >= 200
  then raise exception 'too_many'; end if;
  insert into tif.cuts (id, name, person_id, image)
  values ((select coalesce(max(id), 0) + 1 from tif.cuts), tif.clean_name(p_name, 32), me, p_image)
  returning id into new_id;
  return new_id;
end $$;

revoke execute on all functions in schema tif from public;
revoke execute on function public.tif_state(text), public.tif_image(int), public.tif_sign(text),
  public.tif_rename(text, text), public.tif_vote(text, int, int), public.tif_propose(text, text, text) from public;
grant execute on function public.tif_state(text), public.tif_image(int), public.tif_sign(text),
  public.tif_rename(text, text), public.tif_vote(text, int, int), public.tif_propose(text, text, text) to anon;

commit;
