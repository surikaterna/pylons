import { connect } from "./browser.ts";

export function open() {
  return connect((host) => host);
}
