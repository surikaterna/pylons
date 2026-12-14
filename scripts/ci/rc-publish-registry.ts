import assert from "node:assert/strict";
import { record } from "../policy.js";
import { type PublishPackage, registry } from "./rc-publish-policy.js";

export type RegistryRequest = (url: URL, init: RequestInit) => Promise<Response>;

export async function assertRegistryVersionMissing(item: PublishPackage, request: RegistryRequest): Promise<void> {
  // These packages already exist. A 404 (including a hidden or failed lookup) is not evidence of version absence.
  const url = new URL(item.name.replace("/", "%2f"), registry);
  try {
    const response = await request(url, {
      method: "GET",
      credentials: "omit",
      redirect: "manual",
      headers: { Accept: "application/json", "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(30_000),
    });
    assert(response.status === 200 && !response.redirected && !response.headers.has("location") && (!response.url || response.url === url.href));
    assert(/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""));
    const data = record(await response.json());
    assert(data.name === item.name && !Object.hasOwn(data, "error"));
    const versions = record(data.versions);
    const time = record(data.time);
    assert(Object.keys(versions).length > 0);
    for (const [version, value] of Object.entries(versions)) {
      const entry = record(value);
      assert(entry.name === item.name && entry.version === version && typeof time[version] === "string" && Number.isFinite(Date.parse(time[version])));
    }
    const tags = record(data["dist-tags"]);
    assert(Object.keys(tags).length > 0 && Object.values(tags).every((version) => typeof version === "string" && Object.hasOwn(versions, version)));
    if (!Object.hasOwn(versions, item.version) && !Object.hasOwn(time, item.version)) return;
  } catch {
    throw new Error(`Registry did not definitively establish version absence: ${item.identity}`);
  }
  throw new Error(`Version already exists or was previously published: ${item.identity}`);
}
