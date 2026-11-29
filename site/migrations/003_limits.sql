create table if not exists limit_hits (
  tag text primary key,
  start_ms bigint not null,
  count integer not null
);

create table if not exists limit_quotas (
  tag text primary key,
  questions integer not null default 0,
  features integer not null default 0,
  reviews integer not null default 0,
  start_ms bigint not null
);

create table if not exists limit_mail (
  id integer primary key,
  start_ms bigint,
  count integer not null
);
