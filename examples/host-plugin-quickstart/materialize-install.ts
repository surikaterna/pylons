import { copyFile, cp, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { buildAuthor } from "./build-author.js";

// Demo provisioning only; the server authorizes neither a directory nor a build result.
export async function materializeInstall(scratch: string, { artifact, declaration }: Awaited<ReturnType<typeof buildAuthor>>) {
  const install = join(scratch, "install");
  await cp(join(import.meta.dir, "install"), install, { recursive: true });
  const declarations = join(install, "declarations");
  await mkdir(declarations);
  await copyFile(join(import.meta.dir, "author/title-tools/package.json"), join(declarations, "title-tools.package.json"));
  await writeFile(join(declarations, "slugify-title.package.json"), JSON.stringify(declaration));
  const artifacts = join(install, "artifacts");
  await mkdir(artifacts);
  await copyFile(artifact, join(artifacts, basename(artifact)));
  return install;
}
