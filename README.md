# HomeGuard Monitoring Agent v3

This version implements the SRS baseline for a single Monitoring Node process:

- first-run Monitoring Agent Code pairing
- strong long-lived local pairing credential
- invalid/revoked credential forces re-pair
- router admin password is prompted on every start and never persisted
- no router ID/mapping ID/pool ID/control key is entered by the operator
- router configuration is fetched dynamically from the trusted backend
- Router Factory + common adapter contract
- Virtual Router for safe development/testing
- TP-Link TL-WR820N v2 adapter based on the supplied proven protocol implementation
- completion-based non-overlapping scan scheduler
- independent heartbeat
- successful-complete-scan session reconciliation
- failed scan never closes sessions
- restart recovery: open sessions remain open
- one open activity session per monitoring-node/device via partial unique index
- backend access is through a narrow Supabase Edge Function; the service-role key never goes to the agent

## Setup

```bash
npm install
cp .env.example .env
# edit AGENT_API_URL
npm start
```

The first start asks for the Monitoring Agent Code. Every start of a non-virtual router asks for the router admin password.

## Database migration

Apply `supabase/migrations/001_monitoring_agent_credentials.sql` before pairing.

Deploy `supabase/functions/monitoring-agent/index.ts` as the trusted backend. The Edge Function uses the Supabase service-role key only on the server side.

## Virtual Router test

Use `ROUTER_DRIVER=virtual` only as a development override. The normal production path uses the router_type returned by the backend.

Edit `src/simulator/virtual-router-state.json` while the agent is running to simulate connected/disconnected devices or set `scanFailure=true` to verify that an unsuccessful scan does not close an existing session.

## TP-Link

The supplied `tp_link_router.cjs` protocol implementation is retained and wrapped behind the common Router interface. The wrapper injects IP, port, and the in-memory password at runtime; these are not stored in `.env` or the database.

Do not enable SSID writes until read-only authentication, client scan, and SSID-state tests pass against the physical router.
