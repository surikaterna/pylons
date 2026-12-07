# Host-owned acquisition and plan lifetime (armada-63vqn)

The API cutover does not change the wire versions. Issue a coherent `ResolvedPlan` and
`InstallationInventory` at `schemaVersion: 3`, without `validity`, `freshUntil`
or `authorizedUntil`. `ConfigSideband` stays at v2; normalized definitions and
npm `package.json` `pylons` authoring metadata stay at v1. Readers reject v2
plan/inventory records and reject old deadline fields on v3 records; do not
relabel or strip fields from a legacy payload to get it past the reader.

The host still binds routing and authorization outside the plan. Keep revision,
definition, config, binding and provenance references coherent, and match the
verified authorization ID to provenance. Use `parseResolvedPlan` at untyped
ingress for a detached, deeply immutable `ParsedResolvedPlan`. The checked
readers validate structure and coherence, not authority or artifact trust.

## Compose an ordinary host

1. Build [runtime options](../packages/core/README.md) with the verified context,
   host ports and positive finite operation bounds. Create the runtime with
   `createRuntime(options)`. The host supplies routing, transport and credentials
   separately, if needed.
2. Acquire the complete plan. The optional [HTTP adapter](source-http.md) provides
   `readHttpPlan(httpOptions, options.context, cancellation)`, plus a catalog for
   independent exact-definition lookup. A local host can construct its own
   coherent v3 wire object and parse it once. Check the current issuance/session token and grant
   at handoff; ignore failed and stale acquisitions without calling Core. Cancel
   pending acquisition on supersession, authority change or teardown.
3. Call `await runtime.apply(plan)` with the exact parser result, unchanged. Core
   requires the same Contracts module instance as the host/adapter, rejects
   foreign or wrong-scope plans before policy, and processes applies FIFO with
   independent receipts. After serialization, copying or worker transfer,
   re-parse at receiving ingress **before** building identity-keyed side tables
   for selections and bindings; do not copy or re-parse after keying them.
   After a successful receipt, read `runtime.metadata()`, start startup providers
   with `await runtime.startup()`, or demand a specific capability when needed.
   Authorize the caller before demand and guarded invocation. See the
   [demo host](../apps/shared/host.ts) and its [acquisition owner](../apps/shared/acquisition.ts).
4. On authoritative withdrawal, fence pending acquisitions and explicitly call
   `runtime.revoke()`. A newly authorized apply after the fence can recover once
   retirement drains; pre-fence work cannot. Fence acquisition and await
   `runtime.shutdown()` to close permanently.

Use a shared Contracts dependency across entrypoints. Native unbundled Core ESM
loads the Contracts parser dependency graph; the standalone bundled Core profile
can tree-shake unused readers. Separate bundling must not duplicate the module
between a producer of parser results and its Core consumer.

Metadata grants constrain acquisition, not the lifetime of the last applied
plan. HTTP unauthorized is a failed read, not a revocation signal. Host artifact
policy still controls admission (including `expired`), and any hard time-based
withdrawal of the active plan belongs to the host. Ordinary invocation has a
finite operation timeout; the fixed local-debug frame instead awaits `.prepared`
and then explicit startup or demand. Its lifetime is locally cancellable and
cannot be renewed; only provider execution has no watchdog.

## Migrate invocation dispatch

Place real caller checks at the host/service boundary **before** demand can load
code or invocation can enter a provider. Keep a request cancellation signal linked to host policy changes while
dispatch or results are pending; a later restoration must not revive the old
call. Keep `VerifiedContext`, artifact admission, startup readiness and
explicit runtime revocation where they govern plan or instance lifetime.

Keep `runtime.invoke(capability, input, { cancellation })` and
`provider.invoke(input, context)`. Remove reads and writes of caller principal,
credential and transaction fields. If the provider genuinely needs host-local
request data, pass a narrow handle as `hostContext`; Core forwards it unchanged
and shallow-freezes only the new envelope. Do not send bearer credentials or
replace the removed fields with a generic identity object. A provider can still
return `denied` for its own domain checks; Core does not synthesize caller denial.
