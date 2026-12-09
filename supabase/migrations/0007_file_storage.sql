-- Keep images and PDFs out of database rows, so loading pages transfers text only.
-- Safe to run more than once. Does not change any existing notes, posts or boards;
-- scripts/move-files-to-storage.mjs moves their embedded files afterwards.
begin;

-- 1. Public bucket for notebook, blog and corkboard files. Rows keep only each file's URL.
--    Anyone with a file's URL can read it (the notebook is public); nobody can list the
--    bucket. Uploads go only through the website's owner-only /api/files route.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'labbook-files',
  'labbook-files',
  true,
  20971520,
  array['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 2. Cached blog-list summaries, so /blogs never downloads post bodies.
alter table public.notes add column if not exists summary jsonb;

commit;
