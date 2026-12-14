# Pylons 0.1.0-rc.1 preparation

RC1 prepares the same four ESM packages as [RC0](../0.1.0-rc.0/README.md)
with canonical repository metadata for npm provenance. Core, HTTP source and
the MF loader depend on exactly `@pylons/contracts@0.1.0-rc.1`. No runtime or
declaration changes are intended. RC0 remains the public install target; RC1
preparation does not authorize or establish publication.

Qualify the exact candidate SHA using the [release launcher](../../releasing.md),
then review the retained archives. Verify the actual packed manifests with
the publisher's nonwriting checks and compare the emitted JavaScript and
declarations with the audited RC0 archives. Do not repair or republish RC0.

The [patch Changeset](../../../.changeset/pylons-rc1-repository.md) records
the publishable metadata delta. The version and sibling-edge updates are
already applied explicitly in RC1. Do not run `changeset version` or create a
version PR for this cutover. Before any future Changesets versioning, consume
this entry as already applied (remove it from the pending inventory without
applying a bump; these notes preserve the release record).
