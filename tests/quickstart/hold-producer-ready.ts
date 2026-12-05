import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../../packages/dev/test/harness.js";

const directory = process.env.PYLONS_TEST_LAUNCHER_REPORT;
const dev = join(import.meta.dir, "../../packages/dev");

function report(name: string, text: string) {
  if (!directory) throw new Error("Missing launcher test report directory");
  const path = join(directory, name);
  writeFileSync(`${path}.next`, text);
  renameSync(`${path}.next`, path);
}

if (Bun.main === join(dev, "quickstart/cli.ts")) {
  const [, , rootFlag, root, originFlag, origin] = process.argv;
  if (rootFlag !== "--root" || !root || originFlag !== "--origin" || !origin) throw new Error("Missing launcher test producer arguments");
  report("producer", `${process.pid}\n${root}\n${origin}`);
}

if (Bun.main === join(dev, "src/serve.ts")) {
  // The actual worker listens and tells its watcher it is ready, but the
  // launcher is still blocked on the first stdout line when the test signals it.
  const log = console.log;
  console.log = (startup: string) => {
    console.log = log;
    report("worker", `${process.pid}\n${startup}`);
  };
  if (process.env.PYLONS_TEST_SCENARIO === "repeat-SIGTERM" && directory) {
    let terms = 0;
    const release = join(directory, "release-worker");
    process.on("SIGTERM", () => {
      report(`term-${++terms}`, "");
      if (terms === 1) void until(() => Bun.file(release).exists()).then(() => process.exit(0));
    });
  }
}
