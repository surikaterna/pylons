# Pylons-local agent ownership handoff

This is the documentation handoff for **armada-9ado7** and
[PR #3](https://github.com/surikaterna/pylons/pull/3). Start read-only with
[AGENTS](../AGENTS.md), [README](../README.md) and the runbooks below.
The handoff does not authorize implementation, a next rung of work or delivery.

## Source and review snapshot (2026-12-07)

Use the immutable integrated source checkpoint
[`4192a5db15c8945dc548e05821a41971ec68fab8`](https://github.com/surikaterna/pylons/commit/4192a5db15c8945dc548e05821a41971ec68fab8)
on `feature/pylons-demo-diagnostics` (tree `a6d8901ba2c40630aead6fffb1dbdea4b8106bf6`).
PR #3 reconciles its docs against that checkpoint on `feature/pylons-agent-handoff`.
For review, resolve the actual docs HEAD from the checkout or PR, not this snapshot.

| PR | Base at snapshot | State |
| --- | --- | --- |
| [#2 Foundation](https://github.com/surikaterna/pylons/pull/2) | `develop` | Open, draft |
| [#1 Integrated shape](https://github.com/surikaterna/pylons/pull/1) | `feature/pylons-foundation` | Open, draft |
| [#3 Agent handoff](https://github.com/surikaterna/pylons/pull/3) | `feature/pylons-demo-diagnostics` | Open, draft |
| [#4 Startup counter stack](https://github.com/surikaterna/pylons/pull/4) | `feature/pylons-demo-diagnostics` | Merged |
| [#10 Stack review fixes](https://github.com/surikaterna/pylons/pull/10) | `feature/startup-counter-hotswap` | Merged |

GitHub default was `develop`; `main` and `develop` both pointed to bootstrap seed
`ddd30b9e764bc1340cc754681c453d226f2276ea`, not the integrated source. This is
point-in-time, not branch policy. The review stack starts with foundation #2;
do not merge or retarget anything without separate authorization and fresh ref
checks. The October handoff used `40b2071321982aede2e0afc9b27336b3998f82fc`;
that revision and its earlier audit are historical, not current gate evidence.

Local gate evidence came from `57ba505c0ea2399635e7495cf379bc3ae857b219`, whose
tree equals the checkpoint's. See the [dated gate record](validation.md#2026-12-07-integrated-checkpoint-evidence):
the strict gzip budget and fixed editor pin did not qualify. The remaining
packed pin matrix did not pass. No hosted workflows or runs were reported at
the snapshot; absent checks are not green CI. No release, version application,
registry publication, deployment or Ghost adoption is established.

Recheck refs and status before relying on the snapshot:

```sh
git ls-remote origin refs/heads/main refs/heads/develop refs/heads/feature/pylons-demo-diagnostics refs/heads/feature/pylons-agent-handoff
gh repo view surikaterna/pylons --json defaultBranchRef
gh pr list --repo surikaterna/pylons --state all --json number,state,isDraft,headRefOid,headRefName,baseRefName,url
gh pr checks 1 --repo surikaterna/pylons
```

## What the checkpoint contains

Four independently installable public packages, all unpublished **0.0.0**:

| Package | Runtime boundary |
| --- | --- |
| [`@pylons/contracts`](contracts.md) | Neutral types and bounded checked readers; no runtime dependencies |
| [`@pylons/core`](core.md) | Neutral lifecycle coordination; depends only on Contracts |
| [`@pylons/source-http`](source-http.md) | Optional HTTP plan/catalog metadata reads; depends only on Contracts; does not load executables |
| [`@pylons/loader-mf`](loader-mf.md) | Browser/server factory admission and loading; Contracts plus MF runtime/SDK 2.9.0 |

No Ghost dependencies; no Zod in the current trusted or checked Core closures.
[`packages/dev`](devhost.md) is the private devhost, outside the ordinary packed
editor's production path. The earlier Zod graph and architecture proposals
are historical. [Provenance](provenance.md) preserves the pinned Ghost references,
selective adaptations and exact proposal restoration hashes. The MIT notice is
**Copyright (c) Surikaterna** ([LICENSE](../LICENSE)); third-party terms are retained.
Packed local consumer overrides prove local package boundaries, not registry
resolution. Changesets remain unapplied.

The [host owns acquisition](explicit-plan-lifetime.md), routing, caller authority
and time policy. Read v3 plan/inventory, v2 config and v1 definition/authoring;
verify session, grant and issuance at handoff, then call `runtime.apply(parsed)`
with the exact immutable parser result. Failed or stale reads never enter Core.
A metadata read denial neither renews nor revokes an applied plan: the last
coherent selection may stay usable under host policy, but cannot supply uncached
bytes. Authorize before executable demand and guarded invocation, fence pending
work on policy changes, and explicitly revoke or shut down the runtime on the
appropriate host boundary. Metadata is not readiness. Use the actual runtime
state, generation and readiness receipts; report safe source and lifecycle
outcomes separately, without raw credentials, config or error payloads. Pinned
factory admission and cooperative cleanup are not a sandbox or force-kill guarantee.

## Orient before editing

On the existing host, the docs review worktree is
`/home/sprawl/projects/pylons/worktrees/agent-handoff`. Confirm cwd, branch,
HEAD, merge/index state and ownership before acting:

```sh
pwd -P
git status --short --branch
git rev-parse HEAD
git diff --cached --stat
git ls-files -u
git rev-parse --path-format=absolute --git-common-dir
bd context --json
```

Do not edit an unexpected dirty or merging worktree; ask the integration owner.
From a fresh clone, first obtain setup permission and verify the selected remote
ref. Use the pinned source checkpoint for source orientation or the verified
PR #3 head for docs review. Do not silently fall back to `develop` if either ref
or the expected content is unavailable. Stop and ask on ref drift, missing
pinned tools or missing canonical tracker access.

Canonical issues stay in **Ghost**; Pylons Beads supplies worktree infrastructure
only. Do not copy, initialize, import or migrate a replacement tracker or create
duplicate issues. Use the canonical command (examples are read-only):

```sh
bd -C /home/sprawl/projects/ghost show armada-9ado7 --json
bd -C /home/sprawl/projects/ghost show armada-0wq76 --json
```

For an explicitly assigned future task, use the owner-approved clean full-source
base and [AGENTS' worktree rules](../AGENTS.md). Compare `bd context --json` from
the Pylons root and selected worktree: both must share
`/home/sprawl/projects/pylons/.beads`, database `pylons`, project ID
`36335d99-363b-4c08-8c59-db35e9d2cf7a` and `/home/sprawl/projects/pylons/.git`
on this host. Ghost is distinct (`/home/sprawl/projects/ghost/.beads`, database
`armada`, project ID `088b6c64-d77e-4936-98da-901609ddc0a0`). The bd 1.2.2
false `is_redirected` exception applies only with independently proven shared
identity. On another host verify actual locations, not these path literals.

Read-only orientation does not grant setup, implementation, commit/push,
PR changes, merge, tracker changes, release or adoption authority. Obtain a
bounded assignment; do not select the next task from the queue yourself.
Independent audit precedes substantive delivery of the reconciled docs.

## Run only the authorized checks or demos

- [Validation](validation.md#validation-gates) is the current clean-SHA gate:
  installed Bun **1.4.2**, TypeScript **5.9.3** and Biome **2.4.13**, with the
  real Chromium original-source breakpoint proof and Node **26.13.0** only for
  the experiment inspector. Prepare the required scratch parent and warm
  pinned dependencies as documented. Do not bootstrap via a CLI or implicit
  latest download. Run [size and pin qualification](validation.md#separate-size-and-pin-qualification)
  separately on the same authorized SHA; see [current vs historical size evidence](size.md#current-source-and-evidence).
  Matching size receipts alone are not a budget pass, and passing individual
  tests is not qualification.
- The [three-host demo runbook](demo.md#build-and-run) builds before launch.
  `bun run demo` binds the browser/fixture to loopback **4040**. Use its printed
  **cliOrigin** for [CLI sessions and commands](demo.md#test-the-cli-in-a-second-terminal),
  not the ephemeral authoritative server URL. Managed fixture reads start
  with **60 seconds** (automation defaults to **10 seconds**); the host's
  **65-second** metadata grant and **1-second** read freshness are separate.
  None is a Core plan lifetime or an interactive child timeout. Ordinary refresh
  does not extend the windows; the private `until` control affects only fixture
  reads. Stop on a port collision; leave existing demos and operators alone.
- The [ordinary title editor](../examples/host-plugin-quickstart/README.md) is a
  separate fixture. The opt-in [dev editor](devhost-title-editor.md) prints its
  own editor and producer URLs. Debug through a real click and original TS
  breakpoint, not a console substitute. Provider execution can remain paused
  without a timed debug grant; loading, preparation and cleanup still have
  bounds. Cancel, role withdrawal and producer shutdown fence pending results.
