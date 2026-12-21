import { connect } from "./browser.ts";
import { client } from "./client.ts";

export function open() {
  return connect(client);
}
