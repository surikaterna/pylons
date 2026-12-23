import { useState, version } from "react";
import { jsx } from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { Card } from "../fixtures/card";
import * as refs from "../fixtures/identity";

declare global {
  interface Window {
    devCard: { clicks: number; close(): void };
  }
}

if (version !== "19.2.8" || refs.useState !== useState || refs.jsx !== jsx) throw Error("React identity");
const main = document.querySelector("main");
if (!main) throw Error("Missing main");
const root = createRoot(main);
window.devCard = {
  clicks: 0,
  close() {
    root.unmount();
    main.remove();
  },
};
main.addEventListener("click", (event) => {
  if (event.isTrusted && event.target === main.querySelector("button")) window.devCard.clicks++;
});
root.render(<Card name="Ada" />);
