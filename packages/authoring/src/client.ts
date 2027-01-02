import type { extract } from "./index.js";
import { clientShape, type signature } from "./shape.js";

type Binding = ReturnType<typeof extract>["bindings"][number];

export function emitClient(binding: Binding, shape: ReturnType<typeof signature>) {
  const { input, output, validator } = clientShape(shape);
  const parameter = shape.argument ? `, input: ${input}` : "";
  const source = `import { snapshotJson, type Capability, type InvocationContext, type InvocationFailure, type JsonValue, type Result } from "@pylons/contracts";

interface Port {
  invoke(capability: Capability, input: JsonValue, context: InvocationContext): Promise<Result<JsonValue, InvocationFailure>>;
}

${validator}

export async function call(port: Port, context: InvocationContext${parameter}): Promise<Result<${output}, InvocationFailure>> {
  const response = await port.invoke(${JSON.stringify(binding.capability)}, ${shape.argument || "null"}, context);
  if (!response.success) return response;
  try {
    const data = snapshotJson(response.data);
    if (validResult(data)) return { success: true, data };
  } catch {
    // Non-JSON successes are also provider failures.
  }
  return { success: false, error: { code: "provider-failed" } };
}
`;
  return { binding, entry: "./client.generated.ts", source };
}
