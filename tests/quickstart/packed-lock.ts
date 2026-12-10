import assert from "node:assert/strict";

type Dependencies = Readonly<Record<string, string>>;
type RegistryEntry = readonly [string, "", Record<string, unknown>, string];
type TarEntry = readonly [string, { dependencies?: Dependencies }, string];
export type PackedTarball = { version: string; path: string; manifest: unknown; integrity: string };

function record(value: unknown, label: string): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value), `Expected ${label} object`);
  return Object.fromEntries(Object.entries(value));
}

function dependencies(value: unknown): Dependencies {
  if (value === undefined) return {};
  return Object.fromEntries(
    Object.entries(record(value, "dependencies")).map(([name, range]) => {
      assert.ok(typeof range === "string", `Expected range for ${name}`);
      return [name, range];
    }),
  );
}

function registryEntry(source: Record<string, unknown>, key: string, name: string, range: string): RegistryEntry {
  const entry: unknown = source[key];
  assert.ok(Array.isArray(entry) && entry.length === 4, `Missing registry lock record for ${key}`);
  const [resolution, registry, metadata, integrity]: unknown[] = entry;
  assert.ok(typeof resolution === "string" && resolution.startsWith(`${name}@`) && registry === "", `Unsupported source for ${key}`);
  const version = resolution.slice(name.length + 1);
  assert.ok(Bun.semver.satisfies(version, range), `Lock resolved ${key} to ${version}; expected ${range}`);
  assert.ok(typeof integrity === "string" && /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity), `Missing SHA-512 integrity for ${key}`);
  return [resolution, registry, record(metadata, key), integrity];
}

function resolveEdge(source: Record<string, unknown>, owner: string, name: string): string {
  // Bun's nested lock keys list ancestor packages, including scoped names as single segments.
  for (let parent = owner; parent; parent = parent.replace(/(?:^|\/)(?:@[^/]+\/)?[^/]+$/, "")) {
    const key = `${parent}/${name}`;
    if (Object.hasOwn(source, key)) return key;
  }
  return name;
}

function requiredPeers(metadata: Record<string, unknown>) {
  const optional: unknown = metadata.optionalPeers;
  const peers = Object.keys(dependencies(metadata.peerDependencies));
  return peers.filter((name) => !Array.isArray(optional) || !optional.includes(name));
}

function packedEntry(name: string, tarball: PackedTarball): TarEntry {
  const manifest = record(tarball.manifest, name);
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, tarball.version);
  assert.equal(manifest.optionalDependencies, undefined, `Unsupported optional tarball edges in ${name}`);
  assert.equal(manifest.peerDependencies, undefined, `Unsupported peer tarball edges in ${name}`);
  const edges = dependencies(manifest.dependencies);
  return [`${name}@${tarball.path}`, Object.keys(edges).length ? { dependencies: edges } : {}, tarball.integrity];
}

export function consumerLock(
  workspaceLock: unknown,
  registryRoots: Dependencies,
  devRoots: Dependencies,
  tarballs: Readonly<Record<string, PackedTarball>>,
  consumerName = "packed-title-editor",
) {
  const lock = record(workspaceLock, "workspace lock");
  assert.equal(lock.lockfileVersion, 2);
  assert.equal(lock.configVersion, 1);
  const source = record(lock.packages, "workspace packages");
  const packages = new Map<string, RegistryEntry | TarEntry>();
  const seen = new Set<string>();

  function include(owner: string, name: string, range: string) {
    const local = Object.hasOwn(tarballs, name) ? tarballs[name] : undefined;
    if (local) {
      assert.ok(Bun.semver.satisfies(local.version, range), `Packed ${name} does not satisfy ${range}`);
      return;
    }
    const key = resolveEdge(source, owner, name);
    const entry = registryEntry(source, key, name, range);
    if (seen.has(key)) return;
    seen.add(key);
    packages.set(key, entry);
    const metadata = entry[2];
    assert.deepEqual(requiredPeers(metadata), [], `Unsupported required registry peers in ${key}`);
    const edges = { ...dependencies(metadata.dependencies), ...dependencies(metadata.optionalDependencies) };
    for (const [child, childRange] of Object.entries(edges)) include(key, child, childRange);
  }

  for (const [name, tarball] of Object.entries(tarballs)) {
    const entry = packedEntry(name, tarball);
    packages.set(name, entry);
    for (const [child, range] of Object.entries(entry[1].dependencies ?? {})) include(name, child, range);
  }
  for (const [name, range] of Object.entries({ ...registryRoots, ...devRoots })) include("", name, range);
  const manifest = {
    name: consumerName,
    dependencies: { ...registryRoots, ...Object.fromEntries(Object.entries(tarballs).map(([name, tarball]) => [name, tarball.path])) },
    ...(Object.keys(devRoots).length ? { devDependencies: devRoots } : {}),
  };
  const contracts = tarballs["@pylons/contracts"];
  assert.ok(contracts, "Expected packed Contracts override");
  const overrides = { "@pylons/contracts": contracts.path };
  const registryResolutions = [...packages.values()].flatMap((entry) => (entry.length === 4 ? [entry[0]] : []));
  return {
    manifest: { ...manifest, private: true, type: "module", overrides },
    lock: { lockfileVersion: 2, configVersion: 1, workspaces: { "": manifest }, overrides, packages: Object.fromEntries(packages) },
    registryResolutions,
  };
}
