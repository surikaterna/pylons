import type { PluginDefinition } from "../../../packages/contracts/src/index.ts";
import { type CustomerConfig, customerValidator } from "./validate.ts";

type Layer = Partial<CustomerConfig>;

function denied(): never {
  throw Error("Customer edit denied");
}

export function personal(definition: PluginDefinition, workspaceOwner: string, authorizedUser: string) {
  const validate = customerValidator(definition.configurationSchema);
  const defaults = validate.effective({ nameLimit: 80, nameStyle: "normal" });
  let workspace: Layer = {};
  let user: Layer = {};
  const resolve = (base: Layer, override: Layer) => validate.effective({ ...defaults, ...base, ...override });

  function edit(actor: string, target: "workspace" | "user", input: unknown) {
    const patch = validate.layer(input);
    if (target === "workspace" && actor === workspaceOwner) {
      const next = { ...workspace, ...patch };
      const result = resolve(next, user);
      workspace = next;
      return result;
    }
    if (target !== "user" || actor !== authorizedUser || patch.nameStyle !== undefined) denied();
    const next = { ...user, ...patch };
    const result = resolve(workspace, next);
    user = next;
    return result;
  }

  return { definition, read: () => resolve(workspace, user), edit };
}

export function managed(definition: PluginDefinition, admin: string) {
  const validate = customerValidator(definition.configurationSchema);
  const defaults = validate.effective({ nameLimit: 40, nameStyle: "initials" });
  let overrides: Layer = {};
  const resolve = (layer: Layer) => validate.effective({ ...defaults, ...layer });

  function edit(actor: string, input: unknown) {
    if (actor !== admin) denied();
    const next = { ...overrides, ...validate.layer(input) };
    const result = resolve(next);
    overrides = next;
    return result;
  }

  return { definition, read: () => resolve(overrides), edit };
}
