# Wrap one existing async host method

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

## Run the assertions outside the checkout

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

## What the boilerplate owns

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
