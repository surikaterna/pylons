# Qualifying and publishing Pylons RC packages

**Packages** (`.github/workflows/release.yml`) defaults to qualification only.
It does not configure npm trust, change versions, create releases or promote
stable tags. The publisher is wired for a future approved RC; **RC0 is
immutable and cannot use it**. A green check is not authorization to merge or
publish. This guide is not evidence of a successful hosted publish.

## Rehearsal and approval

- PRs into `develop` rehearse on the exact PR head with the fixed RC version
  set below. They run the full qualification, including the exact retained
  archives, but never upload them. Do not use a privileged PR trigger.
- Only `workflow_dispatch` on canonical `surikaterna/pylons` `develop` can upload. Before dispatch, confirm
  independent approval of the **full** current `develop` SHA and all four
  scoped `name@version` pairs from that exact tree. Supply both inputs:
  `approved_sha` and `approved_versions`. The event SHA, approved SHA and clean
  checkout HEAD must match; no short SHAs, moving refs, tags, or stale approval.
  If `develop` moves before dispatch, stop and get a new approval. Keep the
  boolean `publish` input **false** for qualification only.
- Qualification uses `contents: read` with checkout credentials disabled and
  no OIDC permission. Work is serialized per ref without cancelling an
  in-progress run.

```text
@pylons/contracts@0.1.0-rc.0 @pylons/core@0.1.0-rc.0 @pylons/source-http@0.1.0-rc.0 @pylons/loader-mf@0.1.0-rc.0
```

