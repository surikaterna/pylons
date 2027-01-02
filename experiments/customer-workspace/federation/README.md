# Customer producer inventory

See the [M7 decision and integrated gates](decision.md) for the recommendation, evidence and limits.

Run `bash experiments/customer-workspace/federation/check.sh inventory` from the root.
Uses the M2 lock/cache mirror and M3 UI pins in private `/var/tmp` scratch.
Requires the same trusted warm cache, not an install or a downloaded tool.
TypeScript emits ESM with automatic JSX; webpack 5.106.2 built-in containers
compile independently without prebundling, concatenation or minification.
The inventory prints each transpiled entry's imports, chunk IDs and child edges,
module names, webpack runtime module size estimates (not additive with entry
bytes), and actual file sizes and SHA-256. Two builds must match per case.

| Producer | Explicit entry / runtime estimate | Private entry / runtime estimate |
| --- | ---: | ---: |
| Card | 24141 / 16120 | 13421 / 7551 |
| Search | 23867 / 15888 | 13431 / 7559 |
| Lookup | 13433 / 7559 | 13433 / 7559 |

Both hook users consume exact strict singleton keys `react` and
`react/jsx-runtime` at 19.2.8, without fallback. Sharing the root alone
would miss the JSX import. Private builds exercise the rejection check:
both contain React and JSX production code. Explicit sharing increases entry
cost but shrinks exposed chunks from ~20 KB to ~1.5 KB. Lookup has no shares
and must stay byte-identical. Only Card imports the lazy detail chunk.

Card contributes the local alias `customer-label` 1.0.0 (one provider/fallback
chunk); Search consumes it without fallback. No host dependency list is used.
This proves producer output only: no remote execution, host resolution,
singleton identity, load order, chunk delivery or integrity enforcement.
Automatic selection is deferred: imports reveal keys, not provider ownership,
compatible versions, singleton policy or whether a fallback is safe.

## Enhanced comparison (A2)

Run `bash experiments/customer-workspace/federation/check.sh enhanced`.
This repeats the explicit cases with both producers, mirroring the locked
`@module-federation/enhanced/webpack` 2.9.0 graph only in this mode. As in
`scripts/loader-build.ts`, DTS and manifest generation are off. Unlike that
single-script profile, both producers retain natural child chunks.

| Producer | Built-in entry bytes | Enhanced entry bytes (sample) | Enhanced runtime estimate |
| --- | ---: | ---: | ---: |
| Card | 24141 | 283821 | 10788 |
| Search | 23867 | 283300 | 10348 |
| Lookup | 13433 | 281283 | 9022 |

Enhanced bundles ordinary runtime, SDK and federation modules not counted by
webpack's runtime estimate. Even Lookup pays that cost. For this unminified
measurement only, Enhanced's asset and entry warning thresholds are 300000
bytes instead of 244 KiB. Compilation warnings still fail the check. Enhanced
also triggers webpack API deprecation notices outside compilation stats.

