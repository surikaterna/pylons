import { createRoot, type Root } from "react-dom/client";
import { Counter } from "./Counter";

declare global {
  var fixtureRoot: Root;
}

const container = document.querySelector("main");
if (!container) throw Error("Missing fixture root");
globalThis.fixtureRoot = createRoot(container);
fixtureRoot.render(<Counter />);
