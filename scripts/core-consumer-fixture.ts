export const coreRuntimeConsumer = `import {createRuntime,createVersionOwnership} from "@pylons/core";
import {parseResolvedPlan} from "@pylons/contracts";
const assert=value=>{if(!value)throw new Error("core-consumer-failed")};
const ref={pluginId:"fixture",definitionVersion:"v"};
const capability={capabilityId:"fixture-action",contractVersion:"v"};
const extension={id:"action",artifactKey:"action",hosts:["cli"],hostContractVersion:"v",provides:[capability],activation:{kind:"demand-capability",capability},dependencies:[]};
const definition={schemaVersion:1,identity:{...ref,name:"Fixture"},extensions:[extension],contributions:[],dependencies:[]};
const binding={extensionId:"action",artifactKey:"action",artifactVersion:"1",locator:"https://fixture.invalid/action.js",integrity:{algorithm:"sha256",digest:"a".repeat(64)},loaderId:"fixture"};
const parsed=parseResolvedPlan({schemaVersion:3,inventory:{schemaVersion:3,revision:"r",installations:[{definition:ref,enabled:true,selectedExtensions:["action"],operatorBindings:[binding]}]},definitions:[definition],configs:[{schemaVersion:2,revision:"r",definition:ref,values:{}}],provenance:{sourceId:"fixture",revision:"r",authorizationId:"verified"}});
assert(parsed.success);
const allowed={success:true,data:undefined};
const unavailable={success:false,error:{code:"unavailable"}};
const cancellation={cancelled:false,onCancel(){return {dispose(){}}}};
const request={principal:{subjectId:"alice"},credential:{reference:"fixture-credential"},transaction:{id:"call"},cancellation};
let loads=0, calls=0, cleanups=0, offline=false, permit=true, now=0;
const started=Promise.withResolvers();
const delivery=Promise.withResolvers();
const runtime=createRuntime({
  context:{authorizationId:"verified"},host:"cli",hostContractVersion:"v",
  source:{async read(){return offline ? unavailable : {success:true,data:parsed.data}}},
  loader:{async load(){
    loads++;
    return {success:true,data:{async activate(context){
      assert(context.providers.register(capability,{async invoke(input,request){
        calls++;
        if(input==="hold") { started.resolve(request.cancellation); return delivery.promise; }
        return {success:true,data:"executed"};
      }}).success);
      return {success:true,data:{async cleanup(){cleanups++;return allowed}}};
    }}};
  }},
  policy:{async evaluate(request){assert(!("validity" in request));return {kind:"allow"}}},
  authority:{async authorize({verifiedContext,invocation}){return {kind:permit && verifiedContext.authorizationId==="verified" && invocation.credential.reference==="fixture-credential" ? "allow" : "deny"}}},
  clock:{now:()=>now,schedule(delay,callback){const timer=setTimeout(callback,delay);return {dispose(){clearTimeout(timer)}}}},
  observer:{observe(){}},diagnostics:{write(){}},bounds:{source:100,policy:100,load:100,activation:100,invocation:100,replacement:100,cleanup:100},
  supportedContributionKinds:[],securityStartupCapabilities:[],hostCapabilities:[],versionOwnership:createVersionOwnership(),
});
assert((await runtime.refresh()).success);assert(runtime.metadata().length===1);assert(loads===0);
assert((await runtime.demand(capability,cancellation)).success && loads===1);
offline=true;now=120_000;
assert(!(await runtime.refresh()).success);
assert((await runtime.invoke(capability,null,request)).data==="executed");
permit=false;
assert((await runtime.invoke(capability,null,request)).error?.code==="denied" && calls===1);
permit=true;
const pending=runtime.invoke(capability,"hold",request);
const active=await Promise.race([started.promise,pending.then(()=>null)]);
assert(active && !active.cancelled);
const revoked=runtime.revoke();
assert(active.cancelled && runtime.metadata().length===0);
delivery.resolve({success:true,data:"too late"});
assert(!(await pending).success && (await revoked).success && cleanups===1);
assert(!(await runtime.invoke(capability,null,request)).success && calls===2 && loads===1);
assert((await runtime.shutdown()).success && cleanups===1);
console.log("Packed Core: v3 installation, offline execution, per-call denial and explicit revocation during invocation passed.");
`;

export const coreTypeConsumer = `import {createRuntime,type RuntimeOptions,type InvocationAuthority} from "@pylons/core";
import type {InvocationContext} from "@pylons/contracts";
const authority:InvocationAuthority={async authorize(request){const context:InvocationContext=request.invocation;return context.principal.subjectId ? {kind:"allow"} : {kind:"deny"}}};
declare const options:RuntimeOptions;
const runtime=createRuntime({...options,authority});
const revoked: ReturnType<typeof runtime.shutdown> = runtime.revoke();
// @ts-expect-error authoritative per-call decision is required
const unsafeAuthority:InvocationAuthority={};
// @ts-expect-error raw provider handles are not public
runtime.provider;
export {runtime,revoked,unsafeAuthority};
`;

export const coreLocalRuntimeConsumer = `import {createVersionOwnership} from "@pylons/core";
import {createLocalDebugRuntime} from "@pylons/core/local-debug";
const assert=value=>{if(!value)throw new Error("core-local-consumer-failed")};
let cancel;
const lifetime={cancelled:false,onCancel(listener){cancel=listener;return {dispose(){cancel=undefined}}}};
const definition={schemaVersion:1,identity:{pluginId:"fixture",name:"fixture",definitionVersion:"v"},extensions:[],contributions:[],dependencies:[]};
const runtime=createLocalDebugRuntime({
  plan:{revision:"frame",plugins:[{definition,bindings:[],values:{}}]},lifetime,
  context:{authorizationId:"verified"},host:"cli",hostContractVersion:"v",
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
