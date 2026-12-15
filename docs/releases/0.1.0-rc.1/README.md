# Pylons 0.1.0-rc.1

[GitHub Actions run 49406102521](https://github.com/surikaterna/pylons/actions/runs/49406102521)
published RC1 from `c30eb46cef9e5e2599e18ddb992007decc04ebf3` using npm
trusted publishing (OIDC). All four packages shipped under `rc`; `latest`
remained at `0.1.0-rc.0` at publication. Neither candidate is a stable release.
The [registry quickstart](../../../examples/npm-consumer/README.md) pins RC1.

RC1 ships the same four ESM packages as [RC0](../0.1.0-rc.0/README.md)
with canonical repository metadata for npm provenance. Core, HTTP source and
the MF loader depend on exactly `@pylons/contracts@0.1.0-rc.1`. No runtime or
declaration changes were intended.

## Release bookkeeping

The patch Changeset `pylons-rc1-repository` records the metadata change.
RC1 already includes the explicit version and sibling dependency updates.
Archiving this entry is pending separate automation work. Before future
Changesets versioning, archive it without applying another bump. Do not run
`changeset version` or create a version PR for this cutover.
