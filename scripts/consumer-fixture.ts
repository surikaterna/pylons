export function runtimeConsumer(specifier: string): string {
  return `import {parsePluginPackage, parsePluginDefinition, parseInstallationInventory, parseConfigSideband, parseResolvedPlan} from ${JSON.stringify(specifier)};
const assert = (condition) => { if (!condition) throw new Error("Contracts consumer assertion failed"); };
const definition = {schemaVersion:1,identity:{pluginId:"fixture",name:"Fixture",definitionVersion:"definition-1"},contributions:[],extensions:[],dependencies:[]};
const ref = {pluginId:definition.identity.pluginId,definitionVersion:definition.identity.definitionVersion};
const extension={id:"validation",artifactKey:"validation-code",hosts:["server","browser","cli"],hostContractVersion:"1",provides:[{capabilityId:"validation",contractVersion:"1"}],activation:{kind:"startup"},dependencies:[]};
const binding={extensionId:"validation",artifactKey:"validation-code",artifactVersion:"artifact-1",locator:"https://fixture.invalid/plugin.js",integrity:{algorithm:"sha256",digest:"a".repeat(64)},loaderId:"fake"};
const executable=parsePluginDefinition({...definition,extensions:[extension]});
assert(executable.success && executable.data.identity.name==="Fixture" && executable.data.extensions[0].provides[0].contractVersion==="1");
const metadata = parsePluginDefinition(definition); assert(metadata.success && metadata.data.extensions.length === 0);
const authored={name:"@fixture/validation",version:"1.2.3",pylons:{schemaVersion:1,displayName:"Author",contributions:[],extensions:[extension],dependencies:[]}};
const pkg=parsePluginPackage(authored);
assert(pkg.success && pkg.data.identity.pluginId==="@fixture/validation" && pkg.data.identity.definitionVersion==="1.2.3" && pkg.data.identity.name==="Author" && pkg.data.extensions[0].id==="validation");
let loads=0, activations=0; const providers=[];
const factory = { async activate(context) { activations++; const provider = { async invoke(input,request) { return {success:true,data:{input,values:context.configuration.values,tenant:context.generation.scope.tenantId,generation:context.generation.generationId,subject:request.principal.subjectId}}; } }; context.providers.register({capabilityId:"validation",contractVersion:"1"},provider); return {success:true,data:{async cleanup(){return {success:true,data:undefined};}}}; } };
const loader = {async load(){loads++; return {success:true,data:factory};}};
assert(loads===0 && activations===0);
const cancellation={cancelled:false,onCancel(){return {dispose(){}};}};
const scope={hostId:"host",tenantId:"a"};
const config=(tenant,minimum)=>parseConfigSideband({schemaVersion:1,scope:{...scope,tenantId:tenant},revision:"r",definition:ref,values:{minimum}});
const inventory={schemaVersion:1,scope,revision:"r",validity:{freshUntil:10,authorizedUntil:20},installations:[{definition:ref,enabled:true,selectedExtensions:["validation"],operatorBindings:[binding]}]};
const installed=parseInstallationInventory(inventory);
assert(installed.success && installed.data.scope.tenantId==="a" && installed.data.validity.authorizedUntil===20 && installed.data.installations[0].operatorBindings[0].integrity.digest==="a".repeat(64));
const plan=parseResolvedPlan({schemaVersion:1,inventory,definitions:[{...definition,extensions:[extension]}],configs:[{schemaVersion:1,scope,revision:"r",definition:ref,values:{minimum:3}}],provenance:{sourceId:"fixture",revision:"r",authorizationId:"verified"}});
assert(plan.success && plan.data.provenance.authorizationId==="verified" && plan.data.configs[0].values.minimum===3 && plan.data.definitions[0].extensions[0].artifactKey==="validation-code" && plan.data.inventory.installations[0].selectedExtensions[0]==="validation");
const loaded=await loader.load({definition:executable.data,extension,host:"server",binding,cancellation});
for (const [tenant,minimum] of [["a",3],["b",8]]) {
const parsed=config(tenant,minimum);assert(parsed.success && parsed.data.scope.tenantId===tenant && parsed.data.definition.pluginId==="fixture" && parsed.data.values.minimum===minimum);
await loaded.data.activate({generation:{scope:{...scope,tenantId:tenant},definition:definition.identity,generationId:tenant,desiredRevision:"r"},host:"server",configuration:parsed.data,cancellation,providers:{register(capability,provider){providers.push(provider);return {success:true,data:{dispose(){}}};}},resources:{own(){}}});
}
const request=subjectId=>({principal:{subjectId},credential:{reference:subjectId+"-credential"},transaction:{id:subjectId+"-transaction"},cancellation});
const resultA=await providers[0].invoke(null,request("alice"));
const resultB=await providers[1].invoke(null,request("bob"));
assert(resultA.data.values.minimum===3 && resultB.data.values.minimum===8 && resultA.data.subject==="alice" && resultB.data.subject==="bob" && resultA.data.generation!==resultB.data.generation);
assert(loads===1 && activations===2);
assert(!parsePluginDefinition({...definition,displayName:"unsupported"}).success);
for (const [read, wrongRoot] of [[parsePluginDefinition,authored],[parsePluginPackage,definition],[parseInstallationInventory,definition],[parseConfigSideband,inventory],[parseResolvedPlan,inventory]]) {
  const result=read(wrongRoot); assert(!result.success && result.error.code==="invalid-contract");
  assert(!read([]).success);
}
console.log("Contracts ESM: five v1 parsers accepted real records and rejected wrong roots; zero discovery loads; reusable factory; two scopes; request-local identity passed.");
`;
}

export const typeConsumer = `import {parsePluginDefinition, parseResolvedPlan, type ArtifactBinding, type ConfigSideband, type Installation, type InstallationInventory, type ResolvedPlan, type Scope, type Validity, type Capability, type Cancellation, type Contribution, type DefinitionRef, type Dependency, type Extension, type JsonValue, type PluginDefinition, type PluginFactory} from "@pylons/contracts";
const definition: PluginDefinition = {schemaVersion:1,identity:{pluginId:"fixture",name:"Fixture",definitionVersion:"d"},contributions:[],extensions:[],dependencies:[]};
const parsed = parsePluginDefinition(definition);
const cancellation: Cancellation = {cancelled:false,onCancel:()=>({dispose(){}})};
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
declare const scope: Scope;
declare const validity: Validity;
declare const sideband: ConfigSideband;
declare const plan: ResolvedPlan;
inventory satisfies JsonValue;
installation satisfies JsonValue;
binding satisfies JsonValue;
scope satisfies JsonValue;
validity satisfies JsonValue;
sideband satisfies JsonValue;
acceptRecord(plan);
// @ts-expect-error tenant was not removed from scoped v1
const hostOnlyScope: Scope = {hostId:"host"};
// @ts-expect-error values must be present
const missingValues: ConfigSideband = {schemaVersion:1,scope,revision:"r",definition:ref};
// @ts-expect-error validity fields are numbers
const wrongValidity: Validity = {freshUntil:"1",authorizedUntil:2};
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
