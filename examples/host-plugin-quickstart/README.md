# Title editor: discover and run a title action

From the Pylons repository root:

```sh
export PATH=/home/sprawl/.local/share/mise/installs/bun/1.4.2/bin:$PATH
bun --version # 1.4.2
bun install --frozen-lockfile
bun run typecheck
bun examples/host-plugin-quickstart/run.ts
```

Open the printed loopback URL. Enter **My First Post** in **Document title**.
Tab to **Title actions**, press Enter to open it, then Tab and Enter on
**Generate URL slug**. The result is **my-first-post**; the title itself stays
unchanged. Switch to **Read only** to see a denial. Switch back to **Editor** and
try `!!!` to see an `invalid-input` result. Expand **Action diagnostics** to
see the selected definition, action, declared provider, and actual load
binding (URL and digest). Stop the server with Ctrl+C.

The role selector is a local fixture, not authentication or a production
authorization service. MF code runs in the app's browser realm, not a sandbox.
The local plan has a one-minute validity window; reload to start a new session.
There is no save, state management, HMR or second action in this slice.

## What the app owns

1. [`editor.ts`](editor.ts) keeps normal browser input and renders text, not
   plugin-supplied HTML. It retains one runtime for the page and requests
   shutdown on `pagehide`.
2. [`host.ts`](host.ts) composes Pylons. [`local-plan.ts`](local-plan.ts) parses
   the portable declarations and turns exact release/extension approvals into a
   scoped plan. After `refresh()`, [`title-actions.ts`](title-actions.ts) projects
   admitted metadata and selection snapshots. The declaration-only
   `example:title-point` owns the `title-actions` point (v1), not a menu item.
   An `example:title-action` must refer to that exact owner, depend on it, and
   match the selected extension's provided and demand-activation capability.
   Ambiguous owners, provider references, or action IDs are rejected.
3. [`dispatch.ts`](dispatch.ts) uses the selected contribution's provider,
   not a plugin ID or filename. The app checks the current principal and scoped
   context **before** `demand()` because demand can fetch/execute code. Core
   separately calls the fixture authority during `invoke()`, so a role change
   while waiting to load can still deny the call.
4. [`operator-catalog.ts`](operator-catalog.ts) joins installed declarations to
   operator approvals. [`mf-release.ts`](mf-release.ts) translates each approved
   browser release into its own single-script MF mapping. [`serve.ts`](serve.ts)
   provides the metadata at `/catalog.json` independently of the editor bundle.
   The unchanged `@pylons/loader-mf/browser` verifies bytes and evaluates the MF
   container only on demand.

## What installation and operator approval own

The local launcher builds the example author's script and provisions a temporary
directory. A materialized deployment can instead run
`bun examples/host-plugin-quickstart/serve.ts /path/to/install` with the app and
its installed Pylons dependencies, without webpack or author sources. Supply:

| Path relative to install root | Owner and contents |
| --- | --- |
| [`installed.json`](install/installed.json) and `declarations/` | Installer lists exact `.package.json` basenames and copies the corresponding author declarations. Discovery reads only those JSON files, never package entries. |
| [`operator.json`](install/operator.json) | Operator lists trusted publisher IDs and exact definition approvals. Approving the declaration-only owner requires `releases: []`. An installed plugin without an approval is not selected. |
| `artifacts/` | Installer copies the final JS files. A file's presence does not authorize or expose it. Only paths in validated operator releases are served. |

Review the portable declaration and pin its SHA-256 over UTF-8
`JSON.stringify(parsePluginPackage(manifest).data)` (use the successful parse
from the pinned `@pylons/contracts`), not over raw manifest text. This rejects
changed definitions even if their package name and version did not change.
For each executable release, independently approve the browser target and
host contract version, declared extension and demand capability, artifact key
and version, exact `/artifacts/<basename>.js` route, file SHA-256, publisher,
and MF container/expose/export. The artifact version is the operator's release
pin; the definition version comes from the declaration. No approval is generated
by the build. Use `sha256sum` on the built script to confirm its bytes before
approving it. This private profile accepts up to four same-origin, single-script
mappings, with no duplicate selected extensions, artifact routes or containers.

The install root and operator file are controlled by the local operator; the
publisher ID is a local trust label, not a signature. The server rejects
malformed or mismatched approval rows, missing or changed approved files, and
symlinked install entries before listening. It serves a startup snapshot of
metadata and checked artifact bytes rather than reading arbitrary paths per
request. Stage changes separately and restart to apply them; this is not a
production installer, signed registry or live catalog.

## What the action author writes

