# Pylons 0.1.0-rc.0

This is the first npm release candidate for `@pylons/contracts`, `@pylons/core`,
`@pylons/source-http`, and `@pylons/loader-mf`. All four are set explicitly to
`0.1.0-rc.0`; Core, HTTP source, and MF loader require that exact Contracts
version. Preparation does not bump to a stable version, create a tag, or publish.

The notes below describe work already incorporated in this candidate. Their
major entries describe breaks against unpublished `0.0.0` code, not against a
published baseline. An ordinary Changesets version run would derive `1.x` from
those entries, so this first version is a one-time explicit choice. The original
notes are archived unchanged for provenance, not left pending. Do not copy them
back into `.changeset/` or reapply their bumps. Changesets configuration is
unchanged for future work.

## Incorporated notes

- [Contracts checked ingress](contracts-checked-ingress.md)
- [Core invocation cancellation](core-invocation-cancellation.md)
- [Core local debug lifetime](core-local-debug-lifetime.md)
- [Core structural reconciliation](core-structural-reconciliation.md)
- [Core withdrawn readiness](core-withdrawn-readiness.md)
- [Explicit plan lifetime: Contracts](explicit-plan-lifetime-contracts.md)
- [Explicit plan lifetime: Core](explicit-plan-lifetime-core.md)
- [Explicit plan lifetime: HTTP source](explicit-plan-lifetime-source-http.md)
- [Host-routed plan v2](host-routed-plan-v2.md)
- [MF loader](loader-mf.md)
- [MF exact admission](mf-exact-admission.md)
- [Neutral Core](neutral-core.md)
- [Portable Contracts](portable-contracts.md)
- [Portable plugin package](portable-plugin-package.md)
- [HTTP source](source-http.md)
- [Warm readiness pass](warm-readiness-pass.md)
