# Standalone Vite devhost (experimental, local only)

`@pylons/dev` is a private, opt-in Bun 1.4.2 workspace. It does not use a
Module Federation adapter or Webpack. No production package depends on it.
This is a producer and read-only HTTP server, not a Pylons production loader or
a host catalog/overlay. Only point it at trusted local source trees.
For the actual title editor, use the separate
[one-command editor launcher and debugger runbook](devhost-title-editor.md).

## Run it

From the Pylons worktree, put pinned Bun 1.4.2 on `PATH`. Typecheck once to
build the local contracts declarations and JS. Then select the real authors
with a quoted glob (or pass the literal `author/slugify-title`,
`author/title-case` and `author/title-tools` directories):

```sh
bun --version  # 1.4.2
bun install --frozen-lockfile
bun run typecheck
example=examples/host-plugin-quickstart
bun packages/dev/quickstart/cli.ts --root "$example" --list 'author/*'
bun packages/dev/quickstart/cli.ts --root "$example" 'author/*'
```

The catalog contains `@pylons-demo/slugify-title` and `@pylons-demo/title-case`
with distinct artifact URLs. `@pylons-demo/title-tools` is metadata-only:
it has no `build` and `attempts` is zero. `--list` needs no artifacts or
executable sources. This standalone command does not attach an app or submit a
Core plan. In the example, the host follows the producer feed and prepares a
new fixed local-debug frame for a replacement; the producer does not drive Core.

