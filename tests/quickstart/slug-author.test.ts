import { expect, test } from "bun:test";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { type OwnedResource, type Provider, parsePluginPackage } from "@pylons/contracts";
import { factory } from "../../examples/host-plugin-quickstart/author/slugify-title/handler.js";
import fixture from "../../examples/host-plugin-quickstart/author/slugify-title/package.json" with { type: "json" };
import { factory as titleFactory } from "../../examples/host-plugin-quickstart/author/title-case/handler.js";
import titleFixture from "../../examples/host-plugin-quickstart/author/title-case/package.json" with { type: "json" };
import { buildAuthor, buildTitle } from "../../examples/host-plugin-quickstart/build-author.js";
import operator from "../../examples/host-plugin-quickstart/install/operator.json" with { type: "json" };
import { materializeInstall } from "../../examples/host-plugin-quickstart/materialize-install.js";
import { readInstall } from "../../examples/host-plugin-quickstart/read-install.js";
import { compileTitle } from "../../examples/host-plugin-quickstart/tools/title-declaration.js";
import { isFactory } from "../feasibility/factory-guard.js";

const example = join(import.meta.dir, "../../examples/host-plugin-quickstart");
const author = join(example, "author/slugify-title");

async function scratch(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp("/tmp/opencode/pylons-slug-test-");
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("literal slug declaration is deterministic and rejects invalid service references and shapes", async () => {
  await scratch(async (directory) => {
    const entry = await Bun.file(join(author, "plugin.ts.in")).text();
    const path = join(directory, "plugin.ts");
    const handler = join(directory, "generateSlug.ts");
    await copyFile(join(author, "generateSlug.ts"), handler);
    await writeFile(path, entry);
    const first = compileTitle(directory, "slugify-title");
    expect(fixture).toEqual(first.declaration);
    expect(parsePluginPackage(first.declaration).success).toBe(true);
    expect(JSON.stringify(compileTitle(directory, "slugify-title"))).toBe(JSON.stringify(first));
    await writeFile(path, entry.replace('requires: ["generate"]', 'requires: ["missing"]'));
    expect(() => compileTitle(directory, "slugify-title")).toThrow(/plugin\.ts:.*missing/);
    await writeFile(path, entry.replace("handler: generateSlug", "handler: generateSlug, startup: true"));
    expect(() => compileTitle(directory, "slugify-title")).toThrow("demand service");
    await writeFile(path, entry);
    await writeFile(handler, "export async function generateSlug(input: { title: string }) { return input.title; }");
    expect(() => compileTitle(directory, "slugify-title")).toThrow("v2 string to string");
    await writeFile(handler, "export async function generateSlug(input: string) { return { slug: input }; }");
    expect(() => compileTitle(directory, "slugify-title")).toThrow("v2 string to string");
  });
}, 20000);

test("title-case compiles independently and rejects metadata drift and a record result", async () => {
  await scratch(async (directory) => {
    const source = join(example, "author/title-case");
    const entry = await Bun.file(join(source, "plugin.ts.in")).text();
    const path = join(directory, "plugin.ts");
    const handler = join(directory, "convertTitle.ts");
    await copyFile(join(source, "convertTitle.ts"), handler);
    await writeFile(path, entry);
    const compile = () => compileTitle(directory, "title-case");
    const first = compile();
    expect(titleFixture).toEqual(first.declaration);
    expect(compile()).toEqual(first);
    await writeFile(path, entry.replace("Convert to title case", "Other label"));
    expect(compile).toThrow();
    await writeFile(path, entry);
    await writeFile(handler, "export async function convertTitle(title: string) { return { title }; }");
    expect(compile).toThrow("v2 string to string");
  });
}, 15000);

async function checkArtifact(install: string, route: string, script: Uint8Array<ArrayBuffer>) {
  const path = join(install, route);
  expect((await readInstall(install)).artifact(route)).toEqual(script);
  const modified = script.slice();
  modified[0] = modified[0] === 0 ? 1 : 0;
  await writeFile(path, modified);
  // A fresh reader must verify disk bytes rather than reuse a published route.
  await expect(readInstall(install)).rejects.toThrow(`Unapproved remote script: ${route}`);
  await writeFile(path, script);
}

async function exerciseTitleRelease(bytes: Uint8Array) {
  const source = new TextDecoder().decode(bytes);
  const selected: unknown = await runInNewContext(`${source}
    example_title_case.init({});
    example_title_case.get("./factory").then(load => load().factory);
  `);
  if (!isFactory(selected)) throw new Error("Missing emitted title factory");
  await exerciseFactory(selected, titleFixture, "title-case.convert", "My First Post", ["   ", "ß".repeat(200)]);
}

test("install profiles reject same-length tampering and the approved title MF factory runs", async () => {
  await scratch(async (directory) => {
    const release = await buildAuthor(directory);
    const install = await materializeInstall(directory, release);
    expect(await readdir(join(install, "artifacts"))).toEqual(["slugify-title.js"]);
    expect(await Bun.file(join(install, "declarations/slugify-title.package.json")).json()).toEqual(fixture);
    expect(await Bun.file(join(install, "operator.json")).json()).toEqual(operator);
    const script = Bun.file(release.artifact);
    expect(script.size).toBeLessThanOrEqual(16384);
    expect(await script.text()).not.toMatch(/typescript|@pylons\/authoring|definePlugin/);
    const bytes = await script.bytes();
    await checkArtifact(install, "/artifacts/slugify-title.js", bytes);

    const title = await buildTitle(directory, "title-case", join(directory, "title-case-release"));
    expect(titleFixture).toEqual(title.declaration);
    expect(parsePluginPackage(title.declaration).success).toBe(true);
    expect(Bun.file(title.artifact).size).toBeLessThanOrEqual(16384);
    expect(await Bun.file(title.artifact).text()).not.toMatch(/typescript|@pylons\/authoring|definePlugin|slugify-title/);
    await copyFile(title.artifact, join(install, "artifacts/title-case.js"));
    await writeFile(join(install, "declarations/title-case.package.json"), JSON.stringify(title.declaration));
    for (const file of ["installed.json", "operator.json"]) {
      await copyFile(join(example, "install-with-title-case", file), join(install, file));
    }
    await checkArtifact(install, "/artifacts/slugify-title.js", bytes);
    const titleBytes = await Bun.file(title.artifact).bytes();
    await checkArtifact(install, "/artifacts/title-case.js", titleBytes);
    await exerciseTitleRelease(titleBytes);
  });
}, 15000);

async function exerciseFactory(selected: typeof factory, fixture: typeof titleFixture, capabilityId: string, output: string, invalid: string[]) {
  const definition = { pluginId: fixture.name, definitionVersion: fixture.version };
  const cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };
  const resources: OwnedResource[] = [];
  const providers: Provider[] = [];
  let disposed = 0;
  const active = await selected.activate({
    generation: { definition, generationId: "test", desiredRevision: "test" },
    host: "browser",
    configuration: { schemaVersion: 2, definition, revision: "test", values: {} },
    cancellation,
    providers: {
      register(capability, provider) {
        expect(capability).toEqual({ capabilityId, contractVersion: "2" });
        providers.push(provider);
        return {
          success: true,
          data: {
            dispose() {
              disposed++;
            },
          },
        };
      },
    },
    resources: { own: (resource) => resources.push(resource) },
  });
  const [provider] = providers;
  if (!active.success || !provider) throw new Error("Expected active title provider");
  expect(await provider.invoke("my FIRST post", { cancellation })).toEqual({ success: true, data: output });
  expect(await provider.invoke("1".repeat(200), { cancellation })).toEqual({ success: true, data: "1".repeat(200) });
  for (const input of [...invalid, "a".repeat(201), { title: "v1" }]) {
    expect(await provider.invoke(input, { cancellation })).toEqual({ success: false, error: { code: "invalid-input" } });
  }
  const pending = provider.invoke("Post", { cancellation });
  cancellation.cancelled = true;
  expect(await pending).toEqual({ success: false, error: { code: "cancelled" } });
  await active.data.cleanup();
  for (const resource of resources) await resource.cleanup();
  expect(disposed).toBe(1);
}

test("real v2 factories bound inputs, observe cancellation and withdraw registration", async () => {
  await exerciseFactory(factory, fixture, "slugify-title.generate", "my-first-post", ["!!!"]);
  await exerciseFactory(titleFactory, titleFixture, "title-case.convert", "My First Post", ["   ", "ß".repeat(200)]);
});
