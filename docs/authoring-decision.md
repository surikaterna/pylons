# Keep service authoring private (armada-62r3d.11)

Keep the RC2 public surface unchanged. The proof removes handwritten service
registration and guards for a narrow TypeScript subset. It does **not** remove
host integration work or establish a browser delivery path. Continue using
the public `0.1.0-rc.2` Contracts and Core APIs directly outside the experiment.
This is neither a published authoring package nor a recommendation to adopt
it in Ghost.

## What authors and hosts actually do

- Write a literal plugin entry and one import-free async function per service.
  The disposable `@pylons/authoring` root gives editor inference, not executable
  helpers. Typecheck without emit. Run `/compiler` at build time on trusted
  files. `extract` checks syntax and types without evaluation; `generate`
  additionally derives guards and captures each factory and handler together.
  Bundle those snapshots separately, not the plugin entry. Located errors
  replace conventions that would otherwise fail at registration or dispatch.
- Use 1–32 services, each with zero or one required input. Generated inputs
  and awaited results support strings, finite numbers, booleans, null and
  bounded nested records with exact required fields. No arrays, optional
  fields or general unions. Zero arguments travel as null. A successful
  extraction alone does not guarantee generation. See the [limits and
  examples](authoring.md).
- The host still selects and admits artifacts, checks bindings and bytes,
  applies plans, and activates startup or demands capabilities. The host owns
  its own resources and initiates retirement or shutdown. Core coordinates
  cleanup of activated instances.
  Direct `invoke` stays available. `generateWithClients` optionally adds typed
  async calls and checked, frozen successes without changing providers. It
  neither demands nor retries. Regenerate and ship the caller if used.
- Up to 32 inline contributions carry flat string metadata and each references
  one local demand service. Core filters unsupported optional kinds and rejects
  unsupported required kinds for selection. Hosts interpret their own schema,
  require a unique live provider and recheck generation across awaits. Discovery
  alone does nothing executable. Two local hosts turn the same score into
  `Details: 14` or `{ score: 14 }`; neither is a product integration.

## Reproduce the nonbrowser evidence

From the checkout root on Linux x64, use Bun 1.4.2, cached Biome 2.4.13 on
PATH and the [offline prerequisites and pins](authoring.md#disposable-package-proof),
including TypeScript 5.9.3, the webpack 5.106.2 graph, gzip 1.15 and Brotli
1.2.0. Use a trusted machine for the loopback debugger.

```sh
set -e
bun --no-install run lint
bash experiments/customer-workspace/authoring/check.sh extract
sh tests/authoring/packed.sh
for mode in production debug replace client vocabularies; do
  sh tests/authoring/packed.sh "--$mode"
done
```

M2 extraction is a regression control, not the new compiler. Each packed
run builds RC2 locally, checks a private `0.0.0` archive in isolation,
typechecks NodeNext and Bundler consumers and compares browser-target ESM
across two roots. Bun runs the factories through Core, including pending
revocation, fresh demand and shutdown. The debugger stops at `shade.ts:10:3`
with value 7 and resumes to 14. Explicit serialized replacement changes 14
to 21 without replay or restarting the startup service. Invalid edits leave
the incumbent callable. This uses synthetic development identities, not a
watcher, automatic HMR, module reclamation or recovery after a failed apply.

No mandatory runtime source or dependency graph changed. That does **not**
mean zero shipped bytes. These are fixture outputs, not application deltas:

| Output | Raw bytes | gzip | Brotli |
| --- | ---: | ---: | ---: |
| `dark` ESM, original → minified | 5950 → 3331 | — | — |
| `zero` ESM, original → minified | 5145 → 2848 | — | — |
| `dark` single-script MF container | 7204 | 2348 | 2064 |
| `zero` single-script MF container | 6721 | 2196 | 1934 |
| `dark` handwritten guarded caller | 1799 | 843 | 732 |
| `dark` generated client | 1864 | 854 | 751 |

The client adds 65/11/19 bytes over equivalent guards, not over bare invoke
(120/127/96 bytes). Two contribution records grow compact definition JSON
from 654 to 983 bytes without changing either service artifact. Host code is
not included. Containers wrap the minified ESM; do not sum those rows.
Production checks structure, pins and substitutions only. **Browser and
Module Federation execution remain pending.**

## Release boundary and rollback

Keep the types and compiler together only in disposable scratch. No workspace,
lockfile, public export, Changeset, version or release inventory change.
Defer package layout and compatibility commitments until browser execution,
debugging and replacement are evaluated. UI, state, config, dependency
sharing and Vite integration are separate decisions. The full repository
typecheck/test/build/E2E, clean-revision size and pin gates, release archive
verification and [release qualification](validation.md) were not run here.

To opt out, stop generating clients and use guarded direct calls. To abandon
the proof, retire its local runtime, discard scratch outputs and keep the
existing RC2 factories and host path. No public migration or downgrade is
needed. Do not reuse a retired identity for different bytes.
