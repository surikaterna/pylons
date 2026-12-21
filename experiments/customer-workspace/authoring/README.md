# Customer authoring trial — armada-62r3d.3, M2 slices A–E

From the worktree root:

```sh
bash experiments/customer-workspace/authoring/check.sh benchmark
bash experiments/customer-workspace/authoring/check.sh all
```

`benchmark` checks types, extraction, artifacts and browser sources, then
prints the [DX and size receipt](benchmark.md) without launching Chromium.
`all` also runs all ten Chromium cases and the local lifecycle proof, last
so its evaluation counters cannot affect extraction or remote pins.
Both need the cached browser graph below, gzip 1.15 and Brotli 1.2.0.

Read [plugin.ts](plugin.ts) as source, **not an executable module**. From the
worktree root run `bash experiments/customer-workspace/authoring/check.sh types`.
On Linux x64 this copies the pinned TypeScript 5.9.3 and Biome 2.4.13 tools
from the unpacked Bun cache (`BUN_INSTALL_CACHE_DIR` or `~/.bun/install/cache`)
to private `/var/tmp` scratch. It uses mise's Bun 1.4.2, the parent probe's
Biome rules and strict no-emit TypeScript without ambient packages. No install,
plugin evaluation or generated checkout files. An unused `@ts-expect-error`
in [types.ts](types.ts) fails the gate.

## Static extraction

Run `bash experiments/customer-workspace/authoring/check.sh extract` to include
the types gate, scoped lint and strict extractor checks, then run the extraction
proof. The tool and lifecycle verifier projects use cached Node declarations (26.6.3 and
undici-types 8.9.0). The author program still has no ambient packages.
The verifier edits disposable copies, checks repeatability and failure locations,
and never imports the declaration or handler modules at runtime.

- One named `export const plugin = definePlugin({...})`. Use literal string
  `id`, `name`, `version` and inline arrays `services` and `contributions`.
- Each item is a direct helper call with one plain object. The helper supplies
  the kind. Services are on demand unless explicitly marked `startup: true`.
  Any service can opt in; `warmup` is the Customer example.
- Use unaliased named imports from `./ghost.ts` for helpers and relative
  implementation modules for `handler` identifiers. No inline functions,
  spreads, computed keys, aliases, indirection or extra top-level statements.
- Put each `export async function name` in `./name.ts` (ASCII letter then
  up to 63 letters or digits). Use it once. Only type imports from
  `./contracts.ts` are allowed alongside it; keep payload type aliases there.
- Views are host-rendered metadata: an ID, a literal `title` and an inline
  `requires` array of service IDs. Themes contain only an ID and semantic
  token strings. Rename proposes a name; it neither commits nor needs a command.

`definitions.ts` describes neutral type relationships. `ghost.ts` declares
host contribution shapes, not author IDs or payloads. TypeScript checks
requirements at `definePlugin`, where the service list is known. Named
handlers own their payload and result types; [contracts.ts](contracts.ts)
holds Customer data types. [alternate.ts](alternate.ts) compiles a different
service, view and action against the same helpers without a second registry.

The private [reader](extract/reader.ts) checks literal syntax and requirements.
Use UTF-8 regular sibling files (32 KiB each), no compiler directives, at most
32 handlers and 32 entries per inline array. Use unquoted identifier keys,
nonblank quoted text (256 UTF-16 units maximum), `#RRGGBB` colors and plain
major.minor.patch versions (1–9 digits each, no leading zeros). IDs start with
an ASCII letter followed by up to 63 letters, digits, underscores or hyphens.
Service and contribution IDs share one namespace. The compiler checks the
same source snapshot against pinned helper bytes (review both digests in
[source.ts](extract/source.ts) when intentionally changing the helpers).

[extract()](extract/index.ts) returns only the RC2 Contracts parser's v1
definition and matching local binding descriptors, or throws a located error.
Each executable gets a browser extension with its local ID, artifact key and
capability `pluginId.localId`, host and capability contract version `"1"`.
Dots are excluded from IDs so generation is unambiguous. `ghost:view` metadata
holds the title and required service capabilities; `ghost:theme` holds tokens.
Neither has a provider. Only `ghost:action` points at an executable provider.
Requirements are metadata, not executable dependency edges, so the generated
extension graph cannot cycle. Bindings identify handler source and export, not
URLs, operator approval or runtime trust. Extraction never executes a handler.

## Local lifecycle proof

Run `bash experiments/customer-workspace/authoring/check.sh runtime`. This
includes `types` and `extract`, then checks the runtime sources and generated
adapters with strict TypeScript and runs [the proof](runtime/verify.ts) in Bun.
[Generation](extract/generate.ts) runs separately in scratch: each descriptor
supplies a literal dynamic import and named export to a typed factory adapter.
Only scratch handler copies get a module evaluation counter. The browser-facing
host imports neither the declaration nor the compiler. There is no second
handler registry, activation list or command layer.

