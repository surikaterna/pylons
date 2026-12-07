# Pylons

Four independently installable, unpublished **0.0.0** packages: contracts, core,
HTTP metadata and Module Federation factory loading. The private three-host/two-tenant
demonstration composes those actual public APIs; it is not a bundled-plugin or RPC
substitute. The [agent handoff](docs/agent-handoff.md) identifies the integrated
source checkpoint, review status, canonical tracker and permission boundaries.
Tenancy is a demo application choice, not a Core requirement. Hosts bind routing
and acquire, authorize and explicitly apply the exact immutable parsed plan to
their runtimes. HTTP is optional. Current trusted and checked Core closures
do not include Zod; the opt-in devhost is private and outside the ordinary editor.

The wire stays at v3 plan/inventory, v2 config and v1 definition/authoring.
Failed or stale acquisitions never call Core: the last coherent applied
snapshot stays in place, but cannot supply uncached executable bytes. Hosts
own hard authorization and time policy and can revoke explicitly per runtime.
HTTP metadata denial alone does not revoke. Read and operation bounds still
apply; they are not plan lifetimes.

Use installed Bun **1.4.2** and the pinned workspace dependencies. The
[demo runbook](docs/demo.md#build-and-run) covers build order, the managed smoke,
loopback port 4040, CLI sessions, controls and finite metadata reads.
For plugin authors, start with the [ordinary title editor](examples/host-plugin-quickstart/README.md),
then try the [opt-in edit and debug walkthrough](docs/devhost-title-editor.md).

Use the [clean-SHA validation gates](docs/validation.md#validation-gates), including
the real debugger proof, and the [separate size and pin qualification](docs/validation.md#separate-size-and-pin-qualification).
The integrated checkpoint is not fully qualified. Dedicated early feasibility and
loader regressions are not substitutes for the final demo gates.

[Contracts](docs/contracts.md), [core](docs/core.md), [HTTP source](docs/source-http.md),
[loader](docs/loader-mf.md), [devhost](docs/devhost.md),
[host acquisition and v3 wire](docs/explicit-plan-lifetime.md), [historical v2 migration](docs/migration-v2.md),
[provenance](docs/provenance.md), [instructions](AGENTS.md).
Canonical tracking remains in Ghost Beads; target Beads only wires worktrees.
MIT [license](LICENSE), `Copyright (c) Surikaterna`; third-party terms retained.

No registry publication, version application, release or Ghost adoption is claimed.
Packed local consumer overrides are development evidence, not registry resolution.
Changesets record prior work and the breaking host-acquisition API;
all public package versions remain 0.0.0.
