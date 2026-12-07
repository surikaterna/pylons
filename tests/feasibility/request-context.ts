import type { InvocationContext } from "@pylons/contracts";
import { cancellation } from "./metadata.js";

export function requestContext(): InvocationContext {
  return { cancellation };
}
