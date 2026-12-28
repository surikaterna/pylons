# Private service authoring

`packages/authoring` is optional build tooling, not a workspace or registry
package. See the [decision and evidence](authoring-decision.md) for compatibility and rollback.

`extract(entryPath)` in `packages/authoring/src/index.ts` is build tooling, not
a runtime loader or security sandbox. Supply an absolute `.ts`
entry for cwd-independent operation. Relative paths resolve once at the call
site. The caller chooses a trusted directory; imports cannot leave it.

```ts
// colors.ts
import { definePlugin, defineService } from "@pylons/authoring";
import { shade } from "./shade.ts";

export const plugin = definePlugin({
  id: "palette",
  name: "Palette",
  version: "1.2.3",
  services: [defineService({ id: "dark", handler: shade })],
  contributions: [],
});
```

```ts
// shade.ts
export async function shade({ value }: { value: number }) {
  return value < 128;
}
```

The private proof replaces `pylons:authoring` (now rejected) with
`@pylons/authoring`. Its reviewed declarations preserve literal plugin and service IDs and the exact
handler signature (here `{ value: number }` to `Promise<boolean>`). No
author-provided helper, project config, ambient package or runtime import is
needed. Type information is not a runtime payload validator.

Use one `export const plugin`, inline objects and arrays, and 1–32 unique
services. IDs start with an ASCII letter followed by up to 63 ASCII letters,
digits, underscores or hyphens. Use a numeric three-part version. Each handler
is a distinct named import from `./<name>.ts` with one exported async function
of that name, zero or one required input, and no imports. Use alphanumeric
handler names starting with a letter. Write identifiers directly in both the
entry and handlers, never with Unicode escapes. Literal Unicode is fine in
local names and destructuring; this rule does not scan strings or comments.
No aliases, compiler directives, dynamic
imports, generics on handlers, or explicit `any`. Sources must be regular
non-symlink UTF-8 files of at most 32 KiB each. Errors include file:line:column.

Extraction checks strict ES2022 types without running author code. It returns
`{ definition, bindings }` in declaration order. The public Contracts parser
validates the v1 definition. Each browser extension provides one v1 capability
(`palette.dark` above), also its artifact key. Demand activation is the default;
add `startup: true` to opt in to startup. Bindings carry `extensionId`,
`artifactKey`, `capability` and `handler: { module, exportName }` relative to
the entry. They are source descriptors, not built or authorized artifacts.

### Inline contributions

Replace `contributions: []` with, for example:

```ts
contributions: [
  { id: "details", kind: "ghost:view", required: false, requires: ["dark"], metadata: { title: "Details" } },
  { id: "ranking", kind: "redemeine:projection", required: false, requires: ["dark"], metadata: { field: "score" } },
],
```

Inline 0–32 objects in declaration order. Use exactly these five fields.
Contribution IDs follow the service ID grammar and must be unique across
both lists. `kind` is opaque: `namespace:name`, at most 256 characters,
each part starting with an ASCII alphanumeric and continuing with ASCII
alphanumerics, dots, underscores or hyphens. Write `required` explicitly
as `true` or `false`. `requires` contains exactly one local demand service
ID, not a capability, startup service or another contribution. Several
contributions may reference the same service.

Inline `metadata` as 0–32 distinct identifier assignments (ASCII letter,
then up to 63 ASCII letters, digits or underscores). Values are nonblank
string literals of at most 256 UTF-16 code units, without controls, format
characters, unpaired surrogates or line/paragraph separators. No nested
values, shorthand, accessors, computed keys, spreads, calls or indirection.

The packed types retain contribution literals and check service ID spelling.
Extraction enforces the full syntax, bounds, uniqueness and demand restriction.
All three compiler APIs emit RC2 contributions with `id`, `kind`, `required`
and `metadata: { data: <authored metadata>, requires: [<binding capability>] }`.
For `dark` the capability is `{ capabilityId: "palette.dark", contractVersion: "1" }`.
There is no `provider`, extra executable, host interpretation or automatic
activation. Host consumption is a separate opt-in proof below.

With workspace dependencies and Contracts built, run `bun test tests/authoring`.

## Private executable generation

Call `generate(entryPath)` from `@pylons/authoring/compiler` instead of
calling `extract` first. It returns the same definition and bindings plus
`units` in service order, all from one checked snapshot. Each unit contains
its `binding`, relative `entry` (`./factory.generated.ts`) and `sources`
keyed by relative path. Give each unit its own directory or virtual root.
Use the captured handler text, not the original file. The generated module
imports the recorded export as `runHandler` and exports `factory` typed as
`PluginFactory`. Neither the author entry nor compiler is a runtime dependency.

