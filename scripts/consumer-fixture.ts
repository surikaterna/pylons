export function runtimeConsumer(specifier: string): string {
  return `import {parseArtifactBinding, parsePluginPackage, parsePluginDefinition, parseInstallationInventory, parseConfigSideband, parseResolvedPlan, snapshotJson} from ${JSON.stringify(specifier)};
${runtimeAssertions}`;
}

const runtimeAssertions = `const assert = (condition) => { if (!condition) throw new Error("Contracts consumer assertion failed"); };
const definition = {schemaVersion:1,identity:{pluginId:"fixture",name:"Fixture",definitionVersion:"definition-1"},contributions:[],extensions:[],dependencies:[]};
const ref = {pluginId:definition.identity.pluginId,definitionVersion:definition.identity.definitionVersion};
const extension={id:"validation",artifactKey:"validation-code",hosts:["server","browser","cli"],hostContractVersion:"1",provides:[{capabilityId:"validation",contractVersion:"1"}],activation:{kind:"startup"},dependencies:[]};
const binding={extensionId:"validation",artifactKey:"validation-code",artifactVersion:"artifact-1",locator:"https://fixture.invalid/plugin.js",integrity:{algorithm:"sha256",digest:"a".repeat(64)},loaderId:"fake"};
const parsedBinding=parseArtifactBinding(binding);
assert(parsedBinding.success && parsedBinding.data !== binding && Object.isFrozen(parsedBinding.data.integrity));
assert(!parseArtifactBinding({...binding, extra:true}).success && !parseArtifactBinding(definition).success);
const original={ metadata:[{ enabled:true }] }, frozen=snapshotJson(original);
original.metadata[0].enabled=false;
assert(frozen.metadata[0].enabled && [frozen,frozen.metadata,frozen.metadata[0]].every(Object.isFrozen));
let getterReads=0;
for (const invalid of [{get secret(){getterReads++; return true;}}, {undefined}, new Date(), "x".repeat(1000001)]) {
  let rejected=false; try { snapshotJson(invalid); } catch { rejected=true; } assert(rejected);
}
assert(getterReads===0);
const executable=parsePluginDefinition({...definition,extensions:[extension]});
assert(executable.success && executable.data.identity.name==="Fixture" && executable.data.extensions[0].provides[0].contractVersion==="1");
const metadata = parsePluginDefinition(definition); assert(metadata.success && metadata.data.extensions.length === 0);
const authored={name:"@fixture/validation",version:"1.2.3",pylons:{schemaVersion:1,displayName:"Author",contributions:[],extensions:[extension],dependencies:[]}};
const pkg=parsePluginPackage(authored);
assert(pkg.success && pkg.data.identity.pluginId==="@fixture/validation" && pkg.data.identity.definitionVersion==="1.2.3" && pkg.data.identity.name==="Author" && pkg.data.extensions[0].id==="validation");
let loads=0, activations=0; const providers=[];
const factory = { async activate(context) { activations++; const provider = { async invoke(input,request) { return {success:true,data:{input,values:context.configuration.values,generation:context.generation.generationId,label:request.hostContext}}; } }; context.providers.register({capabilityId:"validation",contractVersion:"1"},provider); return {success:true,data:{async cleanup(){return {success:true,data:undefined};}}}; } };
const loader = {async load(){loads++; return {success:true,data:factory};}};
assert(loads===0 && activations===0);
const cancellation={cancelled:false,onCancel(){return {dispose(){}};}};
const config=(minimum)=>({schemaVersion:2,revision:"r",definition:ref,values:{minimum}});
const inventory={schemaVersion:3,revision:"r",installations:[{definition:ref,enabled:true,selectedExtensions:["validation"],operatorBindings:[binding]}]};
const installed=parseInstallationInventory(inventory);
assert(installed.success && !("scope" in installed.data) && !("validity" in installed.data) && installed.data.installations[0].operatorBindings[0].integrity.digest==="a".repeat(64));
const wire={schemaVersion:3,inventory,definitions:[{...definition,extensions:[extension]}],configs:[config(3)],provenance:{sourceId:"fixture",revision:"r",authorizationId:"verified"}};
const plan=parseResolvedPlan(wire);
assert(plan.success && plan.data.provenance.authorizationId==="verified" && plan.data.configs[0].values.minimum===3 && plan.data.definitions[0].extensions[0].artifactKey==="validation-code" && plan.data.inventory.installations[0].selectedExtensions[0]==="validation");
const loaded=await loader.load({definition:executable.data,extension,host:"server",binding,cancellation});
for (const [generationId,minimum] of [["a",3],["b",8]]) {
const parsed=parseConfigSideband(config(minimum));assert(parsed.success && !("scope" in parsed.data) && parsed.data.definition.pluginId==="fixture" && parsed.data.values.minimum===minimum);
await loaded.data.activate({generation:{definition:definition.identity,generationId,desiredRevision:"r"},host:"server",configuration:parsed.data,cancellation,providers:{register(capability,provider){providers.push(provider);return {success:true,data:{dispose(){}}};}},resources:{own(){}}});
}
const request=hostContext=>({hostContext,cancellation});
const resultA=await providers[0].invoke(null,request("first"));
const resultB=await providers[1].invoke(null,request("second"));
assert(resultA.data.values.minimum===3 && resultB.data.values.minimum===8 && resultA.data.label==="first" && resultB.data.label==="second" && resultA.data.generation!==resultB.data.generation);
assert(loads===1 && activations===2);
assert(!parsePluginDefinition({...definition,displayName:"unsupported"}).success);
for (const [read, wrongRoot] of [[parsePluginDefinition,authored],[parsePluginPackage,definition],[parseInstallationInventory,definition],[parseConfigSideband,inventory],[parseResolvedPlan,inventory]]) {
  const result=read(wrongRoot); assert(!result.success && result.error.code==="invalid-contract");
  assert(!read([]).success);
}
assert(!parseResolvedPlan({...wire,schemaVersion:1}).success && !parseResolvedPlan({...wire,configs:[{...config(3),schemaVersion:1}]}).success);
const validity={freshUntil:10,authorizedUntil:20};
const v2={...inventory,schemaVersion:2,validity};
assert(!parseInstallationInventory(v2).success && !parseResolvedPlan({...wire,schemaVersion:2,inventory:v2}).success);
assert(!parseInstallationInventory({...inventory,validity}).success && !parseResolvedPlan({...wire,inventory:{...inventory,validity}}).success);
assert(!parseInstallationInventory({...inventory,scope:{hostId:"host",tenantId:"old"}}).success);
console.log("Contracts ESM: six parsers and frozen snapshot passed; v3 plan/inventory and v2 config, zero discovery loads, reusable factory, opaque context passed.");
`;

