# Experimental Order Watchlist — CLI slice

Start with the three author files:

| Authored file | What you write |
|---|---|
| [`author/package.json.in`](author/package.json.in) | Top-level npm `name` and `version` are the only plugin identity and definition release. `pylons` declares the slot, state shape/schema version/initial value, command names and inputs, and the `orders.closed` event. |
| [`author/handlers.ts`](author/handlers.ts) | Synchronous handlers that mutate a real Immer draft. No store lookup, tenant argument, revision bookkeeping, or schemas in the handlers. |
| [`author/cli.ts`](author/cli.ts) | A typed async caller: `await call("watch", { orderId })` and `await call("markReviewed", orderId)`. The host supplies the bound `call`; this is not an interactive terminal app. |

`harness/generate.ts` emits `watchlist.generated.ts` from the actual package
manifest. It maps npm `name` and `version` directly to Pylons `pluginId` and
`definitionVersion`, with no alias. This private harness accepts a lowercase,
unscoped npm name that fits the current core identifier grammar, and exact
SemVer (including prerelease/build), not ranges or tags. It derives the
draft/handler types, correlated command and event
arguments, strict validators for inputs/state/receipts, and the dispatch switch.
The noncanonical `pylons` grammar supports regex-checked strings, booleans,
strict records, and arrays; shape references must point to a preceding definition.
The generated file is not tracked or hand-edited. `harness/` contains the host
adapter and assertions; `negative/` is compile-only. `run.ts`, `biome.json`, and
`fixture/bun.lock` are verification plumbing, not plugin author files.

## Run from the repository root

Use the pinned Bun **1.4.2**, TypeScript **5.9.3** and Biome **2.4.13**.
The experiment does not add a package to the root workspace.

**Once per empty Immer cache (explicitly online):** Run the following in a shell
with Bun 1.4.2 on `PATH`. This uses the public npm registry and the exact `11.2.10`
resolution and integrity already pinned in `fixture/bun.lock`. Use an isolated
cache, not the root project's cache. No package scripts run.

```sh
(
  set -eu
  exp=experiments/order-watchlist-dx
  cache=/tmp/opencode/order-watchlist-immer-cache
  mkdir -p "$cache"
  prep=$(mktemp -d /tmp/opencode/watchlist-cache-prep.XXXXXX)
  trap 'rm -rf -- "$prep"' EXIT
  cp "$exp/author/package.json.in" "$prep/package.json"
  cp "$exp/fixture/bun.lock" "$prep/bun.lock"
  cd "$prep"
  BUN_INSTALL_CACHE_DIR="$cache" bun install --registry https://registry.npmjs.org --frozen-lockfile --ignore-scripts
)
```

**Verify offline:** The root install uses its usual populated cache; `typecheck`
also builds the real contracts/core outputs used by the experiment. Point
`WATCHLIST_IMMER_CACHE_DIR` at the cache you explicitly prepared above.

```sh
bun install --offline --frozen-lockfile && bun run typecheck && \
  WATCHLIST_IMMER_CACHE_DIR=/tmp/opencode/order-watchlist-immer-cache \
  bun experiments/order-watchlist-dx/run.ts
```

Every run creates fresh scratch under `/tmp/opencode`, copies `package.json.in`
byte-for-byte as private `package.json`, and checks that the manifest and lock
did not change after `bun install --offline --frozen-lockfile --ignore-scripts`.
A cache miss fails; nothing falls back to the network. The runner explicitly
links the local compiled Pylons workspaces and the contracts-pinned Zod as host
dependencies, generates the facade, lints all materialized sources and manifest,
typechecks in strict mode with library checks and negative fixtures, then runs the
asserting walkthrough. The scratch tree is removed on success or failure.

## What this proves (and what it costs)

- Real Pylons `refresh`, `startup`, scoped provider registration, `invoke`, and
  `shutdown`; the walkthrough prints actual ready snapshots and validated call
  receipts. It checks the ready definition against the on-disk npm `name` and
  `version`, and checks that codegen rejects missing/invalid identity and the old
  `pylons.pluginId` field. The plan source and factory binding are local and hardwired; there
  is no remote loading, authentication service, or simulated browser.
- The in-memory host owner keys by `(pluginId, slot, hostId, tenantId, sessionId)`,
  not release, artifact, revision, or generation. The proof compares keys for the
  actual ready generation and a copy with a different release; it does not
  activate a second release. Core supplies the activation scope; the
  host fixes one local session and two known test tenants. Callers cannot select
  any part of the key. Private host-issued context tokens distinguish CLI from
  feed, with authority at invocation and an additional feed-only event check in
  the provider. This is a trusted same-process experiment, not an auth solution
  or a sandbox for untrusted plugins.
- Duplicate watches and missing-row operations keep the same state and revision.
  Reviewing is visible in the reply; unwatch and a trusted `orders.closed` remove
  rows. Two tenant scopes use the same order ID independently. Malformed input,
  caller-supplied scope and unauthorized events fail before the owner can mutate.
  `watch` takes an object and `markReviewed` a scalar; both swapped payloads
  fail typechecking and are rejected by the real provider when sent raw.
  Shutdown cleans both providers and timers and rejects later calls.
- The author surface is 59 lines (32 manifest, 19 handlers, 8 caller). The checked-in
  author files import generated types, so editor typing isn't available in place:
  the runner materializes and generates them only in scratch, then removes them.
  That takes 400 lines of private generator, host adapter, and runner, plus verification
  code and fixtures. An
  order ID is a `string` to TypeScript; its regex runs only at the boundary.
  Array operations scan linearly and receipts return whole state; no durability,
  state migrations, patch streaming, or general-purpose framework is implied.

There are **no views** in this slice. The event proof runs without views or
listeners, not after closing a browser window. Main/popout projections,
snapshot/subscribe races, reload, cutover and stale-write fencing are not tested.
No foundation package, root gate, existing experiment, or release was changed.
