-- HomeGuard Monitoring Agent security + session integrity
create table if not exists public.agent_credentials (
  id uuid primary key default gen_random_uuid(),
  monitoring_node_id uuid not null references public.monitoring_nodes(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  credential_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  expires_at timestamptz,
  instance_id text
);

create index if not exists idx_agent_credentials_node_active
  on public.agent_credentials(monitoring_node_id)
  where revoked_at is null;

-- One continuous session per monitoring node/device.
create unique index if not exists uq_activity_data_open_node_device
  on public.activity_data(monitoring_node_id, device_id)
  where off_time is null;

alter table public.agent_credentials enable row level security;
-- No client-facing policy is intentionally created. Only the trusted Edge Function
-- using the service role accesses this table.
