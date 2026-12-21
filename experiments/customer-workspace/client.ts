import { createClientFactory } from "@scompr/client";
import { createContractToken, type ITransport } from "@scompr/core";
import { type Customers, type Rename, readRename } from "./request.ts";

const token = createContractToken<Customers>("customers");

export function client(host: Customers): Customers {
  const transport: ITransport = {
    registerRoutes() {
      throw Error("fixed request route");
    },
    close() {},
    async invoke(route, payload, options) {
      if (route !== `${token.name}.renameCustomer` || options !== undefined) throw Error("unsupported invocation");
      return host.renameCustomer(readRename(payload));
    },
  };
  const proxy = createClientFactory()<typeof token.__contract>(transport, token);
  // Keep the callable `then` route private and normalize only method results to native promises.
  return Object.freeze({
    async renameCustomer(input: Rename) {
      return await proxy.renameCustomer(input);
    },
  });
}
