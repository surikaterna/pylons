# M0: browser JavaScript baseline (armada-62r3d.1)

The RC2 pilot adds **13,282 gzip bytes** over the legacy Appearance plugin
if every emitted JS file is counted once. **13,010** are in a separate
gallery chunk. This is an artifact inventory, **not a Ghost download trace**.
The other measurements below are isolated consumer bundles, not additive
estimates of an integrated replacement.

All sizes are bytes. For each file independently, count the original bytes,
then `gzip -n -9 -c < "$file" | wc -c` (gzip 1.15) and
`brotli -q 11 -c < "$file" | wc -c` (Brotli 1.2.0). These are local
encodings, not server settings. Exclude maps, declarations, CSS, other
non-JS assets, archives, headers and cache effects. Paths under `/var/tmp`
identify local evidence, not durable dependencies.

## Pylons 0.1.0-rc.2

Source `819cdb0bc6b474eaabc9df4e19a1872e3e9c4240`. First six rows:
the `after` receipt in `/var/tmp/rc2-audit.RhZN1Ch4/size.log`, two matching
builds (Bun 1.4.2, TypeScript 5.9.3, MF runtime 2.9.0). Each row is **one**
minified browser ESM bundle. Inputs include the entry, not just packages.

| Entry | Inputs | Raw | Gzip | Brotli |
| --- | ---: | ---: | ---: | ---: |
| `core` | 23 | 30630 | 9017 | 8212 |
| `checkedCore` | 29 | 39829 | 11348 | 10390 |
| `mf` | 53 | 73502 | 21438 | 19227 |
| `adapter` | 69 | 90139 | 26614 | 23766 |
| `combined` | 90 | 120885 | 35289 | 31499 |
| `checkedCombined` | 91 | 123791 | 35972 | 32026 |
| `host` (separate pilot imports probe) | 32 | 44183 | 12743 | 11633 |

