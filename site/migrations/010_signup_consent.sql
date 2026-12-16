alter table trial_signups
  add column if not exists consent_version text;

alter table trial_signups
  add column if not exists consent_accepted_at timestamptz;