Generation checks the parameter and awaited result separately. Use `string`,
finite `number`, `boolean`, `null`, or nested plain objects with 1–32 required
fields, direct names up to 64 characters, at most six object levels and 64
nodes per shape. Runtime objects must have exactly the declared own keys.
Zero-parameter handlers accept only `null` and receive no arguments.
Unsupported checked shapes (including literal types, other unions, optional
fields, index signatures, arrays, classes, `any`, `unknown`, `never` and
`void`) produce located errors. Annotate narrow results explicitly, e.g.
`Promise<boolean>` rather than `Promise<true>`. Extraction alone does not
apply these additional restrictions.

The browser factory registers just the binding's capability. It rolls back
late cancellation and returns an instance with idempotent cleanup. Calls
use Contracts `snapshotJson` before each shape check, returning detached
data, `invalid-input` for bad requests or `provider-failed` for bad results
and handler failures. Cancellation is checked on both sides of the await.
The disposable proof below typechecks generated sources and runs the bundled
factories in Bun with test ports and real Core, not in a browser.

## Disposable package proof

From the checkout root on Linux x64, with Bun 1.4.2 on PATH, `tar` and
the pinned registry cache already populated, run:

```sh
sh tests/authoring/packed.sh
```

Run this rehearsal on an RC2 checkout. Root tests check the private pins
without requiring the advancing public workspace to stay at RC2. The rehearsal
requires the exact RC2 dependencies and tests the real archive against staged
extras, declaration drift, links and changed member bytes.

The gate copies pinned dependencies from `BUN_INSTALL_CACHE_DIR` (default
`~/.bun/install/cache`) into private `/var/tmp` scratch, builds RC2 Contracts and Core,
runs focused Biome, strict typechecking and extraction/generation tests, then emits
and packs a private `0.0.0` package. `withAuthoringPack` in
`scripts/pack-authoring.ts` validates `packages/authoring/manifest.json`
and creates `package.json` only in a fresh private stage outside the checkout.
It checks the sixteen regular archive members (manifest, README, MIT license,
root declarations and six compiler JS/declaration pairs) against staging
byte for byte. Its callback receives the verified archive only until it returns.
The proof unpacks it into a separate consumer alongside Core, Contracts and
TypeScript 5.9.3, and removes scratch on exit. No install or workspace links.

The root exports **types only**: the exact declaration text used in the
extractor's closed snapshot. Typecheck the author entry with `noEmit` and
`allowImportingTsExtensions`; never execute or bundle it. Build tooling
imports `extract` and `generate` from `@pylons/authoring/compiler`. The consumer checks
strict NodeNext and Bundler inference and negative cases without path aliases,
then extracts by absolute path from an unrelated cwd. Runtime root and deep
imports must fail. The handler-only bundle remains a separate extraction control.

Two independently located consumers call the packed `generate`, remove the
author sources, then materialize each captured unit in its own scratch directory.
Each passes strict NodeNext and Bundler checks with only ES2022 libraries and
Contracts declarations. Bun builds each separately as browser ESM without
splitting. Inputs are limited to the generated factory, its handler and public
Contracts runtime. Bun marks unused local Contracts barrel re-exports external
in the input metadata; the gate checks those targets are pruned and requires
zero imports in both output metadata and the JavaScript scan.

The gate compares artifact keys and exact bytes across roots and prints sizes.
Observed with Bun 1.4.2 (fixture measurements, not budgets):

| Service | Raw bytes | Minified bytes |
| --- | ---: | ---: |
| `palette.dark` | 5950 | 3331 |
| `palette.zero` | 5145 | 2848 |

Both variants run against public Contracts-compatible fake ports. Handler
instrumentation checks dispatch and arity; cases include invalid requests,
wrong-shaped and non-JSON responses, redacted exceptions, cancellation,
registration failure, rollback and repeated cleanup including disposal failure.
Accessor inputs fail without getter reads and returned objects are frozen.

Each consumer also runs the minified artifacts through public RC2
`createRuntime`. The host, compiler and Core resolve the same Contracts entry
so `parseResolvedPlan` and Core share plan identity. The host derives two
revisions from the generated definition and bindings. A separate local operator
allowlist approves extension/key pairs and pins SHA-256 digests from the build.
Admission checks the current parsed selection; the loader checks the binding
and imports only the checked bytes. Swapped bindings and bytes must fail.
This fixture trusts its local build, not arbitrary supplied code.

Apply loads nothing. Startup activates only `zero`; `dark` needs explicit
demand. Only the generated factories register providers. The proof checks
valid and malformed calls, revokes while `shade` awaits a test gate, then
releases it and rejects the late result. Reapplying cannot route to the old
generation: fresh demand must activate a new one. The host checks cleanup
per generation and rejects calls after shutdown. This tests local resolution,
not browser execution, Module Federation, registry installation or publication.