Both producers emit the same file names per fixture. Each graph must cover
all emitted files. Card loads exposure 603, registers label 891 (also its
fallback), and defers detail 844 from 603. Search has no local label.
Enhanced's readable share identifiers distort version strings, so the check
reads the emitted consume records for exact versions, strictness, singleton
flags and throwing fallbacks (React, JSX and Search's label). No entry or
child is evaluated.

Repeat graphs and hashes match within a scratch root. Across fresh roots,
Enhanced entry hashes drift: generated import identifiers include the scratch
path and module IDs change. Do not reuse hashes across builds. Both loaders
construct script URLs from an empty public path plus chunk filename, relative
to the document, not the remote. Neither checks the inventory digest. Enhanced
also embeds generic dynamic import and script-loading paths; their presence
does not prove use by these fixtures or a closed runtime request set.

Use **built-in webpack** with the same private explicit keys for the Chromium
identity probe. It has the smaller entry and needs no extra remote runtime.
Before execution, bind each producer's entry and children to verified bytes
under distinct URLs and reject unknown requests. Then test shared identity,
provider initialization order and missing/incompatible shares. Lazy delivery
remains separate from the single-script probe.

## Single-script identity fixtures (B1)

Run `bash experiments/customer-workspace/federation/check.sh identity-build`.
This profile alone enables production minification, disables chunk loading
and limits each independent built-in build to one chunk. Card's detail
import becomes a local Promise. The check rejects extra files or edges,
unexpected modules or fallbacks, script-loading markers, scripts over 16384
raw bytes, repeat drift and differences from fixed SHA-256 pins:

| Global | Bytes | SHA-256 |
| --- | ---: | --- |
| card | 5035 | `0b7e08ca4447c5c79fe7e05c2056d7d8988c2cb2dc22e2769cd67e1f8b9e44b8` |
| search | 4606 | `8b8a0051105d4b7a4a0fa725b384fc8d647546415cb94e7cf4438864c5800db2` |

`identityBuild()` writes inert `identity.json` beside `<plugin>-identity/entry.js`
directories in scratch and returns the records printed by the command.
All disappear on exit. Requirements and providers come from the explicit
producer settings, not import inference. The A2 check separately inspects
Enhanced's emitted `federation.initOptions.shared`: only Card supplies a
provider; Search and Lookup have empty maps.

For B2, compare the actual bytes to the private `pins` in `identity-build.ts`
before admission, never to a digest learned from the build or remote.
Review changes independently; do not auto-refresh pins. Serve only those
same checked bytes. Use classic scripts and one default host share object.
Initial consumes need eager records with synchronous `get: () => () => exports`
for React and its JSX runtime at 19.2.8. Match `requires` to `provides` by
key and version; initialize providers before dependent factories. No host
label import or key list is needed. Await `container.init(hostShareScope)`,
then call `(await container.get("./identity"))()` to compare `useState`,
`jsx` and `label` by reference. `./customer` exposes `Card` or `Search`
for hook rendering. B1 evaluates neither container and proves no browser
behavior, admission policy or RC2 loader compatibility.

## Chromium identity probe (B2)

Run `bash experiments/customer-workspace/federation/check.sh identity` from the
worktree root. This repeats B1 and uses the pinned M3 React/DOM scratch copies,
locked Playwright Core 1.63.0 and `/usr/bin/chromium`. The runner builds one
host for every case, prints its SHA-256 and checks that no producer-provided
key appears in it. The host knows the two UI contracts, not the label share
key or implementation. Playwright supplies a synthetic HTTPS document,
blocks other routed requests and passes trusted B1 approvals separately.

For these two eager, default-scope fixtures, the host resolves exact key and
version dependencies before loading anything. It checks the entire requested
closure against B1's fixed pins using Web Crypto, then inserts classic Blob
scripts with SRI over those same bytes. Reads stop at 16385 bytes to detect
overflow of the 16384-byte cap. Missing, wrong-key and wrong-version providers
and a same-length modified Search entry must leave both globals absent, with
zero script insertions or initializations.

Each cold order must initialize Card before Search, compare both `useState`
and `jsx` exports to the host and the two `label` functions to each other,
then render in request order. A click reveals Card's detail and typing
changes Search's accessible name. Reversing the order in place must preserve
both hook states and references without reinserting or reinitializing scripts.
Scripts are removed and Blob URLs revoked after loading; each case unmounts
the root and closes its page to discard the share scope and classic globals.
This tests trusted single-script fixtures only, not untrusted metadata,
network delivery, multi-chunk loading, general share negotiation or RC2.

## Lazy Card producer (C1, build only)

Run `bash experiments/customer-workspace/federation/check.sh chunks-build`
twice for independent scratch roots. Each run compares two production builds
against the same operator `cardPins` in `chunks-build.ts`, prints the checked
inventory and graph, and removes `chunks.json`, `chunks/` and `chunks-repeat/`
on exit. Review bytes and pins independently; never authorize from the
generated inventory. No generated script runs here.

| Phase | ID | File | Bytes | Trigger |
| --- | ---: | --- | ---: | --- |
| Entry | 509 | entry.js | 5749 | classic `card` container |
| Startup | 659 | 659.js | 194 | `get("./identity")` |
| Startup | 603 | 603.js | 359 | `get("./customer")` |
| Deferred | 844 | 844.js | 163 | Card click, original detail `import()` |

Both exposes also ensure 980 (strict eager B1 consumes, **no script**).
The graph includes a 980 → 844 edge because webpack groups the consumes
with Card; only 603 contains the detail request. Webpack 5.106.2's
`runtimeRequirementInTree` bail hook for `loadScript` installs one runtime
module before the DOM loader. JSONP still computes a filename, but the
replacement ignores URL and key and calls only
`self.loadApprovedCardChunk(id): Promise<void>` for numeric 603, 659 or 844.
Rejection or completion without registration fails webpack's chunk promise.
Static request checks are regression guards for these pinned bytes, not a
general JavaScript safety analysis or a sandbox.

For C2 use a fresh realm (same `card` global as B1), install the bridge
before entry, and reserve `webpackChunkcard` for this build alone. Check
entry and both startup scripts before startup; hold back 844 until click.
Map IDs to independent approvals inside the host, reject unknown IDs and
wrong phases, check capped bytes and SHA-256 before inserting those same
bytes with SRI, and resolve only after script load. Test missing/tampered
chunks, no alternate requests, strict share identity, one lazy insertion
and cleanup. Browser behavior and failure handling remain untested in C1.

## Chromium lazy Card gate (C2)

Run `bash experiments/customer-workspace/federation/check.sh chunks` from the
worktree root. This repeats C1 and embeds **only the fixed `cardPins`** in
the host, not the generated inventory. Like `identity`, it uses local
Chromium, pinned scratch dependencies and synthetic HTTPS via Playwright.
Each fresh page rejects occupied container, JSONP or bridge names before
admission. Only the exact same-origin `/card/<file>` fetches are expected;
redirects are forbidden. The host retains at most the approved byte count
per script, cancels on overflow and checks exact length and SHA-256. Browser
transport buffering is not bounded by this application check.

All three startup files must pass before any producer insertion. The host
loads classic Blob scripts with SRI from the checked bytes in order 509,
659, 603, allowing just the next child during each webpack get. It compares
`useState` and `jsx` by reference with the eager host exports. Direct calls
for unknown, consume-only, entry or out-of-phase IDs must fail. A trusted
Card click enables 844. The runner holds its response through a second
click, then clicks the expanded `Customer: Ada (3 characters)` button again
and rechecks the bridge. Only one detail request and insertion are allowed.

Each file gets a 404, same-length mutation, one-byte overflow, redirect
and in-flight fetch cancellation case. Startup failures leave no producer
scripts executed, container, registrations or view. Deferred failures must
leave registration and insertion counts unchanged and Ada unexpanded.
The original async handler does not catch import failures and React does
not await it. The probe records the bridge error **and** requires exactly
one matching unhandled webpack 844 `ChunkLoadError`, preventing its default
report only after a bridge failure. Other page errors fail the run. This
is observation, not production error recovery, retry or rollback after
execution. Each case checks the full request list, script removal and URL
revocation counts, unmounts and closes the realm. No sandbox, live server,
general federation loader or RC2 change is implied.

## Detached contribution (D1a, build only)

Run `bash experiments/customer-workspace/federation/check.sh provider-build`.
Card's sole explicit B1 `provides` record selects the webpack library entry
through the same exact alias. The classic `labelProvider` global exports the
module namespace, not a container. Its only application module is `label.js`;
it has no React, Card UI, detail or share dependencies. Card now only consumes
in this profile. Search uses the unchanged B1 build and pin.

| Global | Bytes | Operator SHA-256 |
| --- | ---: | --- |
| labelProvider | 450 | `80ecdc973b1db70d923fde376622a58237bfd5f9acb61b2fffb74747a63b1178` |
| card | 4768 | `7ad2ec53379db07addbd890ad93963b72a8b8a8dd78bef0b90f46a9e851ef7cd` |
| search | 4606 | `8b8a0051105d4b7a4a0fa725b384fc8d647546415cb94e7cf4438864c5800db2` |

`providerBuild()` compares two builds, checks exact module sets, single-script
closure, independent `providerPins` and strict eager requirements with no
fallback. It returns and prints the inert `provider.json` inventory alongside
`<global>-provider/entry.js` in disposable scratch. No generated script runs.

## Shared library lifetime (D1b, Chromium)

Run `bash experiments/customer-workspace/federation/check.sh provider`.
This repeats D1a, then injects one host bundle into fresh local Chromium
pages at synthetic `https://provider.invalid/`. The runner supplies explicit
trusted requirements, contribution, lengths and D1a pins, not generated
inventory. The bundle must contain neither the contributed key nor its
label prefix. Discovery takes these records in memory: zero producer requests,
scripts, globals or mounts. This excludes the document and injected host.

Search demand matches the default scope, exact key and version. It fetches
only the 450-byte library and 4606-byte Search entry. Both must pass C2's
capped read and SHA-256 checks before insertion via classic Blob/SRI scripts.
The host registers the captured namespace eagerly before container init.
Card joins with just its 4768-byte entry. Each consumer's exposed references
must equal the library's `label` and host `useState` and `jsx`. Retiring
Card unmounts its root and removes its node; Search retains its input and
responds to edits. Remounting Card resets detail without another transfer,
script insertion or initialization.

Concurrent Card and Search share one provider read and insertion. The first
still-live demand after insertion registers the namespace once.
With the provider response held, cancelling Card must settle its demand
before release without cancelling Search. Closing the session instead
cancels both. Missing contribution, wrong version and unapproved digest
fail before fetch. Same-size corruption of the library or Search must fail
before either script runs. Checks cover request counts, globals, identities,
mounts, pending demands, script removal, URL revocation and page errors.

A DOM observer cancels after insertion but before the script loads. Closing
during provider insertion leaves its global but no registration. Closing
or retiring during Search insertion leaves its global but no Search init,
get, factory call, cached view or mount. Close rejects further demand.
After retirement, both immediate and later redemand must activate Search
afresh using the same insertion, without a second fetch or evaluation.
The old demand's cleanup must not remove its pending replacement.

UI retirement does not unload code. The checked library, globals and activated
views live in the page realm; closing the page discards it. No rollback of
inserted scripts, retry policy, sandbox, live delivery or RC2 claim.

## Card resource ownership (D2)

Run `bash experiments/customer-workspace/federation/check.sh resources`.
The host pairs the unchanged 5035-byte identity Card with exactly two
operator-pinned sidecars: `fixtures/card.css` (229 bytes, shadow-local
Pylons action surface and text tokens) and an original
green/gold 2×2 checkerboard PNG (76 bytes, stored as `fixtures/card.png.b64`).
Review the literal stylesheet and raster before changing pins. No imports,
URLs, fonts or other dependencies; this is not a CSS parser or sanitizer.

Discovery fetches neither sidecars nor code. Demand uses `delivery.ts`'s
exact capped reads and SHA-256 checks for each file. Only the entry goes
through script insertion. The host reads verified CSS as text and retypes
the verified PNG as `image/png` for detached decode. One shadow host
publishes style, image and rendered Card together. The unrelated light-DOM
button remains clickable and keeps its background. Chromium checks visible
styling, intrinsic and rendered image size, Card interaction and exact requests.

Missing, corrupt, short, oversized and cancelled reads of either file must
publish nothing. A paused decoded demand must not publish over a replacement.
Withdrawal unmounts React, removes the shadow host and releases its image URL;
the harness tracks actual URL creation/revocation calls. Remount reads both
sidecars again and resets Card state. Checked code and activation remain
realm-owned until page disposal, even if demand ends during insertion.
Withdrawal must settle the mount during native decode and before a held
entry response is released. Activation failure is also cached for the realm:
after a late entry 404, redemand reads fresh sidecars but receives the same
failure without another entry fetch. Recovery requires a fresh realm.
One trusted Card at a time, intercepted routes only; no general isolation,
hostile stylesheet support, CSP compatibility or live server claim.

## Same-source Card parity (E1)

With the M4 warm cache, private locked tarballs and `/usr/bin/chromium`:

```sh
export PYLONS_REFRESH_TARBALLS=/var/tmp/pylons-m4-lock.3hJd8D7H
bash experiments/customer-workspace/federation/check.sh parity
bash experiments/customer-workspace/federation/check.sh chunks
```

`parity` takes one fixture snapshot. M4's unchanged offline provisioner
checks the separate development tree. Vite 5.4.21 and plugin-react 4.7.0
serve `fixtures/card.tsx`, `detail.ts` and the `customer-label` alias to
`label.ts` over guarded loopback. C2 compiles the original snapshot with
TypeScript and webpack, checks the existing pins and runs its Chromium
success path. `chunks` also exercises the full production failure matrix.

Both hosts run `interaction.ts`: Tab to **Customer: Ada**, press Enter
to request deferred detail, click again while held, then click the expanded
**Customer: Ada (3 characters)** button and check it stays expanded.
Each host checks one detail request and shared React hook and JSX identity.
The dev-only Vite post-transform observes the actual `jsxDEV` call bindings
in main and Card, requiring both sites and the same function on refresh.
Only the scratch dev copy receives a compatible JSX text edit. The edited
label must retain the expanded hook state, focused button and document;
the harness then unmounts and checks listener shutdown. This compares
visible behavior, not identical loaders, update windows, rollback or cost.

## Concurrent windows and document rollback (E2)

Run `bash experiments/customer-workspace/federation/check.sh rollback` with
the same offline cache and local Chromium as `chunks` and `identity`. This
rebuilds C2 and B1 twice against their existing pins and reuses their hosts,
browser verification and script insertion paths. Only Card is deployed.

One context opens a same-origin popup. Both windows start C2 concurrently.
Through `opener` the popup compares live container, module exports, Card,
label, React `useState` and JSX references: repeated gets reuse them in each
realm, but none are shared across windows. The popup rejects corrupt detail
while the opener expands normally. A fresh popup document withdraws with
detail held; the harness observes cancellation and the expected webpack
rejection, then releases the response and checks for no late mount.

The popup navigates again, expands a healthy C2 Card and withdraws it.
Withdrawal does **not** unload webpack. Its bridge rejects further demand;
the B1 host refuses the occupied global before inserting a script. Only
navigation to the previous deployment starts B1: no prior globals, bridge,
queue or DOM, initial collapsed state, one verified entry and no child
requests even after expansion and repeat demand. The opener retains its
original container and expanded state through popup closure. The harness
checks request sequences, unmounts and closes both windows.

These are trusted builds and intercepted routes, not isolation from hostile
same-origin code, in-place version replacement, a production rollback
mechanism, an RC2 guarantee or a cost measurement.
