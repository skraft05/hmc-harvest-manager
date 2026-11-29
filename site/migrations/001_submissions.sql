create table if not exists submissions (
  id text primary key,
  kind text not null,
  name text not null default '',
  text text not null,
  created_at timestamptz not null default now(),
  constraint submissions_kind_check check (kind in ('questions', 'features', 'reviews'))
);

create index if not exists submissions_kind_created_idx
  on submissions (kind, created_at desc);
