import assert from "node:assert/strict";
import { cwd } from "node:process";
import { field, load } from "./vendor";

const vite = await load("vite");
assert.equal(field(vite, "version"), "5.4.21");
const resolveConfig = field(vite, "resolveConfig");
const react = field(await load("@vitejs/plugin-react"), "default");
assert(typeof resolveConfig === "function" && typeof react === "function");
const config: unknown = await resolveConfig({ configFile: false, envFile: false, plugins: [react()] }, "serve");
const plugins = field(config, "plugins");
assert(Array.isArray(plugins));
const babel: unknown = plugins.find((plugin: unknown) => field(plugin, "name") === "vite:react-babel");
const transform = field(field(babel, "transform"), "handler");
assert(typeof transform === "function");
const tsx = 'import {useState} from "react"; export function Counter(){const [count] = useState(0); return <span>{count}</span>}';
const id = `${cwd()}/Counter.tsx`;
const output: unknown = await transform(tsx, id);
const code = field(output, "code");
assert(typeof code === "string");
for (const marker of ["/@react-refresh", "$RefreshReg$(", "$RefreshSig$(", "import.meta.hot.accept(", "validateRefreshBoundaryAndEnqueueUpdate"]) {
  assert(code.includes(marker), marker);
}
assert.equal(await transform(tsx, id, { ssr: true }), undefined);
assert.equal(field(await load("react"), "version"), "19.2.8");
assert.equal(field(await load("react-dom"), "version"), "19.2.8");
console.log(`Bun ${Bun.version}: Vite 5.4.21 / plugin-react 4.7.0 / react-refresh 0.17.0 client transform and SSR exclusion passed`);