Open [`author/slugify-title/handler.ts`](author/slugify-title/handler.ts) in a
TypeScript editor. `title` is inferred as a string and the result must be a
bare string (or the adapter's `invalidInput` sentinel). The app-owned v2
contract bounds the input and nonempty output to 200 UTF-16 code units.
The author adapter derives the capability from the existing package declaration
and handles registration, cleanup and runtime guards. `factory` is an ordinary
named ESM export containing a Pylons factory object. The MF producer uses that
same export; it does not generate a different handler. A future ESM producer
can load it directly; no Vite or devhost is used here.

## Reproduce the packed browser trace

Use `/usr/bin/chromium`, `tar`, `unshare` and `ip` on Linux with user/network
namespaces enabled:

```sh
bun run typecheck
bun run typecheck:quickstart:author
bun test tests/quickstart
bun run test:quickstart:packed
```

This builds the independent single-script remote, packs contracts/core/loader
from their compiled outputs, and installs those three tarballs and the pinned
test driver in a fresh consumer. It checks each installed entry against its
tarball, and asserts the exact entries appear in the actual app bundle. All
bundle input paths must resolve inside that consumer and none may be author or
dev-tooling sources. The consumer contains no author source, workspace links,
sibling checkout or pre-existing evidence. It starts only the app server in a
loopback-only network namespace; neither Vite nor devhost runs in or is
reachable from the proof. Other sessions are not stopped. The harness cleans
its scratch after the run. This proves local packing, not registry availability.

Discovery and a denied click show only the document, app bundle and JSON catalog
requests: zero loader calls and no MF container global. A keyboard invocation
then makes one artifact HTTP request plus the loader's verified local blob script
evaluation. A second page substitutes a harmless canary at the artifact URL:
Pylons reports `integrity-mismatch` and never evaluates it. An explicit
test-only script injection then evaluates the canary, proving the witness works.
The packed test also restarts with a relocated approved route for the same
script: bundle hashes agree, the new route works, and the original file is not
served even though it remains in `artifacts/`. Overwriting the artifact on disk
does not affect the original server's verified in-memory snapshot.
Tests also exercise route ambiguity, the per-call role change, v1 payloads and
invalid typed-handler results.

## Source provenance

Checked the selected original files byte-for-byte against the read-only
`external-client-example` candidate ledger before adapting them. Candidate HEAD:
`9d92242d8b2de41be24cbc13751508c57b467408`; the inputs were untracked there, not
blobs in that commit. Ledger SHA-256:
`e2afab4b5d6135a9ebecbb130c0e9cae7ecdcfa884993de241aa08e7d2d4c1b6`.
The paths below are under `examples/external-client/author/` in the candidate.

| Source | SHA-256 | Adaptation |
| --- | --- | --- |
| `title-tools/package.json` | `af87ac605faa349537e56efe8cdb7ce6afdf5ffd7a2d8396e0da16739037ef96` | Byte-identical discovery fixture. |
| `slugify-title/package.json` | `a66c80791961ab3e8092b1664102f16cf4925e9e9800af292e40892e11af5566` | Byte-identical discovery fixture, now also read by the author entry. |
| `slugify-title/handler.ts` | `e69717bf35d4fc065dc84f5bd1cf44cec614a963ae601be04dd55da175b84ccc` | Same linted action and invalid-input semantics; direct named factory export. |
| `slugify-title/providers.ts` | `a4caaf740734325a6353175180584dbbee54da2b0ec4db1d2c8ca24faa630638` | Private single-action adapter with typed guards, registration and cleanup; no replacement workflow. |
| `slugify-title/contract.ts` | `97757470a197bd3129bcfd51097c9b30034bb22604a0b96b5bdb43ddbcfc8c0b` | Uses app v2 predicates (including its 200-unit output bound). |
| `slugify-title/contract.types.ts` | `c5be421fc3065e59e35250fd6c7c7078dc50cdd7171b5aaaec7cd06739c6f372` | v1 record input and result rejection in the actual author project. |
| `slugify-title/generate-slug.ts` | `2f8db4e6ec3573b101474ea7e71182c7bc5daa176060489e3b6e0dab986db034` | Byte-identical slug algorithm. |
| `slugify-title/guards.mjs` | `295999e603322c9f69d68b0225ebfc2836b00aa0888de54336b4d3a72a795a1e` | Guard semantics, no source scanner or generated guards; predicates provide both editor types and runtime checks. |
| `build.mjs` | `48b043c18ed7a7a3975d8a890b7836daa559525c2e20bfc10acf1cde5b386bd9` | Pinned Bun/webpack browser-only single-script MF build; verifies final approved bytes. |

No materialized author package, new dependency or public author API is needed.
