import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { releaseArchiveName } from "../release-input.js";
import { measuredPackages } from "../size-profile.js";

const members = ["SHA256SUMS", "SHA512SUMS", "release-manifest.json", ...measuredPackages.map((name) => `tarballs/${releaseArchiveName(name)}`)];

function zipCommand(command: string[], message: string): Buffer {
  const result = Bun.spawnSync(command, {
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  assert(result.success, message);
  return result.stdout;
}

function checkMembers(zip: string): void {
  const listing = zipCommand(["zipinfo", "-1", zip], "Could not list release ZIP").toString();
  assert(listing.split("\n").sort().join("\n") === ["", ...members].sort().join("\n"), "Unexpected release ZIP member inventory");
  const modes = zipCommand(["zipinfo", "-l", zip, ...members], "Could not inspect release ZIP members")
    .toString()
    .trimEnd()
    .split("\n");
  assert(modes.length === members.length && modes.every((row) => /^-[rwx-]{9} /.test(row)), "Expected only regular release ZIP members");
}

export async function extractReleaseZip(zip: string, directory: string): Promise<void> {
  checkMembers(zip);
  await mkdir(directory, { mode: 0o700 });
  await mkdir(join(directory, "tarballs"), { mode: 0o700 });
  // Never give the ZIP control over output paths, links or permissions.
  for (const member of members) {
    const bytes = zipCommand(["unzip", "-p", zip, member], "Could not read release ZIP member");
    await writeFile(join(directory, member), bytes, { flag: "wx", mode: 0o600 });
  }
}
