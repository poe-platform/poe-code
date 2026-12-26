import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl omits empty URL queries while preserving POST data and literal paths", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const requests: { url: string; method: string; body: string }[] = [];
  let disposals = 0;
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({
    authorize: () => true,
    transport: async request => {
      let body = "";
      for await (const bytes of request.body!) body += new TextDecoder().decode(bytes);
      requests.push({ url: request.url, method: request.method, body });
      return { status: 200, statusText: "OK", headers: [],
        body: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("ok\n"); } },
        async dispose() { disposals++; } };
    },
  }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl -q -s --path-as-is --url-query '' -d 'x=1' 'https://example.test/a/../path?#part'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok\n");
  assert.equal(result.stderr, "");
  assert.equal(disposals, 1);
  assert.deepEqual(requests, [{ url: "https://example.test/a/../path", method: "POST", body: "x=1" }]);
});
