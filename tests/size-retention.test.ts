import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { capture } from "../scripts/pack-check.js";
import { measuredPackages } from "../scripts/size-profile.js";
import { freshRetentionPath, readRetentionSource, retainedSizeVersion, retainSizeArtifacts } from "../scripts/size-retention.js";

const digest = (algorithm: string, text: string) => createHash(algorithm).update(text).digest("hex");
const filename = (name: string) => `pylons-${name}-${retainedSizeVersion}.tgz`;
const payload = (name: string) => `Original packed bytes for ${name}\n`;
const commit = "1".repeat(40);
const bunLockSha256 = "a".repeat(64);
const source = { commit, tree: "2".repeat(40), bunLockSha256 };
const baseline = { commit: "3".repeat(40), profile: "lean-baseline" } as const;
const tools = { bun: "1.4.2", compiler: "5.9.3", gzip: "gzip 1.15", brotli: "brotli 1.2.0" };
const archives = new Map(
  measuredPackages.map((name) => [name, { bytes: Buffer.byteLength(payload(name)), sha256: digest("sha256", payload(name)), code: 1 }] as const),
);
const evidence = {
  source,
  baseline,
  baselineReceiptSha256: ["b".repeat(64), "b".repeat(64)] as const,
  candidate: { archives, bunLockSha256, receiptSha256: ["c".repeat(64), "c".repeat(64)] as const },
  tools,
};

async function fixture(action: (dir: string, output: string, repeats: readonly [string, string]) => Promise<void>) {
  const dir = await mkdtemp("/tmp/opencode/pylons-retention-test-");
  try {
    const repeats = [join(dir, "after-1"), join(dir, "after-2")] as const;
    for (const repeat of repeats) {
      await mkdir(repeat);
      for (const name of measuredPackages) await writeFile(join(repeat, filename(name)), payload(name));
    }
    await action(dir, join(dir, "release"), repeats);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("publishes only the original candidate bytes and the complete path-free handoff", async () => {
  await fixture(async (_dir, output, repeats) => {
    await retainSizeArtifacts(output, repeats, evidence, () => {
      expect(existsSync(output)).toBe(false);
    });
    expect((await readdir(output)).sort()).toEqual(["SHA256SUMS", "SHA512SUMS", "release-manifest.json", "tarballs"]);
    expect((await readdir(join(output, "tarballs"))).sort()).toEqual(measuredPackages.map(filename).sort());
    const packages = [];
    for (const name of measuredPackages) {
      const bytes = await readFile(join(output, "tarballs", filename(name)), "utf8");
      expect(bytes).toBe(payload(name));
      packages.push({
        name: `@pylons/${name}`,
        version: retainedSizeVersion,
        filename: filename(name),
        bytes: Buffer.byteLength(bytes),
        sha256: digest("sha256", bytes),
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      });
    }
    for (const [file, hash] of [
      ["SHA256SUMS", "sha256"],
      ["SHA512SUMS", "sha512"],
    ] as const) {
      expect(await readFile(join(output, file), "utf8")).toBe(measuredPackages.map((name) => `${digest(hash, payload(name))}  ${filename(name)}\n`).join(""));
    }
    expect(await Bun.file(join(output, "release-manifest.json")).json()).toEqual({
      schemaVersion: 1,
      source,
      baseline,
      packages,
      receipts: { baseline: [...evidence.baselineReceiptSha256], candidate: [...evidence.candidate.receiptSha256] },
      tools,
    });
  });
});

test.each([
  "missing",
  "extra",
  "symlink",
  "hardlink",
  "wrong size",
  "same-size corruption",
] as const)("fails closed for %s in the second repeat", async (fault) => {
  await fixture(async (dir, output, [first, second]) => {
    const name = filename("source-http");
    const file = join(second, name);
    if (fault === "missing" || fault === "symlink" || fault === "hardlink") await rm(file);
    if (fault === "extra") await writeFile(join(second, "extra.tgz"), "extra");
    if (fault === "symlink") await symlink(join(first, name), file);
    if (fault === "hardlink") await link(join(first, name), file);
    if (fault === "wrong size") await writeFile(file, "short");
    if (fault === "same-size corruption") await writeFile(file, payload("source-http").toUpperCase());
    await expect(retainSizeArtifacts(output, [first, second], evidence, () => {})).rejects.toThrow(/exactly the four|regular archive|length|SHA-256/);
    expect((await readdir(dir)).sort()).toEqual(["after-1", "after-2"]);
  });
});

test("refuses late qualification failure and never replaces an empty directory created at publication", async () => {
  await fixture(async (dir, output, repeats) => {
    await expect(retainSizeArtifacts(output, repeats, { ...evidence, source: { ...source, bunLockSha256: "wrong" } }, () => {})).rejects.toThrow(
      "Candidate lock differs",
    );
    await expect(retainSizeArtifacts(output, repeats, evidence, () => Promise.reject(new Error("checkout changed")))).rejects.toThrow("checkout changed");
    expect((await readdir(dir)).sort()).toEqual(["after-1", "after-2"]);
    await expect(retainSizeArtifacts(output, repeats, evidence, () => mkdir(output))).rejects.toThrow("without replacing");
    expect(await readdir(output)).toEqual([]);
    expect((await readdir(dir)).sort()).toEqual(["after-1", "after-2", "release"]);
  });
});

test("accepts only a fresh normalized path outside the real checkout and scratch", async () => {
  await fixture(async (dir, output, [root, scratch]) => {
    const alias = join(dir, "checkout-alias");
    await symlink(root, alias);
    await expect(freshRetentionPath(output, root, scratch)).resolves.toBe(output);
    for (const path of [join(root, "export"), join(alias, "export"), join(scratch, "export")]) {
      await expect(freshRetentionPath(path, root, scratch)).rejects.toThrow("outside the checkout and size scratch");
    }
    for (const path of ["relative", `${dir}/../escape`, `${output}/`]) {
      await expect(freshRetentionPath(path, root, scratch)).rejects.toThrow("normalized absolute");
    }
    await expect(freshRetentionPath(join(output, "missing-parent"), root, scratch)).rejects.toThrow("ENOENT");
    await symlink(join(dir, "missing"), output);
    await expect(freshRetentionPath(output, root, scratch)).rejects.toThrow("already exists");
  });
});

test("source evidence requires HEAD and rejects untracked or tracked changes", async () => {
  await fixture(async (root) => {
    const git = (...args: string[]) => capture(["git", ...args], root).trim();
    const checkout = join(root, "source");
    await mkdir(checkout);
    git("init", checkout);
    const lock = join(checkout, "bun.lock");
    const clean = "lock content\n";
    await writeFile(lock, clean);
    const sourceGit = (...args: string[]) => git("-C", checkout, ...args);
    sourceGit("add", "bun.lock");
    sourceGit("-c", "user.name=Retention Test", "-c", "user.email=retention@example.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
    const head = sourceGit("rev-parse", "HEAD");
    expect(readRetentionSource(checkout, head)).toEqual({
      commit: head,
      tree: sourceGit("rev-parse", "HEAD^{tree}"),
      bunLockSha256: digest("sha256", clean),
    });
    expect(() => readRetentionSource(checkout, commit)).toThrow("checkout HEAD");
    const untracked = join(checkout, "untracked");
    await writeFile(untracked, "dirty");
    expect(() => readRetentionSource(checkout, head)).toThrow("clean checkout");
    await rm(untracked);
    await writeFile(lock, "dirty");
    expect(() => readRetentionSource(checkout, head)).toThrow("clean checkout");
  });
});
