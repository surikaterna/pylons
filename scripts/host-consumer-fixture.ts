export const abortTypes = `
import type { Cancellation } from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
const adapted: Cancellation = fromAbortSignal({aborted:false, addEventListener(){}, removeEventListener(){}});
// @ts-expect-error subscription disposal requires listener removal
fromAbortSignal({aborted:false, addEventListener(){}});
// @ts-expect-error callers receive only Cancellation
adapted.abort();
`;

export const abortRuntime = `
import assert from "node:assert/strict";
import * as root from "@pylons/contracts";
import { fromAbortSignal } from "@pylons/contracts/abort";
assert(!("fromAbortSignal" in root));
const controller = new AbortController();
const lifetime = fromAbortSignal(controller.signal);
let calls = 0;
lifetime.onCancel(() => calls++);
lifetime.onCancel(() => assert.fail("disposed listener ran")).dispose();
assert.equal(lifetime.cancelled, false);
controller.abort();
assert.equal(lifetime.cancelled, true);
assert.equal(calls, 1);
lifetime.onCancel(() => calls++);
assert.equal(calls, 2);
console.log("Packed abort cancellation, disposal and late notification passed");
`;

export const hostTypes = `
import type { Clock, Cancellation } from "@pylons/contracts";
import * as root from "@pylons/core";
import { createClock, createHostRuntime, invokeHostMethod, type HostRuntimeOptions } from "@pylons/core/host";
// @ts-expect-error opt-in only
root.createClock;
// @ts-expect-error opt-in only
root.createHostRuntime;
// @ts-expect-error opt-in only
root.invokeHostMethod;
declare const lifetime: Cancellation;
const clock: Clock = createClock({performance:{now:()=>1},setTimeout:()=>1,clearTimeout(id:number){}});
const options: HostRuntimeOptions = {
  clock, lifetime, host:"browser", authorizationId:"editor", invocationMs:1000, cleanupMs:1000,
  capability:{capabilityId:"validation",contractVersion:"opaque"}, authorized:()=>true, isReady:()=>true,
  provider:{async invoke(input){return {success:true,data:input};}}
};
const runtime = createHostRuntime(options);
await runtime.invoke(null);
await runtime.dispose();
// @ts-expect-error host callers cannot replace the underlying plan
runtime.apply;
const {result,cleanup} = await invokeHostMethod({...options, async method(){}});
if (result.success && cleanup.success) { const value: null = result.data; }
// @ts-expect-error one-shot methods must return void
invokeHostMethod({...options, async method(){return 1;}});
`;

export const hostRuntime = `
import assert from "node:assert/strict";
import { fromAbortSignal } from "@pylons/contracts/abort";
import * as root from "@pylons/core";
import { createClock, createHostRuntime, invokeHostMethod } from "@pylons/core/host";
for (const name of ["createClock", "createHostRuntime", "invokeHostMethod"]) assert(!(name in root));
const controller = new AbortController();
const options = {
  clock:createClock(globalThis), lifetime:fromAbortSignal(controller.signal),
  host:"browser", authorizationId:"editor", invocationMs:1000, cleanupMs:1000,
  capability:{capabilityId:"validation",contractVersion:"opaque"}, authorized:()=>true, isReady:()=>true
};
let calls = 0;
const runtime = createHostRuntime({...options, provider:{async invoke(input){calls++; return {success:true,data:input};}}});
const unavailable = {success:false,error:{code:"unavailable"}};
const clean = {success:true,data:undefined};
assert.deepEqual(await runtime.invoke("ok"), {success:true,data:"ok"});
assert.deepEqual(await runtime.dispose(), clean);
assert.deepEqual(await runtime.invoke("closed"), unavailable);
const once = {...options, async method(){calls++;}};
assert.deepEqual(await invokeHostMethod(once), {result:{success:true,data:null},cleanup:clean});
assert.deepEqual(await invokeHostMethod({...once,authorized:()=>false}), {result:unavailable,cleanup:clean});
controller.abort();
assert.deepEqual(await invokeHostMethod(once), {result:unavailable,cleanup:clean});
assert.equal(calls, 2);
console.log("Packed host invocation, disposal, one-shot, denial and cancellation passed");
`;
