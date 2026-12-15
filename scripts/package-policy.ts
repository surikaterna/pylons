import { candidateVersion } from "./candidate-version.js";
import { FoundationError, record, rejectRuntimeLinks } from "./policy.js";

function repository(directory: string) {
  return { type: "git", url: "git+https://github.com/surikaterna/pylons.git", directory: `packages/${directory}` };
}

export const contractsManifest = {
  name: "@pylons/contracts",
  version: candidateVersion,
  type: "module",
  description: "Portable data contracts and injected runtime boundaries for Pylons",
  license: "MIT",
  repository: repository("contracts"),
  sideEffects: false,
  files: ["dist", "README.md", "LICENSE"],
  exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./abort": { types: "./dist/abort.d.ts", import: "./dist/abort.js" },
  },
};

export const coreManifest = {
  name: "@pylons/core",
  version: candidateVersion,
  type: "module",
  description: "Scoped neutral lifecycle coordination for Pylons",
  license: "MIT",
  repository: repository("core"),
  sideEffects: false,
  files: ["dist", "README.md", "LICENSE"],
  exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./host": { types: "./dist/host.d.ts", import: "./dist/host.js" },
    "./local-debug": { types: "./dist/local-debug.d.ts", import: "./dist/local-debug.js" },
  },
  dependencies: { "@pylons/contracts": candidateVersion },
};

export function validateCoreManifest(value: unknown): void {
  rejectRuntimeLinks(value);
  if (!equal(value, coreManifest)) throw new FoundationError("Core manifest must match approved ESM facade and exact dependency");
}

export const sourceManifest = {
  name: "@pylons/source-http",
  version: candidateVersion,
  type: "module",
  description: "Authorized bounded HTTP metadata reads for Pylons",
  license: "MIT",
  repository: repository("source-http"),
  sideEffects: false,
  files: ["dist", "README.md", "LICENSE"],
  exports: {
    ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    "./fetch": { types: "./dist/fetch.d.ts", import: "./dist/fetch.js" },
  },
  dependencies: { "@pylons/contracts": candidateVersion },
};

export function validateSourceManifest(value: unknown): void {
  rejectRuntimeLinks(value);
  if (!equal(value, sourceManifest)) throw new FoundationError("Source manifest must match approved neutral/fetch exports and exact dependency");
}

export const loaderManifest = {
  name: "@pylons/loader-mf",
  version: candidateVersion,
  type: "module",
  description: "Admitted bounded Module Federation factory loading for Pylons",
  license: "MIT",
  repository: repository("loader-mf"),
  sideEffects: false,
  files: ["dist", "README.md", "LICENSE"],
  exports: {
    "./browser": { types: "./dist/browser.d.ts", import: "./dist/browser.js" },
    "./server": { types: "./dist/server.d.ts", import: "./dist/server.js" },
  },
  dependencies: { "@pylons/contracts": candidateVersion, "@module-federation/runtime": "2.9.0", "@module-federation/sdk": "2.9.0" },
};

export function validateLoaderManifest(value: unknown): void {
  rejectRuntimeLinks(value);
  if (!equal(value, loaderManifest)) throw new FoundationError("Loader manifest must match exact target exports and vendor pins");
}

function equal(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((value, index) => equal(value, right[index]));
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) return false;
  const actual = record(left);
  const expected = record(right);
  return Object.keys(actual).length === Object.keys(expected).length && Object.entries(expected).every(([key, value]) => equal(actual[key], value));
}

export function validateContractsManifest(value: unknown): void {
  rejectRuntimeLinks(value);
  if (!equal(value, contractsManifest)) throw new FoundationError("Contracts manifest must match approved dependency-free ESM facade");
}

export type PackageProfile = "contracts" | "core" | "source-http";

export function validateInstalledManifest(value: unknown, profile: PackageProfile = "contracts"): void {
  rejectRuntimeLinks(value);
  const manifest = record(value);
  if (profile === "source-http" && manifest.name === "@pylons/source-http") {
    validateSourceManifest(value);
    return;
  }
  if (profile === "core" && manifest.name === "@pylons/core") {
    validateCoreManifest(value);
    return;
  }
  if (manifest.name === "@pylons/contracts") {
    validateContractsManifest(value);
    return;
  }
  throw new FoundationError("Unexpected installed runtime package");
}
