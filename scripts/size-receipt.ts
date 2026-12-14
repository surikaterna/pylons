import assert from "node:assert/strict";
import { assertStandaloneCoreBudget } from "./size-budget.js";
import {
  baselineSizeVersion,
  expectedSizeGraph,
  expectedSizeRegistryVersion,
  expectedSizeVersion,
  installedPylons,
  measuredPackages,
  parseSizeVersion,
  type SizeProfile,
  type SizeTarget,
  type SizeVersion,
} from "./size-profile.js";

const coreExports = ["RuntimeConfigurationError", "createRuntime", "createVersionOwnership"];
const adapterExports = ["createBrowserLoader"];
const profileExports = {
  core: coreExports,
  checkedCore: [...coreExports, "parseResolvedPlan"],
  adapter: adapterExports,
  combined: [...coreExports, ...adapterExports],
  checkedCombined: [...coreExports, ...adapterExports, "parseResolvedPlan"],
  mf: ["createInstance"],
};
const publicImports = [
  { specifier: "@pylons/contracts", path: "node_modules/@pylons/contracts/dist/index.js" },
  { specifier: "@pylons/core", path: "node_modules/@pylons/core/dist/index.js" },
  { specifier: "@pylons/loader-mf/browser", path: "node_modules/@pylons/loader-mf/dist/browser.js" },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown, label: string) {
  assert(isRecord(value), `${label}: expected an object`);
  return value;
}

function keys(actual: readonly string[], expected: Iterable<string>, label: string) {
  assert.deepEqual([...actual].sort(), [...expected].sort(), `${label}: unexpected fields or entries`);
}

function fields(value: unknown, expected: readonly string[], label: string) {
  const result = record(value, label);
  keys(Object.keys(result), expected, label);
  return result;
}

function list(value: unknown, label: string): readonly unknown[] {
  assert(Array.isArray(value), `${label}: expected an array`);
  return value;
}

function strings(value: unknown, label: string) {
  const result = list(value, label).map((text) => {
    assert(typeof text === "string" && text.length > 0, `${label}: expected a nonempty string`);
    return text;
  });
  assert.equal(new Set(result).size, result.length, `${label}: duplicate entries`);
  return result;
}

function count(value: unknown, label: string, minimum: number) {
  assert(typeof value === "number" && Number.isSafeInteger(value) && value >= minimum, `${label}: invalid count`);
  return value;
}

function digest(value: unknown, label: string) {
  assert(typeof value === "string" && /^[a-f0-9]{64}$/.test(value), `${label}: invalid SHA-256`);
  return value;
}

function encoding(value: unknown, label: string) {
  const { bytes, sha256 } = fields(value, ["bytes", "sha256"], label);
  digest(sha256, `${label}.sha256`);
  return { bytes: count(bytes, `${label}.bytes`, 1) };
}

