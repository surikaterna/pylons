import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { candidateVersion as version } from "../../scripts/candidate-version.js";
import { PublishBatchError, publishRc } from "../../scripts/ci/rc-publish.js";
import { publishPackages, repositoryUrl } from "../../scripts/ci/rc-publish-policy.js";

type Readers = Parameters<typeof publishRc>[2];
type Invocation = Parameters<Readers["execute"]>[0];
const names = ["contracts", "core", "source-http", "loader-mf"];
const identities = names.map((name) => `@pylons/${name}@${version}`);
const commit = "a".repeat(40);
const digest = "d".repeat(64);
const input = {
  approvedSha: commit,
  approvedVersions: [...identities].reverse().join(" "),
  approvedChannel: "rc",
  checkout: "/job/checkout",
  retained: { directory: "/job/release", manifestSha256: digest },
  tools: { node: { path: "/pinned/bin/node", sha256: digest }, npm: { path: "/pinned/lib/npm/bin/npm-cli.js", sha256: digest } },
};
const job = {
  CI: "true",
  GITHUB_ACTIONS: "true",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/develop",
  GITHUB_REPOSITORY: "surikaterna/pylons",
  GITHUB_REPOSITORY_ID: "1",
  GITHUB_REPOSITORY_OWNER_ID: "2",
  GITHUB_RUN_ID: "3",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_SHA: commit,
  GITHUB_WORKFLOW_REF: "surikaterna/pylons/.github/workflows/release.yml@refs/heads/develop",
  RUNNER_ENVIRONMENT: "github-hosted",
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.actions.githubusercontent.com/job/idtoken?api-version=7.1",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "synthetic-only",
};
const env = {
  ...job,
  GH_TOKEN: "never-child",
  NODE_AUTH_TOKEN: "never-child",
  NPM_TOKEN: "never-child",
  NPM_ID_TOKEN: "never-child",
  npm_config_tag: "latest",
};
const old = "0.1.0-rc.0";
const date = "2026-12-01T12:00:00.000Z";
const packages = publishPackages(input.approvedVersions);

function packed(path: string) {
  const item = packages.find(({ filename }) => filename === basename(path));
  if (!item) throw new Error("Non-allowlisted archive path");
  return {
    name: item.name,
    version,
    repository: { type: "git", url: repositoryUrl },
    publishConfig: { tag: "rc", access: "public", registry: "https://registry.npmjs.org/", provenance: true },
    ...(item.directory === "contracts" ? {} : { dependencies: { "@pylons/contracts": version } }),
  };
}

function packument(name: string) {
  return { name, versions: { [old]: { name, version: old } }, time: { [old]: date }, "dist-tags": { rc: old } };
}

function fixture(overrides: Partial<Readers> = {}) {
  const reads: string[] = [];
  const commands: Invocation[] = [];
  const executorErrors: unknown[] = [];
  const readers: Readers = {
    async checkout(root, sha) {
      expect([root, sha]).toEqual([input.checkout, commit]);
      return { commit, tree: "b".repeat(40), bunLockSha256: digest };
    },
    async approval(_, approval, receivedVersion) {
      expect(approval.approvedVersions).toBe(input.approvedVersions);
      expect(receivedVersion).toBe(version);
    },
    async retained(retained, target) {
      expect(retained).toEqual(input.retained);
      expect(await readdir(target)).toEqual(["tarballs"]);
    },
    packed,
    async tools(tools) {
      expect(tools).toEqual(input.tools);
    },
    async registry(url, init) {
      expect(url.origin).toBe("https://registry.npmjs.org");
      expect(init).toMatchObject({ method: "GET", credentials: "omit", redirect: "manual" });
      expect(new Headers(init.headers).has("authorization")).toBe(false);
      const name = decodeURIComponent(url.pathname.slice(1));
      reads.push(name);
      return Response.json(packument(name));
    },
    async execute(command) {
      try {
        expect(reads).toEqual(names.map((name) => `@pylons/${name}`));
        await checkIsolation(command);
        commands.push(command);
        return true;
      } catch (error) {
        executorErrors.push(error);
        return false;
      }
    },
    ...overrides,
  };
  return { readers, reads, commands, executorErrors };
}

