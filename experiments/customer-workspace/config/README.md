# Customer configuration — M6 (private, armada-62r3d.7)

Run `bash experiments/customer-workspace/config/check.sh all` for policy,
runtime, lifecycle and the two-round benchmark below. `benchmark` alone
includes static checks and policy but skips the runtime and lifecycle proofs.

Run `bash experiments/customer-workspace/config/check.sh policy` from the worktree.
The gate copies pinned tools and sources into private `/var/tmp` scratch, checks
whitespace, Biome and strict TypeScript, then runs the policy assertions there.
M2 reads handler source as syntax, not executable imports. The proof adds the
plugin's JSON schema to the extracted definition and reparses with RC2 Contracts.
RC2 checks definition data; the Customer reader checks schema semantics.

Only this closed draft-07 shape, including the listed array order, is supported.
Bounds are positive safe integers. No references, defaults or extra keywords.
Inputs are ordinary decoded JSON objects, not hostile JS proxies or raw JSON text.
Partial edits retain omitted values; an empty patch is a no-op, not a reset.
Each host validates complete defaults and every patch before merging, and checks
the effective snapshot before committing. Personal workspace edits sit below the
authorized user's limit; managed edits belong only to its admin.

Actor IDs stand for identities already authenticated by the host. These are
in-memory examples, not authentication, persistence, production delivery, UI,
latency evidence or a general schema validator. No package changes.

## Records runtime

`bash experiments/customer-workspace/config/check.sh runtime` includes the
policy gate and runs two live RC2 coordinators in one Bun process. Scratch
maps Core and M2's Contracts imports to the same source entry as the reader.
Both coordinators share one version owner, not configuration state.

Each publish reads the effective policy snapshot into a private v2 sideband.
One fresh opaque UUID ties it to the v3 inventory and provenance. The public
definition stays intact; only `records` is selected. The host checks the
parsed definition and exact operator binding before apply. Admission and
loading recheck the binding. The pinned digest covers the M2 `records.ts`
source in this trusted scratch fixture, not a packaged or remote bundle.

Opening `details` demands the guarded provider. Each activation closes over
its own validated values: personal truncation returns `Ad`, managed initials
return `A`. A masked workspace edit moves only the desired revision. Raising
the user limit returns `Ada` after one replacement on the same generation,
without loading again. Assertions cover actual results, revisions, metadata,
diagnostics, rejection before apply and cleanup.

## Replacement lifecycle

`bash experiments/customer-workspace/config/check.sh lifecycle` includes both
earlier gates. A harness-only callback holds a replacement, returns failure or
acknowledges the prior revision. No fault controls enter the schema or plan.
During the hold the prior ready snapshot remains visible, but metadata disappears
and direct invocation and demand fail. Release serves `Ada` on the same instance.

Apply success means plan acceptance, not provider readiness. Failure and stale
acknowledgement each withdraw and clean up once, leaving the old applied revision
against the new desired revision. A corrected plan waits for fresh demand.
Changing `nameStyle` instead requires restart even after reapply: explicitly
shut down and create a fresh runtime to serve initials. Generation IDs are local
to each coordinator. Managed reads continue across these transitions. The gate
compares complete public records, observer events, diagnostics and host errors
against expected shapes without sideband data.

## Author and host work

1. **Plugin author:** supply `customer.schema.json`, keep the closed reader
   and `CustomerConfig` in `validate.ts` aligned, and implement activation,
   formatting and replacement in `configured.ts`. M2's handler stays unchanged.
   The schema is attached in `plan.ts`, not inferred by M2. A new field needs
   explicit reader, behavior and negative-test work; there is no codegen.
2. **Host:** choose defaults, layer order, allowed actors and editable keys
   in `hosts.ts`. Authenticate before `edit`, then publish `read()` through
   the host's revision, binding and admission checks. Observe readiness and
   applied revision before relying on changes. A successful edit is not a
   transactional commit across hosts or a guarantee of application.

**Decision:** keep this as an opt-in Customer adapter and host policy, not
a Core feature. Hot limits work without reloading; style changes need an
explicit restart. The two hosts can disagree on policy without forking
the handler, but must maintain their own authorization and recovery paths.
**Rollback:** shut down configured instances, discard in-memory layers and
return to M2's original definition, plan and records factory together. An
empty patch neither clears an override nor rolls back a failed replacement.

## Byte receipt

From `45529c6337922f46db85486f197a54847a2ea5e0` plus this private directory.
Bun 1.4.2 builds minified browser ESM with production `NODE_ENV`. Each round
measures raw bytes, gzip 1.15 `-n -9 -c` and Brotli 1.2.0 `-q 11 -c` from
stdin. `benchmark.ts` prints full input lists and SHA-256 per encoding after
checking both rounds match, each JS closure is exact and no imports remain.

| Profile | Raw | Gzip | Brotli |
| --- | ---: | ---: | ---: |
| Guarded records | 2712 | 1152 | 1014 |
| Configured records | 4808 | 1861 | 1649 |
| Increase over guarded | 2096 | 709 | 635 |
| Configured + both host editors | 5517 | 2127 | 1899 |
| Increase over configured | 709 | 266 | 250 |
| Public schema JSON alone (file bytes) | 317 | 210 | 164 |

All three include M2 `records`, runtime `adapter` and `guards`, and Contracts
`snapshot`. `baseline.ts` wires the unchanged provider. `configured.ts` is
the factory loaded by the runtime proof and includes `validate.ts` even
without editing. `editing.ts` adds `hosts.ts` in the same bundle, sharing
the reader. Separate host/plugin deployments may duplicate it. The schema
is supplied as data, not bundled; its standalone compression does not
predict the marginal size of a serialized definition.

These are source closure comparisons, not mandatory Core costs, MF artifacts,
browser execution or network measurements. They exclude Core, plan assembly,
the compiler, loader, fault harness, tests and private sideband fixtures.
The lifecycle gate executes in Bun; M2's Chromium regression covers only
the original unconfigured path.
