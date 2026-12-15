# Project validation

These are standing gate instructions. See the [agent handoff](agent-handoff.md)
for source and review status; the historical checkpoint's observed outcomes are
recorded [separately below](#2026-12-07-integrated-checkpoint-evidence).

## Local scratch setup

Before launching either title editor or running the quickstart QA (including
root E2E), run this once as your normal user. Rerun it if `/tmp` is cleared:

```sh
(
  scratch_parent=/tmp/opencode
  if [ ! -e "$scratch_parent" ] && [ ! -L "$scratch_parent" ]; then
    (umask 077; mkdir -m 700 -- "$scratch_parent") || exit 1
  fi
  if [ -z "$(find -P "$scratch_parent" -maxdepth 0 -type d -uid "$(id -u)" ! -perm /022 -print)" ] ||
     [ ! -w "$scratch_parent" ] || [ ! -x "$scratch_parent" ]; then
    printf '%s\n' 'Need a writable, searchable /tmp/opencode directory owned by you and not writable by group or others.' >&2
    exit 1
  fi
  printf '%s\n' "Scratch parent ready: $scratch_parent"
)
```

Only continue when it prints `Scratch parent ready: /tmp/opencode`. The
check does not follow symlinks or change an existing directory. If it fails,
do not use `sudo`, `chmod`, or delete someone else's path; ask the machine
owner to resolve the conflict. Launchers and QA create and clean up their
own scratch children, not the shared parent.

## Validation gates

From the root of a clean checkout of the exact authorized candidate commit:

```sh
# Export the installed pinned tools and set PYLONS_CANDIDATE_REV to the full candidate SHA.
export PATH="$HOME/.local/share/mise/installs/bun/1.4.2/bin:$PATH"
export PYLONS_INSPECTOR_NODE="$HOME/.local/share/mise/installs/node/26.13.0/bin/node"
sh scripts/qualify-local.sh "${PYLONS_CANDIDATE_REV:?set the full candidate commit SHA}"
```

Provision before running: Bun **1.4.2**, TypeScript **5.9.3**, Biome **2.4.13**,
Node **26.13.0** for the experiment inspector only, executable system Chromium
at `/usr/bin/chromium`, `timeout`, `unshare`, `mount`, `ip`,
and Linux user, mount, PID and network namespace support. Workspace dependencies
and the Bun cache for the isolated consumer installs must already be populated
from the pinned graph. Workspace provisioning is separate; with a warm cache
use `bun install --frozen-lockfile --offline --ignore-scripts` and confirm
`bun.lock` did not change. Complete the [scratch setup](#local-scratch-setup)
first. The qualification run binds its private disk-backed `/var/tmp` scratch
over `/tmp/opencode` inside its own namespace. It has only isolated loopback,
does not launch or connect to a live demo, and does not bootstrap the workspace
or download dependencies. The packed gates install tarballs and cached
dependencies into disposable consumers; a missing prerequisite or required cache entry
fails the run. The packed editor creates a separate frozen lock for each
consumer from SHA-256-addressed tarballs and the exact reachable workspace lock
records (including registry integrity and platform-specific optional records).
Only those pinned registry cache entries are copied into disposable install
caches; cached local tarballs are not reused. For the packed editor,
`BUN_INSTALL_CACHE_DIR` can select the staging source, but installs use only
their own disposable caches. Both installs run offline in a
private network namespace. Before Chromium starts, the harness checks the
installed inventory and every packed member's SHA-256 against its tarball.
An integrity failure stops the run before the browser matrix and pin check.
Several compiled gates require `/usr/bin/chromium`.
Qualification ignores any inherited `PYLONS_CHROMIUM` so the dev-human and
dev-browser gates use the same path. Use `PYLONS_CHROMIUM` only when running
those individual probes directly for focused diagnosis.

The command fails on the first failed gate and prints each gate before running
it. Root lint and typecheck precede the real build; the build precedes the
standalone package verification and packed consumers. `bun run test` covers
the root/package unit inventory except `packages/dev/test`, which is covered by
`test:devhost:e2e` inside root E2E. Those two inventories cover bare `bun test`
discovery; do not rerun it for qualification. The command separately runs the
[startup counter experiment](../experiments/startup-counter-hotswap/README.md)
pinned lint, typecheck and both verifiers, and the long dev-human debugger
proof. It finishes with root E2E and `git diff --check`. For the delivered
patch additionally review `git status --short` and use
`git diff --check <review-base> <candidate>` to check the committed range.

The [host-acquisition cutover](explicit-plan-lifetime.md) keeps the v3
plan/inventory wire with v2 config and v1 definition/package authoring.
Test direct FIFO application and terminal fences, fixed-frame preparation,
HTTP read and catalog boundaries, and stale host acquisitions that must
never call Core. Root E2E covers demo, dev browser and ordinary packed editor.
`bun run verify:packages` checks a fresh
Contracts-only production install (one package), all emitted Contracts JS/types,
all six installed parsers with valid current records and wrong roots, the bounded
frozen JSON snapshot, and strict no-DOM NodeNext/Bundler compiler closures. The
older Zod v3 graph below is historical. A local pass covers functional tests
and the checked-in fixed pin, **not** the
[separate strict revision size gate](#separate-size-and-pin-qualification).

The MF admission slice uses the same compact definition and exact binding reader
at construction. Both workspace and packed loader E2E assert real named factory
activation/invocation with reordered metadata, zero executable requests for
duplicates, array changes, malformed bindings and mapping mutations, and zero
evaluation for a same-length modified HTTP response. See the
[loader README](../packages/loader-mf/README.md) for the exact-match rules.

For the private [title editor quickstart](../examples/host-plugin-quickstart/README.md),
root lint and typecheck include the example and its strict author project;
unit gates cover discovery, authorization and invocation boundaries.
The included `typecheck:quickstart:author` checks both actual author entries
and their negative type fixtures. For focused diagnosis, `bun test tests/quickstart`
checks the integration boundaries, and `bun run test:quickstart:packed` runs
Chromium traces against an isolated tarball consumer. The packed proof checks
the raw editor pin for either plugin installed first,
the second staged but unapproved, and both approved. It invokes both actions in
both orders. It repeats the matrix with pinned Vite and es-module-lexer
installed and the dev editor source present, but without running the dev launcher.
Both configurations check the normal input closure and disabled dev routes.
The ordinary editor bytes must also match across all states and both consumers.
`bun run test:e2e` also ends with this proof. It requires system Chromium,
`unshare`, `ip`, and Linux user/network namespace support (only the consumer's
loopback is available during the browser run).

Root E2E already includes the demo browser gates and bounded managed smoke.
Its packed proof includes the lifetime suite: warm use after an offline
refresh, cold artifact failure, verified replacement and explicit revocation.
A fingerprint mismatch does not stop the install/action matrix or the lifetime
suite. The command reports behavior separately from fixed-pin qualification,
lists actual served digests for every mismatched state, and exits nonzero if
either result fails. `bun tests/quickstart/lifetime-packed.ts` runs only the
lifetime suite for diagnosis; a passing trace is not a substitute for fixed-pin
qualification.

### Version PR rehearsal

Run `actionlint .github/workflows/*.yml` with installed actionlint **1.7.12**
and `bun test tests/ci/version-workflow.test.ts tests/version-packages.test.ts`.
In a disposable full-history clone only, install with verified Bun 1.4.2
(`bun install --frozen-lockfile --ignore-scripts`). Check the pinned action
against a local remote and mock PR API: no pending entries should cause no
push or PR. Add and commit a unique Core patch Changeset in the clone, then
check that the action runs `bun run version:packages` and proposes the
[expected grouped diff](releasing.md#preparing-the-next-version-pr).
Replay with the generated head as the base; already consumed entries must
not generate another commit or PR. Review the packed README claims as well
as the manifests. From each clean head (original and generated), run:

```sh
parent=$(mktemp -d /var/tmp/pylons-pr.XXXXXXXX)
sh scripts/ci/rc-release.sh pull_request develop "$(git rev-parse HEAD)" "" "$parent/release"
```

Check both size repeats and retained archives. On unchanged RC1 compare
all four tarballs byte-for-byte to the original approved RC1 archives.
Never run the bump simulation on the delivery checkout.

### Verify existing release archives

For the same-job hosted rehearsal and qualification path, see the
[release guide](releasing.md). PRs qualify the exact PR head without upload.
A manual `develop` dispatch supplies `approved_versions` and defaults to
`publish: false`; qualification checks out GitHub's exact dispatch SHA and
uploads only the verified archives. Both paths retain the strict size repeat
output and run these exact-archive checks in addition to the ordinary gates.
Only a fresh dispatch opting into publication can use its own qualified
artifact, and the publication channel is fixed at `rc`.

Use the pinned tools, built checkout, and disposable loopback-only namespace
described above. This is a separate handoff check, not a substitute for clean
qualification, which runs the ordinary commands without arguments and packs
from the checkout. Use the same candidate revision and build for both checks.

Set `release_dir` to the absolute directory containing **only** the four
release `.tgz` files and `checksum_file` to the absolute path of a separate
trusted `SHA256SUMS` from the pack handoff. The file must have exactly four
lines of lowercase SHA-256, two spaces, and the archive basename (no paths).
Do not regenerate it from the files being verified. At `0.1.0-rc.1` the
basenames are `pylons-{contracts,core,source-http,loader-mf}-0.1.0-rc.1.tgz`
(one per package). Each command checks all four names, digests and packed
manifests, then uses verified copies for its existing consumers. An invalid
input fails without repacking. Inside the namespace, run the scripts
individually so every verifier receives the arguments:

```sh
set -e
for verifier in verify-packages verify-core-package verify-source-package verify-loader-package; do
  bun "scripts/$verifier.ts" --release-tarballs "$release_dir" "$checksum_file"
done
bun tests/quickstart/packed.ts --release-tarballs "$release_dir" "$checksum_file"
```

The revision size command below takes the reviewed candidate pin. To replay archived RC0
size measurements, use its archived candidate SHA and
`--candidate-version 0.1.0-rc.0` without `--retain-artifacts`. RC0 is not a
current qualification or publication target. The two-revision default expects
the historical `0.0.0` package version.

### Separate size and pin qualification

The [packed size report](size.md) compares the historical Zod baseline
`627f590` and the earlier lean cutover `76606d3`. Neither column measures the
current source. The current documented comparison uses `67c0491` as its
historical base. See the [source and evidence notes](size.md#current-source-and-evidence)
and the dated checkpoint evidence below. A functional trace or a repeatable
observed hash does not qualify a new size or editor pin.

With the same clean, authorized candidate SHA used for the local qualification
script, use the [scratch setup](#local-scratch-setup) and the pinned tools in the
size report to measure the lifetime delta from its base. This deliberately runs
separately:

```sh
(
  set -eu
  export GIT_OPTIONAL_LOCKS=0
  export PATH="$HOME/.local/share/mise/installs/bun/1.4.2/bin:$PATH"
  candidate=${PYLONS_CANDIDATE_REV:?set the full candidate commit SHA}
  version=${REVIEWED_RC_VERSION:?set the exact candidate RC version}
  test "$(git rev-parse --verify HEAD)" = "$candidate"
  status=$(git status --porcelain --untracked-files=all)
  test -z "$status"
  scratch=$(mktemp -d /var/tmp/pylons-size.XXXXXXXX)
  trap 'rm -rf -- "$scratch"' EXIT
  mkdir "$scratch/home" "$scratch/tmp"
  registry=$(realpath "$(bun pm cache)")
  env -i PATH="$PATH" GIT_OPTIONAL_LOCKS=0 BUN_INSTALL_CACHE_DIR="$registry" \
    timeout --kill-after=10s 15m unshare -Urmn --pid --fork --kill-child --mount-proc \
    sh -ec '
      mount --bind "$1/tmp" /tmp/opencode
      mount --bind "$BUN_INSTALL_CACHE_DIR" "$BUN_INSTALL_CACHE_DIR"
      mount -o remount,bind,ro "$BUN_INSTALL_CACHE_DIR"
      export HOME="$1/home" XDG_CACHE_HOME="$1/home/cache" XDG_CONFIG_HOME="$1/home/config"
      export TMPDIR="$1/tmp" TMP="$1/tmp" TEMP="$1/tmp" BUN_TMPDIR="$1/tmp"
      export PYLONS_SIZE_SCRATCH="$1/tmp" BUN_RUNTIME_TRANSPILER_CACHE_PATH="$1/tmp/transpiler"
      ip link set lo up
      test "$(ip -o link show | wc -l)" -eq 1
      exec bun scripts/measure-size.ts 67c049155399370af1012ecbb38b2c57e80ccc30 "$2" --candidate-version "$3"
    ' sh "$scratch" "$candidate" "$version"
)
```

The command builds and packs revision archives twice per side, not dirty
working files. Both sides must have the exact Zod-free graph. Provision the
registry entries pinned by both archived lockfiles before running. The tool
installs offline into disposable caches and verifies the installed local
package inventories and hashes before bundling. Report the exact revisions,
pinned tools, matching repeats, sizes, hashes and input closures. A worker,
install, integrity or plugin failure stops the run. Matching over-budget
measurements still produce both repeat attestations and a full receipt before
the command fails.
The current standalone Core transfer limits apply to the candidate:

| Profile | Gzip | Brotli |
| --- | ---: | ---: |
| Trusted (`core`) | < 10,240 bytes | < 10,240 bytes |
| Checked (`checkedCore`) | < 11,776 bytes | < 10,752 bytes |

Both encodings must pass for each profile; equality fails. This is not a
raw-JS, editor, loader or combined-MF budget. The separate 16,384-byte raw
plugin cap remains unchanged. If any standalone Core encoding misses the
bound, fix and remeasure rather than rebaseline the pin around a failing gate.
The dated size failure below used the former shared < 10,240-byte limits and
remains historical. A current budget pass does not update or qualify the editor
pin. After an authorized pin update, qualify the resulting SHA with both
commands; root E2E already reruns the fixed-pin proof. Do not claim full
qualification until both commands pass for the same SHA.

### 2026-12-07 integrated checkpoint evidence

The [source checkpoint](agent-handoff.md#source-and-review-snapshot-2026-12-07)
`4192a5db15c8945dc548e05821a41971ec68fab8` has the same tree
`a6d8901ba2c40630aead6fffb1dbdea4b8106bf6` as the tested
`57ba505c0ea2399635e7495cf379bc3ae857b219`. The fresh local assessment under
`/var/tmp/pylons-postmerge-four.tMTy0aNf` ran on `57ba505`, not on the handoff
docs revision. Clean-SHA qualification reached the first packed editor hash
assertion in root E2E and failed; the remainder of the fixed-pin matrix did not
pass. Isolated lifetime diagnostics passed separately, not as a pin substitute.
The separate revision size run failed: checked Core measured **11,103 gzip /
10,160 Brotli bytes**, with **864 gzip bytes** to remove to reach at most
10,239. No qualified replacement pin, hosted green or release is established.

### Historical packed editor: ordinary catalog renewal (armada-cslp8)

The previous editor pin covered the example-private catalog client and
page-lifetime session controller. From `b4516e9a4722e9a8bbb2bda7dd63849d9970cf97`
and from the renewal candidate, independently compile and pack each revision
(twice for the candidate; Bun 1.4.2, TypeScript 5.9.3), install each set into a fresh consumer,
and measure the bytes fetched from the ordinary `/editor.js` route. SHA-256
and byte counts below are for the raw response and deterministic local
compression (`gzip -n -9 -c`, gzip 1.15; `brotli -q 11 -c < editor.raw`, Brotli 1.2.0).
The server does not serve these compressed measurements. The historical
Brotli hash below is not the pin or the reproduced baseline for this table.

| Output | `b4516e9` bytes / SHA-256 | Renewal bytes / SHA-256 |
| --- | --- | --- |
| Raw | 369080 / `d4a6ba5840cac24256f0e9d4a2e8b64cc3cd107226e6855ad96268907ffd49da` | 376029 / `25ee998ed68109a16c46172460349dd90c69681e541f1ea1db89330b64e1b728` |
| Gzip | 71081 / `db7e0cf257296e0c1869758f4cb916b0cd638e15438abcd3f3c54a20b85d14e2` | 73191 / `f3b98f6a19994bfed703052904eddc73ae3d58b8eb1af5cc788612d7677c3426` |
| Brotli | 60435 / `69668adecb57de9bb94173a9056de484757fc8fc4cbd6ca591f5b8a521e3d8a8` | 61802 / `8a2f5c35762ce9a25b6950ba0d850982626f850795b124f2bb4ccc00ed4c1b78` |

Inputs grew from 108 to 111, adding only `catalog-client.ts`,
`editor-session.ts` and `grant.ts`. Comparing emitted module sections accounts
for all 6,949 additional raw bytes: those new modules add 3,444, 3,773 and 371
bytes; `dispatch.ts` −8, `editor.ts` −1,740, `host.ts` +61, `local-plan.ts` +2,
and `title-actions.ts` +1,046. All other emitted sections match byte for byte.
The installed public entries and packed tarball hashes are unchanged:
Contracts `e08bbe100571ba5e2f3dbf0a105a6a2f7ccabc05a8a1d48a0db6986f6db2e341`,
Core `4784088eb378c9610d7b4f3485522d4f85de043056e059fb52974a907ebe1edb`,
and MF loader `196b98eb1a6fb3a781836b13f8642fa336446147c4c10722d610e1eee181905e`.
Neither production Core expiration nor the separate 16,384-byte MF cap or
either approved remote changed.

The fixed pin is checked in 12 configurations: each initial plugin, staged
second plugin, and both approved, with dev tooling either absent or installed
but disabled. Both action orders execute cold, with no sibling execution on
the first click. A separate packed Chromium subprocess has its own bound for
a real 65-second idle; the general subprocess limit is unchanged. The probe
also checks same-version reuse, suspended timers, back/forward-cache restore,
explicit cold reload, and fail-closed catalog and role controls.
The packed selection regression switches from one startup-verified operator
mapping to another for the same visible action after back/forward-cache
restore. Enter on the old focused button refreshes only metadata and moves
focus to Refresh; no loader attempt, script evaluation, or invocation occurs
until the replacement button is deliberately selected. Mixed artifact versions
for one browser plugin still fail at startup.

### Historical packed editor baseline (armada-cslp8)

This comparison is historical; an intentional change to shipped Core can
change the editor build. The table's candidate pin was for the local-frame
Core candidate with reentrancy-safe revocation at base
`fb48e4b2748acf90d39aacef26b547d674f181a3` (packed `@pylons/core` tarball SHA-256
`4784088eb378c9610d7b4f3485522d4f85de043056e059fb52974a907ebe1edb`).
Neither install state nor tooling presence chooses the expected hash at runtime.

Two independent builds per revision compiled Contracts, Core and the MF loader
with TypeScript 5.9.3, packed them with Bun 1.4.2, and fetched `/editor.js` from
the normal server in fresh tarball consumers. Both repeats matched per revision.
Compression is measured with `gzip -n -9 -c` and `brotli -q 11 -c`, not served by
the example. SHA-256 values are for the exact bytes in each row.

| Output | Prior bytes / SHA-256 | Candidate bytes / SHA-256 | Delta |
| --- | --- | --- | --- |
| Raw | 367688 / `3d993ab3ffe4fbbbc1ce6b3e105aedca12747e43bd884974d50bb3db7f8f2780` | 369080 / `d4a6ba5840cac24256f0e9d4a2e8b64cc3cd107226e6855ad96268907ffd49da` | +1392 (0.379%) |
| Gzip | 70698 / `1c196059c55830468b9d19168fad27cf7f0db5f5ea22f44570028c4ded40b312` | 71081 / `db7e0cf257296e0c1869758f4cb916b0cd638e15438abcd3f3c54a20b85d14e2` | +383 (0.542%) |
| Brotli | 60175 / `0ec879388f46e8ede2063fc126d9f668336514e1fb553508ea272ca4d2260b37` | 60435 / `9f39427f60a30858555a5abf18ff9d0c747286f218c4e8194f5fb255fe38cc2c` | +260 (0.432%) |

All editor builds selected the same 108 inputs. Compared to `fb48e4b`, only
shared Core modules changed bytes in the bundle: coordinator +449, eventemitter
+61, generation +482, invocation-operation +35, invocation −4, observation +18,
reconciliation −131, refresh +93, runtime +428, and selection −39. Compared to the
superseded audit candidate
(`8ceb6707228b9121b787ec5bb25f9ae9ec4da97e9d19c0a0d920ecb3ade6c9fa`),
the reentrancy guards added 957 raw, 225 gzip, and 150 Brotli bytes. The raw delta
is in coordinator (+442), eventemitter (+61), generation (+436), and observation
(+18). Local shutdown defers cleanup, not revocation; the ordinary
shutdown cleanup path is unchanged. The normal entry still uses the source plan
and expiry timer, bounded policy and authority, and a finite provider deadline.
No local Core entry/plan, dev editor, Vite, or author artifact was bundled.
No editor-size threshold was relaxed; the separate 16384-byte MF artifact cap
is unchanged. Both builds reproduced the already approved plugin releases:

- slugify-title: 6275 bytes, `f7754cdcfa38875b1d51bcb6c441d61b475fdc4c47e6ec27525c32c071e5cd3a`
- title-case: 6310 bytes, `7c966ecf6b6ac638cd2414bf4cd6d4e1f077d92c02f2ac95c05bd7d30dd8a469`

### Current devhost gates

The launcher teardown tests in `bun test tests/quickstart` require Linux
`unshare` with user and PID namespaces enabled (distinct from the packed
browser's user/network namespace requirement).

The opt-in [devhost](devhost.md) adds one private workspace. Root lint and
typecheck cover it, and root E2E invokes `bun run test:devhost:e2e` for standalone
publication and real quickstart author checks. The private devhost project
retains `skipLibCheck` for the pinned Vite 5.4.21 vendor declaration conflicts;
its source is still strict and the author, root and public package projects
do not inherit this setting. Vite and devhost stay outside the normal packed
client and production dependency closure.

`bun run test:quickstart:dev-browser` is a separate required Chromium gate
for the [actual opt-in title editor](devhost-title-editor.md), not the
producer-side harness. Root `test:e2e` runs it before the packed MF proof so
the normal install follows verified producer shutdown. It asserts automatic
selection on save, an actual debugger pause mapped to the edited TS during a
real click, last-good rejection controls, and owned frame/port retirement.
It also tests explicit cancellation, role revocation and producer shutdown
while paused, including explicit recovery with no replay. The development
handler has no timed debug grant or provider execution deadline.
The local qualification script also runs `bun tests/quickstart/dev-human.ts`
for ARB: the real launcher,
61 simulated minutes with a watch poll, more than 125 real seconds at the
original-source breakpoint, then a real result and SIGINT cleanup.

### Historical foundation gates (.2–.6)

The sections below describe earlier stages, not current package counts or
runtime dependencies. Zod3.25.76 was part of the .2 release graph.

The .6 extension is documented in [MF loader](loader-mf.md). At .6 the inventory
was four public/six private manifests. Root lint/typecheck/unit gates include all
new loader source/tests/tooling; build adds `build:loader`, E2E adds
`test:loader:e2e`, package verification adds actual packed browser/server installs,
strict neutral selected declarations and real remote execution. Sibling profile
restrictions and private .3 proofs remain unchanged. Historical counts below
remain historical rather than assertions about the current inventory.

The .5 extension is documented in [HTTP source](source-http.md). At .5 the
inventory was three public packages (contracts/core/source-http) and six private
manifests. All root gates include source tests/build/compiled ESM verification;
verify:packages additionally packs/installs source with contracts only and runs
strict neutral declarations and a real browser HTTP consumer. Historical stage
counts/descriptions below remain historical, not current inventory assertions.

The .4 extension is documented in [core](core.md): root lint/typecheck/test/build
and package verification include the new core and its own exact closure profile.
At .4 public inventory was contracts/core only, with six root/private harness
manifests. Existing contracts-only consumer/profile and all private feasibility gates
remain in place. Core compiled consumers additionally install actual sibling tarballs
through a local consumer-only override, not a runtime manifest link or registry claim.
The historical .2/.3 descriptions below retain their original stage scope/counts.

The private .3 extension is documented in [feasibility](feasibility.md). Root
build/test:e2e now aggregate its real MF/three-host gates, lint/typecheck include
all private source, and unit discovery includes tests/feasibility. Exact private
workspace manifests are allowlisted individually; contracts remains the sole
public package. Public contracts source/manifests and packed no-DOM consumers are
unchanged; internal contracts tsconfig explicitly pins its existing ES2022-only lib,
and root typecheck emits those strict declarations before workspace consumption.
The historical .2 table below records that stage, not current counts.

Run in the contracts worktree with Bun **1.4.2**. TypeScript **5.9.3**, Biome
**2.4.13**, @types/bun **1.4.0**, development Changesets CLI **2.29.7** and the sole
package runtime dependency Zod **3.25.76** are exact-pinned in manifests/bun.lock.
Canonical evidence belongs on armada-0wq76.2; no final source commit/push before Auditor.

| Command | Actual coverage |
| --- | --- |
| `bun --version` | Exact project runner |
| `bun x --no-install tsc --version` | Installed exact compiler, no download |
| `bun install --frozen-lockfile` | Frozen resolution, compare lock SHA256 before/after |
| `bun run lint` | Actual tooling/test/contracts Biome plus bounded manifest inventory and unchanged proposal restoration/link checks |
| `bun run typecheck` | Strict tooling/tests/negative fixtures plus separate package ES2022/types[]/skipLibCheckfalse check |
| `bun run test` | Discoverable tooling/package/schema/port tests, invalid manifest/symlink/depth/budget/output/failure regression tests |
| `bun test` | Same discoverable actual unit suites, not an alias assumption |
| `bun run build` | Inventory check; remove only owned .foundation-build and contracts/dist; compile actual tooling and contracts JS/declarations; check outputs |
| `bun run test:e2e` | Compiled tooling valid/invalid fixture exits/cleanup and real compiled contracts ESM metadata/reusable-factory/two-scope invocation boundary |
| `bun run verify:packages` | Actual Bun pack; inspect exports/tar contents/hash; install in clean /tmp/opencode consumer; execute ESM; strict no-DOM NodeNext/Bundler type consumers; inspect installed runtime graph and selected JS/declaration closure; cleanup |
| `git diff --check` | Tracked whitespace |
| `git status --short` | Exact uncommitted assigned scope |

One private root manifest and **one** approved public-package manifest exist.
Inventory rejects all other nested manifests, symlinks and runtime workspace/file/link
references and bounds depth/entries. Only the exact contracts owned dist output is
excluded additionally (along with its exact managed node_modules directory); nested
lookalikes cannot hide manifests. The package exports
only its named ESM facade/declarations, no source/test or CJS public subpath.
Package outputs are emitted by installed tsc, not declaration shims or bundled third-party
source. Compiler scripts execute through Bun, never Node fallback.

Verifier consumer's *development-only* local tarball installation path is permitted;
packed/installed runtime manifests reject workspace/file/link edges. Consumer has no
workspace, ambient types or TypeScript dependency; the exact repository compiler is
invoked explicitly against it. Installed runtime graph is only @pylons/contracts and
Zod; selected Zod closure is v3. ES2022 lib, types[], strict and skipLibCheckfalse are
required in both module resolution checks. Real negative verifier fixtures exercise
manifest/graph/type/import/tar escapes and nonzero subprocess propagation, no skips.

Runtime test seams are injected fakes. E2e is compiled contracts boundary proof,
**not** MF, HTTP, browser, slf logging, an authorization/expiry engine or the three-host
demonstration. Local packing does not establish registry publication/availability.
No versioning, registry publication, PR/merge or Ghost adoption is authorized here.
Initial minor changeset records additive 0.1.0 intent; manifest stays unpublished0.0.0.