async function checkIsolation(command: Invocation): Promise<void> {
  const { args, cwd, env: child } = command;
  expect(child).toEqual({ ...job, HOME: join(dirname(cwd), "home"), TMPDIR: join(dirname(cwd), "tmp"), PATH: "/pinned/bin" });
  expect(await readdir(cwd)).toEqual([]);
  expect((await readdir(child.HOME ?? "")).sort()).toEqual(["global.npmrc", "user.npmrc"]);
  expect(await readFile(`${child.HOME}/user.npmrc`, "utf8")).toBe("");
  expect(await readFile(`${child.HOME}/global.npmrc`, "utf8")).toBe("");
  expect(args.slice(0, 3)).toEqual([input.tools.node.path, input.tools.npm.path, "publish"]);
  expect(args.slice(4)).toEqual([
    "--tag=rc",
    "--access=public",
    "--provenance",
    "--ignore-scripts",
    "--registry=https://registry.npmjs.org/",
    "--fetch-retries=0",
    "--logs-max=0",
    "--no-update-notifier",
    `--prefix=${cwd}`,
    `--userconfig=${child.HOME}/user.npmrc`,
    `--globalconfig=${child.HOME}/global.npmrc`,
  ]);
}

test("preflights the entire future batch; publishes only exact retained tarball paths in dependency order", async () => {
  const { readers, commands, executorErrors } = fixture();
  const batch = await publishRc(input, env, readers).catch((error: unknown) => {
    throw executorErrors[0] ?? error;
  });
  expect(batch).toEqual({ confirmed: identities, uncertain: [], unattempted: [] });
  expect(
    commands.map(({ args, cwd }) => {
      const archive = args[3] ?? "";
      expect(isAbsolute(archive)).toBe(true);
      expect(dirname(archive)).toBe(join(dirname(dirname(cwd)), "release", "tarballs"));
      return basename(archive);
    }),
  ).toEqual(names.map((name) => `pylons-${name}-${version}.tgz`));
  expect(new Set(commands.map(({ env }) => env.HOME)).size).toBe(4);
});

