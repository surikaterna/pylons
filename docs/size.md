# Historical packed browser size evidence (armada-g3w4o)

## Current source and evidence

Use the [separate size and pin qualification](validation.md#separate-size-and-pin-qualification)
for the current per-profile policy and runbook. Its historical base is
`67c049155399370af1012ecbb38b2c57e80ccc30`.
An earlier armada-63vqn tooling replay measured
`7e9b5a6bf262f3ed766bb4ebcb07beef62f588f2` against that base. Both candidate
repeats measured **11,266 gzip / 10,306 Brotli bytes** for checked Core; the
command failed the then-current shared limit of < 10,240 bytes per encoding.
That failure is a historical receipt, not qualification under the current
policy or a replacement editor pin. The table below describes a different,
historical comparison.

## Reproduce the historical comparison

Run from the Pylons worktree, with `bun` 1.4.2 on `PATH`, Git, `tar`, GNU
`gzip` 1.15 and `brotli` 1.2.0 available. The compression programs are external
measurement tools, not runtime dependencies. The command uses `gzip -n -9 -c`
and `brotli -q 11 -c` on stdin; the editor serves the raw bytes, not these encodings.

Use the same [private namespace and disk scratch procedure](validation.md#separate-size-and-pin-qualification),
with both archived dependency graphs already warm. For the historical replay
only, invoke `bun scripts/measure-size.ts 627f590d636a1d19270760e7badc049c747775db
76606d303cd78749d061156cac8f1932a967ea26` as one command inside that namespace.

Default scratch parent: `/tmp/opencode` (see [setup](validation.md#local-scratch-setup)).
Set `PYLONS_SIZE_SCRATCH` to an existing private directory on a larger filesystem
if needed. Each run cleans only the child it creates. The command uses revision
archives, not working files or existing `dist` output. Each side uses two fresh
checkouts from those archives, frozen offline workspace installs, pinned
TypeScript 5.9.3 compilation and actual Bun-packed installs into sibling
consumers. Consumer locks use SHA-256-addressed tarballs and the exact reachable
registry records of the measured archive. Only pinned registry entries are
staged from `BUN_INSTALL_CACHE_DIR` (or Bun's normal cache) into private caches;
local tarball cache entries are never copied. The tool verifies the full
inventory and every member's SHA-256 for each installed Pylons package. It
measures the HTTP source tarball separately without installing or claiming to
verify an installed copy. Current replays also compile the HTTP source Fetch
entry and check every package's declared JS and declaration exports against
its packed members. Earlier measurements (including the archive table below)
packed HTTP source without building its `./fetch` entry. A current replay of
those revisions therefore reports a different HTTP source archive length and
hash; the historical archive records remain as measured. The browser does not
install that package, so this correction does not change its measurements.

The driver compares both receipts before checking the candidate budget.
Matching results print both attempt digests and compressed Core sizes plus a
full receipt, even on a budget failure. The full receipt includes the archive
hashes, workspace and consumer lock hashes, installed-member counts, import
paths and installed graph, plus full bundle and encoding hashes, metafile input
paths and raw-byte attribution. The CLI exit status is authoritative.
The archived author compiler also stages small files under `/tmp/opencode`
independently of `PYLONS_SIZE_SCRATCH`; when that filesystem is over quota,
restore scratch capacity before retrying or bind a private disk-backed directory
at that path inside a private mount namespace.

The tool resolves both revisions to commit IDs. Only the exact recorded
`627f590` commit on the baseline side expects Zod 3.25.76. All other
baselines and every candidate require the exact Zod-free graph and the Zod-free
packed-code/manifest scan. The strict standalone Core gate applies to the
candidate; the separate raw plugin cap applies to both sides. The JSON reports
the selected profile for each side.

## What is measured

- **Core (trusted)** re-exports all ordinary Core values (`createRuntime`,
  `RuntimeConfigurationError`, `createVersionOwnership`). In the current API
  the host passes an immutable coherent plan to `runtime.apply`. **Core (checked)** keeps that whole API and adds
  the live installed Contracts `parseResolvedPlan` export for untrusted ingress.
- The **adapter** is the actual `createBrowserLoader` export; the combined
  profiles use the same corresponding exports. **Bare MF2** re-exports
  `createInstance` from `@module-federation/runtime` 2.9.0. All six use Bun's
  browser ESM target, full minification, no splitting, no external settings,
  no maps, and one JS output. Neither JSON sidecars nor emitted static imports
  are allowed. Vendor generic dynamic remote machinery remains in the MF
  bundle; the admitted global single-script profile does not select alternate
  ESM/System entry paths. Lazy plugin downloads are separate from host JS.
- **Editor's `/editor.js`** is fetched from the ordinary packed server with
  its real non-minified profile and a valid author release. A separate build
  must match the HTTP response byte-for-byte before using its metafile. The app
  still includes catalog validation, role/dispatch and runtime lifetime controls;
  it does not fetch hidden parser code. Cold/denied requests and actual lazy
  execution are checked by the packed browser gate.

## Historical bytes and budget

Each triple is **raw / gzip / Brotli**. Delta is the historical lean cutover
minus its pre-cutover baseline. Neither column measures the explicit-lifetime
candidate. Core, bare MF2 and editor
match the prior recorded totals. For combined, this exact export fixture
reproducibly gives `175754 / 46631 / 41055`; the earlier reference was
`175754 / 46633 / 41065`. No compressed byte identity with that earlier
combined probe is claimed; this table compares the same fixture on both sides.

| Profile | Historical Zod baseline (`627f590`) | Historical lean (`76606d3`) | Delta |
| --- | ---: | ---: | ---: |
| Core (trusted) | 92883 / 22516 / 19882 | 27024 / 7117 / 6490 | −65859 / −15399 / −13392 |
| Core (checked) | 92907 / 22528 / 19887 | 37287 / 9729 / 8886 | −55620 / −12799 / −11001 |
| Browser adapter | 145987 / 38866 / 34512 | 90559 / 26662 / 23833 | −55428 / −12204 / −10679 |
| Core + adapter | 175754 / 46631 / 41055 | 117681 / 33500 / 29928 | −58073 / −13131 / −11127 |
| Checked Core + adapter | 175778 / 46634 / 41085 | 121224 / 34355 / 30586 | −54554 / −12279 / −10499 |
| Bare MF2 | 73502 / 21438 / 19227 | 73502 / 21438 / 19227 | 0 / 0 / 0 |
| Served editor | 376029 / 73191 / 61802 | 265894 / 55507 / 47571 | −110135 / −17684 / −14231 |

Both historical lean standalone Core profiles passed the transfer gate then in
effect: gzip and Brotli each had to be **strictly below 10 KiB (10,240 bytes)**.
Trusted Core is 3,123 gzip / 3,750 Brotli bytes below that threshold; checked Core is
511 gzip / 1,354 Brotli bytes below it. Neither fits 10 KiB raw
(over by 16,784 and 27,047 bytes). Checked ingress costs 10,263 raw / 2,612 gzip /
2,396 Brotli beyond trusted Core. This is measured in the shipped implementation,
not an empty parser entry or scratch-only parser.

On `76606d3`, the browser adapter adds **17057 / 5224 / 4606** over bare
MF2; Core + adapter adds **44179 / 12062 / 10701**; checked Core + adapter adds
**47722 / 12917 / 11359**. These are incremental differences of measured whole
bundles, not estimators obtained by adding compressed modules. Bare MF2 alone
exceeds the Core target. No MF profile is exempted from dependency accounting
or claimed to fit.

## Historical closure and editor pin

All emitted Pylons JS/declaration files and manifests in the four lean-cutover
tarballs were scanned for Zod, and `verify:packages` exercises installed JS and
strict no-DOM compiler closures. Contracts has no runtime or declaration
dependencies. Core and HTTP source depend on Contracts; the adapter depends on
Contracts and MF runtime/SDK. The editor production graph installs only those
three Pylons packages (not HTTP source), plus MF runtime, runtime-core, SDK and
error-codes at 2.9.0. No Zod, Vite, devhost, author, workspace source or local
debug Core input enters the editor bundle. Webpack builds remotes; enhanced
MF webpack tooling is used for other fixtures, not a browser runtime import.
Historical Zod references document the previous graph, not a current tooling
or production dependency.

The editor uses 103 inputs, down from 111. Metafile attribution: Zod
112,703 → 0 raw bytes; Contracts 14,274 → 13,447; Core 45,213 → 45,422;
loader 15,367 → 17,909; app 31,090 → 31,966. MF inputs total 151,535
unchanged. The remainder outside per-input attribution is 5,847 → 5,615
bytes. These changes account for the entire 110,135-byte raw reduction.

| Served editor | `627f590` SHA-256 | `76606d3` SHA-256 |
| --- | --- | --- |
| Raw (test pin) | `25ee998ed68109a16c46172460349dd90c69681e541f1ea1db89330b64e1b728` | `67edeccfd6170913baf89c45bbe51e35e9c7f58cd327ffe47feb8a1330f0e3d4` |
| Gzip | `f3b98f6a19994bfed703052904eddc73ae3d58b8eb1af5cc788612d7677c3426` | `3fb7e1540f3ef97174d95a387bd3937de75d4758634fe3a98440ed57412e7b10` |
| Brotli | `8a2f5c35762ce9a25b6950ba0d850982626f850795b124f2bb4ccc00ed4c1b78` | `35ad8a74cdcdb910fd88c2bd934e62b3e74a054c0f165f02c3f35d1da7c6a6df` |

| Tarball | `627f590` archive bytes / SHA-256 | `76606d3` archive bytes / SHA-256 |
| --- | --- | --- |
| Contracts | 15053 / `e08bbe100571ba5e2f3dbf0a105a6a2f7ccabc05a8a1d48a0db6986f6db2e341` | 12004 / `8e5359fca894fc7a168914508d803123245454c5793859281ea1a83c2eab6b06` |
| Core | 18743 / `4784088eb378c9610d7b4f3485522d4f85de043056e059fb52974a907ebe1edb` | 18913 / `c92e5d31297d4c9ded8af24a3f4c58020f1b7df9da7db9072f3d457d05d6d30f` |
| HTTP source (not in app) | 6732 / `6a85c50b5810c267957cc58dd7c4ad0b0f59ffac5cecf29eeb7e89af46eb6369` | 6706 / `30113b5d186ba5419547e625bb7293db0f0319a17ed49e0cbb4e5d333349af97` |
| MF loader | 10601 / `196b98eb1a6fb3a781836b13f8642fa336446147c4c10722d610e1eee181905e` | 12286 / `30bd7819af4bacb4848e3e762668d0dbee809856e0a6d119b489f95005a1d102` |

The packed browser run with the final Contracts and MF loader README updates
resolves these exact imports under the isolated `node_modules/` and verifies
each entry matches its tarball. The README changes affect archive hashes, not
the delivered JS or pin:

| Import | Isolated entry under `node_modules/` | Integrated tarball SHA-256 |
| --- | --- | --- |
| `@pylons/contracts` | `@pylons/contracts/dist/index.js` | `160923436b5eef1c2b39843bddb38a73f3379857ab6c9909e9bae5d3b865e5a3` |
| `@pylons/core` | `@pylons/core/dist/index.js` | `c92e5d31297d4c9ded8af24a3f4c58020f1b7df9da7db9072f3d457d05d6d30f` |
| `@pylons/loader-mf/browser` | `@pylons/loader-mf/dist/browser.js` | `e2b574f8037418ac1c174706ef2fd5ae0f3fe04d0c3ea9f9d8075d18613137d0` |

Both author remotes match the approved bytes before and after. The **16,384
byte** cap per plugin is unchanged:

- `slugify-title.js`: 6,275 bytes, `f7754cdcfa38875b1d51bcb6c441d61b475fdc4c47e6ec27525c32c071e5cd3a`.
- `title-case.js`: 6,310 bytes, `7c966ecf6b6ac638cd2414bf4cd6d4e1f077d92c02f2ac95c05bd7d30dd8a469`.
