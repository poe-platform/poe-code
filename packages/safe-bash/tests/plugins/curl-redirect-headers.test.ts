import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl forwards ordinary redirect headers and strips credentials", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => request.url.endsWith("/start")
      ? new Response(null, { status: 302, headers: { Location: "https://other.test/target" } })
      : new Response(JSON.stringify(Object.fromEntries(request.headers)));
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export * from "./src/commands/network/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl -L -H 'X-Trace: example' -H 'Authorization: Bearer secret' -H 'Cookie: session=secret' https://example.test/start");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    accept: "*/*", "accept-encoding": "identity", "user-agent": "virtual-bash-curl/0.0", "x-trace": "example",
  });
});
