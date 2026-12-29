# Private composition probe · M3

Run `bash experiments/customer-workspace/composition/check.sh all` for every
gate including the [cost comparison and decision](benchmark.md). Use
`benchmark` instead of `all` for the pinned artifacts and bundle measurements
without launching Chromium. Neither command installs packages in the checkout.

Run `bash experiments/customer-workspace/composition/check.sh types` from the root.
It reuses the M2 strict ES2022-only project and cached tools in private `/var/tmp`
scratch. `types.ts` is compile-only; `verify.ts` counts simulated demand.

`ImplementationRef<T>` pairs a dotted ID with an exact numeric release. Its
private function property makes `T` invariant. Ghost associates a view contract
and props parser separately; the neutral ref does not render or resolve anything.

```ts
const props: OrderEditorProps = { orderId: "42", value: "", onChange: saveDraft };
const parsed = OrderEditor.parse(props);
if (parsed !== undefined) request(OrderEditor, parsed);
```

The parser returns a snapshot for demand or `undefined` without narrowing the
input. A blank ID is a string allowed by `OrderEditorProps` but fails validation.
For ordinary in-process props, the parser checks function presence and forwards
edits only when invoked; callback signatures are checked statically.
This is not isolation from hostile code or a renderer.

## Trusted same-realm resolution

Run `bash experiments/customer-workspace/composition/check.sh runtime` for the
above checks plus the strict runtime project and real RC2 lifecycle controls.
The runner copies unchanged Core and Contracts sources into private scratch.
The in-memory fixture admits one parsed binding; it tests a text formatter,
not artifact authenticity, remote loading, React or cross-realm transport.

Host and provider share a private typed channel for one exact ID and release.
Discovery reads metadata without loading. Core owns demand, admission, provider
registration, invocation and plugin cleanup. Only the handshake string (or
negative acknowledgement `null`) travels as JSON. Each invocation gets its
own opaque `hostContext` port. Offer one inert factory synchronously; the
acknowledgement may be asynchronous. Duplicate or malformed offers poison the
request. Late offers are refused. No registry or loader extension is needed.

The host runs the factory only after guarded success and fresh authority,
cancellation, readiness and generation checks. A successful factory transfers
one resource with a synchronous disposer; before return, cleanup belongs to
the factory. The lease rechecks after construction and around `use`, where a
trusted host could inject a narrow renderer. Consumers must not retain or
return raw implementations or commit effects before checking results. A
fence can reject stale output, not undo work or revoke copied functions.
Only callable shape is checked dynamically; signatures rely on shared types.

Core policy controls admission. The host supplies a separate live authorization
check; use cancellation for immediate grant revocation. Withdrawal, retirement,
cancellation and explicit release invalidate leases and attempt cleanup once.
The fixture counts disposal failures separately from Core plugin cleanup.

## Optional UI authoring (C1)

Run `bash experiments/customer-workspace/composition/check.sh ui`. This adds
strict DOM/JSX type fixtures (`ui/examples.tsx`, compile only), Biome, static
React markup and simulated lease checks. Neither previous mode needs React.

The trusted host constructs `bindings(ref => resolver.acquire(ref, cancellation))`
once, with cancellation supplied by the host. The provider factory constructs
`orderEditor(renderField)` using an injected controlled-field renderer. Only the
host imports React at runtime for rendering; `ui/editor.ts` has type imports
only. This is not a remote bundle or a sandbox. Pass just the bound JSX
component to a host screen or plugin, or `views` to an imperative caller:

```tsx
const { OrderEditor: Editor, views } = ui;
const field = <Editor orderId="42" value={draft} onChange={saveDraft} />;
// Alternatively, with the shared OrderEditor ref and an owned HTMLElement:
const mounted = views.open(OrderEditor, props).mount(target);
mounted.update({ ...props, value: "Approved" });
mounted.dispose();
```

`open` validates the shared ref by identity and snapshots props without demand.
`views.mount(target, props)` is the direct form. Both schedule the same JSX
component; keep the controlled value current after edits. Disposal is idempotent;
updates after disposal throw. The host keeps the lease private, publishes only
after `use` resolves and suppresses superseded callbacks.

`ui/pins.sh` records experimental SHA-256 pins from the installed Bun cache
(`BUN_INSTALL_CACHE_DIR` or `~/.bun/install/cache`, exact `name@version@@@1`
directories). These attest local extracted bytes, not registry signatures.
For React and React DOM 19.2.8, scheduler 0.27.0, @types/react 19.2.18,
@types/react-dom 19.2.5 and csstype 3.2.3, the private copy retains the complete
MIT LICENSE and package metadata. Before import, reject special files and check
the digest of GNU `sha256sum` records for all regular `./` paths in byte order,
plus name, version and license. No installation, repository lock or release.

