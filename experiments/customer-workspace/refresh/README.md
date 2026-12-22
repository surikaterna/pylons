# M4 — private Customer refresh fixture

Linux x64 glibc only. From the worktree root, set `PYLONS_REFRESH_TARBALLS`
to the absolute private directory under `/var/tmp` containing the six archives
below, then run `bash experiments/customer-workspace/refresh/check.sh tools`.
The gate uses the installed mise Bun 1.4.2 binary, not ambient Bun. It copies
inputs into a fresh private `/var/tmp` tree, uses `--no-install`, runs no
installation scripts, and removes that tree on exit. Missing inputs fail;
there is no download step or fallback.

## Decision receipt — armada-62r3d.5

Keep refresh opt-in for trusted local development. Use React Refresh for
compatible component edits, guarded runtime replacement for records, and
awaited reload for host edits. A changed module alone is not evidence that
the new service is callable. Do not ship the watcher or use this as a
production loader. To roll back, stop `dev` and use the unchanged M3
workflow; relaunching `dev` also discards all scratch edits and generations.

```sh
PYLONS_REFRESH_TARBALLS=/var/tmp/pylons-m4-lock.3hJd8D7H bash experiments/customer-workspace/refresh/check.sh dev
```

With that variable exported, `bash experiments/customer-workspace/refresh/check.sh all`
runs the production check and all automated live modes with fresh fixtures.
`benchmark` alone repeats the timing probe. Observed on base `592fefe` plus
the private M4 changes, Linux x64, Chromium 155.0.8059.84, esbuild 0.21.5
and the pins below. One `all` run, ms, zero failed pairs:

| From source save to | n | Median | p95 |
| --- | ---: | ---: | ---: |
| Visible UI label, counter retained | 20 | 81.89 | 82.10 |
| New records digest active | 20 | 299.09 | 315.76 |
| First guarded result visible | 20 | 366.16 | 383.80 |

Cold observations (one each): Vite creation through initial records
validation 336.42 ms; navigation through HMR connection and initial customer
paint proxy 333.82 ms. Separate intervals, excluding provisioning, stable
bundle build and browser launch; fresh Vite cache, not cold OS caches.
Exclude one warmup pair (88.49 / 314.70 / 381.88 ms), then alternate
unique label and name saves in one page. Bun `performance.now()` spans
each synchronous file write (starting just before it) through Playwright
observation. Both service measures share the save origin; after observing
the active digest, click Next customer once. Check exact mapped source,
generation, invocation and retirement counts, untouched identities and
final disposal. Visibility means matching visible DOM, two animation frames
and another visibility check, not physical display. Polling, automation,
click and frame scheduling are included where applicable. No latency gates;
functional timeouts still fail. `Warm ms` prints unrounded ordered samples,
midpoint median and nearest-rank p95. Rounded observations in save order:

```text
UI      81.85 81.96 81.62 81.96 81.89 81.80 81.83 81.89 81.44 80.94 79.67 82.06 81.97 82.03 82.25 82.10 81.76 81.41 82.05 81.94
Ready   298.46 315.53 332.35 298.81 315.66 299.04 315.51 315.46 299.15 315.76 298.68 298.73 298.81 315.24 298.64 315.56 315.58 298.74 298.88 298.85
Visible 365.59 382.60 399.45 365.86 382.69 366.03 382.63 382.78 366.29 383.80 365.79 365.82 365.92 382.28 365.76 382.72 382.68 365.92 365.92 366.00
```

`all` consumes `bash experiments/customer-workspace/composition/check.sh benchmark`
(requires M3 cache, gzip 1.15 and Brotli 1.2.0). Inspect its `full matching builds`
line for the complete Bun production metafile input list. Two matching builds,
117 allowed inputs, no external imports, 317643 raw bytes, SHA-256
`27c627ea9598873d3babd89fd9bf439f800e89e633acfb2e7943fe3e8693aa9c`.
`production.ts` rejects graph or byte drift outside the checked controls.
No M4, Vite, HMR, compiler or dev entry in this M3 host control. This is
not a production build of the disposable page or release qualification.

## Live checks

With the same export, run from the worktree root:

```sh
bash experiments/customer-workspace/refresh/check.sh smoke
bash experiments/customer-workspace/refresh/check.sh customer
bash experiments/customer-workspace/refresh/check.sh service
bash experiments/customer-workspace/refresh/check.sh recovery
bash experiments/customer-workspace/refresh/check.sh reload
bash experiments/customer-workspace/refresh/check.sh debug
bash experiments/customer-workspace/refresh/check.sh dev
```

