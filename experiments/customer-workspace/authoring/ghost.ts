import type { AsyncHandler, DefinePlugin } from "./definitions.ts";

export { defineService } from "./definitions.ts";

type View<Requires extends readonly string[]> = { id: string; title: string; requires: Requires };
type Theme = { id: string; tokens: { surface: string; foreground: string; accent: string } };
type Action<Run extends AsyncHandler> = { id: string; handler: Run };
type Contribution = (View<readonly string[]> & { kind: "view" }) | (Theme & { kind: "theme" }) | (Action<AsyncHandler> & { kind: "action" });

// Type-only authoring surface. There is deliberately no runtime registration.
export declare const definePlugin: DefinePlugin<Contribution>;
export declare function defineView<const Requires extends readonly string[]>(view: View<Requires>): View<Requires> & { kind: "view" };
export declare function defineTheme(theme: Theme): Theme & { kind: "theme" };
export declare function defineAction<Run extends AsyncHandler>(action: Action<Run>): Action<Run> & { kind: "action" };
