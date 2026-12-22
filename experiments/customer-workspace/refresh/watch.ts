import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, watch, writeFileSync } from "node:fs";
import { cwd, execPath } from "node:process";
import { transform } from "esbuild";

const author = `${cwd()}/experiments/customer-workspace/authoring`;
export const editable = `${cwd()}/edit/records.ts`;

function snapshot() {
  const fd = openSync(editable, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    assert(stat.isFile() && stat.size <= 32768);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

async function compile(bytes: Buffer) {
  // Only this serial worker writes the snapshot consumed by M2.
  writeFileSync(`${author}/records.ts`, bytes);
  const validation = Bun.spawn([execPath, "--no-install", "--no-env-file", "../refresh/validate.ts"], { cwd: author, stderr: "inherit" });
  assert.equal(await validation.exited, 0, "Invalid records edit");
  const { code } = await transform(bytes, { loader: "ts", format: "esm", sourcefile: "records.ts", sourcemap: "inline", target: "es2022" });
  return { code, digest: createHash("sha256").update(code).digest("hex") };
}

export async function recordsWatch(notify: (digest: string) => void) {
  const modules = new Map<string, string>();
  let latest = "";
  let previous: Buffer | undefined;
  let saves = 0;
  let publications = 0;
  let captured = Promise.withResolvers<string>();
  async function update(enqueue: () => void) {
    const bytes = snapshot();
    captured.resolve(bytes.toString());
    captured = Promise.withResolvers<string>();
    saves++;
    if (previous?.equals(bytes)) return;
    let unchanged = false;
    let result: Awaited<ReturnType<typeof compile>>;
    try {
      result = await compile(bytes);
    } finally {
      // Directory notifications can coalesce even when a validation is in flight.
      unchanged = snapshot().equals(bytes);
      if (!unchanged) enqueue();
    }
    if (!unchanged) return;
    const { code, digest } = result;
    previous = bytes;
    latest = digest;
    modules.set(`/records/${digest}.js`, code);
    publications++;
    notify(digest);
  }
  await update(() => {
    throw Error("Records changed during startup");
  });
  return {
    latest: () => latest,
    saves: () => saves,
    nextSnapshot: () => captured.promise,
    publications: () => publications,
    modules,
    ...serialWatch(update),
  };
}

function serialWatch(update: (enqueue: () => void) => Promise<void>) {
  let rejected = 0;
  let pending = false;
  let closed = false;
  let work = Promise.resolve();
  function run() {
    pending = false;
    return update(enqueue);
  }
  function enqueue() {
    if (closed || pending) return;
    pending = true;
    work = work.then(run).catch((error: unknown) => {
      rejected++;
      console.error(error);
    });
  }
  const watcher = watch(`${cwd()}/edit`, (_, name) => {
    if (name === "records.ts") enqueue();
  });
  return {
    rejected: () => rejected,
    close() {
      closed = true;
      watcher.close();
      return work;
    },
  };
}

export type Watcher = Awaited<ReturnType<typeof recordsWatch>>;
