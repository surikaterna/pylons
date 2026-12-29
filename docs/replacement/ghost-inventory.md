# Ghost replacement inventory (M0)

`armada-62r3d.1` · Ghost `master` at `146f7336a3e70412e764c07e566edcbf54803836`.
This is a static migration baseline, not a tenant manifest, usage ranking,
deployment plan or proof that any remote loads. Paths below are in Ghost.

## Project map

Each row names a directory under `plugins/`. Read `package.json` → `ghost`
for contributions, activation and `dependsOn` (not npm dependencies);
`vite.config.ts` → `exposes` for MF entry points. All expose `./pluginContract`.
Additional `./plugin…` keys: P Parts, C Components, S Services, W Slots,
L LayerSurfaces. Empty maps count as exposes, **not** providers. `!` means
`onStartup`; otherwise lazy by default. `+` means the contract entry exports
`activate`, independent of eagerness. `—` means none in that column.

Dependencies are required unless marked `?`. Service names abbreviate
`ghost.<name>.Service`; B = `ghost.shadcn.theme-bridge`, U = `ghost.ui`.
All declared ranges are `^1.0.0` except vessel's three `^0.1.0` dependencies.
F = `ghost.component.jsonform.control`, E = `ghost.component.entity-list.seed`.
The last column reports source references, not verified execution.

### Production-facing candidates (16, including partial domain implementations)

| Project | Contributions | Extra MF / activation | Declared dependencies | Observed edges or behavior |
| --- | --- | --- | --- | --- |
| action-palette-plugin | actions, keybindings | PCS + | — | Registers toggle; lists actions, quick-picks and executes a dynamic ID |
| view-picker-plugin | actions, keybindings | PCS + | — | Registers open; lists views, quick-picks and opens selected definition |
| group-context-plugin | parts | P | context, syncStatus | Both; reads/applies group selection, disables on degraded sync |
| theme-default-plugin | themes | — | — | Five themes; host theme discovery, not a service export |
| shadcn-theme-bridge-plugin | capabilities | S !+ | — | Injects/removes CSS; provides B service |
| ghost-ui-plugin | — | ! | B | Contract via `src/index.ts` imports UI and global CSS, not a component provider |
| ghost-motion-plugin | capabilities, sections, configuration | CS !+ | U, B | Optional hook registration; provides `ghost.motion.service` and `ghost.motion.settings-panel` |
| appearance-settings-plugin | parts | P | theme, pluginRegistry? | Theme, activityStatus and optional raw runtime registry → dynamic sections including Motion |
| keybindings-plugin | parts | P ! | keybinding, U, B | Reads/edits overrides via keybinding; React recording UI |
| pending-chord-indicator-plugin | slots | PCSW + | — | No-op activation; slot subscribes to keybinding sequence events |
| topbar-widgets-plugin | slots, actions, keybindings | PCSW + | — | Caches API; activityStatus, workspace events and workspace actions; toggle handler not established here |
| shared-ui-capability-plugin | capabilities | PCS | — | Provides F and E, imports UI package; empty parts/services maps |
| domain-vessel-view-plugin | parts, actions, selection | PCS | `ghost.shared.ui-capabilities`, F, E | Resolves both components asynchronously; demo form and seed; order receiver |
| domain-unplanned-orders-plugin | parts, actions, selection | PCS | — | Placeholder part; vessel receiver, no direct vessel call established |
| settings-panel-plugin | parts | P | configuration?, U, B | React `useService` → configuration, pluginRegistry and pluginConfigCatalog; browser and diagnostics |
| plugins-panel-plugin | parts | P | pluginRegistry, pluginManagement, syncStatus, U, B | All three services; subscribes to registry, controls plugin lifecycle |

### Starter, sample and example fixtures (9)

| Project | Contributions | Extra MF / activation | Declared dependencies | Fixture boundary |
| --- | --- | --- | --- | --- |
| plugin-starter | parts | PCS | — | Starter part |
| sample-contract-consumer-plugin | parts | PCS | — | Sample part mount |
| example-layer-anchor-showcase-plugin | layerSurfaces | L | — | 16 anchor combinations |
| example-layer-background-plugin | layerSurfaces | L | — | Background |
| example-layer-custom-plugin | layers, layerSurfaces | L | — | Own `widgets` layer and clock |
| example-layer-modal-plugin | layerSurfaces | L | — | Modal |
| example-layer-notification-plugin | layerSurfaces | L | — | Three notifications |
| example-layer-overlay-plugin | layerSurfaces | L | — | Lock overlay |
| example-layer-panel-plugin | layerSurfaces | L | — | Panel |

