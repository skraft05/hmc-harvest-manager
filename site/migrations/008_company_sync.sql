create table if not exists company_sync_state (
  company_id text primary key references companies(id) on delete cascade,
  last_seq bigint not null default 0,
  workspace_version integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists sync_entities (
  company_id text not null references companies(id) on delete cascade,
  collection text not null,
  entity_id text not null,
  version integer not null default 1,
  sync_seq bigint not null,
  payload jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by_seat_id text,
  deleted_at timestamptz,
  primary key (company_id, collection, entity_id)
);

create index if not exists sync_entities_company_seq_idx
  on sync_entities (company_id, sync_seq);

create table if not exists sync_ops (
  company_id text not null references companies(id) on delete cascade,
  op_id text not null,
  seat_id text not null,
  collection text not null,
  entity_id text not null,
  sync_seq bigint not null,
  applied_at timestamptz not null default now(),
  primary key (company_id, op_id)
);

create index if not exists sync_ops_company_applied_idx
  on sync_ops (company_id, applied_at);
