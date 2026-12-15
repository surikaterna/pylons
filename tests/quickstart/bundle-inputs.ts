import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";

const ordinaryInput =
  /^(?:examples\/host-plugin-quickstart\/[^/]+\.ts|node_modules\/(?:@pylons\/(?:contracts|core|loader-mf)\/dist\/|@module-federation\/(?:runtime|runtime-core|sdk|error-codes)\/dist\/))/;
const optionalInput = /^node_modules\/@pylons\/(?:core\/dist\/(?:candidate|local-debug|local-plan|host(?:-[\w-]+)?)|contracts\/dist\/abort)\./;

export async function verifyBundle(inputs: readonly string[]) {
  const root = await realpath(process.cwd());
  for (const input of inputs) {
    const expected = resolve(root, input);
    assert.ok(
      ordinaryInput.test(input) && !optionalInput.test(input) && !/\/(?:author|fixtures|install|vite|devhost|\.\.)\//.test(input),
      `Unexpected normal editor input: ${input}`,
    );
    assert.ok(expected.startsWith(`${root}${sep}`), `Input escapes packed consumer: ${input}`);
    assert.equal(await realpath(expected), expected, `Input is not local to the packed consumer: ${input}`);
  }
  const entries = ["contracts/dist/index.js", "core/dist/index.js", "loader-mf/dist/browser.js"];
  for (const entry of entries) {
    assert.ok(inputs.includes(`node_modules/@pylons/${entry}`), `Bundle did not use installed ${entry}`);
  }
  return inputs.length;
}
