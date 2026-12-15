# Run a Pylons host from npm

This command-line sample pins Contracts and Core to **0.1.0-rc.1**, a
[prerelease](../../docs/releases/0.1.0-rc.1/README.md), not a stable release.
RC1 shipped under `rc` while `latest` still pointed to RC0.
You need a POSIX shell, installed Bun **1.4.2**, and access
to the public npm registry. Nothing else needs to be built or running.

Save [`host.ts`](host.ts) in your current directory (or start in this example
directory in a source checkout). Then run:

```sh
(
  set -eu
  test "$(bun --version)" = 1.4.2
  pilot=$(mktemp -d)
  cp ./host.ts "$pilot/"
  cd "$pilot"
  printf '%s\n' '{"private":true,"type":"module"}' > package.json
  bun add --exact --ignore-scripts --cache-dir ./registry-cache \
    --registry https://registry.npmjs.org \
    @pylons/contracts@0.1.0-rc.1 @pylons/core@0.1.0-rc.1
  bun run ./host.ts
  printf 'Sample files and lockfile: %s\n' "$pilot"
)
```

The new directory is independent of the source checkout. Both dependencies
are exact registry versions; there are no workspaces, tarballs or overrides.
Keep `bun.lock` if you want to repeat the install with `bun install --frozen-lockfile`.
You can delete the printed sample directory when finished.

The last line from the host should read:

```text
PASS: plan applied without loading; title action ran; revocation cancelled pending work and blocked new work.
```

## What the host checks

1. The host chooses one embedded fixture for this route and checks its
   provenance before applying the **exact** object returned by
   `parseResolvedPlan`. Applying alone never calls the loader.
2. The host rejects a caller without the local grant before requesting any
   executable work. For a granted caller, it explicitly demands the capability,
   rechecks the grant, then invokes it through Core. The admission policy and
   loader only accept the selected fixture binding.
3. While a call is pending, the host withdraws the grant and calls `revoke()`.
   The pending call sees cancellation, its late result is rejected, and Core
   rejects another invocation. The fixture is cleaned up once.

The route, caller grants and local factory are fixtures, not a production
authentication scheme or an integrity verifier. No code is fetched at runtime;
the `.invalid` locator is deliberately non-routable. The plan's authorization
ID is not a caller credential, and parsing does not establish trust. A real host
must establish caller authority, constrain plan sources and executable loading,
recheck authorization across async boundaries, and revoke when authority is
withdrawn. Core fences results and signals cancellation; it cannot force a
provider to stop or undo side effects.

For next steps, see [host-owned acquisition](../../docs/explicit-plan-lifetime.md)
and the optional [HTTP metadata](../../docs/source-http.md) and
[Module Federation loader](../../docs/loader-mf.md) guides. The
[source demo](../../docs/demo.md) is a separate contributor workflow, not a
prerequisite for running this sample.
