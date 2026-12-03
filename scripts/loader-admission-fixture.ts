import type { LoadRequest } from "@pylons/contracts";
import type { LoaderOptions } from "@pylons/loader-mf/server";

type Settings = { options: LoaderOptions; request: LoadRequest };

export function admissionFixture(data: Settings, scenario: string): void {
  const mapping = data.options.mappings[0];
  if (!mapping) throw new Error("invalid-mapping");
  if (scenario === "duplicate-row") data.options = { ...data.options, mappings: [mapping, { ...mapping, container: "another_container" }] };
  if (scenario === "malformed-binding") {
    const binding = { ...mapping.binding, unexpected: true };
    data.options = { ...data.options, mappings: [{ ...mapping, binding }] };
    data.request = { ...data.request, binding };
  }
  if (scenario === "duplicate-extension") {
    const definition = { ...mapping.definition, extensions: [data.request.extension, data.request.extension] };
    data.options = { ...data.options, mappings: [{ ...mapping, definition }] };
    data.request = { ...data.request, definition };
  }
  if (scenario === "array-order") {
    const extension = { ...data.request.extension, hosts: [...data.request.extension.hosts].reverse() };
    data.request = { ...data.request, extension, definition: { ...data.request.definition, extensions: [extension] } };
  }
  if (scenario === "reordered") {
    const definition = { ...mapping.definition, configurationSchema: { options: { first: 1, second: [2, 3] }, type: "object" } };
    data.options = { ...data.options, mappings: [{ ...mapping, definition }] };
    data.request = {
      ...data.request,
      definition: { ...definition, configurationSchema: { type: "object", options: { second: [2, 3], first: 1 } } },
    };
  }
}
