import { implementationRef } from "./implementation.ts";
import { OrderEditor, type OrderEditorProps } from "./order-editor.ts";

function expectInvalid(create: () => unknown) {
  try {
    create();
  } catch (error) {
    if (error instanceof TypeError) return;
    throw error;
  }
  throw new Error("Accepted malformed address");
}

expectInvalid(() => implementationRef<string>("orders..editor", "1.0.0"));
expectInvalid(() => implementationRef<string>("orders.editor", "01.0.0"));

const demands: OrderEditorProps[] = [];
function tryRequest(input: unknown) {
  const props = OrderEditor.parse(input);
  if (props === undefined) return false;
  demands.push(props);
  return true;
}

const edits: string[] = [];
const valid: OrderEditorProps = {
  orderId: "42",
  value: "",
  onChange: (next) => {
    edits.push(next);
  },
};
const blank: OrderEditorProps = { ...valid, orderId: " " };
if (OrderEditor.parse(blank) !== undefined) throw new Error("Expected rejection for blank ID");
for (const input of [
  null,
  undefined,
  [],
  "42",
  {},
  blank,
  { message: "Unavailable" },
  { ...valid, orderId: 42 },
  { ...valid, value: null },
  { ...valid, onChange: "change" },
  { orderId: "42", value: "" },
]) {
  if (tryRequest(input) || demands.length) throw new Error("Invalid props crossed demand boundary");
}
if (!tryRequest(valid) || demands.length !== 1 || edits.length) throw new Error("Expected one demand without editing");
const [requested] = demands;
if (requested?.orderId !== valid.orderId || requested.value !== valid.value) throw new Error("Lost editor fields");
requested.onChange("updated");
if (edits[0] !== "updated") throw new Error("Lost callback");