`core` re-exports `@pylons/core`; checked adds `parseResolvedPlan` from
`@pylons/contracts`. `mf` selects only `createInstance` from
`@module-federation/runtime`. `adapter` re-exports `@pylons/loader-mf/browser`
and already includes MF. Combined entries bundle the respective Core and
adapter together. Neither the HTTP source, quickstart editor nor plugin
remotes are part of these rows. Only the two standalone Core rows have the
[Core transfer budgets](../validation.md#separate-size-and-pin-qualification).

```sh
cd /var/tmp/rc2-audit.RhZN1Ch4
(cd release/tarballs && sha256sum -c ../SHA256SUMS)
jq '.source,.tools' release/release-manifest.json
tail -1 size.log | jq -r 'select(.side=="after" and .matchingBuilds==2)
  | .receipt.measurements.bundles | to_entries[]
  | [.key, (.value.inputs|length), .value.raw.bytes, .value.gzip.bytes,
     .value.brotli.bytes] | @tsv'
```

All four archive checksums passed. To regenerate the receipt, follow the
linked revision-size protocol with base `67c049155399370af1012ecbb38b2c57e80ccc30`,
the source SHA and version above; [size-consumer.ts](../../scripts/size-consumer.ts)
defines the entries. For the extra `host` row, extract each Core and Contracts
RC2 archive with `tar xf "$archive" --strip-components=1 -C "$dest"` into
its own empty `node_modules/@pylons/{core,contracts}` directory in scratch.
Use the consumer protocol below with `host.ts`:

```ts
export {createClock, invokeHostMethod} from "@pylons/core/host";
export {fromAbortSignal} from "@pylons/contracts/abort";
```

This holds the pilot's imported API live, not its call sites or Vite build.
It is not the measured gallery chunk.

## Ghost: Appearance Settings only

Legacy reference: `master` at `146f7336a3e70412e764c07e566edcbf54803836`.
RC1 pilot sources match `5d19efe` for `plugin-parts.ts` and `pylons-gallery.ts`;
RC2 pilot `e87984a59786bb753e0d319028860f7e72f6a1e6`. These are retained
outputs, not fresh shell builds. The pilot build uses Bun 1.2.21,
`bun scripts/build-plugins.mjs --force --only appearance-settings-plugin`,
`GHOST_PYLONS_APPEARANCE` unset or `1` at build time. See the retained
`ghost-rc2.0mLbrlUN/checks` for prerequisite workspace and plugin-local
contracts emits. Off is **not** legacy.

| Inventory | JS files | Raw | Gzip | Brotli |
| --- | ---: | ---: | ---: | ---: |
| Legacy | 9 | 217122 | 64682 | 57020 |
| RC1 enabled | 10 | 258732 | 76958 | 68258 |
| RC2 off | 9 | 217259 | 64744 | 57095 |
| RC2 enabled | 10 | 261816 | 77964 | 69167 |
| RC1 gallery alone (`jEiUT3eh`) | 1 | 41028 | 12003 | 10999 |
| RC2 gallery alone (`CjmeuawC`) | 1 | 44112 | 13010 | 11929 |

| Difference | Raw | Gzip | Brotli |
| --- | ---: | ---: | ---: |
| RC1 enabled − legacy | 41610 | 12276 | 11238 |
| RC2 off − legacy | 137 | 62 | 75 |
| RC2 enabled − legacy | 44694 | 13282 | 12147 |
| RC2 enabled − off | 44557 | 13220 | 12072 |
| RC2 enabled − RC1 enabled | 3084 | 1006 | 909 |
| RC2 enabled excluding gallery − legacy | 582 | 272 | 218 |
| RC2 enabled excluding gallery − off | 445 | 210 | 143 |

Recompute recursively, including `remoteEntry.js`, shared/federation assets,
preload helpers and every chunk. Do not concatenate before compression or
count only changed filenames. Run from `/var/tmp` with Python 3:

```python
from pathlib import Path
from subprocess import check_output

for root in (
    "ghost-wire.2W7mELb1/ghost/plugins/appearance-settings-plugin/dist",
    "rc1-doc.Kt2VbbNe/dist-enabled",
    "ghost-rc2.0mLbrlUN/dist-off",
    "ghost-rc2.0mLbrlUN/dist-enabled",
):
    rows = []
    for path in sorted(Path(root).rglob("*.js")):
        data = path.read_bytes()
        row = [len(data)] + [len(check_output(cmd.split(), input=data))
                            for cmd in ("gzip -n -9 -c", "brotli -q 11 -c")]
        print(path, *row)
        rows.append(row)
    print(root, len(rows), *map(sum, zip(*rows)))
```

Both enabled `assets/plugin-parts-*.js` contain `import("./pylons-gallery-….js")`;
neither legacy nor off emits that chunk. In RC2, `mountAppearancePart` with a
theme service starts `loadGallery` → `loadPilot` at panel mount, **not** on
a later gallery click. The split permits deferral until mount; subtraction
does not prove startup savings. The host may preload assets or satisfy shared
imports elsewhere. Neither shell JS, other plugins, themes fetched at runtime
nor actual network timing was measured here.

## sComPR standalone probes

`develop` at `4a4dd43a39a8038033b62577bcfae70b624374da`. These select
runtime exports, not all exports of a barrel. A contract token names a
service; its TypeScript contract does not supply runtime payload validation.

| Entry | Package inputs under `@scompr` | Raw | Gzip | Brotli |
| --- | --- | ---: | ---: | ---: |
| `client` | client | 1972 | 744 | 667 |
| `peer` | core, types | 6118 | 2665 | 2359 |
| `both` | client, core, types | 8095 | 3254 | 2890 |
| `full` | client, core, types, transport-inprocess | 9037 | 3568 | 3175 |

Reproduce without installing or linking. In a private `mktemp -d /var/tmp/m0.XXXXXXXX`
directory, set `HOME` and `TMPDIR` there and `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0`.
Use absolute pinned Bun binaries. From the clean sComPR checkout export
`git archive HEAD tsconfig.base.json packages/{types,core,client,transport-inprocess}`
(Bash) into scratch via `tar xf -`. In **each** exported package directory
separately, use Bun 1.3.11 `--no-install -e` with this JS against the existing
locked tsup 8.5.1 (esbuild 0.27.7). Mirror the package JS settings, skipping
declaration generation:

```js
const {build} = await import("/home/sprawl/projects/scomp/node_modules/tsup/dist/index.js");
await build({config:false, entry:["src/index.ts"], format:["esm","cjs"],
  clean:true, sourcemap:true, dts:false, silent:true});
```

Copy the four built package directories into scratch `node_modules/@scompr/`
by basename. In the scratch root create `client.ts`, `peer.ts`, `both.ts`
and `full.ts` from these statements in order: first only, second only,
first two, then all three respectively.

```ts
export {createScompClient} from "@scompr/client";
export {createContractToken, createScompPeer} from "@scompr/core";
export {createInprocessTransport} from "@scompr/transport-inprocess";
```

Consumer protocol for each entry (including the separate Pylons `host.ts`):
use Bun **1.4.2** `--no-install -e` in scratch, substituting the entry name.
Run twice and compare raw outputs before compressing as above.

```js
const name = "full";
const b = await Bun.build({entrypoints:[name+".ts"], target:"browser",
  format:"esm", minify:true, metafile:true});
if (!b.success || b.outputs.length !== 1) throw Error(name);
const file = b.outputs[0];
if (new Bun.Transpiler({loader:"js"}).scanImports(await file.text()).length)
  throw Error("external import");
console.log(Object.keys(b.metafile.inputs));
await Bun.write(name+".js", file);
```

Each probe repeated byte-for-byte, with no external imports. sComPR package
inputs resolved through `dist/index.mjs`. `full.js` SHA-256:
`f6ea76f4933c7c09c608db1b2e8c96e1987c446b62807fa9c94b879e4e717183`.
Use stdin as above: passing the filename to Brotli instead yielded 668
bytes for `client.js` and 11,632 for `host.js` on the same raw files.
These are not published tarball checks or feature-equivalent implementations.
No application wiring, service implementation, Pylons bridge, remote loader
or network transport was added to sComPR. Do not subtract these rows from
the Ghost totals to predict a replacement.

## Next measurement gates

1. Resolve shell prerequisites separately. `/var/tmp/ghost-rc2.0mLbrlUN/root.log`
   records matching baseline/candidate failures: root test passed `--silent`
   to `tsc -b` (TS5072); build could not resolve `@weaver/config-types` or
   `@ghost-shell/config-plugin-runtime` (TS2307), and `plugin-contracts/src/schemas.ts:249`
   had TS2554. Root typecheck exited 0; that does not establish a working build.
2. With comparable production shells, record cold and warm browser requests
   for legacy, off and enabled, separating startup, first Appearance mount,
   gallery completion and reopen. Keep configuration and themes fixed. Record
   initiators, encoding, cache hits, transferred and decoded bytes per URL;
   distinguish shared chunks, preload and actual deferred requests.
3. Only in a separately authorized [M1 experiment](README.md), compare the same
   working operation and lifecycle/error behavior with each candidate. Rebuild
   and remeasure the complete consumer and shell before making an adoption
   or budget decision.