To try saves without touching your worktree, stop the first server and start
one on a scratch copy of the exact same author sources. Run the
[local scratch setup](validation.md#local-scratch-setup) first:

```sh
scratch=$(mktemp -d /tmp/opencode/pylons-title-dev.XXXXXX)
cp -R "$example/author" "$scratch/"
cp "$example/title-contract.ts" "$scratch/"
# Optional: make the already-built contracts types visible to a scratch editor.
ln -s "$PWD/node_modules" "$scratch/node_modules"
printf 'Edit %s/author/title-case/convertTitle.ts\n' "$scratch"
bun packages/dev/quickstart/cli.ts --root "$scratch" 'author/*'
```

In another terminal, take `BASE` from the startup JSON's `url`. In the
printed scratch `convertTitle.ts`, change `initial.toUpperCase()` to
`initial.toLowerCase()` and save:

```sh
BASE=http://127.0.0.1:NNNNN  # use the actual port from stdout
curl -fsS "$BASE/catalog"
curl -fsS "$BASE/changes?after=0"
curl -fsS "$BASE/artifacts/OLD_TITLE_CASE_DIGEST.js"  # substitute the recorded digest
```

Poll `changes` if the save has not been observed yet. Expect exactly one
title-case change at cursor 1, a new title-case digest, and unchanged slug
digest and attempt count. Break the handler's TS syntax and save; `/catalog`
retains the last valid build, its attempts increment, stderr diagnoses the
edit, and `/changes?after=1` remains empty. Restore the exact previous text;
another attempt with the same
published bytes also emits no event. A build observed to be superseded is counted
but not published; if its input returns as the stable save it can build again.
An unchanged syntax failure is not retried. Stop with Ctrl-C and delete the scratch
copy once done. `bun run test:devhost:e2e` automates these steps with both real
factory objects in a producer-side harness. It also checks the map, boundary
rejections, HTTP controls and retention.

## Selection and author contract

- Each input is a root-relative literal directory or a quoted glob (`*` and
  `?` within a segment, `**` spanning directory levels). Every input must
  match at least one package directory. The root is a container, not itself
  a selected package. Absolute inputs, traversal, symlinks in selected or
  traversed paths, nested selected packages, and distinct packages with the
  same npm name are rejected. Overlapping inputs are deduplicated and results
  ordered by path. Hidden names and `build`, `coverage`, `dist`, `node_modules`,
  `out`, and `worktrees` are pruned.
- A plugin is a private ESM `package.json` whose npm `name`, SemVer `version`
  and portable `pylons` declarations are normalized by `parsePluginPackage`.
  There is no dev-only declaration or `pylons.entry` field. Selection and
  `--list` only read metadata; neither runs author code. Packages with zero
  declared extensions are listed and never built or watched. The runner does not execute
  package lifecycle scripts or load Vite config, tsconfig transform settings,
  `.env` files or `public/` assets from the plugin. Restart to change selection
  or manifests. Startup fails as a whole if any selected build fails.
- The quickstart dev entry is the author's `handler.ts`. MF builds generate
  a separate entry using the same provider adapter and service function. The
  standalone fixture CLI (`packages/dev/src/cli.ts`) uses `src/factory.ts`.
  Entries must export `factory`. This slice constrains value
  imports to literal relative `.ts`, `.js` or `.mjs` files inside the plugin
  (`.js` can resolve to `.ts`), plus the plugin's own static `./package.json`
  import with `type: "json"`. The quickstart wrapper explicitly admits only the
  two existing common TS inputs, `author/providers.ts` and `title-contract.ts`,
  under the supplied example root. Those files share the same source bounds
  and must not be symlinks. No flag, manifest field or import can add a path
  to the allowlist. The producer compiles bounded snapshot strings
  and validates their ESM edges before Vite's normal transform hooks. It rejects
  other import attributes, nonliteral dynamic imports, author source-map directives,
  and `import.meta` (including Vite asset, worker and glob forms). No aliases,
  assets, bare value imports, arbitrary shared paths or sibling plugin imports. The
  output must be exactly one ESM JS entry with no remaining static/dynamic
  import or asset edges. This boundary is for trusted local development, not
  a hostile-author sandbox or proof about what code does when invoked.
- Limits: at most 16 inputs, 240 characters per input, 12 selection/source
  directory levels, 4,096 entries scanned across glob inputs, 12 selected
  plugins, 16 KiB per package manifest, and per plugin 512 source-tree entries,
  256 KiB per module and 1 MiB total source. The build process checks snapshots
  sequentially, with a 250 ms pause between sweeps. It can coalesce rapid saves;
  it is not an edit-by-edit log. The filesystem is owner-controlled; this is
  not designed for races against malicious path replacement.

## HTTP contract

The CLI starts a separate read-only HTTP worker on an ephemeral IPv4 loopback
port. The worker serves no disk paths and accepts only GET routes with the
exact loopback `Host`. Origin-less clients work; browsers on a different
origin need an exact `--origin` and use ordinary CORS GETs without credentials
or custom headers. This is not authentication against other local processes.
Do not proxy or expose the worker or put secrets in these sources.

| Route | Meaning |
|---|---|
| `/catalog` | `{ cursor, plugins: [{ name, version, definition, attempts, build? }] }`, with `build: { id, url, bytes, publishedAt }` only for executable plugins. `publishedAt` is the cursor of that plugin's current publication (0 initially), not the global head. Attempts count actual build invocations, including a failed rebuild; initial builds start at 1. |
| `/changes?after=N` | `{ cursor, changes: [{ cursor, name, build }] }` for a cursor from the oldest retained event minus one through the head, inclusive. Use the cursor from `/catalog` to start. Poll, apply the contiguous changes, and advance to the response cursor. An expired cursor returns `410 { "code": "cursor-expired" }`: read a fresh catalog rather than replaying. `N` must be a single canonical nonnegative decimal safe integer; ahead or invalid cursors return `400`. Use the new URL and catalog after a process restart. |
| `/artifacts/<id>.js` | Immutable UTF-8 JS, `id` is hex SHA-256 over the served bytes (including its inline map), also used as ETag. `url` is relative to the printed base URL. An evicted exact URL returns `404`, never another build. |

The cursor starts at `0` and advances once for every successful changed build,
including a revert. Failed or byte-identical rebuilds count as attempts only.
The worker keeps the latest 128 descriptors and at most 48 distinct artifact
bodies (512 KiB each). All current digests are pinned, even for idle siblings;
adding new bytes evicts the oldest retained noncurrent body first, regardless of
which plugin published it. Plugins sharing a digest share one body. A retained
descriptor can outlive its bytes: after an exact `404`, read a fresh catalog
before deciding what to fetch. Neither window requires restarting the worker.
The standalone worker does not check client-side integrity. Modules have inline v3 maps
with original TS `sourcesContent`, e.g.
`pylons-source:///@pylons-demo/title-case/author/title-case/convertTitle.ts`
(breakpoint at line 7, column 17 in the title editor).
Resolve the suffix after the scoped package name against the example root
supplied to the wrapper. The URI is the same in a scratch copy or worktree
and across digest changes; the mapped text is from the file actually built.
The standalone gate verifies bytes, object ABI and map positions. For browser
replacement and original-source breakpoints in the example, see
[Title editor devhost](devhost-title-editor.md). Neither gate covers production ESM support.

## Import provenance

The producer, fixture tools/tests and root wiring were selectively taken from
the audited `devhost-spike` candidate at base
`49f5f4722003ecc82e1ff10778cb271a9e76f85a` (changes outside that commit).
Each selected source's `current_sha256` was checked against
`/tmp/opencode/pylons-consumer.CJPlWR/final-ledger.tsv`, SHA-256
`bc3f660778f38fa5c64f5c014a61ee29a49476ffceacd78369960f7963c27020`.
The portable parser replaces the candidate fixture-only schema; existing root
quickstart gates were preserved. No inherited experiment or browser consumer
proof is required, and no sibling checkout is used at runtime.