The preflight rejects missing, repeated, or unexpected names/versions and
checks the source manifests and exact sibling edges before build or pack.
Use pinned Bun **1.4.2**, not a fallback runtime. The workflow retains the
strict size builds under `umask 022` in a fresh directory outside the
checkout and scratch, records the manifest SHA-256 separately, and uses the
same four archives for every [exact verifier](validation.md#verify-existing-release-archives)
and the packed editor in a loopback-only namespace with a private writable
registry cache copy. Missing input fails; there is no repack fallback.
The final check revalidates the manifest against its retention-time SHA-256,
the exact source commit/tree/lock, historical baseline, size repeat pairs,
lengths, SHA-256 and SHA-512 SRI.

During networked preparation, the launcher and host probe install the four
exact Module Federation 2.9.0 packages serially (error-codes, SDK, runtime-core,
then runtime), each in a fresh project without scripts. Bun 1.4.2 writes
registry manifests asynchronously; a successful lockfile-only resolution
does not guarantee they reached disk. The warmup starts with a separate cold
cache so each new manifest is followed by a real tarball download and install.
It requires one additional nonempty Bun manifest file per step and copies only
those manifest files into the frozen-lock cache. A separate lockless install
declaring only the runtime and SDK roots checks a copy of that merged seed
with a fresh HOME/XDG and isolated loopback. Missing metadata, tarballs or
incorrect versions fail the preflight; qualification still runs the full
packed verification.

The workflow uses `ubuntu-22.04` with an explicit host preflight, not
`ubuntu-latest`. GitHub [plans to retire this image on April 17, 2027](https://github.com/actions/runner-images/issues/14254).
Before replacing it, separately prove namespace/bind support and native
`/usr/bin/chromium` using the host probe and repeat full qualification. Do not
weaken the gates or substitute a browser to get a green run.
Both launchers allow up to 45 seconds for hosted Chromium startup; the page
check and overall qualification timeouts are unchanged.

### Local rehearsal of the approved path

From a clean disposable checkout of the full reviewed SHA, use the same
launcher. It provisions the checksum-pinned tools and fresh isolated caches.
Set `sha` and `versions` to the approved inputs before running:

```sh
set -eu
parent=$(mktemp -d /var/tmp/pylons-rc-artifact.XXXXXXXX)
sh scripts/ci/rc-release.sh workflow_dispatch refs/heads/develop \
  "$sha" "$sha" "$versions" "$parent/release"
```

This command performs no upload. For PR rehearsal pass `pull_request develop`
and an empty approved SHA instead. Record both strict-size repeat receipts
and compare all four retained tarball hashes with the independently approved
bytes. Matching package versions are not evidence of matching bytes.

## Verify a hosted artifact by ID

A successful approved dispatch uploads one seven-day
`checked-packages-<run-id>-<attempt>` artifact: four `tarballs/*.tgz`,
`SHA256SUMS`, `SHA512SUMS` and `release-manifest.json`. The run summary records
the release manifest digest, artifact ID and service ZIP digest independently
of those files. Verify a successful dispatch on `develop` for the expected
approved SHA and run attempt, then copy `run`, `attempt`, `sha`, `id`,
`manifest_sha` and `zip_sha` from the reviewed run record and summary. Use an
authenticated `gh` session with read access; fetch the artifact by **ID**, not
by name or from the latest run. From a clean checkout of `sha` with pinned Bun
on `PATH`:

```sh
set -eu
repo=surikaterna/pylons
work=$(mktemp -d /var/tmp/pylons-rc-download.XXXXXXXX)
gh api "repos/$repo/actions/runs/$run/attempts/$attempt" |
  jq -e --arg sha "$sha" '.event == "workflow_dispatch" and .head_branch == "develop"
    and .head_sha == $sha and .conclusion == "success"'
gh api "repos/$repo/actions/artifacts/$id" |
  jq -e --arg run "$run" --arg name "checked-packages-$run-$attempt" --arg digest "sha256:$zip_sha" \
    '.workflow_run.id == ($run | tonumber) and .name == $name
      and .expired == false and .digest == $digest'
gh api "repos/$repo/actions/artifacts/$id/zip" > "$work/artifact.zip"
printf '%s  %s\n' "$zip_sha" "$work/artifact.zip" | sha256sum --check
zipinfo -1 "$work/artifact.zip" > "$work/members"
LC_ALL=C sort "$work/members" > "$work/members.sorted"
diff -u - "$work/members.sorted" <<'MEMBERS'
SHA256SUMS
SHA512SUMS
release-manifest.json
tarballs/pylons-contracts-0.1.0-rc.0.tgz
tarballs/pylons-core-0.1.0-rc.0.tgz
tarballs/pylons-loader-mf-0.1.0-rc.0.tgz
tarballs/pylons-source-http-0.1.0-rc.0.tgz
MEMBERS
unzip -q "$work/artifact.zip" -d "$work/release"
bun scripts/ci/rc-release-artifacts.ts "$work/release" "$manifest_sha" \
  "$sha" 67c049155399370af1012ecbb38b2c57e80ccc30
```

Check the full receipt records and the packed manifest names/versions in the
exact-archive gate logs. An expired artifact, digest mismatch, or different
source requires fresh review; never replace the approved bytes by repacking.

## Deliberate differences from Redemeine

Pylons uses `develop`, also requires `approved_sha`, uses Bun rather than pnpm,
and only publishes to `rc`, not Redemeine's `pre` or a stable channel. There
is no tag selector or versioning job, and the publisher does not install
workspace dependencies, build, run hooks or repack.

## Owner prerequisites for a future publication

**Do not configure npm trust or dispatch with `publish: true` for RC0.**
`0.1.0-rc.0` is already published and its packed metadata lacks the required
repository URL. Its version, bytes and tags are not to be repaired in place.
The current source approval policy is intentionally RC0-only. In a separate
owner-authorized change, approve a fresh RC version across all four packages,
update the qualification policy and exact sibling edges, and add and review
the packed repository URL `git+https://github.com/surikaterna/pylons.git`.
Requalify and audit the new tree and archives before authorizing a publish.

Live `develop` is unprotected. Before enabling trust, the owner must protect
it against unreviewed changes (including to this workflow and its scripts),
and create a **protected** GitHub environment named **`npm-rc`**. Set its
deployment policy to allow only the `develop` branch (no tags), require
independent reviewers, prevent self-review and disallow administrator bypass.
Verify these controls in GitHub; naming the environment in YAML does not
configure protections. If those controls are unavailable, leave trust off.

npm Trusted Publishing is **not configured by this change**. Only after
separate authorization and verification of the GitHub settings, configure all
four existing packages for GitHub Actions, repository **`surikaterna/pylons`**,
workflow **`release.yml`**, environment **`npm-rc`**, direct publish allowed.
Do not leave the environment blank or add a token fallback. Use a fresh
manual dispatch on `develop`, with the independently approved full SHA and
exact version pairs, and explicitly select `publish: true`. The environment
reviewer must compare the approved SHA, versions and qualified artifact
identity with the run before authorizing the job.

The publish job alone grants `id-token: write` (with contents/actions read).
It takes the artifact ID, ZIP digest and manifest digest from successful
qualification in the same run and attempt. The download checks those against
GitHub metadata and the ZIP and validates the retained files before npm runs.
The GitHub read token is passed only to the download step and never to the
ZIP's signed URL or to npm. Bun **1.4.2**, Node **26.13.0** and npm
**11.21.0** are verified by full archive digest before execution. npm receives
only the verified retained tarballs, fixed `rc` tag, provenance, ignored
scripts, isolated blank npm configuration and job OIDC credentials. The
publisher checks all four packed manifests and registry version absences
before the first write.

### Recovery

Do not rerun a publication job or retry a failed write. Writes are sequential,
not atomic; a failure stops the batch and may leave an attempted version
published even when npm did not confirm it. Use the batch's confirmed,
uncertain and unattempted lists (or treat a cancelled/timed-out job as
uncertain), the run summary and independent read-only registry checks.
Reconcile all four versions, `rc` tags, tarball integrity and provenance
before deciding what to do. Do not republish, unpublish, retag, promote, or
resume a partial batch automatically. Escalate to the owner for a separately
reviewed recovery or new RC with a fresh approved SHA and dispatch.
