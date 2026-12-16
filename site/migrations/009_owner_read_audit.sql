create table if not exists owner_read_audit_log (
  id text primary key,
  actor text not null,
  company_id text not null,
  endpoint text not null,
  created_at timestamptz not null default now()
);

create index if not exists owner_read_audit_log_created_idx
  on owner_read_audit_log (created_at desc);

create index if not exists owner_read_audit_log_company_idx
  on owner_read_audit_log (company_id, created_at desc);
