import { expect, test } from "bun:test";
import { record } from "../../scripts/policy.js";

const yaml = await Bun.file(new URL("../../.github/workflows/release.yml", import.meta.url)).text();
const workflow = record(Bun.YAML.parse(yaml));
const jobs = record(workflow.jobs);
const qualify = record(jobs.qualify);
const publish = record(jobs.publish);
const expression = (body: string) => `\${{ ${body} }}`;

test("only a fresh, explicitly approved canonical develop dispatch with verified qualification can publish", () => {
  const inputs = record(record(record(workflow.on).workflow_dispatch).inputs);
  expect(Object.keys(inputs).sort()).toEqual(["approved_sha", "approved_versions", "publish"]);
  expect(record(inputs.publish)).toMatchObject({ type: "boolean", required: true, default: false });
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(Object.keys(jobs).sort()).toEqual(["publish", "qualify"]);
  expect(qualify.permissions).toBeUndefined();
  expect(publish.needs).toBe("qualify");
  expect(Object.hasOwn(publish, "environment")).toBe(false);
  expect(publish.permissions).toEqual({ "id-token": "write", actions: "read", contents: "read" });
  const guards = String(publish.if)
    .trim()
    .split(/\s+&&\s+/);
  expect(guards).toEqual([
    "github.event_name == 'workflow_dispatch'",
    "github.repository == 'surikaterna/pylons'",
    "github.ref == 'refs/heads/develop'",
    "github.workflow_ref == 'surikaterna/pylons/.github/workflows/release.yml@refs/heads/develop'",
    "inputs.publish == true",
    "inputs.approved_sha == github.sha",
    "github.run_attempt == 1",
    "needs.qualify.result == 'success'",
    "needs.qualify.outputs.artifact_id != ''",
    "needs.qualify.outputs.artifact_zip_sha256 != ''",
    "needs.qualify.outputs.manifest_sha256 != ''",
  ]);
});

test("publish consumes exact qualification outputs and does not provision workspace dependencies", () => {
  if (!Array.isArray(publish.steps)) throw new Error("Missing publish steps");
  const [checkout, provision, download, execute] = publish.steps.map(record);
  expect(publish.steps).toHaveLength(4);
  expect(checkout?.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
  expect(checkout?.with).toEqual({ ref: expression("github.sha"), "persist-credentials": false });
  expect(String(provision?.run)).toContain('scripts/ci/rc-host-tools.sh "$tools" publish');
  expect(provision?.env).toBeUndefined();
  expect(download?.id).toBe("download");
  expect(download?.env).toEqual({
    GH_TOKEN: expression("github.token"),
    ARTIFACT_ID: expression("needs.qualify.outputs.artifact_id"),
    ARTIFACT_ZIP_SHA256: expression("needs.qualify.outputs.artifact_zip_sha256"),
    MANIFEST_SHA256: expression("needs.qualify.outputs.manifest_sha256"),
  });
  expect(String(download?.run)).toContain('scripts/ci/rc-release-download.ts "$ARTIFACT_ID" "$ARTIFACT_ZIP_SHA256" "$MANIFEST_SHA256"');
  expect(execute?.env).toEqual({
    APPROVED_SHA: expression("inputs.approved_sha"),
    APPROVED_VERSIONS: expression("inputs.approved_versions"),
    APPROVED_CHANNEL: "rc",
    RETAINED_DIRECTORY: expression("steps.download.outputs.directory"),
    MANIFEST_SHA256: expression("needs.qualify.outputs.manifest_sha256"),
  });
  expect(String(execute?.run)).toContain('scripts/ci/rc-publish.ts "$RETAINED_DIRECTORY" "$MANIFEST_SHA256"');
  expect(JSON.stringify(publish.steps)).not.toMatch(/secrets\.|npm (?:install|publish)|bun (?:install|run)|\b(?:node_modules|actions\/download-artifact)\b/);
});
