const fixture = `const assert=value=>{if(!value)throw new Error("core-consumer-failed")};
const ref={pluginId:"fixture",definitionVersion:"v"};
const capability={capabilityId:"fixture-action",contractVersion:"v"};
const extension={id:"action",artifactKey:"action",hosts:["cli"],hostContractVersion:"v",provides:[capability],activation:{kind:"demand-capability",capability},dependencies:[]};
const definition={schemaVersion:1,identity:{...ref,name:"Fixture"},extensions:[extension],contributions:[],dependencies:[]};
const binding={extensionId:"action",artifactKey:"action",artifactVersion:"1",locator:"https://fixture.invalid/action.js",integrity:{algorithm:"sha256",digest:"a".repeat(64)},loaderId:"fixture"};
const allowed={success:true,data:undefined};
const cancellation={cancelled:false,onCancel(){return {dispose(){}}}};
const clock={now:Date.now,schedule(delay,callback){const timer=setTimeout(callback,delay);return {dispose(){clearTimeout(timer)}}}};
`;

const coreSetup = `import {createRuntime,createVersionOwnership} from "@pylons/core";
import * as contracts from "@pylons/contracts";
${fixture}
const {isParsedResolvedPlan,parseResolvedPlan}=contracts;
const wire=(revision,authorizationId="verified")=>({schemaVersion:3,inventory:{schemaVersion:3,revision,installations:[{definition:ref,enabled:true,selectedExtensions:["action"],operatorBindings:[binding]}]},definitions:[definition],configs:[{schemaVersion:2,revision,definition:ref,values:{}}],provenance:{sourceId:"fixture",revision,authorizationId}});
function parse(input,reader=parseResolvedPlan){
  const result=reader(input);
  assert(result.success);
  return result.data;
}
const incumbent=parse(wire("r"));
const candidate=parse(wire("r2"));
const approvals=new WeakMap();
const releases=new WeakSet();
function approve(plan){
  const selection=plan.inventory.installations[0];
  const binding=selection.operatorBindings[0];
  approvals.set(selection,binding);
  releases.add(binding);
}
approve(incumbent);
approve(candidate);
const incumbentBinding=incumbent.inventory.installations[0].operatorBindings[0];
const handle={opaque:true};
const request={cancellation,hostContext:handle,extra:"not-forwarded"};
const envelopes=new Set();
const diagnostics=[];
let loads=0, calls=0, cleanups=0, evaluations=0, policyFault=false, permit=true;
const started=Promise.withResolvers();
const delivery=Promise.withResolvers();
const runtime=createRuntime({
  context:{authorizationId:"verified"},host:"cli",hostContractVersion:"v",
  loader:{async load(request){
    loads++;
    assert(request.binding===incumbentBinding);
    return {success:true,data:{async activate(context){
      assert(context.providers.register(capability,{async invoke(input,request){
        assert(Object.isFrozen(request) && request.cancellation!==cancellation && request.hostContext===handle);
        assert(Reflect.ownKeys(request).join(",")==="cancellation,hostContext" && !envelopes.has(request));
        envelopes.add(request);
        if(!permit) return {success:false,error:{code:"denied"}};
        calls++;
        if(input==="hold") { started.resolve(request.cancellation); return delivery.promise; }
        return {success:true,data:"executed"};
      }}).success);
      return {success:true,data:{async cleanup(){cleanups++;return allowed}}};
    }}};
  }},
  policy:{async evaluate(request){
    evaluations++;
    assert(approvals.get(request.selection)===request.binding && releases.has(request.binding));
    if(policyFault) throw new Error("candidate policy failed");
    assert(!("validity" in request) && request.context.authorizationId==="verified");
    return {kind:"allow"};
  }},
  clock,
  observer:{observe(){}},diagnostics:{write({code}){diagnostics.push(code)}},bounds:{policy:100,load:100,activation:100,invocation:100,replacement:100,cleanup:100},
  supportedContributionKinds:[],securityStartupCapabilities:[],hostCapabilities:[],versionOwnership:createVersionOwnership(),
});
assert(!("refresh" in runtime));
`;