`packages/plugin-contracts/src/types.ts` → `PluginContributions` has **18**
keys. The tables exercise 11 distinct declaration kinds. The other seven are
`views`, `menus`, `derivedLanes`, `dragDropSessionReferences`,
`popoutCapabilities`, `branding` and `routes`. The strict
`pluginContributionsSchema` in `schemas.ts` lists only the first 17 type
keys: `routes` is type-only at this boundary. Do not infer support from a
type, or remove unused kinds without checking host and external inputs.

## Activation and coupling evidence

- `packages/shell/src/app/bootstrap.ts` registers builtins before
  `plugin-registry-activation.ts` filters enabled descriptors by startup
  event. `plugin-activation-plan.ts` orders **in-set plugin** dependencies
  by concurrent layers and rejects cycles. With all four declarations
  propagated: B → U → Motion and Keybindings. This does not order arbitrary
  service lookups. See `plugin-api/action-service.ts` for action demand,
  `theme-activation.ts` for `onThemeNeeded`, and
  `plugin-management-service-registration.ts` for explicit activation.
  Actual descriptors, enablement, trigger coverage and provider availability
  are unknown; an expose alone does not establish activation.
- Under each project, trace `src/plugin-contract-expose.ts` into
  `plugin-activate.ts`, `plugin-parts*.ts`, `plugin-slots-expose.ts` and
  `components/` as applicable. Both domain `plugin-activate.ts` files contain
  logging stubs **not re-exported** by their contracts. Both selection
  declarations have empty interests. Treat the pair as an intent/selection
  parity case, not a proven runtime cycle.
- Appearance's `src/plugin-parts.ts` filters `config.appearance`, subscribes
  to the registry and resolves `section.component`. Motion declares that
  target and exposes a mount in `src/plugin-components-expose.ts`. Settings
  selects enabled configuration owners dynamically; Motion's
  `src/motion-persistence.ts` also uses local storage. Do not assume a write
  through Settings updates Motion. No direct consumer of the Motion or B
  service is inferred from a plugin dependency or `@ghost-shell/ui` import.
- Topbar's `src/workspace-menu.ts` constructs `shell.workspace.switch.N`,
  also requests create/delete and has direct workspace fallbacks. Palette
  targets, section providers, workspace IDs and catalog owners depend on
  runtime data. Static searches miss indirect wrappers and external plugins;
  capture actual IDs, failures and disposal before cutting any such edge.

## Host boundary by call shape

Sources: `packages/plugin-contracts/src/{ghost-api,plugin-services,hooks,context-contribution-registry}.ts`
and sibling `*-service.ts` files. State is a synchronous read or live value
unless noted; events require cleanup. A synchronous return does not imply
completed persistence. These contracts are broader than observed plugin use.

| Surface | Synchronous operations | Promise operations | Events | State / snapshots |
| --- | --- | --- | --- | --- |
| actions | registerAction | getActions, executeAction | onDidChangeActions | enabled/disabled descriptors via getActions |
| window / QuickPick | createQuickPick, showNotification, show, hide, dispose | showQuickPick, showInputBox | onDidChangeWindows; picker onDidChangeValue, onDidChangeActive, onDidAccept, onDidHide | windowId, isPopout, getWindows, picker value/items |
| views / optional menus and router | openView, resolve, createPluginRouter | dispatch | — | getViewDefinitions |
| workspaces | switchTo, createWorkspace, renameWorkspace, deleteWorkspace | — | onDidChangeWorkspaces | getActiveWorkspace, getWorkspaces |
| layout | — | — | onDidChangeMode | mode, capabilities, isOverridden |
| activation / optional context | getService, hasService, registerService, contribute | — | subscribe | createState proxy, get, owned subscriptions |
| theme | setTheme, setBackground, setCustomBackground, clearCustomBackground | loadAllThemes | — | listThemes, getActiveThemeId, listBackgrounds, getActiveBackground, getThemePalette |
| activityStatus | startActivity, token.dispose | withActivity | onDidChange | activityCount |
| context / syncStatus | applyContextValue | — | — | getGroupSelectionContext, isSyncDegraded |
| keybinding | addOverride, removeOverride, resetAllOverrides, exportOverrides, importOverrides | — | onDidKeySequencePending, onDidKeySequenceCompleted, onDidKeySequenceCancelled | getKeybindings, getOverrides |
| pluginRegistry / pluginManagement | togglePlugin | activatePlugin | subscribe | getSnapshot, getPluginNotice |
| raw mount registry | — | resolveComponentCapability | subscribe | getSnapshot (not the service facade) |
| configuration (observed) | set called without await | return contract external | onChange | get; inspector probes inspect |
| pluginConfigCatalog | — | — | — | getSchema, getSchemas, getSchemasByOwner |
| hook registry | add, transition onEnter | transition onExit | registration disposable | — |

