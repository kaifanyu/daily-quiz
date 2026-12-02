-- Expand the original board in place; its id, content, revision and backup survive.
begin;
alter table public.research_corkboards drop constraint if exists research_corkboards_id_check;
alter table public.research_corkboards add constraint research_corkboards_id_check
  check (id = 'default' or id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');

-- Dashboard reads never transfer embedded image data or complete boards.
alter table public.research_corkboards
  add column if not exists name text generated always as (board->>'name') stored,
  add column if not exists card_count integer generated always as (jsonb_array_length(board->'cards')) stored,
  add column if not exists thread_count integer generated always as (jsonb_array_length(board->'threads')) stored;

create or replace function public.save_named_research_corkboard(board_id text, expected_revision bigint, next_board jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare saved_revision bigint;
begin
  if board_id is null or expected_revision is null or expected_revision < 0 or expected_revision >= 9007199254740990
    or next_board is null or jsonb_typeof(next_board) is distinct from 'object'
    or next_board->'version' is distinct from '1'::jsonb then
    raise exception using errcode = '22023', message = 'Invalid corkboard or revision';
  end if;
  if board_id = 'default' then
    insert into public.research_corkboards (id) values ('default') on conflict (id) do nothing;
  end if;
  update public.research_corkboards
    set previous_board = board, board = next_board,
        revision = expected_revision + 1, updated_at = now()
    where id = board_id and revision = expected_revision
    returning revision into saved_revision;
  if found then return jsonb_build_object('saved', true, 'revision', saved_revision); end if;
  return jsonb_build_object('saved', false, 'missing', not exists (select 1 from public.research_corkboards where id = board_id));
end;
$$;
revoke all on function public.save_named_research_corkboard(text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.save_named_research_corkboard(text, bigint, jsonb) to service_role;
commit;