All modes run the `tools` gates first. `smoke` launches `/usr/bin/chromium` with
the pinned Playwright Core 1.63.0 (Apache-2.0) from the M3 cache. It waits
for Vite HMR to connect, clicks the counter, saves a literal label change
in the scratch `Counter.tsx`, checks `After: 1`, then clicks to `After: 2`.
The original document, React root and button must survive. Browser errors,
a rejected expected request or a full reload fail the check. The browser
and Vite are closed and the port must refuse a new connection.

`dev` prints the loopback URL and **disposable** `Customer.tsx`, `edit/records.ts` and `main.tsx` paths.
Open the URL, click `Before: 0`, type an order draft, then edit `Before:`
to `After:` in that file and save. Expect `After: 1` and the same draft.
Change `Ada` to `Grace` in that `records.ts` and save. Wait for the
new module request, then click Next customer: expect `Grace #2` and
the same draft. Stop with Ctrl-C or send TERM
to the script. Immediate Ctrl-C during dependency scanning may log an
esbuild cancellation; diagnostics are not suppressed. The private tree
is removed on exit.

`customer` automates that save in Chromium. It checks document, root,
host, input and active lease identity, hook state, and exact lifecycle
traces. The save must not reinvoke records, restart warmup or reacquire
the editor. Next customer must invoke records again. The test explicitly
unmounts and awaits the runtime shutdowns, checking disposal and stops;
manual page exit has only best-effort `pagehide` cleanup.

The script copies selected M2/M3 and RC2 sources to scratch. M2 extraction
runs there before strict typechecking. Its definition and handler bindings
feed the existing warmup operator, details metadata and a private records
operator. M3 supplies the React binding, resolver and lease-backed editor.
Pinned esbuild bundles the stable services for the browser, checking its
input graph and leaving React and React DOM external for Vite. Extraction,
TypeScript and server tooling stay outside the served tree. The bootstrap
owns the root and host. Production serving is out of scope.

## Recovery without reload

`recovery` breaks the scratch Customer TSX, requires the Vite parser overlay
and failed module request, then repairs the component. The counter, draft,
input, document, root and editor lease must survive. The gate expects the
syntax diagnostics and a TypeScript rejection for an incompatible records
edit; neither is a reason to reload. It writes two valid edits with the
second arriving during validation of the first. The watcher rechecks the
snapshot even if notifications coalesce. Only the latest edit may publish,
and a held result from the old runtime must not escape.

The Chromium harness throws once at the host load trace and later at the
incumbent cleanup trace, after registration disposal. The first fault must
settle as a failed demand with the incumbent still callable. The second
makes retirement unconfirmed: dispatch stops, the candidate shuts down,
and neither a replacement queued during cleanup nor a later request can
restart it. A further real records frame followed by a component update
checks that the records listener detached, the UI stayed mounted and no
click replayed. Fault controls are not supplied by editable handlers.
This tests a reported cleanup failure, not a hung cleanup or process crash.

## Controlled host reload

After the two compatible saves above, edit the disposable `main.tsx`.
Replace `<Customer {...running.screen} />` with
`<article aria-label="New host"><Customer {...running.screen} /></article>`
and save. Expect one document reload, the new article, `After: 0`,
`Grace #1` and an empty draft. Next customer should show `Grace #2`.
Unlike a component refresh or records swap, the host owns the root and
its layout. Treat every change to this entry as incompatible. Use valid
host edits; there is no preflight of the replacement bootstrap.

For this file Vite invalidates the module but sends a custom event instead
of its automatic reload. The host waits for startup, detaches listeners,
unmounts and awaits shutdown before calling `location.reload()`. Further
notifications during teardown do not start a second navigation. Shutdown
failure or previously unconfirmed records retirement blocks navigation;
inspect the console and restart the fixture. Manual exits still have only
best-effort cleanup.

`reload` exercises all three save paths. It suspends a click and a lookup
result, holds shutdown open, checks stops, lease disposal and stale result
rejection, then saves newer records and another host edit during the hold.
Chromium must fetch one new document, commit one React root, read the
latest accepted records and accept new input without replaying the click.
A final host save with an injected records shutdown failure must leave
the old host unmounted without navigating.

## Debugging a replacement