const packedAdmission = `import * as separate from "./separate/node_modules/@pylons/contracts/dist/index.js";
function freeze(value){
  if(value && typeof value==="object"){
    for(const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
async function roundTrip(plan){
  const worker=new Worker(new URL("./worker.mjs",import.meta.url));
  const reply=Promise.withResolvers();
  worker.onmessage=({data})=>reply.resolve(data);
  worker.onerror=reply.reject;
  try{
    worker.postMessage(plan);
    const {received,issued,echoed}=await reply.promise;
    assert(!received && issued && echoed!==plan && !isParsedResolvedPlan(echoed));
    return echoed;
  }finally{worker.terminate()}
}
assert(Object.keys(contracts).sort().join(",")==="isParsedResolvedPlan,parseArtifactBinding,parseConfigSideband,parseInstallationInventory,parsePluginDefinition,parsePluginPackage,parseResolvedPlan,snapshotJson");
assert(isParsedResolvedPlan(incumbent) && !separate.isParsedResolvedPlan(incumbent));
assert(Object.isFrozen(incumbentBinding.integrity) && Object.getOwnPropertySymbols(incumbent).length===0);
const separatePlan=parse(wire("r"),separate.parseResolvedPlan);
assert(separate.isParsedResolvedPlan(separatePlan));
const misrouted=parse(wire("r","other"));
assert(isParsedResolvedPlan(misrouted));
const echo=await roundTrip(incumbent);
const trap=()=>{throw new Error("Unrecognized plan was inspected")};
const proxy=new Proxy(incumbent,{get:trap,getPrototypeOf:trap,isExtensible:trap,ownKeys:trap,getOwnPropertyDescriptor:trap});
const revokedProxy=Proxy.revocable(incumbent,{});
revokedProxy.revoke();
const forged=freeze(wire("r"));
const badRevision=freeze({...wire("r"),configs:wire("other").configs});
assert(!parseResolvedPlan(badRevision).success);
const unknownPlans=[forged,badRevision,Object.freeze({...incumbent}),structuredClone(incumbent),proxy,revokedProxy.proxy,separatePlan,echo];
for(const plan of unknownPlans) assert(!isParsedResolvedPlan(plan));
for(const plan of [...unknownPlans,misrouted]){
  assert((await runtime.apply(plan)).error?.code==="invalid-plan");
  assert(evaluations===0 && loads===0);
}
assert(diagnostics.length===unknownPlans.length+1 && diagnostics.every(code=>code==="plan-invalid"));
`;

const coreExercise = `
assert((await runtime.apply(incumbent)).success && runtime.metadata().length===1 && evaluations===1 && loads===0);
assert((await runtime.demand(capability,cancellation)).success && loads===1);
policyFault=true;
assert((await runtime.apply(candidate)).error?.code==="unavailable");
policyFault=false;
assert(runtime.snapshots().some(({state,generation})=>state==="ready" && generation.appliedRevision==="r"));
assert(runtime.metadata().length===1 && cleanups===0);
assert((await runtime.invoke(capability,null,request)).data==="executed");
permit=false;
assert((await runtime.invoke(capability,null,request)).error?.code==="denied" && envelopes.size===2 && calls===1);
permit=true;
const pending=runtime.invoke(capability,"hold",request);
const active=await Promise.race([started.promise,pending.then(()=>null)]);
assert(active && !active.cancelled);
const revoked=runtime.revoke();
assert(active.cancelled && runtime.metadata().length===0);
delivery.resolve({success:true,data:"too late"});
assert(!(await pending).success && (await revoked).success && cleanups===1);
assert(!(await runtime.invoke(capability,null,request)).success && calls===2 && loads===1);
`;

export const coreRuntimeConsumer = `${coreSetup}${coreExercise}
assert((await runtime.shutdown()).success && cleanups===1);
console.log("Core: explicit apply, incumbent retention, minimal dispatch, provider denial and explicit revocation passed.");
`;

export const corePackedRuntimeConsumer = `${coreSetup}${packedAdmission}${coreExercise}
const received=parse(echo);
assert(received!==echo && received.inventory.installations[0]!==echo.inventory.installations[0]);
approve(received);
const beforeApply=evaluations;
assert((await runtime.apply(received)).success && evaluations===beforeApply+1 && loads===1);
assert((await runtime.shutdown()).success && cleanups===1);
console.log("Packed Core: exact parser identity, foreign and worker ingress, policy/loader identity, incumbent retention, dispatch and revocation passed.");
`;

export const corePlanWorker = `import {isParsedResolvedPlan,parseResolvedPlan} from "@pylons/contracts";
self.onmessage=({data})=>{
  const parsed=parseResolvedPlan(data);
  self.postMessage({
    received:isParsedResolvedPlan(data),
    issued:parsed.success && isParsedResolvedPlan(parsed.data),
    echoed:parsed.success ? parsed.data : null,
  });
};
`;

