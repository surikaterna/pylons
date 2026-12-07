# @pylons/source-http

Unpublished **0.0.0** ESM metadata adapter for `@pylons/contracts` **0.0.0**.
The initial minor changeset records future 0.1.0 intent; no registry availability
is claimed. Owned source is MIT Copyright (c) Surikaterna.

## Composition and wire contract

Use `await readHttpPlan(options, verifiedContext, cancellation)` for optional
HTTP acquisition. It returns `Result<ParsedResolvedPlan, HttpPlanReadFailure>`.
For independent exact-definition lookup, call
`createHttpDefinitionCatalog(options, verifiedContext)` and then
`await catalog.read(definitionRef, cancellation)`. Bind routes and credentials
in the host's `HttpSourceOptions`. Neither read installs, loads or executes
artifacts. There is no Core, Weaver, MF, logger or UI edge.

The host owns the issuance/session fence. On a successful read, recheck current
authority and request identity before passing `result.data` unchanged to
`runtime.apply(result.data)`. No failed or stale read should call Core. If the
host revokes or closes the runtime, fence pending acquisitions too.
Use the same Contracts module instance for the adapter and Core. If data crosses
a process, worker or separate-module boundary, re-parse with receiving-side
Contracts before building identity-keyed policy or loader tables.

Both endpoints return **the canonical v3 `ResolvedPlan` JSON object** on
HTTP 200: `schemaVersion`, `inventory`, `definitions`, `configs`, `provenance`.
Inventory is v3, config sidebands remain v2, and definitions remain v1.
Legacy versions, routing fields and plan deadlines are rejected, not stripped.
The host chooses both endpoint URLs; the injected resolver receives the read
kind, verified context and (for catalog) the exact requested definition reference.
The catalog uses the same canonical plan as proof of revision/source/
authorization correspondence, then returns only that exact definition. This
catalog intentionally cannot expose unassigned/global definitions lacking that
proof. It does not treat discovery as installation or execution permission.

Canonical contracts parsing enforces inventory/config/definition/revision
coherence and returns immutable metadata. Provenance `sourceId` must match the
grant and `authorizationId` must match the bound context.

## Required host policy, clock and transport

All options are explicit: `transport`, `resolveEndpoint`, `authorization`,
`clock`, positive finite `timeoutMilliseconds`, positive safe-integer
`maxResponseBytes`. There is no permissive default policy or universal TTL.
`authorization.authorize(request, endpoint, cancellation)` must verify that
this externally verified authorization identity may read metadata from
this exact endpoint/origin with these exact explicit credentials. It returns
the trusted `sourceId`, finite absolute `authorizedUntil` and finite positive
`maxFreshnessMilliseconds`, or a typed metadata denial (`unauthorized`).
The host supplies a finite monotonic clock and reliable cancellable scheduler in
the same time coordinate system as `authorizedUntil`. Before transport and
through response validation, the read must stay strictly before both
`authorizedUntil` and `readStart + maxFreshnessMilliseconds`, including time
spent resolving and authorizing the endpoint. Both ports check these limits
when accepting metadata: after transport and watchdog cleanup, selection, and
the caller's cancellation getter, the final clock sample is the acceptance
point. Only adapter-owned cancellation and same-lane supersession state is
checked after that sample. Caller cancellation notifications stay subscribed
through acceptance; unsubscribe runs after the result promise settles. This
does not guarantee that the caller's Promise continuation runs before expiry.
This is a maximum read age, not a
claim about when the server generated its data. It grants no artifact trust or
installation permission and does not determine the lifetime of an applied plan.

Endpoint resolution does not itself confer permission. The library snapshots
request context, endpoint headers and grants across asynchronous boundaries.
Do not place endpoint URLs, credentials, config or raw errors in host diagnostics.
Supply valid typed collaborators; foreign callback failures during
reads are caught and reduced to safe categories, never error messages/stacks.

`HttpTransport` is a neutral injected bounded transport port; custom adapters
must stop body consumption at maxBytes, honor cancellation and release their
resources. The source also verifies returned UTF-8 body size before JSON parsing.
The optional `@pylons/source-http/fetch` export provides `createFetchTransport()`
using host fetch. It rejects URL userinfo/non-HTTP protocols, omits ambient
credentials, uses GET without HTTP cache reuse, never follows redirects, cancels non-200 bodies, checks
declared size and bounds actual streamed bytes **before** decoding/parsing.
It bridges neutral cancellation to a private AbortController, with no public
AbortSignal, Response, URL, DOM, Bun or Node types. The neutral root does not
import the fetch subpath. Internal fetch compilation uses DOM types; both packed
public subpaths typecheck strictly with ES2022/types[]/skipLibCheckfalse.

## Races, errors and recovery

No response or denial cache, invalidation event, SSE, polling or grant-expiry
timer is implemented. Each read obtains a new policy decision and only performs
transport with a usable grant. A failed read cannot return last-good metadata.
Recovery is an explicit caller reread. A failed read does not withdraw a
previously applied plan. If a host needs to deny operations while offline,
check that in per-call host policy. When the host has an authoritative
withdrawal decision, explicitly revoke the applied plan separately; this
adapter and the metadata authorizer do not signal runtime-wide revocation.

For plan reads, a new eligible read with the same options object and
authorization ID cancels the previous local request token. Use a separate,
stable options object for each independent route. Catalog lanes are per
catalog instance and exact definition reference. Opaque revision
strings are never ordered. Late transport or policy completion cannot be
accepted after cancellation, timeout or supersession, even if a collaborator
ignores cancellation. Terminal paths remove owned subscriptions, timers and
lane entries. Adapter lanes do not replace the host's session/authority fence.

`HttpPlanReadFailure` is specific to the HTTP adapter. Caller cancellation, timeout
and supersession use `cancelled`; malformed, oversized or incoherent plan wire
uses `invalid-plan`. Metadata policy denial, invalid or expired grant, invalid
clock, mismatched source or authorization provenance, HTTP 401/403, other
non-200 statuses and unavailable transport or throwing collaborators use
`unavailable`. A 401/403 denies the metadata request, not the applied plan.
Catalog maps invalid plan/ref to `invalid-definition` and HTTP 404 to
`not-found` when the grant is still usable.
All are fail-closed; no URL, body, config, credential or stack is included.

Tests use real local Bun HTTP plus controlled clocks/deferred collaborators.
Clean consumers install actual source/contracts tarballs with a development-only
sibling override. That override is disclosed local evidence, **not** registry proof.
