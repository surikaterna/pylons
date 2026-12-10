import { expect, test } from "bun:test";
import { assertPluginSize, assertStandaloneCoreBudget } from "../scripts/size-budget.js";
import { reportSizeRepeats } from "../scripts/size-receipt.js";

function compressed(gzip: number, brotli: number) {
  return { gzip: { bytes: gzip }, brotli: { bytes: brotli } };
}

const belowLimit = compressed(10_239, 10_239);
const passingMax = { core: belowLimit, checkedCore: compressed(11_775, 10_751) };
const boundaries = [
  ["core", "gzip", 10_240],
  ["core", "brotli", 10_240],
  ["checkedCore", "gzip", 11_776],
  ["checkedCore", "brotli", 10_752],
] as const;

test("accepts all four standalone Core encodings at their passing maxima", () => {
  expect(() => assertStandaloneCoreBudget(passingMax)).not.toThrow();
});

for (const [profile, encoding, limit] of boundaries) {
  const fits = compressed(10_000, 10_000);
  test.each([limit - 1, limit, limit + 1])(`${profile}.${encoding} boundary at %i bytes`, (bytes) => {
    const bundles = { core: fits, checkedCore: fits, [profile]: { ...fits, [encoding]: { bytes } } };
    const check = () => assertStandaloneCoreBudget(bundles);
    if (bytes < limit) expect(check).not.toThrow();
    else expect(check).toThrow(`${profile}.${encoding}: ${bytes} bytes; required < ${limit} bytes`);
  });
}

test("the separate raw plugin cap permits exactly 16,384 bytes", () => {
  expect(() => assertPluginSize("title-case", 16_384)).not.toThrow();
  expect(() => assertPluginSize("title-case", 16_385)).toThrow("title-case");
});

const candidate = { side: "after", revision: "candidate-revision", profile: "candidate" } as const;
const sha256 = "a".repeat(64);
const abi = ["RuntimeConfigurationError", "createRuntime", "createVersionOwnership"];
const adapter = "createBrowserLoader";
const parser = "parseResolvedPlan";
const locals = ["contracts", "core", "loader-mf"];
const vendors = ["runtime", "runtime-core", "error-codes", "sdk"].map((name) => `@module-federation/${name}`);

function measured(bytes: number) {
  return { bytes, sha256 };
}

function bundle(entry: string, exports: string[], gzip = 10_239, brotli = 10_239) {
  return {
    raw: measured(30_000),
    gzip: measured(gzip),
    brotli: measured(brotli),
    inputs: [entry, "node_modules/@pylons/core/dist/index.js"],
    groups: { "entry/app": 0, "@pylons/core": 29_000 },
    exports,
  };
}

function receipt(gzip = 10_239, brotli = 10_239, historical = false) {
  const registry = historical ? [...vendors, "zod"] : vendors;
  const version = (name: string) => (name === "zod" ? "3.25.76" : "2.9.0");
  return {
    workspaceLockSha256: sha256,
    packed: {
      files: [...locals, "source-http"].map((name) => ({ name, ...measured(1_000), code: 10 })),
      verified: locals.map((name) => ({ name: `@pylons/${name}`, path: `./tarballs/${sha256}.tgz`, verifiedMembers: 13 })),
      consumerLockSha256: sha256,
      registryResolutions: registry.map((name) => `${name}@${version(name)}`),
    },
    measurements: {
      installed: [
        ...locals.map((name) => ({ name: `@pylons/${name}`, version: "0.0.0", dependencies: {} })),
        ...registry.map((name) => ({ name, version: version(name), dependencies: {} })),
      ],
      imports: [
        { specifier: "@pylons/contracts", path: "node_modules/@pylons/contracts/dist/index.js" },
        { specifier: "@pylons/core", path: "node_modules/@pylons/core/dist/index.js" },
        { specifier: "@pylons/loader-mf/browser", path: "node_modules/@pylons/loader-mf/dist/browser.js" },
      ],
      bundles: {
        core: bundle("core.ts", abi),
        checkedCore: bundle("checkedCore.ts", [...abi, parser], gzip, brotli),
        adapter: bundle("adapter.ts", [adapter]),
        combined: bundle("combined.ts", [...abi, adapter]),
        checkedCombined: bundle("checkedCombined.ts", [...abi, adapter, parser]),
        mf: bundle("mf.ts", ["createInstance"]),
      },
      editor: bundle("examples/host-plugin-quickstart/editor.ts", []),
      remotes: { slugify: measured(6275), titleCase: measured(6310) },
    },
  };
}

