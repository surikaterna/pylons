# Portable contracts (.2)

Canonical issue armada-0wq76.2. This implementation is data schemas/parsers and
declaration-only injected seams, **not a coordinator** or the proposed complete runtime.
The PRD/ARB/future proposals and their restoration checks remain unchanged.
See the [v3 plan migration](explicit-plan-lifetime.md) for wire and lifetime
changes. The [historical v2 migration](migration-v2.md) describes the earlier
host-routing and diagnostic changes.

## Data API

The root `@pylons/contracts` facade exports five document parsers:
`parsePluginDefinition`, `parsePluginPackage`, `parseInstallationInventory`,
`parseConfigSideband`, and `parseResolvedPlan`. It also exports a sixth reader,
`parseArtifactBinding`, which shares the inventory's binding checks, and
`snapshotJson`, a bounded helper that detaches and deeply freezes JSON data.
The helper throws on invalid JSON data or exceeded bounds; it does not validate
a document schema or authorize a binding. The facade also exports readonly
data types, `JsonValue`, `Result`, sanitized parsing failures and neutral ports.
Internal readers are not public subpaths. Unknown envelope keys fail closed.
Strings naming IDs/artifact keys are logical identifiers (no URLs); revisions and
definition/artifact/host/service versions are independent opaque equality tokens,
not inferred semver compatibility. Locator syntax is operator data, not trust approval.

| Data | Contents |
| --- | --- |
| DefinitionRef | pluginId, definitionVersion |
| PluginDefinition | schemaVersion 1; identity pluginId/name/definitionVersion; explicit contributions/extensions/dependencies; optional JSON configurationSchema |
| Contribution | id, namespaced `namespace:kind`, explicit required, JSON metadata, optional capabilityId/contractVersion provider |
| Extension | id, logical artifactKey, server/browser/cli hosts, hostContractVersion, provides, startup or demand-capability activation, explicit plugin/capability required dependency edges |
| InstallationInventory | schemaVersion 3; revision; definition/enabled/selectedExtensions/operatorBindings installations |
| ConfigSideband | schemaVersion 2; revision/definition; JSON values, separate from public discovery |
| ArtifactBinding | extensionId/artifactKey/artifactVersion/locator/loaderId; integrity algorithm sha256 and lowercase 64-character digest |
| ResolvedPlan | schemaVersion 3; inventory/referenced definitions/configs; provenance sourceId/revision/authorizationId |

Plan parsing checks equal inventory/config/provenance revision, exact
definition correspondence, duplicate identities/selections/bindings, unresolved
extensions and selected artifactKey/extensionId matching. Every installation has
exactly one config, even if empty, and every selected extension exactly one binding.
Unreferenced definition/config records are rejected. Disabled selections remain
data; their enablement/admission effects belong to the runtime. Syntax/coherence
does not authorize a context, evaluate freshness, validate config against a JSON
Schema dialect, prove artifact integrity, negotiate versions or detect dependency cycles.

## Parser ownership and diagnostics

The readers and `snapshotJson` use descriptor-only bounded graph inspection and
create a detached JSON snapshot **before** any contract checks. Accessors are not invoked;
plain/null-prototype objects and ordinary dense arrays are accepted; cycles,
class instances, symbols, sparse arrays, nonfinite numbers and executable values fail.
Repeated acyclic references are allowed and copied per occurrence. Bounds are 10,000
visited values, depth 64 and 1,000,000 aggregate string/key characters, parsing safety
limits rather than production validity SLAs. JSON snapshots are recursively frozen;
normalized contract objects and arrays are frozen individually. Adapter callers still own
the obligation to supply immutable plan data: interfaces cannot freeze external data.
Proxy traps are not sandboxed. The readers report inspection failures as safe
`invalid-json` results.

All six readers use checked TypeScript constructors over the detached snapshot.
Snapshot failure returns `invalid-json` with an empty frozen issues array, even
when the non-JSON data is under an unknown field. Contract failure returns
`invalid-contract` with one frozen issue, not the previous Zod issue list.
The first failure wins: strict object keys are checked at the enclosing object
before its fields, fields in constructor order, and array entries in index order.
Definition and inventory duplicates are checked after reading their fields;
plan link checks follow construction in provenance, reference, then selection
order. A nested reader can report coherence before a later sibling's syntax error.
Shape and value constraints (including a nonempty, unique hosts list) are
`syntax`; declaration/installation duplicates and inconsistent plan links are
`coherence`. Paths have at most eight segments and contain only fixed field names
and snapshot array indexes, never raw keys, values, messages or stacks.
Required `metadata` and `values` may contain any snapshot JSON value, including
null and immutable own `__proto__` keys; missing fields are invalid.
Definitions and package authoring use `schemaVersion: 1`, configs use
`schemaVersion: 2`, and plan and inventory use `schemaVersion: 3`. Readers reject
old plan/inventory versions, the old `validity`/deadline fields and routing keys
such as `scope`, `hostId` or `tenantId` at these boundaries. Diagnostic ordering,
paths and counts are not promised to match the retired Zod implementation.

## Runtime seams and lifetimes

