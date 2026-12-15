# @pylons/contracts

Providers implement `invoke(input, context)`. `InvocationContext` supplies
`cancellation` and optional opaque `hostContext`, not caller principal,
credential or transaction fields. Host/service authorization is separate from
`VerifiedContext` used for plan and artifact admission.

Version **0.1.0-rc.2** is a release candidate; no registry availability
is claimed. MIT, Copyright (c) Surikaterna. ESM and TypeScript declarations
only; no CJS compatibility claim.

## Abort adapter (unreleased relative to published RC1)

`import { fromAbortSignal } from "@pylons/contracts/abort"` is an opt-in
candidate export, not a root export or part of npm RC1. Use the matching
Core and Contracts builds. `fromAbortSignal(controller.signal)` returns a
`Cancellation`, not control of the signal. `cancelled` reads `aborted` live.
`onCancel(listener)` notifies once, synchronously for an already aborted
signal. Dispose the returned subscription to stop listening.

With compatible native `AbortSignal.any`, a dependent signal isolates
notification from `stopImmediatePropagation()` on the original. Otherwise,
including for structural signals, supply a live `aborted` flag and working
`addEventListener`/`removeEventListener` for `abort`. Every listener must
receive the event: suppression can prevent prompt teardown even though
`cancelled` reads true. The adapter does not stop work or propagate a reason.

## Checked readers

Named parsers accept `unknown` and return `Result<T, ParseFailure>`:
`parsePluginPackage`, `parsePluginDefinition`, `parseArtifactBinding`, `parseInstallationInventory`,
`parseConfigSideband`, `parseResolvedPlan`. Definition, inventory, private config
and deployment binding are separate ownership boundaries. Zero executable
extensions are valid. Standalone `parseArtifactBinding` uses the same exact
shape and bounds as inventory bindings; it does not authorize an artifact.

`parsePluginPackage` accepts already-decoded JSON package data. It requires own
`name`, `version`, and `pylons` fields. `pylons` accepts only `schemaVersion`,
`contributions`, `extensions`, `dependencies`, optional `configurationSchema`,
and optional `displayName`. In particular, authored `pylons.identity` is invalid.
The output is a normalized `PluginDefinition`: `identity.pluginId` and
`identity.definitionVersion` are the exact package name and version;
`identity.name` is `pylons.displayName` if supplied, otherwise the package name.
Other npm fields are not projected. The parser does not resolve or read packages,
execute code or scripts, or check registry availability.

The portable name subset is at most 214 characters, with one lowercase ASCII
letter-or-digit-led segment, or `@scope/name` with two such segments. Remaining
segment characters may also be `.`, `_` or `-`; bare `node_modules` and
`favicon.ico` are reserved, not their scoped forms. Package versions are exact
SemVer strings (including prerelease/build identifiers), up to 128 characters
with safe-integer core components. Tags, ranges, coercion and version
normalization are not supported. `parsePluginDefinition` still accepts only
normalized plan data. Scoped package names are allowed in plugin definition IDs
and exact references, including plugin dependencies, without changing existing
unscoped identifiers, portable definition versions, or other identifier and
version contracts. Legacy unscoped IDs are not package-authoring aliases.

The portable readers are used at real host boundaries, including the HTTP
source, MF admission and private quickstart declaration discovery. The package
itself does not depend on these consumers.

The package also exports narrow types for catalog/loader/admission,
factory/provider/cleanup, cancellation, clock, observation and safe diagnostics.
It does **not** implement a runtime engine, authorization, compatibility negotiation,
expiry enforcement, dependency-cycle resolution, HTTP, federation, UI or logging driver.

Parsers own detached JSON snapshots: original values cannot mutate parsed data.
JSON snapshots are recursively frozen, as are the normalized contract objects and
arrays. For equality checks without a schema, `snapshotJson(unknown)` returns a
detached, recursively frozen `JsonValue` and throws on invalid input or exceeded
budgets. It does not validate any contract. This does not freeze external objects
passed to adapter interfaces.
Do not treat readonly TypeScript as a general runtime immutability or sandbox guarantee.
Inputs are bounded to 10,000 visited values, 64 levels and 1,000,000 aggregate string/key
characters. Shared acyclic references are accepted, duplicated into the snapshot and
counted per visit. Cycles, accessors, sparse arrays, classes, symbols and nonfinite
numbers fail safely. Own JSON `__proto__` keys are preserved. Proxy inspection traps
can execute; this parser is not a hostile-code sandbox.

All six readers use checked TypeScript constructors. Inventory and the resolved
plan use wire version 3 without routing or deadline fields. Config is v2;
definitions and package authoring are v1. The host owns acquisition and routing,
not `VerifiedContext` or `Generation`. `ResolvedPlan` is the wire/data shape;
`parseResolvedPlan` returns a deeply immutable, coherent `ParsedResolvedPlan`.
`isParsedResolvedPlan(value)` only recognizes exact objects issued by this
Contracts module instance. It cannot issue a plan. The type can survive a
TypeScript copy operation even when the new object loses recognition. After a
copy or transfer, parse at receiving ingress using the same Contracts instance
as Core, before building side tables keyed by the plan or its entries.
Parsing does not establish authority; the host must still validate its grant.
They return `invalid-json` with no issues or `invalid-contract` with one sanitized
syntax or coherence issue. The first failing check wins. Paths contain at most
eight fixed field names or array indexes, never input keys or values.
The package has no runtime or declaration dependencies; its types need no DOM or
ambient types.

See repository docs/contracts.md and docs/explicit-plan-lifetime.md for the API and
cutover guidance. Packed consumer validation is local proof,
not registry availability, MF/browser/HTTP proof or production security certification.
