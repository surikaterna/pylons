# Migrate to host-routed plans (armada-g3w4o)

> Historical migration for the earlier v2 plan wire. The examples and lifetime
> behavior below are not current. For current producer and reader changes see
> [Host-owned acquisition and plan lifetime](explicit-plan-lifetime.md).

Migrate producers and readers together. The public packages are still unpublished
at `0.0.0`; wire versions are independent of package versions.

1. **Move routing and authorization into the host.** Bind the source (endpoints,
   credentials and revision selection), policy and invocation authority to the
   host's application route before creating a runtime. Use separate runtimes for
   different routed plans; the demo still chooses Tenant A/B this way. Do not
   replace `Scope` with an opaque Core route key or encode it into
   `VerifiedContext.authorizationId`. That ID still identifies the verified grant
   and must match plan provenance. A source's optional invalidation is now
   `Event<void>`; subscribe to the bound source, not a multiplexed routing event.
2. **Reissue the complete v2 snapshot.** Set `schemaVersion: 2` on the resolved
   envelope, inventory and each config sideband. Omit the old envelope/sideband
   `scope` and routing fields. Keep revisions coherent across inventory,
   sidebands and provenance, preserve absolute `freshUntil` and
   `authorizedUntil`, and match every installation to its exact definition and
   config plus every selected extension to its operator binding. Do not bridge
   a mixed set by relabeling versions or extending deadlines. Definition and
   `package.json` `pylons` authoring documents still use `schemaVersion: 1`.
3. **Choose the ingress boundary.** Use `parseResolvedPlan` on an external
   complete plan; for separate inputs use `parseInstallationInventory`,
   `parseConfigSideband`, `parsePluginDefinition` (normalized definition) or
   `parsePluginPackage` (author manifest), then validate the coherent envelope.
   `parseArtifactBinding` checks the same binding shape as inventory;
   `snapshotJson` is a bounded, detached, deeply frozen JSON copy, not a schema
   checker (and it throws on invalid input). Readers return `invalid-json`
   with no issues or `invalid-contract` with one sanitized syntax/coherence
   issue. Diagnose the first error and rerun. Do not depend on old Zod issue
   counts, ordering or raw error text. The snapshot is not a proxy sandbox.
4. **Keep the trust boundary explicit.** A successful `PlanSource.read` transfers
   a coherent, deeply immutable snapshot. The host can construct that snapshot
   itself from trusted inputs or use the compact readers; never return a cast
   of unvalidated network JSON. Passing a reader does not establish grant
   authority, artifact trust or validity at time of use. Core checks grant and
   expiry and fences late work. Replace `ScopedGeneration` with runtime-local
   `Generation`; use a host-owned runtime identity to correlate logs across
   runtimes. Share the version owner when runtimes share a module cache,
   never their activation instances, provider handles or request credentials.
5. **Keep executables operator-bound.** MF admission checks and owns detached
   mappings at loader creation, then matches host, definition, extension and
   binding exactly. Key reorder is fine; array reorder is not. Eliminate
   duplicate complete selectors and malformed rows before startup. Do not
   turn catalog discovery or parsed artifact metadata into operator approval.

The [HTTP source](source-http.md) checks untrusted responses at ingress. The
[packed title editor](../examples/host-plugin-quickstart/README.md) retains
ordinary catalog expiry and role checks. Its separate opt-in
[dev editor](devhost-title-editor.md) has a producer/frame lifetime, not a
renewable remote debug grant. See [Core](core.md) and [Contracts](contracts.md)
for lifecycle and parser details.