test.each([
  ["wrong ref", { GITHUB_REF: "refs/tags/develop" }],
  ["pull request", { GITHUB_EVENT_NAME: "pull_request" }],
  ["fork", { GITHUB_REPOSITORY: "some-fork/pylons" }],
  ["other workflow", { GITHUB_WORKFLOW_REF: "surikaterna/pylons/.github/workflows/other.yml@refs/heads/develop" }],
  ["wrong SHA", { GITHUB_SHA: "b".repeat(40) }],
  ["local", { GITHUB_ACTIONS: undefined }],
  ["self-hosted", { RUNNER_ENVIRONMENT: "self-hosted" }],
  ["no OIDC but ambient token", { ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined }],
  ["wrong OIDC host", { ACTIONS_ID_TOKEN_REQUEST_URL: "https://actions.githubusercontent.com.evil.example/idtoken" }],
  ["OIDC audience prefilled", { ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.actions.githubusercontent.com/idtoken?audience=other" }],
])("rejects %s without registry reads or writes", async (_, mismatch) => {
  const { readers, reads, commands } = fixture();
  await expect(publishRc(input, { ...env, ...mismatch }, readers)).rejects.toBeInstanceOf(PublishBatchError);
  expect([reads, commands]).toEqual([[], []]);
});

test.each([
  ["implicit channel", { approvedChannel: "" }, "rc channel"],
  ["latest", { approvedChannel: "latest" }, "rc channel"],
  ["missing package", { approvedVersions: identities.slice(1).join(" ") }, "one approval"],
  ["repeated package", { approvedVersions: [...identities, identities[0]].join(" ") }, "one approval"],
  ["mixed versions", { approvedVersions: input.approvedVersions.replace(version, old) }, "same RC"],
  ["stable version", { approvedVersions: input.approvedVersions.replaceAll(version, "0.1.0") }, "exact RC"],
  ["immutable RC0", { approvedVersions: input.approvedVersions.replaceAll(version, old) }, "already published"],
])("rejects %s approval before any reads or writes", async (_, approval, message) => {
  const { readers, reads, commands } = fixture({
    async checkout() {
      throw new Error("should not inspect checkout");
    },
  });
  await expect(publishRc({ ...input, ...approval }, env, readers)).rejects.toThrow(message);
  expect([reads, commands]).toEqual([[], []]);
});

test.each([
  { name: "@pylons/other" },
  { version: old },
  { private: true },
  { repository: undefined },
  { repository: { url: "https://github.com/surikaterna/pylons.git" } },
  { tag: "latest" },
  { dependencies: { "@pylons/contracts": old } },
  { dependencies: { "@pylons/contracts": version, "@pylons/core": version } },
  { peerDependencies: { "@pylons/contracts": version } },
  { bundledDependencies: ["@pylons/contracts"] },
  { publishConfig: { registry: "https://elsewhere.example/" } },
  { publishConfig: { tag: "latest" } },
  { publishConfig: { access: "restricted" } },
  { publishConfig: { provenanceFile: "/ambient/file" } },
  { publishConfig: { "ignore-scripts": false } },
  { publishConfig: { "//registry.npmjs.org/:_authToken": "token" } },
])("rejects unsafe packed metadata on the fourth archive: %j", async (changes) => {
  const { readers, reads, commands } = fixture({
    packed: (path) => (basename(path).includes("loader-mf") ? { ...packed(path), ...changes } : packed(path)),
  });
  await expect(publishRc(input, env, readers)).rejects.toBeInstanceOf(PublishBatchError);
  expect([reads, commands]).toEqual([[], []]);
});

test.each([
  [
    "present",
    (name: string) =>
      Response.json({ ...packument(name), versions: { [version]: { name, version } }, time: { [version]: date }, "dist-tags": { rc: version } }),
  ],
  ["historically present", (name: string) => Response.json({ ...packument(name), time: { [old]: date, [version]: date } })],
  ["redirect", () => Response.redirect("https://registry.npmjs.org/somewhere")],
  ["unauthorized", () => new Response(null, { status: 401 })],
  ["missing package", () => new Response(null, { status: 404 })],
  ["rate limit", () => new Response(null, { status: 429 })],
  ["server error", () => new Response(null, { status: 503 })],
  ["partial", (name: string) => Response.json({ name, versions: {} })],
  ["wrong name", () => Response.json(packument("@pylons/contracts"))],
  ["inconsistent tag", (name: string) => Response.json({ ...packument(name), "dist-tags": { rc: version } })],
  ["malformed JSON", () => new Response("{", { headers: { "Content-Type": "application/json" } })],
  [
    "transport error",
    () => {
      throw new Error("transport failed");
    },
  ],
] satisfies [string, (name: string) => Response][])("stops without writes when the fourth registry lookup is %s", async (_, respond) => {
  const { readers, reads, commands } = fixture();
  const get = readers.registry;
  readers.registry = (url, init) => {
    const response = get(url, init);
    return url.pathname.endsWith("loader-mf") ? response.then(() => respond("@pylons/loader-mf")) : response;
  };
  await expect(publishRc(input, env, readers)).rejects.toMatchObject({ batch: { confirmed: [], uncertain: [], unattempted: identities } });
  expect(reads).toHaveLength(4);
  expect(commands).toHaveLength(0);
});

test.each(["checkout", "approval", "retained", "tools"] satisfies (keyof Readers)[])("does not write on %s reader failure", async (key) => {
  const { readers, commands } = fixture({
    [key]: () => {
      throw new Error("integrity failure");
    },
  });
  await expect(publishRc(input, env, readers)).rejects.toThrow("integrity failure");
  expect(commands).toHaveLength(0);
});

test.each([false, new Error("timeout")])("reports the exact partial batch on failed or uncertain executor result", async (failure) => {
  const attempted: string[] = [];
  const { readers } = fixture({
    execute({ args }) {
      attempted.push(basename(args[3] ?? ""));
      if (attempted.length === 1) return true;
      if (failure instanceof Error) throw failure;
      return failure;
    },
  });
  await expect(publishRc(input, env, readers)).rejects.toMatchObject({
    batch: { confirmed: identities.slice(0, 1), uncertain: identities.slice(1, 2), unattempted: identities.slice(2) },
  });
  expect(attempted).toEqual(names.slice(0, 2).map((name) => `pylons-${name}-${version}.tgz`));
});
