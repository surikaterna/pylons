import { copyFile, cp, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";

// Demo provisioning only; the server authorizes neither a directory nor a build result.
export async function materializeInstall(scratch: string, artifact: string) {
  const install = join(scratch, "install");
  await cp(join(import.meta.dir, "install"), install, { recursive: true });
  const declarations = join(install, "declarations");
  await mkdir(declarations);
  for (const name of ["title-tools", "slugify-title"]) {
    await copyFile(join(import.meta.dir, "author", name, "package.json"), join(declarations, `${name}.package.json`));
  }
  const artifacts = join(install, "artifacts");
  await mkdir(artifacts);
  await copyFile(artifact, join(artifacts, basename(artifact)));
  return install;
}