function inputGroup(path: string, graph: ReadonlySet<string>, label: string) {
  assert(
    /\.(?:[cm]?js|ts)$/.test(path) && !path.includes("\\") && !path.split("/").some((part) => !part || part === "." || part === ".."),
    `${label}: invalid input path`,
  );
  if (!path.startsWith("node_modules/")) return "entry/app";
  const group = path.match(/^node_modules\/(@[^/]+\/[^/]+|[^/]+)\//)?.[1];
  assert(group && graph.has(group), `${label}: unexpected input package`);
  return group;
}

function bundle(value: unknown, entry: string, expectedExports: readonly string[], graph: ReadonlySet<string>, label: string) {
  const { raw, gzip, brotli, inputs, groups, exports } = fields(value, ["raw", "gzip", "brotli", "inputs", "groups", "exports"], label);
  encoding(raw, `${label}.raw`);
  const closure = strings(inputs, `${label}.inputs`);
  const inputGroups = new Set(closure.map((path) => inputGroup(path, graph, `${label}.inputs`)));
  assert(closure.includes(entry) && inputGroups.size > 1, `${label}.inputs: missing entry or package inputs`);
  const attribution = record(groups, `${label}.groups`);
  keys(Object.keys(attribution), inputGroups, `${label}.groups`);
  // Elided inputs can contribute no bytes without implying empty output.
  for (const [group, bytes] of Object.entries(attribution)) count(bytes, `${label}.groups.${group}`, 0);
  keys(strings(exports, `${label}.exports`), expectedExports, `${label}.exports`);
  return { gzip: encoding(gzip, `${label}.gzip`), brotli: encoding(brotli, `${label}.brotli`) };
}

function verifyInstalled(value: unknown, graph: ReadonlySet<string>, localVersion: SizeVersion) {
  const label = "measurements.installed";
  const names = list(value, label).map((item) => {
    const { name, version, dependencies } = fields(item, ["name", "version", "dependencies"], label);
    assert(typeof name === "string" && graph.has(name) && version === expectedSizeVersion(name, localVersion), `${label}: unexpected package or version`);
    for (const [dependency, spec] of Object.entries(record(dependencies, `${label}.dependencies`))) {
      assert(graph.has(dependency) && typeof spec === "string" && spec.length > 0, `${label}.dependencies: invalid dependency`);
    }
    return name;
  });
  keys(names, graph, label);
}

function verifyArchives(value: unknown, graph: ReadonlySet<string>) {
  const { files, verified, consumerLockSha256, registryResolutions } = fields(
    value,
    ["files", "verified", "consumerLockSha256", "registryResolutions"],
    "packed",
  );
  digest(consumerLockSha256, "packed.consumerLockSha256");
  const fileList = list(files, "packed.files");
  const archives = new Map(
    fileList.map((item) => {
      const { name, bytes, sha256, code } = fields(item, ["name", "bytes", "sha256", "code"], "packed.files");
      assert(typeof name === "string", "packed.files: invalid archive name");
      return [
        name,
        { bytes: count(bytes, "packed.files.bytes", 1), sha256: digest(sha256, "packed.files.sha256"), code: count(code, "packed.files.code", 1) },
      ] as const;
    }),
  );
  keys([...archives.keys()], measuredPackages, "packed.files");
  assert.equal(fileList.length, archives.size, "packed.files: duplicate archive");
  const locals = installedPylons.map((name) => `@pylons/${name}`);
  const installed = list(verified, "packed.verified").map((item) => {
    const { name, path, verifiedMembers } = fields(item, ["name", "path", "verifiedMembers"], "packed.verified");
    assert(typeof name === "string", "packed.verified: invalid package name");
    const archive = archives.get(name.slice("@pylons/".length));
    assert(archive && path === `./tarballs/${archive.sha256}.tgz`, "packed.verified: unexpected archive path");
    count(verifiedMembers, "packed.verified.verifiedMembers", archive.code);
    return name;
  });
  keys(installed, locals, "packed.verified");
  const expectedResolutions = [...graph]
    .filter((name) => !locals.some((local) => local === name))
    .map((name) => `${name}@${expectedSizeRegistryVersion(name)}`);
  keys(strings(registryResolutions, "packed.registryResolutions"), expectedResolutions, "packed.registryResolutions");
  return archives;
}

function validateReceipt(value: unknown, { profile, version }: SizeTarget) {
  const { workspaceLockSha256, packed, measurements } = fields(value, ["workspaceLockSha256", "packed", "measurements"], "receipt");
  const { installed, imports, bundles, editor, remotes } = fields(measurements, ["installed", "imports", "bundles", "editor", "remotes"], "measurements");
  const graph = expectedSizeGraph(profile);
  const bunLockSha256 = digest(workspaceLockSha256, "workspaceLockSha256");
  const archives = verifyArchives(packed, graph);
  verifyInstalled(installed, graph, version);
  assert.deepEqual(imports, publicImports, "measurements.imports: unexpected public imports");
  const entries = fields(bundles, Object.keys(profileExports), "measurements.bundles");
  const check = (name: keyof typeof profileExports) => bundle(entries[name], `${name}.ts`, profileExports[name], graph, `measurements.bundles.${name}`);
  const core = check("core");
  const checkedCore = check("checkedCore");
  for (const name of ["adapter", "combined", "checkedCombined", "mf"] as const) check(name);
  bundle(editor, "examples/host-plugin-quickstart/editor.ts", [], graph, "measurements.editor");
  const { slugify, titleCase } = fields(remotes, ["slugify", "titleCase"], "measurements.remotes");
  encoding(slugify, "measurements.remotes.slugify");
  encoding(titleCase, "measurements.remotes.titleCase");
  return { sizes: { core, checkedCore }, bunLockSha256, archives };
}

export function reportSizeRepeats(
  context: { side: "before" | "after"; revision: string; profile: SizeProfile; version?: SizeVersion },
  repeats: readonly [string, string],
  report: (record: unknown) => void,
) {
  const [first, second] = repeats;
  assert.equal(first, second, `${context.side}: independent build measurements diverged`);
  const version = parseSizeVersion(context.profile, context.version ?? baselineSizeVersion);
  // Byte equality lets one schema check cover both receipts without redoing the worker's build checks.
  const receipt: unknown = JSON.parse(first);
  const { sizes, bunLockSha256, archives } = validateReceipt(receipt, { profile: context.profile, version });
  const sha256 = new Bun.CryptoHasher("sha256").update(first).digest("hex");
  for (const attempt of [1, 2]) {
    report({ ...context, version, attempt, sha256, ...sizes });
  }
  report({ ...context, version, matchingBuilds: 2, receipt });
  if (context.profile === "candidate") assertStandaloneCoreBudget(sizes);
  return { bunLockSha256, archives, receiptSha256: [sha256, sha256] as const };
}
