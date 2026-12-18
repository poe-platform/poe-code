import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl ends an open config quote at its physical line", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(
      request.headers.get("user-agent") + ":" + request.headers.get("x-next"));
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { networkCommands } from "./src/commands/network/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const result = await shell.exec(`curl -K - https://example.test/a <<'CONFIG'\nuser-agent "agent\\\nheader "X-Next: separate"\nCONFIG`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "agent:separate");
  assert.equal(result.stderr, "");
});
