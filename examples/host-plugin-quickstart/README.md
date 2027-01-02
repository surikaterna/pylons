# Title editor: install and run independent title actions

First run the [local scratch setup](../../docs/validation.md#local-scratch-setup)
to prepare or check `/tmp/opencode`. Then, from the Pylons repository root:

```sh
export PATH=/home/sprawl/.local/share/mise/installs/bun/1.4.2/bin:$PATH
bun --version # 1.4.2
bun install --frozen-lockfile
bun run typecheck
bun test tests/quickstart/slug-author.test.ts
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
Leave the tab idle for a minute, go offline, and run the already loaded
action again. It runs without a catalog read or another script request.
**Refresh title actions** requests a new operator snapshot; if it fails, the
last accepted menu stays available. A changed action requires a fresh gesture,
even if its label is unchanged. Refresh never runs an action. **Revoke title
action access** withdraws the current editor authority and cancels work in
progress. Refresh explicitly to recover, then choose an action again.
Read-only role denial is a separate per-call check. This is not offline first
launch or persistence: an unfetched script needs the network, and a new page
needs its own catalog. There is no save or HMR.

## What the app owns

1. [`editor.ts`](editor.ts) keeps normal browser input and renders text, not
   plugin-supplied HTML. [`editor-session.ts`](editor-session.ts) uses one
   runtime and version owner for the life of the page. A successful refresh
   reconciles the complete plan without retiring unchanged ready siblings.
   Restoring from the back/forward cache keeps that page's plan. A real
   departure shuts it down; no action is retried automatically.
2. [`host.ts`](host.ts) composes Pylons. [`local-plan.ts`](local-plan.ts) parses
   the portable declarations and turns exact release/extension approvals into an
   immutable v3 plan. Its opaque revision identifies the catalog contents;
   the server's absolute grant deadline only gates metadata acceptance, not
   the installed plan. The host checks catalog issuance, page session and
   grant again at handoff; failed or stale reads never enter Core.
   [`editor-host.ts`](editor-host.ts) binds each plan's exact approved bindings
   to immutable loader entries and reuses an unchanged entry.
   After `runtime.apply(plan)` succeeds,
   [`title-actions.ts`](title-actions.ts) projects admitted metadata and selection
   snapshots. The declaration-only
   `example:title-point` owns the `title-actions` point (v1), not a menu item.
   An `example:title-action` must refer to that exact owner, depend on it, and
   match the selected extension's provided and demand-activation capability.
   Ambiguous owners, provider references, or action IDs are rejected.
3. [`dispatch.ts`](dispatch.ts) uses the selected contribution's provider,
   not a plugin ID or filename. The app checks the current role **before**
   `demand()` because demand can fetch/execute code. It rechecks after demand
   and before accepting results, and cancels a pending click when the role
   is withdrawn. The provider receives only cancellation, not caller identity.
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
malformed approvals, missing or modified newly approved files, and symlinked
install entries. Each no-store catalog request rereads the bounded install
list, declarations and operator approvals, and verifies all newly approved
bytes before publishing the candidate. A grant expires one minute after the
check began, not one minute after the browser receives it. An operator edit
does not reach other open pages until they refresh. Each server retains at
most four immutable artifact routes, including earlier published routes so
an accepted cold snapshot can still demand its pinned bytes. An unchanged
route continues to serve the checked bytes even if its file changes on disk.
The server does not publish different bytes at the same route, and the
editor does not hot-swap an executable or MF routing under an already loaded
identity. This is not a production installer, signed registry or unload
mechanism.

### Walkthrough: add “Convert to title case” without changing the app

After the setup above, materialize the original slug-only install (stop the
first quickstart server if it is still running):

```sh
example=examples/host-plugin-quickstart
demo=$(mktemp -d /tmp/opencode/pylons-two-actions.XXXXXX)
bun -e '
  import { buildAuthor } from "./examples/host-plugin-quickstart/build-author.ts";
  import { materializeInstall } from "./examples/host-plugin-quickstart/materialize-install.ts";
  const scratch = Bun.argv[1];
  console.log(await materializeInstall(scratch, await buildAuthor(scratch)));
' -- "$demo"
bun "$example/serve.ts" "$demo/install"
```

In the browser, open **Title actions** and verify that **Generate URL slug**
is the only button. Enter `hello WORLD` and run it: the result is `hello-world`.
To compare the editor bytes, use the printed URL in a second terminal
(`curl -fsS http://127.0.0.1:PORT/editor.js | sha256sum`). Leave the server and
editor running.

The second author supplies a [literal declaration](author/title-case/plugin.ts.in)
for `@pylons-demo/title-case@1.0.0` and an [async function](author/title-case/convertTitle.ts).
Build and inspect the release before installation:

```sh
bun run typecheck:quickstart:author
bun "$example/tools/build-remote.ts" "$example/author/title-case/handler.ts" \
  "$demo/title-case-release" title-case.js example_title_case
sha256sum "$demo/title-case-release/title-case.js"
```

The `handler.ts` argument selects the title-case release profile. The build
generates its own MF entry from the shared adapter and compiled service
instead of bundling the dev factory. It produces one browser MF script,
not an operator approval. Compare
its digest and the parsed declaration digest against the reviewed
[`operator.json`](install-with-title-case/operator.json) before deploying.
Stop on any mismatch; a new release requires independent review.
Only after review, stage the artifact, declaration, and updated installation list:

```sh
next="$demo/install"
cp "$demo/title-case-release/title-case.js" "$next/artifacts/"
cp "$example/author/title-case/package.json" "$next/declarations/title-case.package.json"
cp "$example/install-with-title-case/installed.json" "$next/"
```

Refresh now: title case still does not appear and the server returns 404 for
its executable URL. Once the operator approves, install the new approval file:

```sh
cp "$example/install-with-title-case/operator.json" "$next/"
```

Refresh again and check `editor.js`: its SHA-256 is unchanged within
this install comparison. A workspace bundle and a packed-consumer bundle do
not have to share a hash.
Enter `hello WORLD`. **Convert to title case** produces `Hello World`;
**Generate URL slug** produces `hello-world`. Neither changes the title field.
Use **Read only** to see either action denied, then try **Editor**. Stop the
server when finished; the temporary `$demo` directory may be removed.

“Data-only install” refers to the host deployment step: each external author
still writes and builds new executable code, but the operator adds only the
immutable built artifact, its declaration, and exact approval to the existing
host. Neither the host source nor the browser bundle needs an edit. Serving a
materialized install needs Bun and the app's Pylons dependencies, not Vite,
webpack, or author sources.

## What the action author writes

Edit the literal [plugin entry](author/slugify-title/plugin.ts.in) and its
import-free [async function](author/slugify-title/generateSlug.ts). The default
build stages the entry unchanged as `plugin.ts` for the private compiler's
isolated TypeScript project. Never import or execute the entry: its helpers
are declarations only. The compiler checks the local service reference and
handler snapshot. [Build glue](tools/title-declaration.ts) maps that service
directly to the scoped title package and explicit v2 capability, not a renamed
generic v1 factory. The generated declaration must match the devhost's static
`package.json`. Metadata changes require updating that fixture and independent
operator review.

The MF build bundles the checked function text with the shared
[title adapter](author/providers.ts), not the compiler. The build lifts the
single-service adapter body to module scope to preserve the reviewed slug
bytes. This adapter
registers the provider, owns cleanup, and checks cancellation around the await.
The app-owned v2 contract bounds the input and nonempty output to 200 UTF-16
code units. An empty slug returns `invalid-input`. The opt-in
[Vite devhost](../../docs/devhost-title-editor.md) uses each `handler.ts`
to bind the same adapter and service for editing and debugging from this title editor's real action menu.
It is a separate launcher and is not part of the installed MF path above.

With the pinned tools installed and the scratch setup above complete, start
the actual local editor and producer in one command:

```sh
bun examples/host-plugin-quickstart/dev/run.ts
```

Open the printed **Title editor** URL and edit the printed scratch file
`author/title-case/convertTitle.ts`. Set the breakpoint at line 7, column 17 on
`return result.length > 200 ? "" : result;` in that original source.
Pause inside the original handler without an action deadline or a grant to
renew. Resume for the result, or choose **Cancel title action** while it is
pending; the editor never retries it for you. The
[debug walkthrough](../../docs/devhost-title-editor.md) explains re-arming
after a frame changes and why startup and activation remain bounded. With
the same scratch setup, reproduce the browser controls and elapsed-time probe:

```sh
bun run test:quickstart:dev-browser
bun tests/quickstart/dev-human.ts
```

The second author uses the same checked compiler profile, async adapter and
v2 predicates, but does not import
the slug author. Its example algorithm trims the text, lowercases it, and
capitalizes letters that start a whitespace-separated word; it is not an
editorial style guide. Blank or case-expanded output outside the contract
returns invalid input. The strict author project checks the actual named
factory and rejects both v1 record input and record output for this handler.

## Reproduce the packed browser trace

Use `/usr/bin/chromium`, `tar`, `unshare` and `ip` on Linux with user/network
namespaces enabled. Complete the [local scratch setup](../../docs/validation.md#local-scratch-setup)
before running these commands:

```sh
bun run typecheck
bun run typecheck:quickstart:author
bun test tests/quickstart
bun run test:quickstart:packed
```

This builds both independent single-script remotes, packs contracts/core/loader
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
The packed test restarts the same host as the second declaration and script
are staged, then approved. The slug-only, staged-but-unapproved, and fully
approved installs all serve the same raw editor SHA-256. Fresh Chromium
contexts click in both orders; after the first authorized click, only the
selected artifact is requested and its MF global created. Denial makes no
artifact requests and creates neither global. Focused integration tests use
the second declaration to check missing owner, duplicate action IDs, and
mismatched approvals or colliding routes/containers.

The original slug trace also restarts with a relocated approved route for the same
script: bundle hashes agree, the new route works, and the original file is not
served even though it remains in `artifacts/`. Overwriting the artifact on disk
does not affect the original server's verified in-memory snapshot.
Tests also exercise route ambiguity, the per-call role change, v1 payloads and
invalid typed-handler results.

The standalone functional command `bun tests/quickstart/lifetime-packed.ts`
runs the lifetime and cold-path checks in the packed consumer; it does not
replace the fixed served-bundle hash gate above. It crosses the former minute
with a remotely loaded action, goes offline, and tests failed explicit
refresh, a cold approved script, missing or expired metadata at acceptance,
and in-place back/forward-cache return. It also checks live staged approval,
invalid new bytes, stale gestures, and explicit revocation during held demand
and invocation. There is no Core tenant or routing label. Dev tooling
installed but disabled must not enter the ordinary client import graph. See
the [host acquisition guide](../../docs/explicit-plan-lifetime.md) and
[packed size evidence](../../docs/size.md).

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
| `slugify-title/generate-slug.ts` | `2f8db4e6ec3573b101474ea7e71182c7bc5daa176060489e3b6e0dab986db034` | Same algorithm in async `generateSlug.ts`. |
| `slugify-title/guards.mjs` | `295999e603322c9f69d68b0225ebfc2836b00aa0888de54336b4d3a72a795a1e` | Guard semantics, no source scanner or generated guards; predicates provide both editor types and runtime checks. |
| `build.mjs` | `48b043c18ed7a7a3975d8a890b7836daa559525c2e20bfc10acf1cde5b386bd9` | Pinned Bun/webpack browser-only single-script MF build; verifies final approved bytes. |

Title-case source and its declaration were written for this quickstart; no
external candidate title-case code was copied. The release tool uses the already
pinned Bun and webpack. No new dependency, public author API, or npm package
publication is needed.
