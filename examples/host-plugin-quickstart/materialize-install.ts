import { copyFile, cp, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";

// Demo provisioning only; the server authorizes neither a directory nor a build result.
export async function materializeInstall(scratch: string, artifact: string) {
  const install = join(scratch, "install");
  await cp(join(import.meta.dir, "install"), install, { recursive: true });
  await cp(join(import.meta.dir, "fixtures"), join(install, "declarations"), { recursive: true });
  const artifacts = join(install, "artifacts");
  await mkdir(artifacts);
  await copyFile(artifact, join(artifacts, basename(artifact)));
  return install;
}