[Operator policy](runtime/operator.ts) fixes the Customer identity, local
loader, revision, authorization and v2 config. It selects the extracted
extensions, derives local bindings, parses the v3 plan once per installation
and passes that exact object to unchanged RC2 Core. A scratch TypeScript path
maps Core and host to the same Contracts source instance. Digests identify
original local sources, not authenticated browser artifacts.

[The host](runtime/host.ts) resolves named intents against host-supplied view
candidates. Listing, theme metadata and resolved, unresolved or ambiguous
intent lookup perform no loading. Opening these single-requirement views or
selecting a specific action validates JSON, demands its capability and calls
Core directly. [Customer guards](runtime/guards.ts) check payloads and results
on both sides; TypeScript types alone are not runtime validation.

The proof checks loader attempts, module evaluation, activation, handler entry
and cleanup separately. Startup activates only warmup. Details reuses records;
history adds only historyRecords; rename runs once and returns a proposal.
Denied, missing, invalid and pre-cancelled calls stay cold. Cancellation and
revocation after Core success but before publication suppress stale results.
This tests local evaluation and dispatch, **not network laziness**. Browser
Module Federation evidence belongs to slice D. No SDK or release is produced.

## Browser artifact proof (D1)

Run `bash experiments/customer-workspace/authoring/check.sh artifacts` from the
worktree root. This includes `types` and `extract`, not `runtime`: the local
lifecycle proof instruments its own scratch handlers differently. The artifact
check copies the locked webpack 5.106.2 and Bun declaration graphs from the
unpacked cache into private scratch. It runs offline without an install and
removes the scratch tree on exit.

[The builder](artifacts/build.ts) generates and typechecks one named `factory`
per extracted handler. Bun's input graph must contain exactly the generated
entry, that handler, guards, adapter and RC2 JSON snapshot implementation.
The single output must export only `factory` and have no remaining imports.
Its bytes must equal the staged input used by the unchanged quickstart
builder, which requires one webpack chunk and one file. Two separate builds
must each match the reviewed raw SHA-256 and byte count in
[operator.ts](artifacts/operator.ts), within 16,384 bytes. A changed artifact
requires explicit pin review; the check never updates trust from build output.
Neither build evaluates a remote or invokes a handler.

## Browser demand proof (D2)

Run `bash experiments/customer-workspace/authoring/check.sh browser`. This
includes D1 and copies locked Playwright Core 1.63.0 and MF runtime 2.9.0
from the same cache. Strict TypeScript uses the repository's existing
`tests/feasibility/vendor-context.d.ts` for MF's missing declaration import.
No browser download: the proof launches `/usr/bin/chromium` with a fresh
context per case, blocked service workers and a private scratch profile.

The [fixture](browser/fixture.ts) binds `127.0.0.1` on an assigned port.
Its only routes are the document, host script, extracted definition JSON
and four `/artifacts/<container>.js` files from D1's pinned release build.
The host build has no remaining imports. Its input allowlist admits only
RC2, MF, the [client](browser/client.ts), operator, guarded host and guards:
no declaration, handler, compiler, tooling or scomp. The client passes
`browserOptions(definition, port, diagnostics)` to unchanged RC2
`createBrowserLoader` and uses its `browser-1` bindings for Core's parsed
plan. The loader observer records outcomes without changing them.

The [matrix](browser/verify.ts) compares the full server request sequence
with Chromium requests, responses and HTTP bodies after each step. Each
successful cold load also needs one local blob script, not a second transfer.
`globalThis.customerTrace` distinguishes exposed module evaluation from
activation, invocation and cleanup. All four siblings are selected even
when no startup is requested.

| Operation | Additional plugin HTTP body |
| --- | --- |
| Discovery, apply, list, intents, theme, missing view | None |
| Explicit startup | warmup, 6,666 bytes |
| Cold details or details after startup | records, 6,684 bytes |
| Repeat details with a different ID | None; second invocation only |
| Cold history | historyRecords, 6,722 bytes |
| Cold rename | rename, 6,687 bytes; one proposal |
| Policy denial after apply, missing loader mapping, mismatched plan digest | None |
| Same-length records edit (`Ada` → `Eve`) | 6,684 bytes; `integrity-mismatch` before blob execution or evaluation |

Shutdown must stop each activated provider once. Closing the page discards
realm-local containers. This is a single-script demand proof, not a size
qualification, multi-chunk loader, UI or hot-reload experiment.
