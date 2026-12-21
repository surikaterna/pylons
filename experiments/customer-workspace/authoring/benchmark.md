# Customer authoring decision — armada-62r3d.3

Keep the literal declaration and generated adapters **private**. They remove
duplicate activation decisions while preserving RC2 admission and per-provider
demand. They do not remove host contract work, operator review or the cost of
four separate containers. No new public API, package, registry, release pin,
scomp integration or M3 work. Roll back by omitting `authoring/` and retaining
the existing RC2 and M1 paths; there is no persisted state to migrate.

## Author effort first

`check.sh benchmark` counts actual additions relative to omitting the named
item, with helpers and payload types already available. These are source
edits, not timed human trials or the whole cost of deployment.

| Addition | Author files | Edits |
| --- | ---: | --- |
| historyRecords service | 2 | import and service row in plugin.ts; new five-line handler |
| history view | 1 | one title/requirement row in plugin.ts |
| rename action | 2 | add handler import and action row in plugin.ts; edit the existing helper import to include `defineAction`; new five-line handler |

Together: three distinct files. In `plugin.ts`, add five declaration/import
lines and edit one existing line (`defineAction` is unused without rename).
The other two files are the new handlers. A new shape can also need
`contracts.ts`. Each new executable
still needs a host guard in `runtime/guards.ts`, reviewed artifact approval
in `artifacts/operator.ts`, and updated fixture bounds, tests and expected
inventory. These are **not** arbitrary drop-in extensions. A view needs a
host renderer; this proof resolves metadata and one service, not a UI.

The comparison is against writing the equivalent RC2 v1 definition literally,
not against another generator. Its four extensions need four activation
objects; three repeat the provided capability ID/version under demand.
The author writes one `startup: true`, no demand copies and no extra action
extension or provider mapping. The two view requirements still name their
services. Generation supplies keys, host/version, provides, activation,
provider and factory wiring; it does not infer authorization from a handler.

The negative suite checks locations and reasons, including `plugin.ts:17:71:
declare service rename or remove the requirement` and `records.ts:4:16:
TS2322` for a number in place of a string. Unsupported literals, paths and
directives fail before publication. This narrow grammar trades flexibility
for predictable extraction and does not sandbox untrusted executable code.

Sample `all` run, Linux x64, Bun 1.4.2, TS 5.9.3, webpack 5.106.2,
base `cdd3638c3e4ec8caf6219aa1186f3d029107c9b0` plus the untracked trial:
three same-process extractions after fixture initialization took **71.7,
86.5, 60.6 ms**. `buildArtifact` first/repeat wall ms in order: records
87.1/13.7, historyRecords 8.6/6.9, warmup 6.3/6.3, rename 6.1/6.1.
Fresh output directories, identical sources, shared process; the first
build pays initialization. Excludes provisioning, separate closure proof,
CLI typechecks and browser launch. Not incremental watch or edit-to-ready
latency; rerun for local timings. No timing threshold.

## Browser cost second

Triples are **raw / gzip / Brotli bytes**. Each body separately goes through
`gzip -n -9 -c` (1.15) and `brotli -q 11 -c` (1.2.0) on stdin. Totals sum
body sizes, not concatenated compression. Only raw fixture bodies were
checked in Chromium 155.0.8059.84. No compressed transfer, headers, blob
retransfer, parse time or packed-package qualification is implied.

Same Bun browser ESM defaults, unminified host sources, no external imports.
[Control](browser/control.ts) exposes installation and direct RC2 runtime
methods. [Consumer](browser/consumer.ts) adds the guarded workspace exports.
Both pay for discovery, operator pins, parsed plan, policy, Core, Contracts,
loader-mf and MF runtime, including trace-array setup for these test remotes.
The delta is the extra host facility, **not** a comparison to a hand-coded
equivalent workspace. Neither size entry is a complete app. The separately
executed [client](browser/client.ts) includes test calls, negative modes,
observation and status globals instead of the library entry surface. Do not
add its size to the consumer or charge the whole harness to authoring.

| Body | Bytes | Inputs |
| --- | --- | ---: |
| Control | 256789 / 53547 / 45623 | 96 |
| Consumer | 260907 / 54567 / 46474 | 99 |
| Increment | **4118 / 1020 / 851** | entry, host, guards |
| Chromium client | 263038 / 55146 / 46997 | 98 |
| Definition JSON only | 1911 / 462 / 359 | discovery |
| Fixture HTML | 92 / 99 / 52 | document |

Each host is built twice; sorted input paths and raw SHA-256 must match.
The runner prints the full paths and hashes. Observed control, consumer,
client respectively:

```text
beb31a2f0525bb6e61e39e5b6b7467d4a363f69f780d7c62be1a17d0134cfb8d
19af117b512d1dba4889822505060ce9576d5a155aabc7f9f7aebed08e38c5f9
c93aaf7456b4a3bd307cd41c457c9f043a948633dd1626840355b334c319cb60
```

No compiler or handler in those graphs. Empty RC2 dependency edges do
not mean zero dependencies: besides RC2 sources the allowlist includes MF
runtime, runtime-core, SDK and error-codes. Each minified remote starts from
five inputs (generated entry, handler, guards, adapter, Contracts snapshot).
Both webpack builds must match [reviewed pins](artifacts/operator.ts).
The proxy subtracts the identical staged Bun handler from the final
single-script container per encoding. It includes webpack transforms and
minification differences, not just MF code; it excludes shared host costs.
Trace hooks and guards remain in the measured artifacts.

| Remote | Full body | Webpack/MF proxy |
| --- | --- | --- |
| warmup | 6666 / 2309 / 2044 | 3867 / 1119 / 997 |
| records | 6684 / 2322 / 2054 | 3869 / 1121 / 1005 |
| historyRecords | 6722 / 2325 / 2052 | 3883 / 1124 / 1002 |
| rename | 6687 / 2314 / 2049 | 3867 / 1119 / 997 |

| Cumulative scenario | Remotes only | Consumer + JSON + remotes |
| --- | --- | --- |
| Discovery | 0 / 0 / 0 | 262818 / 55029 / 46833 |
| Startup only | 6666 / 2309 / 2044 | 269484 / 57338 / 48877 |
| Cold details, no startup | 6684 / 2322 / 2054 | 269502 / 57351 / 48887 |
| Startup then first details | 13350 / 4631 / 4098 | 276168 / 59660 / 50931 |
| Repeat after those two | 13350 / 4631 / 4098 | 276168 / 59660 / 50931 |
| Also history then rename | 26759 / 9270 / 8199 | 289577 / 64299 / 55032 |

The runner also prints cold history/rename, cold repeat and separate
fixture totals including HTML. Repeat adds no body in the same realm.
Longer sequences are arithmetic projections from individual bodies, not
additional browser trials. Acceptance is the [integrated gate](README.md):
strict projects and lint, located failures, deterministic extraction and
builds, isolated inputs, four pins under 16384 raw bytes each, six positive
and four negative Chromium cases plus local lifecycle controls. The cost
receipt informs the decision, not a new public size budget.
