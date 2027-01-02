import { deepStrictEqual } from "node:assert";
import { join } from "node:path";
import { readPlugin } from "../../../packages/authoring/src/reader.js";
import { signature } from "../../../packages/authoring/src/shape.js";
import slug from "../author/slugify-title/package.json" with { type: "json" };
import title from "../author/title-case/package.json" with { type: "json" };
import { titleAction, titlePoint } from "../title-contract.js";

const owner = { pluginId: "@pylons-demo/title-tools", definitionVersion: "1.0.0" };

// Lower the checked source directly to the title vocabulary, never to a generic v1 factory.
export function compileTitle(directory: string, name: "slugify-title" | "title-case") {
  const isSlug = name === "slugify-title";
  const expected = isSlug ? "generateSlug" : "convertTitle";
  const plugin = readPlugin(join(directory, "plugin.ts"));
  const { identity, services, contributions } = plugin;
  const [service] = services;
  const [action] = contributions;
  if (!service || services.length !== 1 || service.startup || service.handler.exportName !== expected) {
    throw new Error(`Expected one ${expected} demand service`);
  }
  if (!action || contributions.length !== 1 || action.serviceId !== service.id || action.kind !== titleAction.kind) {
    throw new Error("Expected one title action referencing the local demand service");
  }
  const handler = plugin.handlers.get(service.handler.exportName);
  if (!handler) throw new Error("Missing checked title handler");
  const shape = signature(plugin.checker, handler);
  if (shape.input !== "string" || shape.result !== "string") throw new Error("Expected a v2 string to string service");
  const provider = { capabilityId: `${identity.pluginId}.${service.id}`, contractVersion: titleAction.version };
  if (Object.keys(action.data).length !== 1 || !action.data.label) throw new Error("Expected only the title action label");
  const metadata = { label: action.data.label, owner, pointId: titlePoint.id, pointVersion: titlePoint.version };
  const declaration = {
    name: `@pylons-demo/${identity.pluginId}`,
    version: identity.definitionVersion,
    private: true,
    type: "module",
    pylons: {
      schemaVersion: 1,
      displayName: identity.name,
      contributions: [{ id: action.id, kind: action.kind, required: action.required, metadata, provider }],
      dependencies: [],
      configurationSchema: { type: "object", additionalProperties: false },
      extensions: [extension(provider, isSlug)],
    },
  };
  // The devhost still discovers a static package. Don't ship a different declaration.
  deepStrictEqual(declaration, isSlug ? slug : title);
  return { declaration, source: handler.text };
}

function extension(provider: { capabilityId: string; contractVersion: string }, isSlug: boolean) {
  return {
    id: isSlug ? "provider" : "title-case-provider",
    artifactKey: "factory",
    hosts: isSlug ? ["browser", "server"] : ["browser"],
    hostContractVersion: "1",
    provides: [provider],
    activation: { kind: "demand-capability", capability: provider },
    dependencies: [{ kind: "plugin", definition: owner, required: true }],
  };
}