Only [the `--install` gate](authoring-decision.md#private-installation-proof)
replaces unpacking with a real consumer install.

## Opt-in host vocabularies

```sh
sh tests/authoring/packed.sh --vocabularies
```

After the default proof, the consumer regenerates the same plugin with the
two inline contributions above. Both reference `dark`; startup `zero` is
an unreferenced control. The enriched raw and minified ESM files for both
services match the default files byte for byte. Compact UTF-8 definition
JSON grows from 654 to 983 bytes (+329 for the contribution records).
This measures neither host code nor a production bundle.

Two independent RC2 runtimes share version ownership. Each advertises just
one kind. Core omits unknown optional kinds from `runtime.metadata()` and
marks selections with an unsupported required kind unsupported before load.
The host reads current metadata, checks the exact envelope and its own data
schema, and joins the reference against the parsed selection and live
snapshots. It requires one selected provider, matching plugin and definition
version, derived capability ID and version, demand activation and an eligible
generation. The fixture rejects ambiguous selections rather than picking a
winner. A visible contribution alone is not permission to dispatch.

Discovery neither loads nor demands nor invokes. An explicit action demands
`palette.dark` and invokes it with `{ value: 7 }`. The view displays
`Details: 14`; the projection returns `{ score: 14 }`. The host checks the
generation across awaits. Revocation removes discovery and fences a held
call without replay. Even reapplying the same parsed plan requires fresh
discovery and demand; stale actions stay inert. Each generation cleans up
once. These are local Bun host fixtures, not integrations into either product.

## Opt-in production script proof

```sh
sh tests/authoring/packed.sh --production
```

This includes the disposable package proof. It also needs the cached webpack
5.106.2 lock graph, GNU `cp`, `gzip` and `brotli`. The M2 offline provisioner
and quickstart `buildArtifact` helper run from copies in private `/var/tmp`
scratch. The default gate does not provision webpack.

Each consumer builds the same two captured factory entries separately.
The helper's staged input must equal the corresponding closure-checked
minified ESM above. Webpack runs in production mode without further
minimization. Each container must have one chunk and one script, at most
16,384 raw bytes. Static checks cover the global, `get`/`init`, the sole
`./factory` mapping to a local module, its `factory` export, and absence of
imports and child-loading machinery in this pinned output.

Public RC2 `parseArtifactBinding` checks the `mf-single-script` records.
Independent operator pins in `tests/authoring/production.ts` require manual
review; the gate never updates them. It rejects substituted bindings,
locators, digests and bytes, and compares exact output across roots.
Measurements are per script (gzip 1.15 `-n -9`, Brotli 1.2.0 quality 11).

| Script | Raw | gzip | Brotli | SHA-256 of raw bytes |
| --- | ---: | ---: | ---: | --- |
| `palette_dark.js` | 7204 | 2348 | 2064 | `10bd853dc8ea2695b1c4a4d296ed532417ded935d499e18d914290de88699d60` |
| `palette_zero.js` | 6721 | 2196 | 1934 | `493d26b7cc0fee1f848808ef01e8e740e06f4e860947a1617990be98084c3165` |

These are fixture checks, not a general script sandbox. No container is
executed, no locator is fetched and no browser is launched.

## Opt-in original TypeScript breakpoint

```sh
sh tests/authoring/packed.sh --debug
```

This runs the disposable package proof, then starts a separate Bun 1.4.2
target with an ephemeral `127.0.0.1` inspector and a random WebSocket path.
Use a trusted local machine: the inspector grants execution in the target.
The parent bounds the target to 15 seconds and the shell removes scratch.
No browser, Node runtime, webpack or production script is involved.

Parent and target independently call the packed compiler. They compare the
SHA-256 of the serialized `palette.dark` unit (binding, entry and sources),
not a production artifact pin. The target uses the same Core plan, policy,
binding checks and demand path as the local runtime proof. Its dev loader
checks the captured unit digest and supplies only its two TypeScript sources
at their absolute paths through a process-local Bun load hook. Both disk files
are replaced with throwing controls before import. A malformed request must
fail without dispatch.

The inspector checks both script URLs and inline map contents against the
capture, rejects stale handler text and maps the original `shade.ts:10:3`
return to an executable location. The pause must match the bound breakpoint,
script and position, with the generated provider as caller. The parent reads
`value` as `7` on that frame and resumes. Core must return one score of `14`
on the same generation and clean it up once. This proves an automated Bun
dev pause, not debugging the minified ESM or MF container, live reload or an
unbounded interactive session. The normal Core invocation bound still applies.

## Opt-in development replacement

```sh
sh tests/authoring/packed.sh --replace
```

After the disposable proof, a single Bun consumer explicitly saves `shade.ts`
and calls packed `generate` again. A syntax error and a well-typed extra
required input both leave the incumbent callable. The fixture requires an
unchanged definition, bindings, startup unit and generated factory source
(including input and result guards). This conservative check is not a
general TypeScript compatibility test. Identical saves skip build and apply.

Changing the multiplier from 2 to 3 produces a different closure-checked
minified ESM digest. As in M4, each development artifact gets a synthetic
`refresh-<digest>` plugin ID and digest artifact version. The public
capability stays `palette.dark`. One RC2 runtime and version owner span both
parsed plans; nothing rebinds an owned identity. The loader imports only
digest-checked bytes. Apply retires the old generation and demand activates
the new one while an old handler is suspended. Its call fails without replay;
the next score is 21 instead of 14. `zero` stays ready without reloading.
The proof checks malformed input and cleanup through shutdown.

This is a serialized local edit/build trigger, not a watcher, browser HMR,
production update mechanism or rollback guarantee after apply. Retired
module identities are not reclaimed.

## Opt-in typed async client

```sh
sh tests/authoring/packed.sh --client
```

Direct guarded Core `invoke` remains the default. For a typed caller, use
`generateWithClients(entryPath)` from the private compiler instead of
`generate`. It adds `clients` in binding order without changing provider
units. Write each client's `source` at its `entry` in a separate directory.
For the gate's two services:

```ts
import { call as dark } from "./dark/client.generated.ts";
import { call as zero } from "./zero/client.generated.ts";

const result = await dark(runtime, context, { value: 7 });
if (result.success) result.data.score satisfies number;
await zero(runtime, context); // sends null
```

Each module needs only Contracts. The compiler derives the call signature
and result guard from the same checked handler as the factory. Each call
uses the injected port's `invoke` once with the binding's logical capability
and the original context, including cancellation. No provider lookup is
cached; activation, registration and retries are not client responsibilities.
Input types are compile-time checks; Core and the factory still guard requests.
The port must honor Core's result envelope. Failures pass through unchanged;
successful data is snapshotted and checked, with malformed payloads mapped
to `provider-failed`. Successful object data is frozen recursively, so the
client marks every result field `readonly`, including nested fields, even
when the handler declares them mutable. Request fields remain mutable.

The packed proof compares default and opt-in provider output, removes the
author sources, checks isolated NodeNext and Bundler consumers (including
rejected calls and result mutations), then checks nested freezing with a
fake invoke port.

### Replacement and caller cost

The same `--client` gate then runs the replacement fixture above twice:
once with a handwritten guarded caller and once with the packed compiler's
`palette.dark` client. Each run imports its measured minified module once
and forwards calls through a counting port to public RC2 Core. The edit
changes the handler, not the generated client source or logical capability.
Neither caller demands implicitly: before each explicit demand the result
is `unavailable`. The old call suspended across replacement dispatches
once and fails (`cancelled` or `unavailable`), without replay. The next
call scores 21 rather than 14. Caller abort during dispatch, pre-cancelled
input, revocation during dispatch, post-revoke unavailability and shutdown
are checked separately. Startup `zero` remains callable on its original
generation through the edit. Cleanup occurs once per generation.

Both roots build all four standalone browser-target ESM entries with
Bun 1.4.2, minification on, splitting off. `diff` compares sources,
JavaScript and compressed bytes (gzip 1.15 `-n -9`, Brotli 1.2.0 `-q 11`).
Only the entry and public Contracts runtime may contribute; outputs have
no imports. The host supplies Core, context and input. No handler, factory,
compiler or host runtime is bundled into the caller.

| `palette.dark` caller or control | Raw | gzip | Brotli |
| --- | ---: | ---: | ---: |
| Direct invoke, no caller validation | 120 | 127 | 96 |
| Contracts `snapshotJson` export alone | 1384 | 662 | 577 |
| Direct invoke with handwritten response guard | 1799 | 843 | 732 |
| Optional generated client | 1864 | 854 | 751 |
| Client minus guarded direct | +65 | +11 | +19 |
| Client minus unvalidated direct | +1744 | +727 | +655 |

The guarded pair both snapshot successes and require exactly one finite
numeric `score`. Fake malformed successes exercise that boundary separately
because the real factory already guards its output. Bare invoke preserves
Core routing and provider checks but does not independently validate or
freeze successes. It is not a like-for-like response guard. Both guarded
closures include the existing Contracts snapshot implementation. Its
standalone size is context, not a subtractable cost: shared dependencies,
tree shaking and compression can change application deltas.

Use the client to avoid repeating the capability, request/result types and
response predicate at the cost of generating and maintaining an extra
module. Direct invocation needs no generated caller or mandatory graph
change. These are one-service fixture bytes and local Bun observations,
not browser execution, production host bundle sizes or latency measurements.
