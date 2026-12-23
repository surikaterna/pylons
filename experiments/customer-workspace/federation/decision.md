# M7 decision — armada-62r3d.8

**Keep verified single-script containers as the default.** Go for private
experiments with explicit plugin contributions where identity or independent
activation matters. No-go for automatic sharing, general chunk loading, RC2
changes or Ghost adoption. The tiny helper and detail tested here both cost
more to share or split than to keep local.

## What the gates establish

| Question | Evidence and boundary |
| --- | --- |
| Which producer? | A `inventory` / `enhanced`: independently compiled built-in webpack containers have smaller unminified entries than Enhanced 2.9.0, even for share-free Lookup. Neither stock chunk loader verifies the inventory. Use built-in webpack for the probe, not as a drop-in loader replacement. |
| Can a plugin contribute a share without rebuilding the host? | B `identity-build` / `identity`: Card supplies `customer-label` 1.0.0; the same host, with neither label key nor implementation compiled in, initializes Card before Search in either request order. Both consumers share the label function and the host's `useState` and `jsx` references across reordering. Each container still carries webpack bootstrap code. |
| Must the provider UI run? | D1 `provider-build` / `provider`: no. Search alone requests only Card's detached library and Search. Concurrent demands share one provider load; retiring one consumer does not cancel the other. Discovery loads no producer code. |
| Can detail wait for demand? | C `chunks-build` / `chunks`: a build-specific bridge permits only approved numeric IDs in phase. Verify entry and both startup files before insertion; verify 844 only on a trusted click. Repeated clicks reuse it. This is not arbitrary dynamic import support. |
| Who owns resources? | D2 `resources`: verify CSS and PNG on each mount, decode before publishing, unmount the shadow tree and revoke the image URL on withdrawal. Stale work cannot replace a newer mount. Trusted sidecars only, not CSS sanitization. |
| Does development match production? | E1 `parity`: the same Card snapshot, keyboard activation, held detail and expanded state work under Vite and webpack. Only development demonstrates a compatible edit retaining focus and state. |
| How to roll back? | E2 `rollback`: concurrent windows have distinct identities. Withdraw, cancel pending work and navigate to a fresh document with the previous approved single-script build. The opener stays expanded. Reusing the occupied global in place fails. |

Use trusted declarations for scope, key, exact version, provider, fallback
policy and independently reviewed pins. Imports alone cannot decide those
policies. Require both `react` and `react/jsx-runtime` 19.2.8 as strict
singletons without fallback. Resolve before execution; never authorize from
generated inventory. Check capped reads and SHA-256 for each demand's new
files and insert only those checked script bytes via Blob and SRI.

Missing or incompatible shares and corrupt startup bytes fail before
execution in the tested closures. Deferred failure leaves Card collapsed
but surfaces an unhandled webpack rejection. Withdrawal can fence later
activation, not undo insertion. Globals, shares and cached activation
(including D2 failure) can outlive UI retirement until document disposal.
No sandbox, general retry, live deployment rollback or CSP guarantee.

## Cost decision

[F2 loopback](browser-cost.md) matched [F1 static](economics.md) producer
gzip bodies. These are **different workloads**, not a speed comparison:

| Browser workload | Producer GETs / gzip bytes | Matched static control |
| --- | ---: | --- |
| D1 Card then Search | 3 / 4814 | Private label with shared React: 2 / 4193; B1 embedded provider: 2 / 4629 |
| C1 Card startup → expanded | 3 / 3205 → 4 / 3354 | B1 Card including detail: 1 / 2408 |

Private React is not an identity-preserving control. Reconsider splitting
only with a representative payload and measured savings. Discovery and
same-document repeat demand added no producer GETs; fresh documents
refetched producers but reused the host. Host, HTML and approval costs are
separate. Each of two prior F2 passes covered 28 documents and 168 resource
observations including 14 cached host hits, not 168 network GETs.

## Reproduce from the worktree root

Use Linux x64, mise Bun 1.4.2, the warm M2 lock mirror and M3 UI pins,
TypeScript 5.9.3, Biome 2.4.13, gzip 1.15 and Brotli 1.2.0. The runner
copies into private `/var/tmp` scratch; no install. For browser gates also
provide locked Playwright Core 1.63.0, `/usr/bin/chromium`, the M4 cache
and [private refresh archives](../refresh/README.md). F2 needs `unshare`,
user/network/PID namespaces and `ip` for isolated loopback.

```bash
set -e
gate=experiments/customer-workspace/federation/check.sh
bash -n "$gate"
for mode in inventory enhanced identity-build chunks-build provider-build economics; do
  bash "$gate" "$mode"
done
```

Browser replay **only when browser launches are cleared**, in the same shell:

```bash
export PYLONS_REFRESH_TARBALLS="${PYLONS_REFRESH_TARBALLS:?private absolute /var/tmp archive directory}"
for mode in identity chunks provider resources parity rollback browser-cost browser-cost; do
  bash "$gate" "$mode"
done
```

F3 relies on prior independent browser passes by mode; browser replay was
unavailable during the separate Observer crash storm. These gates exercise
distinct fixtures, not a combined runtime or clean-release qualification.