`debug` saves a changed, line-shifted `records.ts`, waits for generation B,
and hashes the script Chromium actually parsed. It uses the inline map
and pinned `@jridgewell/trace-mapping` to bind the edited TypeScript return
statement by script ID. Compare the printed original (one-based line,
zero-based column) with the zero-based CDP location and pause. The check
rejects stale source and shifted locations, inspects `id` and the active
digest before publication, then resumes and expects one guarded invocation
and one visible update with the draft, editor lease and document intact.

For manual inspection in `dev`, enable JavaScript source maps in Chromium
DevTools. After saving the Grace edit, match the new `/records/<digest>.js`
request to `customerFixture.services.records.digest()` in the console.
Set a breakpoint on the mapped `records.ts` return, click Next customer,
check `id` and the digest, then resume promptly (2 s invocation bound).
Different scripts share the same original filename. Rebind for each save;
this probe does not establish automatic breakpoint migration, long-pause
support, IDE integration or debugging across reloads.

`service` tests normal, identical and atomic saves outside Vite's component
graph. The directory watcher serializes snapshots, runs M2 extraction and
checks the exact candidate against M2's `Handler<Lookup, Customer>` before
staging. An incompatible signature must leave A callable and publish nothing.
Accepted edits produce immutable ESM named by SHA-256 of the
emitted bytes including the inline TypeScript map. A custom Vite event
triggers staging without a lookup. Each digest gets its own private plugin
ID under the same module-cache version owner as warmup and the editor.
After shutdown the test probes that owner for all five reservations.
The stable `customers.records` caller
and M2 factory guard both payload directions. Only the current and staging
records runtimes can overlap; dispatch closes before retirement, and a
held A result must be rejected even after B is published. A real click
suspended in B during retirement leaves the displayed customer unchanged
until an explicit click on C, without replay or a page error. The test checks
the new names, lifecycle ordering, draft, input, lease and teardown.
Module bytes, browser ESM cache and immutable reservations live for the
session; this fixture does not attempt hot unloading or reservation reuse
for different bytes.

The Bun HTTP listener binds only `127.0.0.1` on an OS-selected port.
It forwards only fixture GETs, Vite client/refresh modules and optimized
dependencies, the current records digest and known digest modules.
Host must match including port; Origin must match if sent
and is mandatory for HMR upgrades, which retain Vite's token check.
There is no CORS, proxy, public directory or write API. Vite config and
env files are disabled. The fixture and pinned Vite client are the only
filesystem roots allowed. Smoke tests foreign Host/Origin (including
upgrades with the real token), absent upgrade Origin, CORS, POST and
off-list paths. Use trusted local edits only; loopback is not authentication.

## Provenance

These are npm registry HTTPS artifacts (`https://registry.npmjs.org/<name>/-/<file>`).
Each run checks the exact identity and SHA-512 SRI from this checkout's
`bun.lock` before extracting, then checks the manifest and license file.

| Name | File | License |
| --- | --- | --- |
| rollup | rollup-4.69.3.tgz | MIT |
| @rollup/rollup-linux-x64-gnu | rollup-linux-x64-gnu-4.69.3.tgz | MIT |
| @types/estree (lock key `rollup/@types/estree`) | estree-1.0.11.tgz | MIT |
| postcss | postcss-8.5.34.tgz | MIT |
| nanoid | nanoid-3.3.20.tgz | MIT |
| source-map-js | source-map-js-1.3.0.tgz | BSD-3-Clause |

`cache.pins` records the pre-existing local Bun cache snapshots used here:
`name|version|cache suffix|manifest license|tree SHA-256`. The source is
`$BUN_INSTALL_CACHE_DIR` or `$HOME/.bun/install/cache`, at
`<name>@<cache suffix>@@@1`. As in M3, hash the `sha256sum` output for
all regular files under `.` in C-locale path order, rejecting special files.
These pins verify local snapshot reproducibility, not registry SRI for
unpacked cache entries. Copies retain all supplied notices. M3's
`composition/ui/pins.sh` independently checks React and React DOM 19.2.8,
scheduler, CSSType and React types. Only Babel core and its compilation
targets helper get nested semver 6.3.1; the repo pin is unchanged.

After whitespace, Biome 2.4.13 and strict TypeScript 5.9.3 checks, Vite
5.4.21 resolves a development config with plugin-react 4.7.0. The probe
calls its Babel transform on a hook-using TSX component, checks refresh
registration, signature and HMR boundary output from react-refresh 0.17.0
and the plugin, and checks SSR exclusion. `tools` alone does not start a server,
run a browser, or establish live state preservation.
