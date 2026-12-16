alter table companies
  add column if not exists consent_version text;

alter table companies
  add column if not exists consent_accepted_at timestamptz;

update companies c
set consent_version = ts.consent_version,
    consent_accepted_at = ts.consent_accepted_at
from (
  select distinct on (c_inner.id)
    c_inner.id as company_id,
    s.consent_version,
    s.consent_accepted_at
  from companies c_inner
  join trial_signups s
    on (
      (c_inner.stripe_customer_id is not null and s.stripe_customer_id = c_inner.stripe_customer_id)
      or (c_inner.base_subscription_id is not null and s.stripe_subscription_id = c_inner.base_subscription_id)
      or (lower(c_inner.owner_email) = lower(s.email))
    )
  where s.consent_version is not null
    and s.consent_accepted_at is not null
  order by c_inner.id, s.consent_accepted_at desc, s.created_at desc
) ts
where c.id = ts.company_id
  and c.consent_version is null;
