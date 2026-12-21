import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { argv, cwd } from "node:process";
import { object } from "../runtime/guards.ts";

const cache = argv[2];
if (!cache || !/^\/var\/tmp\/customer-author\.\w+$/.test(cwd())) throw Error("use check.sh artifacts");
const lock = Bun.JSONC.parse(readFileSync("bun.lock", "utf8"));
if (!object(lock) || !object(lock.packages)) throw Error("Missing locked packages");
const packages = lock.packages;
const copied = new Set<string>();

// Mirror only this pinned graph, preserving Bun's nested overrides without an install.
function provision(source: string, name: string, parents: string[]) {
  const path = [...parents, name];
  while (path.length > 1 && !Object.hasOwn(packages, path.join("/"))) path.splice(-2, 1);
  const key = path.join("/");
  if (copied.has(key)) return;
  copied.add(key);
  const row = packages[key];
  if (!Array.isArray(row) || !object(row[2])) throw Error(`Missing lock entry for ${key}`);
  const record: unknown = row[0];
  if (typeof record !== "string" || !record.startsWith(`${name}@`) || !/^(@[\w.-]+\/)?[\w.-]+@[\w.+-]+$/.test(record)) throw Error(`Invalid ${key}`);
  const destination = join("node_modules", path.join("/node_modules/"));
  cpSync(join(source, `${record}@@@1`), destination, { recursive: true });
  const dependencies: unknown = row[2].dependencies;
  if (object(dependencies)) for (const dependency of Object.keys(dependencies)) provision(source, dependency, path);
}

for (const name of ["webpack", "@types/bun"]) provision(cache, name, []);
if (argv[3] === "browser") for (const name of ["@module-federation/runtime", "playwright-core"]) provision(cache, name, []);
