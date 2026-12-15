import { expect, test } from "bun:test";
import { record } from "../../scripts/policy.js";

const yaml = await Bun.file(new URL("../../.github/workflows/version.yml", import.meta.url)).text();
const workflow = record(Bun.YAML.parse(yaml));
const jobs = record(workflow.jobs);
const version = record(jobs.version);
const expression = (body: string) => `\${{ ${body} }}`;

test("only canonical develop pushes can write the version PR, serialized separately from publication", () => {
  expect(workflow.on).toEqual({ push: { branches: ["develop"] } });
  expect(workflow.permissions).toEqual({});
  expect(workflow.concurrency).toEqual({ group: `version-${expression("github.ref")}`, "cancel-in-progress": false });
  expect(Object.keys(jobs)).toEqual(["version"]);
  expect(version.if).toBe(
    "github.event_name == 'push' && github.repository == 'surikaterna/pylons' && github.ref == 'refs/heads/develop' && !github.event.deleted",
  );
  expect(version.permissions).toEqual({ contents: "write", "pull-requests": "write" });
  expect(workflow.env).toBeUndefined();
  expect(version.env).toBeUndefined();
});

test("only the pinned version action receives the explicit token after a verified frozen install", () => {
  if (!Array.isArray(version.steps)) throw new Error("Missing version steps");
  expect(version.steps).toHaveLength(3);
  const [checkout, install, action] = version.steps.map(record);
  expect(checkout).toEqual({
    uses: "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803",
    with: { ref: expression("github.sha"), "fetch-depth": 0, "persist-credentials": false },
  });
  expect(install?.env).toBeUndefined();
  expect(String(install?.run).trim().split("\n")).toEqual([
    'tools=$(mktemp -d "$RUNNER_TEMP/version.XXXXXXXX")',
    'mkdir "$tools/bin"',
    'sh scripts/ci/rc-host-tools.sh "$tools" bun',
    '"$tools/bin/bun" install --frozen-lockfile --ignore-scripts',
    'echo "$tools/bin" >> "$GITHUB_PATH"',
  ]);
  expect(action?.uses).toBe("changesets/action@e0145edc7d9d8679003495b11f87bd8ef63c0cba");
  expect(action?.with).toEqual({ version: "bun run version:packages", createGithubReleases: false });
  expect(action?.env).toEqual({ GITHUB_TOKEN: expression("github.token") });
});
