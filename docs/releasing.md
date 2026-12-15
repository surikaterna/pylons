# Qualifying and publishing Pylons RC packages

**Packages** (`.github/workflows/release.yml`) defaults to qualification only.
It does not configure npm trust, change versions, create releases or promote
stable tags. RC0 and RC1 have already shipped and are immutable. A green
check is not authorization to merge or publish.

## Preparing the next version PR

The RC1 metadata [Changeset](releases/0.1.0-rc.1/pylons-rc1-repository.md)
is now archived, not pending. This supersedes the earlier archiving reminder
in the RC1 notes. Never reapply it. For a new publishable change, include a
uniquely named `.changeset/*.md` in the reviewed change PR, with a summary
and the appropriate bump for the affected public package(s). Do not choose
a version, edit generated pins by hand, or exit `rc` prerelease mode.

On canonical `develop` pushes only, **Version packages** (`version.yml`)
checks out full history and installs with verified Bun 1.4.2 and a frozen
lock without install scripts. Only its version job has contents and PR write
access. Keep GitHub Actions PR creation enabled. The pinned Changesets action
ignores entries already listed in `.changeset/pre.json`; with no new release
entries it does not open a PR. Otherwise it runs `bun run version:packages`
and creates or refreshes `changeset-release/develop` against `develop`.
That branch can be force-updated; review the final diff and SHA again after
each refresh. Never follow generic bot suggestions to exit pre mode or
publish directly. This job has no OIDC, publication, tagging, GitHub release
or automatic merge step.

Review the fixed group together: four manifests and changelogs, three exact
Contracts edges, `bun.lock`, `scripts/candidate-version.ts` and the consumed
IDs in `pre.json`. Keep the consumed Markdown files while in pre mode.
The same transaction updates the four package README release claims and
three Contracts pins. Check those claims in the **packed** READMEs;
block merge on stale claims. Historical onboarding pins are separate.
If `GITHUB_TOKEN` suppresses PR CI, a maintainer must review the head and
manually re-trigger PR checks (for example, close and reopen the PR as a
human). Confirm Packages and the host probe ran successfully on that exact
head before human merge. Never bypass missing checks or substitute a publish
dispatch. Merge alone does not publish.

## Rehearsal and approval

- PRs into `develop` rehearse on the exact PR head with its checked-in
  candidate pin. They run the full qualification, including the exact retained
  archives, but never upload them. Do not use a privileged PR trigger.
- Only `workflow_dispatch` on canonical `surikaterna/pylons` `develop` can
  upload. Enter the four exact scoped `name@version` pairs from the reviewed
  release in `approved_versions`. GitHub supplies the immutable event SHA;
  qualification and publication use that commit, not a later branch tip.
  Leave the boolean `publish` input **false** to qualify and upload only.
  The publication tag is fixed at `rc`.
- Qualification uses `contents: read` with checkout credentials disabled and
  no OIDC permission. Work is serialized per ref without cancelling an
  in-progress run.

Historical RC1 input format only, **not** approval for a new dispatch:

```text
@pylons/contracts@0.1.0-rc.1 @pylons/core@0.1.0-rc.1 @pylons/source-http@0.1.0-rc.1 @pylons/loader-mf@0.1.0-rc.1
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

From a clean disposable checkout of the candidate, use the same launcher.
It provisions the checksum-pinned tools and fresh isolated caches.
Set `versions` to the four reviewed version pairs before running:

```sh
set -eu
sha=$(git rev-parse --verify HEAD)
parent=$(mktemp -d /var/tmp/pylons-rc-artifact.XXXXXXXX)
sh scripts/ci/rc-release.sh workflow_dispatch refs/heads/develop \
  "$sha" "$versions" "$parent/release"
```

This command performs no upload. For PR rehearsal use the PR head checkout,
pass `pull_request develop` and an empty fourth argument (`""`). Only PR
rehearsal derives the version set; dispatch requires independent approval.
Record both strict-size repeat receipts and compare all four retained tarball
hashes with the independently approved bytes. Matching package versions are
not evidence of matching bytes.

## Verify a hosted artifact by ID

A successful approved dispatch uploads one seven-day
`checked-packages-<run-id>-<attempt>` artifact: four `tarballs/*.tgz`,
`SHA256SUMS`, `SHA512SUMS` and `release-manifest.json`. The run summary records
the release manifest digest, artifact ID and service ZIP digest independently
of those files. Verify a successful dispatch on `develop`, then copy
`run`, `attempt`, `sha` (the event SHA), `id`, `manifest_sha` and `zip_sha`
from the reviewed run record and summary. Use an authenticated `gh` session
with read access; fetch the artifact by **ID**, not by name or from the latest
run. From a clean checkout of `sha` with pinned Bun on `PATH`:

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
version=${REVIEWED_RC_VERSION:?set the independently reviewed exact RC version}
diff -u - "$work/members.sorted" <<MEMBERS
SHA256SUMS
SHA512SUMS
release-manifest.json
tarballs/pylons-contracts-$version.tgz
tarballs/pylons-core-$version.tgz
tarballs/pylons-loader-mf-$version.tgz
tarballs/pylons-source-http-$version.tgz
MEMBERS
unzip -q "$work/artifact.zip" -d "$work/release"
bun scripts/ci/rc-release-artifacts.ts "$work/release" "$manifest_sha" \
  "$sha" 67c049155399370af1012ecbb38b2c57e80ccc30
```

Check the full receipt records and the packed manifest names/versions in the
exact-archive gate logs. An expired artifact, digest mismatch, or different
source requires fresh review; never replace the approved bytes by repacking.

## Deliberate differences from Redemeine

Pylons uses `develop` and Bun rather than pnpm, and only publishes to `rc`,
not Redemeine's `pre` or a stable channel. There is no tag selector or
versioning job in `release.yml`, and the publisher does not install workspace dependencies,
build, run hooks or repack.

## Owner prerequisites for a future publication

**Do not configure npm trust or dispatch with `publish: true` for RC0.**
`0.1.0-rc.0` is already published and its packed metadata lacks the required
repository URL. Its version, bytes and tags are not to be repaired in place.
Never republish RC1 either. Approval must match the reviewed candidate pin
across all four packages. Manifests must specify `git+https://github.com/surikaterna/pylons.git` with the
corresponding package directory and exact sibling edges. Qualify and
independently audit the new tree and archives before requesting separate owner
approval to publish. The [RC1 notes](releases/0.1.0-rc.1/README.md) explain
why its metadata Changeset must not be used to bump versions again.

Before relying on trust, the owner must protect `develop`
against unreviewed changes, including changes to these workflows and their
scripts. Verify those protections in GitHub; if they are unavailable, leave
trust off.

npm Trusted Publishing is **not configured by this change**. Only after
separate authorization and verification of the GitHub settings, configure all
four existing packages for GitHub Actions, repository **`surikaterna/pylons`**,
workflow **`release.yml`**, direct publish allowed. Leave the npm environment
field **blank**, as in Redemeine, and do not add a token fallback. With no
GitHub environment on the job, there is no independent environment gate or
ref enforcement from the npm trust configuration. Protecting `develop`
alone is not sufficient: the workflow guards only apply to copies that
retain them. Verify that only people trusted to publish can change and run a
matching `release.yml` on **any ref** of the canonical repository. If that
cannot be verified, leave trust off.

Use a fresh manual dispatch on `develop` with the exact reviewed version
pairs, and explicitly select `publish: true`.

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
reviewed recovery or new RC with a fresh dispatch.