export const coreTypeConsumer = `import {createRuntime,type Bounds,type RuntimeOptions} from "@pylons/core";
// @ts-expect-error caller authority is not a Core port
import type { InvocationAuthority } from "@pylons/core";
// @ts-expect-error authorization requests are not a Core contract
import type { AuthorizationRequest } from "@pylons/core";
import {isParsedResolvedPlan,parseResolvedPlan,type Cancellation,type InvocationContext,type ParsedResolvedPlan,type ResolvedPlan} from "@pylons/contracts";
// @ts-expect-error no public stamper
import {recognize} from "@pylons/contracts";
// @ts-expect-error the parser's internal module is not a public subpath
import {parseResolvedPlan as deepParse} from "@pylons/contracts/dist/parsing.js";
declare const options:RuntimeOptions;
declare const cancellation:Cancellation;
declare const input:unknown;
declare const wire:ResolvedPlan;
const context:InvocationContext={cancellation};
const runtime=createRuntime(options);
const parsed=parseResolvedPlan(input);
if(parsed.success) {
  const plan:ParsedResolvedPlan=parsed.data;
  const applied:ReturnType<typeof runtime.apply>=runtime.apply(plan);
  void applied;
}
if(isParsedResolvedPlan(input)) void runtime.apply(input);
const revoked: ReturnType<typeof runtime.shutdown> = runtime.revoke();
type Assert<T extends true> = T;
type SourceAbsent = Assert<"source" extends keyof RuntimeOptions | keyof Bounds ? false : true>;
// @ts-expect-error unchecked ingress must be validated first
runtime.apply(input);
// @ts-expect-error the wire type is not a parser result
runtime.apply(wire);
// @ts-expect-error freezing does not issue a plan
runtime.apply(Object.freeze(wire));
// @ts-expect-error the old source constructor option is absent
createRuntime({...options,source:{}});
// @ts-expect-error acquisition deadlines belong to the host
const bounds:Bounds={...options.bounds,source:100};
// @ts-expect-error ordinary Core does not pull plans
runtime.refresh();
// @ts-expect-error caller authority is not a runtime option
createRuntime({...options,authority:{}});
// @ts-expect-error raw provider handles are not public
runtime.provider;
export {runtime,revoked,context};
`;

export const coreLocalRuntimeConsumer = `import {createVersionOwnership} from "@pylons/core";
import {createLocalDebugRuntime} from "@pylons/core/local-debug";
${fixture}
let cancel;
let loads=0;
const policy=Promise.withResolvers();
const lifetime={cancelled:false,onCancel(listener){cancel=listener;return {dispose(){cancel=undefined}}}};
const runtime=createLocalDebugRuntime({
  plan:{revision:"frame",plugins:[{definition,bindings:[binding],values:{}}]},lifetime,
  context:{authorizationId:"verified"},host:"cli",hostContractVersion:"v",
  loader:{async load(){
    loads++;
    return {success:true,data:{async activate(context){
      assert(context.providers.register(capability,{async invoke(){return {success:true,data:"local"}}}).success);
      return {success:true,data:{async cleanup(){return allowed}}};
    }}};
  }},
  policy:{async evaluate(request){assert(!("validity" in request) && !request.lifetime.cancelled);return policy.promise}},
  clock:{...clock,now(){throw new Error("unexpected wall-clock check")}},
  observer:{observe(){}},diagnostics:{write(){}},
  bounds:{policy:101,load:102,activation:103,replacement:104,cleanup:105},supportedContributionKinds:[],
  securityStartupCapabilities:[],hostCapabilities:[],versionOwnership:createVersionOwnership(),
});
assert(!("refresh" in runtime) && !("apply" in runtime));
assert(!(await runtime.demand(capability,cancellation)).success && runtime.metadata().length===0 && loads===0);
policy.resolve({kind:"allow"});
assert((await runtime.prepared).success && runtime.metadata().length===1 && loads===0);
assert((await runtime.demand(capability,cancellation)).success && loads===1);
assert((await runtime.invoke(capability,null,{cancellation})).data==="local");
lifetime.cancelled=true;
cancel();
assert(runtime.metadata().length===0 && !(await runtime.invoke(capability,null,{cancellation})).success);
assert((await runtime.shutdown()).success && cancel===undefined);
console.log("Packed local debug: fixed preparation, separate demand, and frame cancellation passed.");
`;

export const coreLocalTypeConsumer = `import type {Runtime, RuntimeOptions} from "@pylons/core";
import {createLocalDebugRuntime,type LocalDebugOptions,type LocalDebugRuntime,type LocalFramePlan} from "@pylons/core/local-debug";
import type {ResolvedPlan} from "@pylons/contracts";
declare const options:LocalDebugOptions;
declare const wire:ResolvedPlan;
declare const ordinary:RuntimeOptions;
const plan:LocalFramePlan=options.plan;
const runtime:LocalDebugRuntime=createLocalDebugRuntime({...options,plan});
const prepared:ReturnType<Runtime["apply"]>=runtime.prepared;
type Assert<T extends true> = T;
type SourceAbsent = Assert<"source" extends keyof LocalDebugOptions | keyof LocalDebugOptions["bounds"] ? false : true>;
// @ts-expect-error preparation is a receipt, not a mutable slot
runtime.prepared=prepared;
// @ts-expect-error a fixed frame cannot be updated through ordinary apply
runtime.apply(wire);
// @ts-expect-error a fixed frame has no refresh
runtime.refresh();
// @ts-expect-error a fixed frame does not satisfy the ordinary runtime interface
const updateable:Runtime=runtime;
// @ts-expect-error caller authority is not a local debug option
createLocalDebugRuntime({...options,authority:{}});
// @ts-expect-error a wire plan cannot be promoted to a local frame
createLocalDebugRuntime({...options,plan:wire});
// @ts-expect-error ordinary invocation deadlines cannot become a debug frame
createLocalDebugRuntime({...ordinary,plan,lifetime:options.lifetime});
export {runtime,prepared};
`;