## Live local composition (C2)

Run `bash experiments/customer-workspace/composition/check.sh browser` for both
previous UI and runtime gates plus strict browser checks. Bun bundles the
scratch sources locally. Cached playwright-core 1.63.0 injects that bundle into
a blank system Chromium page with page requests blocked. No remote is loaded.

Four controlled editors share one demand-activated RC2 provider: host JSX,
plugin JSX, `views.mount` and `views.open(OrderEditor, props).mount`. The probe
edits each labelled input by keyboard, replaces props and replays old callbacks,
disposes twice, cancels one sibling and keeps editing another.

`lease.onWithdraw` notifies synchronously, including late subscribers. The
session immediately fences callbacks and pending output and schedules React
to remove the field without a caller update. The caller still owns its root.
Two runs remove the provider or revoke the plan while a render is suspended;
both require the fields gone before releasing it and check exact cleanup counts.
After revocation, a new mount on a reapplied plan can edit again. These are
trusted same-realm consumers. D2 below adds real MF transfer.

## Pinned editor remote (D1)

Run `bash experiments/customer-workspace/composition/check.sh artifacts` from
the worktree. This uses M2's offline lock/cache provisioner and the quickstart
builder in disposable private `/var/tmp` scratch (Bun 1.4.2, webpack 5.106.2,
TypeScript 5.9.3, Biome 2.4.13). Two fresh stages must match byte for byte
and each must match the independent `artifacts/operator.ts` pin before execution:
`orders_editor.js`, 4,737 raw bytes (cap 16,384), SHA-256
`118d0c6b5bc16506956265a1130e5ef0eb83347695718a5483857c73882b2e2f`.
Never learn the pin from served bytes. A new release needs separate review.

The only Bun inputs are `artifacts/remote.ts` and `ui/editor.ts`. The gate
compares the import-free, factory-only output with the actual webpack input.
Webpack emits one chunk and one file, exposing `./factory` → `factory`.
No React, Core, shared module alias or implementation registry is needed.
Only the MF container uses the loader's required global name.

The host passes a frozen `{ enter, renderField }` per invocation, not the
private local `Port` class. Shape checks are for compatibility, not isolation:
only trusted code may participate. The adapter consumes entry before authority
checks and delegates staging to the original synchronous channel. Core carries
the string handshake; the host resolver owns publication and retirement.
The proof uses RC2 admission and Core with a VM evaluator for the pinned MF
script. It rejects locator/version/digest drift before evaluation and exercises
duplicate, late and reentrant offers, sibling cancellation and revocation.

## Federated browser proof (D2)

Run `bash experiments/customer-workspace/composition/check.sh federated` from
the worktree. This repeats D1, uses the existing UI pins and M2's offline MF
and Playwright provisioning, then runs strict TS, Biome and `/usr/bin/chromium`.
Run `check.sh browser` separately for the local UI and runtime regressions.

Each case starts a fresh browser context with service workers blocked and a
new loopback server. `release(port, sink)` supplies the parsed plan and mapping.
`install` receives the real RC2 browser loader with observation around load,
activation and cleanup. Optional test controls deny demand after apply or pause
the resolver after handshake, before publication. The remote is unchanged.
The host build checks its source allowlist, one React implementation, no
external imports and neither `ui/editor.ts` nor `artifacts/remote.ts`.

| Case | Remote HTTP body | Required result |
| --- | ---: | --- |
| Discovery | 0 | Orders metadata, no load or evaluation |
| Authorized | 4,737 bytes once | Hold response until host JSX, plugin JSX, vanilla and view all request leases. Edit by keyboard, replace props, mount again without reloading. Revoke clears five fields and withdraws five leases before root disposal. |
| Race | 4,737 bytes once | Revoke while publication is paused; resume to an alert, no lease or input |
| Policy denied / mapping missing | 0 each | Admission denial / loader denial respectively |
| Corrupt | 4,737 bytes once | Same-length label edit; integrity mismatch before script insertion |

The verifier compares server GETs with browser request and response events,
checks HTTP bodies byte-for-byte and hashes the received remote against D1.
Only accepted bytes produce a local blob script with the expected SRI
attribute and MF container global. The blob is not another HTTP transfer.
This tests trusted same-realm execution, not sandboxing or an independent
SRI failure (the loader rejects corruption first).