`packages/shell/src/builtin-service-descriptors.ts` has **ten** pre-activation
entries despite its count comment. Configuration, sync status, context and
keybinding can be skipped. Use `*-registration.ts` and contract constants
for lookup IDs, not descriptor labels (e.g. `ghost.config.Service` versus
`ghost.configuration.Service`, `ghost.hook-registry.Service` versus
`ghost.hooks.registry`; layout uses `ghost.layout`). The configuration
interface comes from `@weaver/config-types`; observed calls are in Settings
`src/components/{plugin-settings-editor,config-tree-inspector}.tsx`.
`shell-hydrate.ts` and `plugin-config-catalog-registration.ts` separately
register the lazy schema service. **Catalog replacement is deferred**:
preserve that dependency and missing-service behavior; no new discovery,
distribution or tenant catalog design here.

## Proposed migration order and reversible gates

This is the proposed [M8 rollout](README.md), not startup order. For **each** row compare
the same inputs in separate old and candidate runs, including missing
dependencies, failure, disable, remount and teardown. Keep Ghost's domain
logic, UI renderers, data, accessibility and host policy. Replace only the
named loading/registration/ownership paths after parity. Stop and dispose
the current owner before switching; never run two lifecycles for one plugin
or mirror writes. On mismatch reconcile committed writes, restore prior
selection and compatible state, then restart the cohort and rerun its gate
without replaying mutations. If isolation across a shared
edge is unproven, widen the atomic cohort before cutover, not the live bridge.

| Cohort | Replace / retain | Required parity before switching |
| --- | --- | --- |
| 0 Starter + sample | Replace contract/part plumbing; keep minimal fixtures | Same discovery and mount, unknown part behavior, clean reopen |
| 1 Palette + view picker | Replace action activation; keep host actions, pickers and views | Cold first choice executes once, cancel executes nothing, focus returns, no stale handler |
| 2 Group context | Replace part binding; keep selection and sync authority | Same input, apply, degraded and missing-context behavior |
| 3 Default theme + B + U + Motion + Appearance | Replace startup, theme and section wiring together; keep CSS, palette, local preferences and transition policy | Ordered startup, lazy theme load, background/activity, section remount and hook cleanup; no duplicated styles |
| 4 Keybindings + chord indicator + topbar | Replace part/slot subscriptions; keep shortcut engine, workspace and activity owners | Override import/reset, pending→complete/cancel, workspace fallback and busy count; no leaked timers or duplicate actions |
| 5 Shared UI + both domain projects | Replace provider lookup and part binding; keep form/controller and intent semantics | Both capabilities, missing provider, edits, selection metadata, late resolution after unmount; distinguish stubs from handlers |
| 6 Settings + plugins panel | Replace panel bindings last among host controls; keep config layers, schema source and management policy | Owner selection, save/readback, absent schema, registry refresh, toggle/activate failure and degraded mode; no self-replay |
| 7 Seven layer examples | Replace surface resolution; keep layer layout, stacking and input policy | Anchor matrix, custom layer, notification order, modal focus and overlay cleanup; fixture evidence only |

Prioritize **P0** lifecycle-sensitive state: pending chord cancellation,
workspace/activity subscriptions, registry snapshots and stale async mounts.
**P1** covers user edits and persistence: Settings layer writes, Motion
preferences and `shared-ui-capability-plugin/src/jsonform/FormField.tsx`
field subscriptions. **P2** covers local presentation such as PluginsPanel
search/filter and card expansion. Test each at its current owner before
proposing shared state; `createState` in a contract is not evidence that
these projects use it.

## Reproduce from Git objects

Run in the Ghost checkout with Git and jq. Expect 25 rows, four startup
declarations and 11 unique contributed keys. Compare entry keys and follow
imports; grep hits include declarations and may include tests.

```sh
r=146f7336a3e70412e764c07e566edcbf54803836
git ls-tree -r --name-only "$r" plugins |
  grep -E '^plugins/[^/]+/package.json$' |
  while read -r p; do
    git show "$r:$p" | jq -c --arg p "$p" \
      '[$p,.name,.ghost.activationEvents,.ghost.dependsOn,((.ghost.contributes // {})|keys)]'
  done
git grep -nE '"\./plugin[A-Z]|export .*activate|getService|useService|resolveComponentCapability|api\.' \
  "$r" -- 'plugins/*/vite.config.ts' 'plugins/*/src/*'
git show "$r:packages/plugin-contracts/src/types.ts" | sed -n '/interface PluginContributions {/,/^}/p'
git show "$r:packages/plugin-contracts/src/schemas.ts" | sed -n '/const pluginContributionsSchema =/,/strict();/p'
git grep -nE 'serviceId:|services: \[\{|activateByStartupEvent' "$r" -- packages/shell/src
```
