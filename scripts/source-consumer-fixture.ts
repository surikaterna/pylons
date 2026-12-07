export const sourceTypeConsumer = `
import { readHttpPlan, createHttpDefinitionCatalog, type HttpPlanReadFailure, type HttpSourceOptions, type HttpTransport } from '@pylons/source-http';
import { createFetchTransport } from '@pylons/source-http/fetch';
import { parseResolvedPlan, type DefinitionCatalog, type Cancellation, type ParsedResolvedPlan, type Result } from '@pylons/contracts';
const transport: HttpTransport = createFetchTransport();
const cancel: Cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };
const options: HttpSourceOptions = {
  transport, maxResponseBytes: 4096, timeoutMilliseconds: 100,
  clock: { now: () => 1000, schedule: () => ({ dispose() {} }) },
  resolveEndpoint: () => ({ url: 'https://approved.invalid/metadata', headers: {} }),
  authorization: { async authorize() { return { success: true, data: { sourceId: 'fixture', authorizedUntil: 2000, maxFreshnessMilliseconds: 500 } }; } },
};
const context = { authorizationId: 'grant' };
const read: Promise<Result<ParsedResolvedPlan, HttpPlanReadFailure>> = readHttpPlan(options, context, cancel);
const catalog: DefinitionCatalog = createHttpDefinitionCatalog(options, context);
void read; void catalog.read({ pluginId: 'metadata', definitionVersion: '1' }, cancel);
void parseResolvedPlan({});
// @ts-expect-error Neutral API must not require DOM or expose an AbortSignal.
const ambient: AbortSignal = cancel;
void ambient;
`;

export const sourceRuntimeConsumer = `
import * as sourceHttp from '@pylons/source-http';
import { createFetchTransport } from '@pylons/source-http/fetch';
import { isParsedResolvedPlan, parseResolvedPlan } from '@pylons/contracts';
const { readHttpPlan, createHttpDefinitionCatalog } = sourceHttp;
if (Object.keys(sourceHttp).sort().join(',') !== 'createHttpDefinitionCatalog,readHttpPlan') throw new Error('unexpected source HTTP runtime API');
const context = { authorizationId: 'grant' };
const ref = { pluginId: 'metadata', definitionVersion: '1' };
const definition = { schemaVersion: 1, identity: { ...ref, name: 'Metadata' }, contributions: [], extensions: [], dependencies: [] };
const plan = { schemaVersion: 3,
  inventory: { schemaVersion: 3, revision: 'r', installations: [{ definition: ref, enabled: true, selectedExtensions: [], operatorBindings: [] }] },
  definitions: [definition], configs: [{ schemaVersion: 2, revision: 'r', definition: ref, values: {} }],
  provenance: { sourceId: 'fixture', revision: 'r', authorizationId: 'grant' } };
if (!parseResolvedPlan(plan).success) throw new Error('canonical parsing failed');
const v2 = { ...plan, schemaVersion: 2,
  inventory: { ...plan.inventory, schemaVersion: 2, validity: { freshUntil: 1500, authorizedUntil: 1500 } } };
if (parseResolvedPlan(v2).success) throw new Error('legacy plan passed parsing');
const cancellation = { cancelled: false, onCancel: () => ({ dispose() {} }) };
const settings = { maxResponseBytes: 4096, timeoutMilliseconds: 500,
  clock: { now: () => 1000, schedule: () => ({ dispose() {} }) },
  resolveEndpoint: () => ({ url: 'http://localhost/metadata', headers: {} }),
  authorization: { async authorize() { return { success: true, data: { sourceId: 'fixture', authorizedUntil: 2000, maxFreshnessMilliseconds: 1000 } }; } },
  transport: { async read() { return { success: true, data: { status: 200, body: JSON.stringify(plan) } }; } } };
if (!(await readHttpPlan(settings, context, cancellation)).success) throw new Error('mock ESM source failed');
if (!(await createHttpDefinitionCatalog(settings, context).read(ref, cancellation)).success) throw new Error('mock ESM catalog failed');
let requests = 0;
const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch() { requests++; return Response.json(plan); } });
try {
  const actual = { ...settings, transport: createFetchTransport(), resolveEndpoint: () => ({ url: server.url.href, headers: {} }) };
  const result = await readHttpPlan(actual, context, cancellation);
  if (!result.success || !isParsedResolvedPlan(result.data)) throw new Error('packed actual HTTP source did not return a local parser result');
  if (!(await createHttpDefinitionCatalog(actual, context).read(ref, cancellation)).success) throw new Error('packed actual HTTP catalog failed');
  if (requests !== 2) throw new Error('metadata request count mismatch');
  for (const [body, code] of [[v2, 'invalid-plan'], [{ ...plan, provenance: { ...plan.provenance, authorizationId: 'other-grant' } }, 'unavailable']]) {
    const invalid = { ...settings, transport: { async read() { return { success: true, data: { status: 200, body: JSON.stringify(body) } }; } } };
    const result = await readHttpPlan(invalid, context, cancellation);
    if (result.success || result.error.code !== code) throw new Error('wire/provenance rejection failed');
  }
  const expiredGrant = { ...actual, clock: { ...actual.clock, now: () => 2000 } };
  const expired = await readHttpPlan(expiredGrant, context, cancellation);
  if (expired.success || expired.error.code !== 'unavailable' || requests !== 2) throw new Error('expired read grant reached transport');
} finally { server.stop(true); }
console.log('Packed source canonical ESM mock and actual HTTP consumers passed; no code requests');
`;
