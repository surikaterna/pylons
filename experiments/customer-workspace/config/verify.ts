import { deepStrictEqual, equal, ok, throws } from "node:assert/strict";
import { parsePluginDefinition } from "../../../packages/contracts/src/index.ts";
import { extract } from "../authoring/extract/index.ts";
import schema from "./customer.schema.json";
import { managed, personal } from "./hosts.ts";
import { customerValidator } from "./validate.ts";

const owner = "private-workspace-owner";
const user = "private-authorized-user";
const admin = "private-managed-admin";
const secret = "private-patch-value";
const base = extract().definition;

function definition() {
  const parsed = parsePluginDefinition({ ...base, configurationSchema: schema });
  ok(parsed.success);
  return parsed.data;
}

function rejected(action: () => unknown) {
  throws(action, (error: unknown) => {
    ok(error instanceof Error);
    ok(error.message === "Customer edit denied" || error.message === "Invalid Customer configuration");
    equal(JSON.stringify(error), "{}");
    return true;
  });
}

function verifySchema() {
  const { nameLimit, nameStyle } = schema.properties;
  const limit = (change: object) => ({ ...schema, properties: { nameLimit: { ...nameLimit, ...change }, nameStyle } });
  for (const bad of [
    null,
    { ...schema, $schema: "other" },
    { ...schema, additionalProperties: true },
    { ...schema, required: ["nameLimit"] },
    { ...schema, properties: { nameLimit, nameStyle, secret } },
    { ...schema, properties: { nameLimit, nameStyle: { ...nameStyle, enum: ["normal", secret] } } },
    { ...schema, $ref: secret },
    limit({ default: 10 }),
    limit({ type: "number" }),
    limit({ minimum: 0 }),
    limit({ maximum: 1.5 }),
    limit({ minimum: 7, maximum: 6 }),
  ]) {
    rejected(() => customerValidator(bad));
  }
  const narrow = limit({ minimum: 3, maximum: 5 });
  const validate = customerValidator(narrow);
  narrow.properties.nameLimit.maximum = 60;
  for (const nameLimit of [2, 6]) rejected(() => validate.layer({ nameLimit }));
  for (const nameLimit of [3, 5]) deepStrictEqual(validate.layer({ nameLimit }), { nameLimit });
  for (const incomplete of [{}, { nameLimit: 4 }, { nameStyle: "normal" }]) rejected(() => validate.effective(incomplete));
  rejected(() => personal({ ...base, configurationSchema: narrow }, owner, user));
}

const local = personal(definition(), owner, user);
const controlled = managed(definition(), admin);
const serialized = JSON.stringify({ ...base, configurationSchema: schema });

function verifyPublic() {
  equal(JSON.stringify(local.definition), serialized);
  equal(JSON.stringify(controlled.definition), serialized);
  for (const canary of [owner, user, admin, secret]) ok(!serialized.includes(canary));
}

function verifyEdits() {
  deepStrictEqual(local.read(), { nameLimit: 80, nameStyle: "normal" });
  deepStrictEqual(controlled.read(), { nameLimit: 40, nameStyle: "initials" });
  const patch = { nameLimit: 1, nameStyle: "initials" };
  deepStrictEqual(local.edit(owner, "workspace", patch), patch);
  patch.nameLimit = 12;
  rejected(() => local.edit(owner, "workspace", { nameLimit: 12, nameStyle: secret }));
  equal(local.read().nameLimit, 1);
  deepStrictEqual(local.edit(user, "user", { nameLimit: 120 }), { nameLimit: 120, nameStyle: "initials" });
  deepStrictEqual(local.edit(owner, "workspace", { nameLimit: 50, nameStyle: "normal" }), { nameLimit: 120, nameStyle: "normal" });
  equal(controlled.read().nameLimit, 40);
  controlled.edit(admin, patch);
  patch.nameLimit = 90;
  deepStrictEqual(controlled.edit(admin, { nameStyle: "normal" }), { nameLimit: 12, nameStyle: "normal" });
  equal(local.read().nameLimit, 120);
  ok(Object.isFrozen(local.read()) && Object.isFrozen(controlled.read()));
}

function verifyRejections() {
  const before = [local.read(), controlled.read()];
  const mixed = { nameLimit: 9, nameStyle: "initials" };
  for (const action of [
    () => local.edit(user, "workspace", mixed),
    () => local.edit(owner, "user", { nameLimit: 9 }),
    () => local.edit(user, "user", mixed),
    () => local.edit(user, "user", { nameStyle: "normal" }),
    () => controlled.edit(user, mixed),
    () => controlled.edit(owner, mixed),
  ]) {
    rejected(action);
    deepStrictEqual([local.read(), controlled.read()], before);
  }
  for (const bad of [
    null,
    [],
    secret,
    Object.create(mixed),
    Object.defineProperty({}, "nameLimit", { enumerable: true, get: () => 10 }),
    { ...mixed, [secret]: true },
    { ...mixed, nameStyle: secret },
    { nameStyle: undefined },
    { nameStyle: null },
    ...[undefined, null, "8", true, 0, -1, 121, 3.5, Number.NaN, Infinity].map((nameLimit) => ({ nameLimit })),
  ]) {
    rejected(() => local.edit(owner, "workspace", bad));
    rejected(() => local.edit(user, "user", bad));
    rejected(() => controlled.edit(admin, bad));
    deepStrictEqual([local.read(), controlled.read()], before);
  }
}

verifySchema();
verifyPublic();
verifyEdits();
verifyRejections();
verifyPublic();
