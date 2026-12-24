import { startBrowserTestServer } from "../browser/server/lifecycle.js";

export default function setup() {
  return startBrowserTestServer();
}