function matching(value: unknown): [string, string] {
  const json = JSON.stringify(value);
  return [json, json];
}

test("matching over-budget measurements report both repeats before failing qualification", () => {
  const records: unknown[] = [];
  expect(() => reportSizeRepeats(candidate, matching(receipt(11_777, 10_306)), (record) => records.push(record))).toThrow(
    "checkedCore.gzip: 11777 bytes; required < 11776 bytes",
  );
  expect(records).toEqual([
    expect.objectContaining({ attempt: 1, checkedCore: compressed(11_777, 10_306) }),
    expect.objectContaining({ attempt: 2, checkedCore: compressed(11_777, 10_306) }),
    expect.objectContaining({ matchingBuilds: 2 }),
  ]);
});

test("full current and historical receipts report a match; the historical budget is informational", () => {
  const records: unknown[] = [];
  reportSizeRepeats(candidate, matching(receipt()), (record) => records.push(record));
  const historical = receipt(19_491, 17_382, true);
  reportSizeRepeats({ ...candidate, side: "before", profile: "historical-zod-baseline" }, matching(historical), (record) => records.push(record));
  expect(records).toHaveLength(6);
  expect(records[2]).toMatchObject({ matchingBuilds: 2 });
  expect(records[5]).toMatchObject({ matchingBuilds: 2, receipt: historical });
});

test("twin receipts containing only the four real Core size counts emit no attestation", () => {
  const { packed, workspaceLockSha256 } = receipt();
  const partial = { bundles: { core: compressed(7_117, 6_490), checkedCore: compressed(9_729, 8_886) } };
  const records: unknown[] = [];
  expect(() => reportSizeRepeats(candidate, matching({ packed, workspaceLockSha256, measurements: partial }), (record) => records.push(record))).toThrow(
    "measurements: unexpected fields",
  );
  expect(records).toEqual([]);
});

const emptyOutput = { bytes: 0, sha256: new Bun.CryptoHasher("sha256").update("").digest("hex") };

function expectEmptyOutputRejected(value: ReturnType<typeof receipt>, field: string) {
  const records: unknown[] = [];
  expect(() => reportSizeRepeats(candidate, matching(value), (record) => records.push(record))).toThrow(`${field}.bytes: invalid count`);
  expect(records).toEqual([]);
}

test("twin receipts with both checked Core compressors empty cannot mask an over-budget result", () => {
  const value = receipt(11_777, 10_306);
  Object.assign(value.measurements.bundles.checkedCore, { gzip: emptyOutput, brotli: emptyOutput });
  expectEmptyOutputRejected(value, "measurements.bundles.checkedCore.gzip");
});

for (const name of ["core", "checkedCore", "editor"] as const) {
  test.each(["raw", "gzip", "brotli"] as const)(`matching empty ${name} %s emits no attestation`, (encoding) => {
    const value = receipt();
    const bundle = name === "editor" ? value.measurements.editor : value.measurements.bundles[name];
    bundle[encoding] = emptyOutput;
    const label = name === "editor" ? "measurements.editor" : `measurements.bundles.${name}`;
    expectEmptyOutputRejected(value, `${label}.${encoding}`);
  });
}

test("matching empty remote and archive outputs emit no attestation", () => {
  const remote = receipt();
  remote.measurements.remotes.slugify = emptyOutput;
  expectEmptyOutputRejected(remote, "measurements.remotes.slugify");
  const archive = receipt();
  archive.packed.files = archive.packed.files.map((file) => ({ ...file, ...emptyOutput }));
  expectEmptyOutputRejected(archive, "packed.files");
});

