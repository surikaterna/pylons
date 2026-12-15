# Pylons

## Try the npm release candidate

Pylons **0.1.0-rc.0** is published on npm. This is a prerelease, not a stable
release. Use the exact version rather than an unversioned install.

Start with the [registry quickstart](examples/npm-consumer/README.md): install
Contracts and Core into a fresh directory and run a small host that applies a
plan, invokes a capability and revokes pending work. HTTP metadata and Module
Federation factory loading are optional.

| npm package | What it provides |
| --- | --- |
| [`@pylons/contracts`](https://www.npmjs.com/package/@pylons/contracts/v/0.1.0-rc.0) | Types and checked readers |
| [`@pylons/core`](https://www.npmjs.com/package/@pylons/core/v/0.1.0-rc.0) | Lifecycle and guarded invocation |
| [`@pylons/source-http`](https://www.npmjs.com/package/@pylons/source-http/v/0.1.0-rc.0) | HTTP plan and catalog reads |
| [`@pylons/loader-mf`](https://www.npmjs.com/package/@pylons/loader-mf/v/0.1.0-rc.0) | Module Federation factory admission and loading |

The [RC notes](docs/releases/0.1.0-rc.0/README.md) describe what shipped.
Qualification and release archive checks passed for the exact published source
revision `3ef9b7f806e965fabd072a38019d9ca6b611e78a`, recorded in
[source PR #16](https://github.com/surikaterna/pylons/pull/16).
That evidence does not establish a stable release, hosted CI results, or Ghost
adoption. The older checkpoint failures in the validation and handoff docs are
historical, not the qualification outcome for this RC.

Source now targets [0.1.0-rc.1](docs/releases/0.1.0-rc.1/README.md) for
qualification only; the registry quickstart still uses the published RC0.

## Host responsibilities

Wrapping an existing async method? See the [host-only capability recipe](examples/host-capability/README.md)
for a typed call with cancellation, readiness checks and teardown, without loading plugins.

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

## Contribute or run the source demos

The private three-host/two-tenant demonstration composes the public APIs from
source; it is not distributed with the npm packages. Use installed Bun **1.4.2**
and pinned workspace dependencies for the source demos. The
[demo runbook](docs/demo.md#build-and-run) covers build order, the managed smoke,
loopback port 4040, CLI sessions, controls and finite metadata reads.
For plugin authors, start with the [ordinary title editor](examples/host-plugin-quickstart/README.md),
then try the [opt-in edit and debug walkthrough](docs/devhost-title-editor.md).

Use the [clean-SHA validation gates](docs/validation.md#validation-gates), including
the real debugger proof, and the [separate size and pin qualification](docs/validation.md#separate-size-and-pin-qualification).
Packed local consumer overrides are source-validation evidence, not registry
resolution. See the [historical agent handoff](docs/agent-handoff.md) for earlier
source and review context.

[Contracts](docs/contracts.md), [core](docs/core.md), [HTTP source](docs/source-http.md),
[loader](docs/loader-mf.md), [devhost](docs/devhost.md),
[host acquisition and v3 wire](docs/explicit-plan-lifetime.md), [historical v2 migration](docs/migration-v2.md),
[provenance](docs/provenance.md), [instructions](AGENTS.md).
Canonical tracking remains in Ghost Beads; target Beads only wires worktrees.
MIT [license](LICENSE), `Copyright (c) Surikaterna`; third-party terms retained.