`PlanSource.read(VerifiedContext, Cancellation)` returns operation-specific source
failures or one deeply immutable, coherent resolved plan. Bind routing to the source
in the host; `VerifiedContext.authorizationId` is grant identity, not a route.
Optional `Event<void>` invalidations apply only to that bound source and are hints,
never authority. Parse untrusted wire input before returning success.
`DefinitionCatalog.read` is metadata-only, never installation/admission or execution.
`ArtifactLoader.load` takes definition/extension/host/binding/cancellation and returns
a **reusable PluginFactory**, not a tenant singleton. `AdmissionPolicy.evaluate`
returns typed allow/deny over the verified context, host, definition, selection,
extension and binding, without wire validity. Any time policy is host-owned.

`PluginFactory.activate` asynchronously receives runtime-local `Generation`, host, immutable
config, neutral cancellation, ProviderRegistrar and ResourceOwnership. No principal,
credential or transaction is in activation. Providers receive JSON input and narrow
principal/credential-reference/transaction/cancellation plus optional opaque hostContext
**per invocation**. References are not raw secrets and plugins must not retain request
identity. The host authorizes each invocation independently of metadata/admission.

Partial initialization must hand acquired resources to ResourceOwnership immediately.
OwnedResource and ActivatedInstance cleanup are async typed results; the future host
coordinator owns late/failure cleanup and all-cleanup-attempt behavior. Tests demonstrate
ownership handoff, not an implemented coordinator. Optional config replacement explicitly
returns applied/restart-required/failed; applied revision advances only on real application.

Snapshots declare absent/disabled/denied/unsupported/blocked/loading/activating/ready/
failed/stopped/declaration-only/restart-required with a runtime-local generation and desired/applied
revision. Lifecycle observation is typed state, not parsed logs. DiagnosticSink accepts
bounded levels/safe code enum and optional host-approved opaque correlation (sink must
bound length), no arbitrary payload or raw errors. Clock schedules through Disposable,
not DOM timers. Cancellation is state/subscription, not a public AbortSignal. These are
interfaces only; no factories, DI container, semver engine or lifecycle implementation.

## Source adaptation and intentional divergence

Runtime reference **146f7336a3e70412e764c07e566edcbf54803836**, Ghost paths:
`packages/plugin-contracts/src/{disposable,event,types,schemas,parsing}.ts` and
`packages/plugin-contracts/test/parse-plugin-contract.test.mjs`.
Documentation reference **6169eb215dadbafd547096edef87240911648344**:
`docs/architecture/plugin-contract-and-plugin-inventory.md` and
`plugin-envelope-host-deployment-boundaries.md`; local uncommitted extraction
plan/handoff remain planning inputs, not fabricated SHA links.

Only sync Disposable and subscription Event concepts were selectively adapted,
with new neutral Cancellation; no whole Ghost file copied. Strict schema/result
ideas informed a new canonical data model. Checked constructors now return explicit
readonly structural types without unsafe result casts. ServiceToken/DI phantom typing is deferred. Weaver
config catalog/backedges, UI/theme, routes, commands/actions, predicates, federation
and legacy helpers/subpaths remain in Ghost, untouched.

| Source test/topic | Canonical coverage / explicit non-equivalence |
| --- | --- |
| valid/minimal manifest; required identity errors | definition identity, zero extensions, required contribution obligation |
| capabilities/dependency shapes | capabilityId/contractVersion and plugin/capability discriminated required edges; no version-range engine |
| strict unexpected/nested fields | all canonical envelopes strict, missing/non-JSON values tested |
| tenant descriptors/scope | host-owned routing, coherent v3 inventory/plan and v2 config, zero-entry allowed; no mandatory tenant or opaque route substitute |
| historical source displayName/routes/hidden/slot drift | intentionally unsupported canonical envelope/nested legacy fields tested; legacy route schema objects were not serializable |
| source action predicate fixture versus schema when | neither predicate nor when is an envelope API; inert JSON metadata may describe host-specific data but does not execute predicates |
| action dispatch/composition/theme/gallery/compatibility tests | not ported as runtime semantics; retained Ghost responsibilities, no accidental compatibility claim |

The source parser suite is characterization input, not an asserted executed passing
Ghost baseline. New risk tests cover finite JSON/cycles/getters/own keys/bounds,
coherence, type negatives, zero metadata execution, independent activations and request identities
and every injected port. Complete engine/security/transport race tests belong to later issues.

## Historical author fixture design for .3

This design predates the [private feasibility proof](feasibility.md).

A separately built artifact may implement one logical `validation` extension with
hosts `["server", "browser", "cli"]`, artifactKey `validation-code`, host contract
`1`, capability `validation` contract `1`, demand-capability activation. Definitions
carry metadata first, with no code execution. Operator bindings choose independent
artifact versions/locators/integrity/loaderId; MF expose/manifest details remain in
the future adapter. One reusable factory must activate separately for tenant A/B
with separate config/generation and request-local authority. Same logical extension
does not require one universal physical bundle. .3 must prove actual server/browser/CLI
HTTP execution and logging; these seam fakes/local tarballs are not that proof.

## Dependency/release decision

Historically, Builder decision `01a0f3ed-1422-71e1-9565-2ef0bb5276e2` approved exact
Zod 3.25.76 via `zod/v3` after v4 root declaration failure. It was third-party MIT
and unmodified. armada-g3w4o removes this runtime/declaration dependency without
an ambient shim or skipLibCheck exception. @changesets/cli 2.29.7 is exact-pinned
development-only for the real Changesets workflow/config, never package runtime.
The package stays unpublished 0.0.0, initial MINOR changeset eventual 0.1.0 intent.
No version/publish command, CJS claim, registry consumer or pre-audit commit/push.