test("divergence wins over budget failure, and partial evidence cannot match a valid result", () => {
  const records: unknown[] = [];
  const full = JSON.stringify(receipt(11_777));
  const partial = JSON.stringify({ measurements: { bundles: { core: belowLimit, checkedCore: compressed(11_777, 10_239) } } });
  expect(() => reportSizeRepeats(candidate, [full, partial], (record) => records.push(record))).toThrow("independent build measurements diverged");
  expect(records).toEqual([]);
});

test("six size-only bundles cannot replace the emitted closure, attribution and exports", () => {
  const { measurements, ...rest } = receipt();
  const bundles = Object.fromEntries(
    Object.keys(measurements.bundles).map((name) => [name, { raw: measured(30_000), gzip: measured(10_239), brotli: measured(9_000) }]),
  );
  const records: unknown[] = [];
  expect(() => reportSizeRepeats(candidate, matching({ ...rest, measurements: { ...measurements, bundles } }), (record) => records.push(record))).toThrow(
    "measurements.bundles.core: unexpected fields",
  );
  expect(records).toEqual([]);
});

const fieldFaults: [string, (value: ReturnType<typeof receipt>) => void][] = [
  [
    "workspaceLockSha256",
    (r) => {
      r.workspaceLockSha256 = "not-a-hash";
    },
  ],
  [
    "packed.files",
    (r) => {
      r.packed.files.pop();
    },
  ],
  [
    "packed.verified",
    (r) => {
      for (const local of r.packed.verified) local.path = "./tarballs/stale.tgz";
    },
  ],
  [
    "packed.registryResolutions",
    (r) => {
      r.packed.registryResolutions.push("zod@3.25.76");
    },
  ],
  [
    "measurements.installed",
    (r) => {
      for (const pkg of r.measurements.installed) pkg.version = "1.0.0";
    },
  ],
  [
    "measurements.imports",
    (r) => {
      r.measurements.imports.pop();
    },
  ],
  [
    "measurements.bundles: ",
    (r) => {
      Object.assign(r.measurements.bundles, { extra: r.measurements.bundles.core });
    },
  ],
  [
    "mf.raw.sha256",
    (r) => {
      r.measurements.bundles.mf.raw.sha256 = "f".repeat(63);
    },
  ],
  [
    "adapter.gzip.bytes",
    (r) => {
      r.measurements.bundles.adapter.gzip.bytes = -1;
    },
  ],
  [
    "combined.brotli.bytes",
    (r) => {
      r.measurements.bundles.combined.brotli.bytes = Number.MAX_SAFE_INTEGER + 1;
    },
  ],
  [
    "checkedCombined.inputs",
    (r) => {
      r.measurements.bundles.checkedCombined.inputs = ["../outside.js"];
    },
  ],
  [
    "checkedCore.groups",
    (r) => {
      r.measurements.bundles.checkedCore.groups["entry/app"] = 0.5;
    },
  ],
  [
    "core.exports",
    (r) => {
      r.measurements.bundles.core.exports = ["unrelated"];
    },
  ],
  [
    "editor.inputs",
    (r) => {
      r.measurements.editor.inputs = [];
    },
  ],
  [
    "editor.groups",
    (r) => {
      r.measurements.editor.groups = { "entry/app": 0, "@pylons/core": -1 };
    },
  ],
  [
    "remotes.slugify.sha256",
    (r) => {
      r.measurements.remotes.slugify.sha256 = "";
    },
  ],
  [
    "remotes.titleCase.bytes",
    (r) => {
      r.measurements.remotes.titleCase.bytes = Infinity;
    },
  ],
];

test.each(fieldFaults)("matching malformed %s emits no attestation", (field, corrupt) => {
  const malformed = receipt();
  corrupt(malformed);
  const records: unknown[] = [];
  expect(() => reportSizeRepeats(candidate, matching(malformed), (record) => records.push(record))).toThrow(field);
  expect(records).toEqual([]);
});
