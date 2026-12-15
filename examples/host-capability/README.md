# Wrap one existing async host method

Using npm? Skip to the [published RC1 recipe](#published-rc1-read-a-title).
The gallery uses **UNRELEASED** subpaths missing from npm RC1, even if the
local manifests still carry the same version numbers.

## Unreleased: refresh a gallery

Copy [`gallery.ts`](gallery.ts) to wrap an existing `loadAllThemes(): Promise<void>`.
Pass a view bound to the captured service and a fresh `AbortController`'s
signal. `canRead()` checks the current grant; `isCurrent()` checks the
view, service and request identity. Both must be synchronous and side-effect
free. Replace the sample authorization ID with your verified scope, not a
caller-supplied value. Neither the ID nor readiness grants access.

Abort on close, replacement, supersession or grant loss **before** starting
another request. A lost and restored grant can pass both predicate checks.
Use a new lifetime after recovery. See the [abort adapter](../../packages/contracts/README.md)
for native `AbortSignal.any` support and event-delivery assumptions.

`invokeHostMethod` calls the method at most once and waits for disposal.
The example reports cleanup separately and rechecks the grant, signal and
view immediately before showing success. Keep publication synchronous.
If the service itself writes to the UI or a shared store, guard those writes
inside the service too. The method receives no cancellation argument; even
after a timeout, work may finish. There is no undo or automatic retry.

`createClock(globalThis)` uses the host's monotonic clock and timers. Use
whole milliseconds **1..2147483647**. The 4 s invocation timer and 500 ms
cleanup timer bound separate waits, not total elapsed time or the lifetime.
They cannot interrupt synchronous work or run on a stalled event loop.

For repeated calls or JSON results, use [`createHostRuntime`](../../packages/core/README.md)
with a `provider` instead of `method`, call `await runtime.invoke(input)`
and inspect `await runtime.dispose()` in `finally`. For either API, narrow
the invocation error before diagnosing it:

```ts
if (!result.success) {
  const invocation = result.error;
  if (invocation.code === "provider-failed" && invocation.reason) {
    console.warn("[gallery]", invocation.reason); // "exception" or "timeout"
  }
}
```

Only proven causes have a reason. A winning invocation timeout takes
precedence even if the provider's cancellation listener then aborts the
lifetime. A returned `provider-failed` alone proves neither cause.

### Run both candidate tarballs offline

From the repository root with Bun **1.4.2**, installed workspace dependencies
and a POSIX shell, build and pack both packages. The fresh consumer uses an
empty cache and overrides Core's exact Contracts pin with the same local
archive. Do not mix in a registry package.

```sh
(
  set -eu
  test "$(bun --version)" = 1.4.2
  sample=$(mktemp -d /var/tmp/pylons-gallery.XXXXXXXX)
  tsc="$PWD/node_modules/typescript/bin/tsc"
  for name in contracts core; do
    bun "$tsc" --project "packages/$name/tsconfig.build.json"
    (cd "packages/$name" && bun pm pack --ignore-scripts --filename "$sample/$name.tgz")
  done
  cp examples/host-capability/gallery.ts examples/host-capability/check-gallery.ts "$sample/"
  cd "$sample"
  cat > package.json <<'JSON'
{
  "private": true, "type": "module",
  "dependencies": { "@pylons/core": "./core.tgz", "@pylons/contracts": "./contracts.tgz" },
  "overrides": { "@pylons/contracts": "./contracts.tgz" }
}
JSON
  bun install --offline --ignore-scripts --cache-dir "$sample/cache"
  bun "$tsc" --strict --noEmit --target ES2024 --module NodeNext --lib ES2024,DOM check-gallery.ts
  bun run ./check-gallery.ts
  printf 'Sample and lockfile: %s\n' "$sample"
)
```

Expect `PASS: one gallery refresh published` from
[`check-gallery.ts`](check-gallery.ts). Remove the printed directory when done.
This tests local archives, not registry availability.

## Published RC1: read a title

Keep the editor's existing `service.loadTitle(): Promise<string>`. Copy
[`title.ts`](title.ts) for the RC.1 wiring. No plugin, server or new package
is needed. The **caller** captures the service and a fresh controller for
this view; replace the predicates with live checks from your host:

```ts
import { refreshTitle } from "./title.js";

const view = new AbortController();
const service = editor.service;
editor.onClose(() => view.abort());
void refreshTitle({
  service,
  signal: view.signal,
  authorized: () => session.canReadTitle(),
  current: () => editor.service === service && editor.isOpen(),
  publish: (title) => editor.setTitle(title),
}).catch((error) => console.warn("[editor]", error.message));
```

Abort on grant loss, replacement or supersession too, **before** starting
another request. A predicate alone can't detect a grant lost and regained
between checks. Keep predicates synchronous and side-effect free. Publish
synchronously: the adapter checks again after teardown and never returns a
title for later use. On failure keep the old title; don't automatically retry.

### Run the assertions outside the checkout

From this directory with Bun **1.4.2**, a POSIX shell and public npm access:

```sh
(
  set -eu
  test "$(bun --version)" = 1.4.2
  sample=$(mktemp -d)
  cp title.ts check.ts "$sample/"
  cd "$sample"
  printf '%s\n' '{"private":true,"type":"module"}' > package.json
  bun add --exact --ignore-scripts --cache-dir ./registry-cache \
    --registry https://registry.npmjs.org \
    @pylons/contracts@0.1.0-rc.1 @pylons/core@0.1.0-rc.1
  bun run ./check.ts
  printf 'Sample and lockfile: %s\n' "$sample"
)
```

Expect `PASS: one title published` followed by the checks after about four
seconds. [`check.ts`](check.ts) includes a real invocation timeout, a throwing
service, pre-abort, listener disposal, pending cancellation, stale service
and grant checks, and teardown. Delete the printed directory when done.

### What the boilerplate owns

- Parse a local empty v3 plan once. Inventory and provenance share a revision;
  runtime context matches the authorization ID. Neither parsing nor that ID
  authenticates a caller. Apply the **exact parsed object**; Core must resolve
  the **same Contracts instance** that parsed it. Don't clone it or bundle
  duplicate copies. Both admission and loading reject unexpected extensions.
- Create one runtime per call. Register the method as a host provider with
  live readiness, bridge `AbortSignal` to Contracts cancellation, and report
  Core diagnostic codes separately from rejected calls. Revocation can surface
  as `unavailable` rather than `cancelled`.
- Allow 4 s for invocation within a 5 s host lifetime. On abort or settlement,
  revoke and shut down once, waiting at most 500 ms for cleanup. Timers need
  a responsive event loop. Closing fences results; it cannot undo started
  work or stop a method that ignores cancellation.
- RC.1 reports both a provider exception and invocation timeout as
  `provider-failed`. Don't infer a timeout from that code. Instrument the
  service separately if you need to distinguish causes.
