export const coreRuntimeConsumer = `import {createRuntime,createVersionOwnership} from "@pylons/core";
import {parseResolvedPlan} from "@pylons/contracts";
const assert=value=>{if(!value)throw new Error("core-consumer-failed")};
const scope={hostId:"host",tenantId:"tenant"};
const definition={schemaVersion:1,identity:{pluginId:"fixture",name:"fixture",definitionVersion:"v"},extensions:[],contributions:[],dependencies:[]};
const ref={pluginId:"fixture",definitionVersion:"v"};
const parsed=parseResolvedPlan({schemaVersion:1,inventory:{schemaVersion:1,scope,revision:"r",validity:{freshUntil:100,authorizedUntil:100},installations:[{definition:ref,enabled:true,selectedExtensions:[],operatorBindings:[]}]},definitions:[definition],configs:[{schemaVersion:1,scope,revision:"r",definition:ref,values:{}}],provenance:{sourceId:"fixture",revision:"r",authorizationId:"verified"}});
assert(parsed.success);let loads=0;
const runtime=createRuntime({context:{scope,authorizationId:"verified"},host:"cli",hostContractVersion:"v",source:{async read(){return {success:true,data:parsed.data}}},loader:{async load(){loads++;return {success:false,error:{code:"load-failed"}}}},policy:{async evaluate(){return {kind:"allow"}}},authority:{async authorize(){return {kind:"deny"}}},clock:{now:()=>0,schedule:()=>({dispose(){}})},observer:{observe(){}},diagnostics:{write(){}},bounds:{source:100,policy:100,load:100,activation:100,invocation:100,replacement:100,cleanup:100},supportedContributionKinds:[],securityStartupCapabilities:[],hostCapabilities:[],versionOwnership:createVersionOwnership()});
assert((await runtime.refresh()).success);assert(runtime.metadata().length===1);assert(loads===0);
assert((await runtime.shutdown()).success);
`;

export const coreTypeConsumer = `import {createRuntime,type RuntimeOptions,type InvocationAuthority} from "@pylons/core";
import type {InvocationContext} from "@pylons/contracts";
const authority:InvocationAuthority={async authorize(request){const context:InvocationContext=request.invocation;return context.principal.subjectId ? {kind:"allow"} : {kind:"deny"}}};
declare const options:RuntimeOptions;
const runtime=createRuntime({...options,authority});
// @ts-expect-error authoritative per-call decision is required
const unsafeAuthority:InvocationAuthority={};
// @ts-expect-error raw provider handles are not public
runtime.provider;
export {runtime,unsafeAuthority};
`;

export const coreLocalRuntimeConsumer = `import {createVersionOwnership} from "@pylons/core";
import {createLocalDebugRuntime} from "@pylons/core/local-debug";
const assert=value=>{if(!value)throw new Error("core-local-consumer-failed")};
let cancel;
const lifetime={cancelled:false,onCancel(listener){cancel=listener;return {dispose(){cancel=undefined}}}};
const definition={schemaVersion:1,identity:{pluginId:"fixture",name:"fixture",definitionVersion:"v"},extensions:[],contributions:[],dependencies:[]};
const runtime=createLocalDebugRuntime({
  plan:{revision:"frame",plugins:[{definition,bindings:[],values:{}}]},lifetime,
  context:{scope:{hostId:"host",tenantId:"tenant"},authorizationId:"verified"},host:"cli",hostContractVersion:"v",
  loader:{async load(){throw new Error("unexpected load")}},
  policy:{async evaluate(request){assert(!("validity" in request));return {kind:"allow"}}},
  authority:{async authorize(){return {kind:"deny"}}},
  clock:{now(){throw new Error("unexpected wall-clock check")},schedule(delay){assert(delay===101);return {dispose(){}}}},
  observer:{observe(){}},diagnostics:{write(){}},
  bounds:{policy:101,load:102,activation:103,replacement:104,cleanup:105},supportedContributionKinds:[],
  securityStartupCapabilities:[],hostCapabilities:[],versionOwnership:createVersionOwnership(),
});
assert((await runtime.refresh()).success && runtime.metadata().length===1);
lifetime.cancelled=true;
cancel();
assert(!(await runtime.refresh()).success && runtime.metadata().length===0);
assert((await runtime.shutdown()).success && cancel===undefined);
`;

export const coreLocalTypeConsumer = `import type {Runtime, RuntimeOptions} from "@pylons/core";
import {createLocalDebugRuntime,type LocalDebugOptions,type LocalFramePlan} from "@pylons/core/local-debug";
import type {ResolvedPlan} from "@pylons/contracts";
declare const options:LocalDebugOptions;
declare const wire:ResolvedPlan;
declare const ordinary:RuntimeOptions;
const plan:LocalFramePlan=options.plan;
const runtime:Runtime=createLocalDebugRuntime({...options,plan});
// @ts-expect-error a wire plan cannot be promoted to a local frame
createLocalDebugRuntime({...options,plan:wire});
// @ts-expect-error source-backed options cannot become a debug frame
createLocalDebugRuntime({...ordinary,plan,lifetime:options.lifetime});
export {runtime};
`;
