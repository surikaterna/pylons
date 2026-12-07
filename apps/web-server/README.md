# Private authoritative Bun server

Bearer credentials derive verified tenant before source/provider work. Actual public
Core/HTTP reader/server-loader composition applies only current successful reads
and runs providers locally; every guarded invocation reauthorizes.
Bounded streamed JSON and fixed error boundaries do not echo documents/errors/headers.
Native HTTP rejects browser bypass and foreign metadata. Private operator controls
supervise the lab only; not a production authentication scheme or publishable server package.
Original early HTTP boundary/entry remain in `tests/feasibility/apps/web-server`.
The host can explicitly withdraw a tenant's installed providers without closing
the other tenant. A denied or unavailable metadata read alone does not withdraw
providers. See [runbook](../../docs/demo.md) for shutdown and drain.
