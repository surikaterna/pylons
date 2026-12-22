# M3 E · Would we ship this editor?

Keep the typed lease experiment private. For a trusted host already shipping
React DOM, the measured integration adds **2,665 gzip bytes** before demand.
For a host without that renderer it adds **59,605**. Don't require React in
Core or adopt this stack just for one field. A vanilla caller needs no JSX or
React import, but `views.mount` here still creates a React root. The remote
supplies field behavior, not a second renderer.

## What changes for a developer

1. Contract owner: share `order-editor.ts` (props, parser, exact ref). Keep
   `orders.editor@1.0.0`, the private capability and operator metadata aligned.
2. Publisher: implement the controlled field in `ui/editor.ts`. Adapt it in
   `artifacts/remote.ts`: register on activation, offer one synchronous factory
   via the injected port and dispose registration on cleanup. Build twice;
   review the single script and pin separately before authorizing it. This
   still requires handwritten provider and deployment glue.
3. Operator/host: supply a trusted origin, publisher, mapping and digest
   (`artifacts/operator.ts`), parse/apply the plan with `createBrowserLoader`
   and `install`, inject `renderField`, bind `acquire` to host cancellation.
   The fixture's `allowed: () => true` is not live authorization. On grant
   loss, fence demand and cancel/revoke; don't rely on hiding a button.
4. Consumer: use the [JSX or imperative forms](README.md#optional-ui-authoring-c1),
   feed edits back as controlled props, dispose owned roots, then shut down
   the runtime. Never pass the underlying implementation out of the lease.

## Matched build estimates, bytes

`bash experiments/customer-workspace/composition/check.sh benchmark` uses
the [offline pins](README.md#pinned-editor-remote-d1). Bun 1.4.2 builds each
`federated/` entry twice from scratch copies, checking equal bytes and sorted
metafile inputs, retained exports and no external imports. It prints the full
closures and raw/gzip/Brotli SHA-256s. Controls are minified browser ESM with
production `NODE_ENV`, retaining the same base exports, not runnable apps.
All compression is local stdin (`gzip -n -9 -c` 1.15, `brotli -q 11 -c` 1.2.0).

| Entry / retained surface | Inputs | Raw | Gzip | Brotli |
|---|---:|---:|---:|---:|
| base: Core + MF browser loader, Contracts, clock, cancellation, embedded operator release | 97 | 126458 | 37045 | 32939 |
| neutral: base + ref/channel/resolver | 101 | 129853 | 38301 | 33973 |
| adapter: neutral + editor ref, install/bridge and imperative API, no renderer | 106 | 131844 | 38897 | 34559 |
| renderer: base + React/DOM, JSX and hooks | 105 | 310386 | 93985 | 82223 |
| full: adapter + renderer + bound session/UI | 117 | 317643 | 96650 | 84440 |
| neutral − base | | 3395 | 1256 | 1034 |
| adapter − neutral | | 1991 | 596 | 586 |
| renderer − base | | 183928 | 56940 | 49284 |
| full − renderer (already shipped) | | 7257 | 2665 | 2217 |
| full − base (new renderer) | | 191185 | 59605 | 51501 |

These are whole-bundle differences, not additive package prices or a packed
Core budget. The adapter still needs a renderer. Tree shaking, chunk sharing,
compression and host API choices can change the marginal cost.

## What Chromium actually fetched

`all` also exercises the unminified instrumented `client.ts` (117 inputs,
including scenario controls and consumers). Only this harness pins `NODE_ENV`
to `development` regardless of the invoking shell; the controls still use
`production`. Its raw/gzip/Brotli sizes were
1,246,748 / 233,041 / 181,734; raw SHA-256
`fafa9d9b29702775f831e9378beb06847050e65f1ac523e2207062ec27a95393`.
Only raw HTTP bodies were served. Chromium 155.0.8059.84, fresh contexts,
loopback, no-store; excludes headers, connection cost, local blob and CPU.

| Authorized path | Additional HTTP bodies | Cumulative bytes |
|---|---|---:|
| Discovery | HTML 92 + host 1,246,748 | 1,246,840 |
| Four concurrent cold mounts | One pinned `orders_editor.js` 4,737 | 1,251,577 |
| Edit, update and fifth mount, same runtime | None | 1,251,577 |

Definition JSON alone would be 647 / 273 / 199 bytes; it is embedded as host
code, **not** a separate request or a full plan estimate. The remote alone
is 4,737 / 1,612 / 1,404. Same-page reuse is not a cache guarantee across
reloads. See [D2](README.md#federated-browser-proof-d2) for the failure cases.

## Deployment and rollback

The loader needs readable script bytes, browser digest support and policy
permitting the verified blob script. Only loopback was exercised, not CDN,
cross-origin or production CSP. Reserve the MF container name and serve the
exact approved single file within the 16 KiB cap. Integrity does not sandbox
publisher code. Callbacks and factories need a trusted shared realm; withdrawal
fences publication but cannot undo side effects or erase retained functions.
No arbitrary component ABI, cross-realm transport, public SDK, production
authorization or Ghost adoption is established. To roll back, deny new demand,
revoke, dispose mounts and shut down; remove the mapping and restore the prior
host in a fresh page. Revocation is not script unloading.
