-- Public reads and owner writes go through SvelteKit, never browser database clients.
begin;
create table if not exists public.research_corkboards (
  id text primary key default 'default' check (id = 'default'),
  revision bigint not null default 0 check (revision between 0 and 9007199254740990),
  board jsonb not null default '{"version":1,"name":"Reading board","cards":[],"threads":[],"camera":{"x":0,"y":0,"zoom":1}}'::jsonb,
  previous_board jsonb,
  updated_at timestamptz not null default now(),
  constraint corkboard_shape check (
    jsonb_typeof(board) = 'object'
    and board ?& array['version','name','cards','threads','camera']
    and board->'version' = '1'::jsonb
    and jsonb_typeof(board->'cards') = 'array'
    and jsonb_typeof(board->'threads') = 'array'
    and jsonb_typeof(board->'camera') = 'object'
  )
);
alter table public.research_corkboards enable row level security;
alter table public.research_corkboards force row level security;
revoke all on table public.research_corkboards from public, anon, authenticated;
grant select, insert, update on table public.research_corkboards to service_role;

create or replace function public.save_research_corkboard(expected_revision bigint, next_board jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare saved_revision bigint;
begin
  if expected_revision is null or expected_revision < 0 or expected_revision >= 9007199254740990
    or next_board is null or jsonb_typeof(next_board) is distinct from 'object'
    or next_board->'version' is distinct from '1'::jsonb then
    raise exception using errcode = '22023', message = 'Invalid corkboard or revision';
  end if;
  insert into public.research_corkboards (id) values ('default') on conflict (id) do nothing;
  update public.research_corkboards
    set previous_board = board, board = next_board,
        revision = expected_revision + 1, updated_at = now()
    where id = 'default' and revision = expected_revision
    returning revision into saved_revision;
  if found then return jsonb_build_object('saved', true, 'revision', saved_revision); end if;
  return jsonb_build_object('saved', false);
end;
$$;
revoke all on function public.save_research_corkboard(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.save_research_corkboard(bigint, jsonb) to service_role;
commit;
