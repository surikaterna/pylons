# M0 — Can Pylons replace Ghost's plugin runtime?

**Conditional GO for a private M1 comparison, not for adoption.** First
prove that a developer can save a running service and debug the next call
in the edited TypeScript without reconnecting the caller. Then require
measured cost before choosing an adapter. Neither a smaller bundle nor a
successful UI refresh proves safe service replacement.

`armada-62r3d.1` is documentation only. The Ghost epic `armada-62r3d`
maps `.1`–`.10` to M0–M9. Later work needs separate approval. Use one
evolving Customer workspace, not a Ghost fork. Registry and catalog search
are out of scope.

## What exists

- [Ghost inventory](ghost-inventory.md) at `master` `146f7336`: 25 projects,
  four startup declarations. Synchronous lookups, live UI objects and
  subscriptions cannot all become remote requests. Keep immediate UI reads
  local; test freshness and teardown before moving an edge.
- [Measured baseline](baseline.md) at Pylons RC2 `819cdb0`, with separate
  Ghost pilot builds and sComPR `develop` `4a4dd43` probes: Appearance
  enabled adds 13,282 gzip bytes over legacy, including 13,010 in the
  gallery chunk. The 744-byte gzip client probe excludes the dispatch
  bridge and peer. Neither number predicts integrated transfer. Resolve or
  isolate the [shell gate failures](baseline.md#next-measurement-gates)
  before claiming a Ghost comparison.
- [Core](../../packages/core/README.md) applies parsed plans separately
  from startup/demand and guards invocation. The host-only helper is not
  a plugin loader. The [title editor](../devhost-title-editor.md) exercises
  browser save, selection and TS debugging on invocation. The
  [startup counter](../../experiments/startup-counter-hotswap/README.md)
  (`armada-if065`) replaces before the next event with a Bun watcher,
  Node inspector and host-owned count. Reuse its handoff and failure
  controls, not its server process model as browser evidence.
- `armada-rjyol` (declarative spec) and `armada-aktmg` (private Kalada
  context proof) are separate, unmerged work based on `edb708c`. Review
  their scope, producer cycles, withdrawal and stale-context cases before
  M2. A condition matching is neither activation nor permission. Neither
  a new evaluator nor those proposed contracts are part of RC2.

## M1 decision test (`armada-62r3d.2`)

After authorization, pin the three source revisions in the linked reports,
the toolchain and a reproducible local client/peer resolution. Start with
one trusted host, one plugin service, a host-owned Customer record and a
disposable caller. Run separate trials from identical state:

1. **Control:** host → guarded Pylons dispatch → A. **Candidate:** same
   path with a stable typed client and optional sComPR transport adapter
   in front of dispatch. Use one async API: `renameCustomer({id, name,
   expectedRevision})` returns an explicit acknowledgement with the new
   revision, not a fire-and-forget signal. No captured provider or second
   service registry. Resolve the current target on every call.
2. Record A's successful write. Hold another A result, actually edit and
   save the provider source, and observe B ready and A fenced **before**
   another call. Keep the host, record and caller (same proxy) alive. At
   commit, check caller lifetime, grant, provider generation and record
   revision synchronously. Release the stale result: no write or success
   publication. Repeat with caller disposal, revocation and deadline expiry;
   reject further calls from a disposed caller. Never replay a mutation,
   even after an uncertain acknowledgement.
3. Break on the changed original `.ts` line in B, inspect the real request,
   resume and verify one commit. A broken compilation must leave B serving.
   **Stop dispatch** on ambiguous retirement or cleanup; reconcile state
   and restart explicitly, never fall back by retrying the call.
4. Compare author steps, save-to-ready, call latency and raw/gzip/Brotli
   browser bytes for equivalent consumers, including adapter and incremental
   dependencies. Report inputs and repeats using the [baseline](baseline.md)
   protocol. Preserve [existing size gates](../validation.md#separate-size-and-pin-qualification).
   Stop if the control fails. Drop the adapter if it loses safety or
   debugging parity, requires mandatory Core dependencies, or cannot justify
   measured overhead with better DX. Retain the direct path for comparison.

This first pass is **not M1 completion**. Also prove plugin → host and
plugin → plugin, cancellation and scoped snapshot feed disposal (including
before setup resolves, replacement and late emissions). Check that no
listener or stale authority survives. Record failure traces and independent
review before advancing.

### sComPR constraints to test, not compatibility claims

Source paths below are in sComPR at the [measured revision](baseline.md#scompr-standalone-probes).

- `packages/client/src/proxy.ts` types allow variadic arguments but runtime
  reads only payload `[0]` and options `[1]`. Every string property forms
  a route, including `then`: never await or promise-resolve the proxy itself.
  Test accidental assimilation. `scomp-result.ts` returns a thenable and
  async iterable, not a native Promise with all its methods.
- `packages/core/src/transport.ts` distinguishes request results, signal
  delivery and feeds. `deadlineAtMs` is not a cancellation signal. Bind
  cancellation and disposal to Pylons lifetimes, not a client timeout.
  An iterator cannot cross a JSON invocation; prove a separately owned
  subscription with guarded snapshot delivery and explicit close.
- `packages/client/package.json` declares `@scompr/core` as a `workspace:*`
  peer; source also imports types from `@scompr/types`. Check a real strict
  consumer and its dependency closure before relying on the proxy.

## Proposed ownership and rollout

Pylons alone owns plugin lifecycle and guarded dispatch. The host owns
authorization, policy, storage and irreversible effects. Preserve current
[plan checks](../explicit-plan-lifetime.md), artifact admission and bounded
JSON checks; validate necessary ingress, route and payload invariants, not
every TypeScript type through generated runtime schemas.

| Milestone | Boundary and exit evidence |
| --- | --- |
| M2 | Typed declarations emit metadata without executing or downloading plugins at discovery. Host SDK defines namespaced kinds such as `ghost:view`; infer demand on open, startup only by opt-in. Test unrelated code stays cold. |
| M3 | Generic named implementation references identify lazy bindings, not services or serialized functions. Prove OrderEditor from host and plugin with optional React and DOM mounts, updates, withdrawal and disposal outside Core. |
| M4 | Vite HMR delivers edits; React Fast Refresh may preserve compatible UI state. Separately time provider retirement/restart and debug original TS. Test broken saves, fallback reload and unaffected plugins. Keep dev tooling out of production. |
| M5 | Start with selection/filter snapshot feeds and gap-free updates. Add scoped session projections only for demonstrated sharing needs; invalidate on tenant or generation change. No default replication. |
| M6 | Plugin declares JSON Schema; host validates defaults and override layers, controls persistence and sends authorized effective values via private sideband, never public metadata. Test live changes, restart and failed replacement. |
| M7 | Preserve the [single-script loader](../../packages/loader-mf/README.md). MF2 multi-chunk integrity, lazy assets, singleton React/Contracts and rollback need separate real-browser proof and cold/warm request measurements. |
| M8 | Coordinate with `armada-0wq76.9`, not draft #172 as baseline. Require approved packages and per-cohort authorization, parity, HMR, startup, memory, transfer and rollback evidence. |
| M9 | Only with explicit approval and zero remaining consumers remove legacy orchestration, temporary bridges, switches and duplicate dependencies. Keep application rendering and policy; refresh starter and recovery instructions. |

Use the [cohort gates](ghost-inventory.md#proposed-migration-order-and-reversible-gates)
for M8. Keep the old implementation selectable until retirement. Switch only
after confirmed teardown, never shadow writes. On mismatch stop, reconcile
committed data and restore the prior cohort in a clean session. A switch
cannot undo external side effects.