export const typeConsumer = `import {parseArtifactBinding, parsePluginDefinition, parseResolvedPlan, snapshotJson, type ArtifactBinding, type ConfigSideband, type Generation, type Installation, type InstallationInventory, type ResolvedPlan, type VerifiedContext, type Capability, type Cancellation, type Contribution, type DefinitionRef, type Dependency, type Extension, type JsonValue, type PluginDefinition, type PluginFactory} from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
// @ts-expect-error the adapter is opt-in only
import { fromAbortSignal as rootAdapter } from "@pylons/contracts";
const adapted: Cancellation = fromAbortSignal({aborted:false, addEventListener(){}, removeEventListener(){}});
// @ts-expect-error subscription disposal requires listener removal
fromAbortSignal({aborted:false, addEventListener(){}});
// @ts-expect-error callers receive only Cancellation
adapted.abort();
// @ts-expect-error routing scopes are no longer public
import type { Scope } from "@pylons/contracts";
// @ts-expect-error wire validity is no longer public
import type { Validity } from "@pylons/contracts";
// @ts-expect-error ordinary Core no longer owns acquisition
import type { PlanSource } from "@pylons/contracts";
// @ts-expect-error source failures are not a Contracts port
import type { SourceFailure } from "@pylons/contracts";
import type { Diagnostic, InvocationContext, RuntimeSnapshot } from "@pylons/contracts";
// @ts-expect-error acquisition failures do not come from Core diagnostics
const acquisitionDiagnostic: Diagnostic["code"] = "source-unavailable";
// @ts-expect-error applied generations do not expire
const expiry: RuntimeSnapshot["failureCode"] = "expired";
const definition: PluginDefinition = {schemaVersion:1,identity:{pluginId:"fixture",name:"Fixture",definitionVersion:"d"},contributions:[],extensions:[],dependencies:[]};
const parsed = parsePluginDefinition(definition);
const cancellation: Cancellation = {cancelled:false,onCancel:()=>({dispose(){}})};
const invocation: InvocationContext = {cancellation};
// @ts-expect-error caller identity is not part of the provider contract
invocation.principal;
// @ts-expect-error credential references are not part of the provider contract
invocation.credential;
// @ts-expect-error transaction references are not part of the provider contract
invocation.transaction;
const factory: PluginFactory = {async activate(context) { context.resources.own({async cleanup(){return {success:true,data:undefined};}}); return {success:true,data:{async cleanup(){return {success:true,data:undefined};}}};}};
// @ts-expect-error executable metadata is not JSON
const notJson: JsonValue = () => 1;
// @ts-expect-error schema release is not arbitrary
const wrongVersion: PluginDefinition = {...definition,schemaVersion:2};
// @ts-expect-error neutral cancellation cannot expose AbortSignal
const noSignal = cancellation.signal;

declare const ref: DefinitionRef;
declare const capability: Capability;
declare const contribution: Contribution;
declare const extension: Extension;
declare const dependency: Dependency;
declare const declaration: PluginDefinition;
declare function acceptRecord<T extends Readonly<Record<string, unknown>>>(record: T): void;
acceptRecord(ref);
acceptRecord(capability);
acceptRecord(contribution);
acceptRecord(extension);
acceptRecord(declaration);
ref satisfies JsonValue;
capability satisfies JsonValue;
extension satisfies JsonValue;
dependency satisfies JsonValue;
declaration.identity satisfies JsonValue;

const withoutProvider: Contribution = {id:"x",kind:"test:x",required:true,metadata:null};
const withUndefinedProvider: Contribution = {...withoutProvider,provider:undefined};
const withUndefinedSchema: PluginDefinition = {...declaration,configurationSchema:undefined};
// @ts-expect-error references are readonly
ref.pluginId = "other";
// @ts-expect-error capabilities are readonly
capability.contractVersion = "other";
// @ts-expect-error contributions are readonly
contribution.metadata = null;
// @ts-expect-error nested extension lists are readonly
extension.provides.push(capability);
// @ts-expect-error definition identity is readonly
declaration.identity.name = "other";
// @ts-expect-error required metadata cannot be omitted
const missingMetadata: Contribution = {id:"x",kind:"test:x",required:true};
// @ts-expect-error excess properties are not accepted
const extraRefField: DefinitionRef = {...ref,other:true};
// @ts-expect-error activation has a closed discriminant
const invalidActivation: Extension = {...extension,activation:{kind:"eager"}};

declare const inventory: InstallationInventory;
declare const installation: Installation;
declare const binding: ArtifactBinding;
const snap: JsonValue = snapshotJson(binding);
const parsedBinding = parseArtifactBinding(binding);
if (parsedBinding.success) {
  parsedBinding.data satisfies ArtifactBinding;
  // @ts-expect-error checked binding remains readonly
  parsedBinding.data.locator = "changed";
}
// @ts-expect-error unchecked snapshot output is not an admitted binding
const notBinding: ArtifactBinding = snap;
declare const generation: Generation;
declare const context: VerifiedContext;
declare const sideband: ConfigSideband;
declare const plan: ResolvedPlan;
inventory satisfies JsonValue;
installation satisfies JsonValue;
binding satisfies JsonValue;
sideband satisfies JsonValue;
acceptRecord(plan);
// @ts-expect-error the host owns routing, not the verified context
context.scope;
// @ts-expect-error the generation is runtime-local, not a route
generation.tenantId;
// @ts-expect-error v2 inventory is rejected
const legacyInventory: InstallationInventory = {...inventory,schemaVersion:2};
// @ts-expect-error v2 plan is rejected
const legacyPlan: ResolvedPlan = {...plan,schemaVersion:2};
// @ts-expect-error values must be present
const missingValues: ConfigSideband = {schemaVersion:2,revision:"r",definition:ref};
// @ts-expect-error inventory cannot include wire validity
inventory.validity;
// @ts-expect-error inventory is a closed object
const extraInventoryField: InstallationInventory = {...inventory,extra:1};
// @ts-expect-error bindings are readonly
installation.operatorBindings.push(binding);
// @ts-expect-error integrity algorithm is a literal
const wrongAlgorithm: ArtifactBinding = {...binding,integrity:{algorithm:"sha512",digest:"d"}};
// @ts-expect-error nested integrity is readonly
binding.integrity.digest = "d";
// @ts-expect-error resolved definition lists are readonly
plan.definitions.push(declaration);
// @ts-expect-error provenance is readonly
plan.provenance.authorizationId = "other";
export {parsed,factory,notJson,wrongVersion,noSignal,parseResolvedPlan};
`;
