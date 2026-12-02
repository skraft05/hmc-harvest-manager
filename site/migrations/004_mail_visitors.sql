create table if not exists limit_mail_visitors (
  tag text primary key,
  sent_ms bigint not null
);
