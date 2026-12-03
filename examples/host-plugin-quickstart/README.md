# Title editor: cold plugin discovery

From the Pylons repository root, use the installed Bun **1.4.2** and
`bun install --frozen-lockfile` once. Launch the editor with:

```sh
bun examples/host-plugin-quickstart/run.ts
```

Open the printed loopback URL. Edit **Document title**, then Tab to **Title
actions** and press Enter. **Generate URL slug** is discovered from metadata and
is disabled with an explanation. This example does not save the title or execute
actions. Stop the server with Ctrl+C. The launcher compiles contracts/core with
the repository compiler and serves only the editor document and its app bundle.

## Read the integration

1. [`editor.ts`](editor.ts) keeps normal browser input and renders the menu
   using text, not plugin-supplied HTML.
2. [`host.ts`](host.ts) composes Pylons. [`local-plan.ts`](local-plan.ts) parses
   portable package declarations, turns the operator's exact release/extension
   approvals into a scoped plan, and enforces that policy. The local browser
   fixture context is not a real identity or authorization service.
3. After `refresh()`, [`title-actions.ts`](title-actions.ts) projects admitted
   metadata and matching Pylons selection snapshots into this app's menu. The
   app supports `example:title-action` at `title-actions` point version `1`.
   The admitted declaration-only `example:title-point` owns the point; it is
   not a menu item. An action must refer to that exact owner release, require it
   in the selected extension, and match the extension's provided and
   demand-activation capability. Ambiguous owners, provider references, or
   action IDs are rejected, not routed by inventory order. The diagnostics
   disclosure shows rejected metadata and selection codes.
4. [`title-contract.ts`](title-contract.ts) defines the app-owned v2 contract:
   a title string of up to 200 UTF-16 code units and a nonempty string result of
   up to 200. Capability IDs come from declaration data, not app branches. The
   guards describe the future invocation boundary; cold discovery never calls it.

[`operator-catalog.ts`](operator-catalog.ts) is the explicit approval list, not
an auto-trust scan or a matcher. Its binding points at an unserved fixture URL;
there is no plugin factory, loader implementation, startup, demand, or
invocation. A real loader/invocation path, authoring, dev reload, and packaging
belong to later slices.

## Reproduce the cold trace

After launch has compiled contracts/core (or after `bun run build`), run:

```sh
bun test tests/quickstart
bun tests/quickstart/cold-browser.ts
```

The latter uses system `/usr/bin/chromium`. A fresh page opens the disclosure
with the keyboard and keeps the editor's typed value. It records only the
document and `/editor.js`, zero executable **plugin** artifact requests, zero
core loader calls, and no artifact evaluation. The server independently returns
404 for the artifact locator. The test then intercepts that URL and deliberately
loads a test-only marker, proving that both request and evaluation witnesses
would observe it. This positive control is not part of the launcher.

## Fixture provenance

From the read-only `external-client-example` candidate at HEAD
`9d92242d8b2de41be24cbc13751508c57b467408`; these source declarations were
**untracked candidate files**, not blobs committed at that HEAD. The candidate
ledger's SHA-256 was
`e2afab4b5d6135a9ebecbb130c0e9cae7ecdcfa884993de241aa08e7d2d4c1b6`.
The source paths below are relative to `examples/external-client/` in that
candidate; the SHA-256 was checked against the ledger before copying.

| Source | SHA-256 | Adaptation |
| --- | --- | --- |
| `author/title-tools/package.json` | `af87ac605faa349537e56efe8cdb7ce6afdf5ffd7a2d8396e0da16739037ef96` | Byte-identical `fixtures/title-tools.package.json`. |
| `author/slugify-title/package.json` | `a66c80791961ab3e8092b1664102f16cf4925e9e9800af292e40892e11af5566` | Byte-identical `fixtures/slugify-title.package.json`. |
| `author/slugify-title/contract.ts` | `97757470a197bd3129bcfd51097c9b30034bb22604a0b96b5bdb43ddbcfc8c0b` | Reference only. App-owned guards preserve the 200-unit title and nonempty output, and deliberately bound the output to 200 too. No author or executable code copied. |

The private package documents are inert examples under a fixture filename, not
Bun workspaces or manifests used for install/pack. The portable parser consumes
their original fields directly; no package materialization or inventory
exception is needed. The finished app uses no sibling worktree or scratch files.
