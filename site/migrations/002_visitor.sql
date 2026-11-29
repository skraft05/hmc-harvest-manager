alter table submissions add column if not exists visitor text not null default '';

create index if not exists submissions_kind_visitor_idx
  on submissions (kind, visitor);
