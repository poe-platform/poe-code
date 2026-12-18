import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl preserves write-out routing through shell redirects", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  let requests = 0;
  const shell = new api.Shell({ fs }).use(api.curlCommands({
    authorize: () => true,
    transport: async () => {
      requests++;
      return { status: 200, statusText: "OK", headers: [["X-Result", "ready"], ["Content-Disposition", 'attachment; filename="result.txt"']],
        body: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("body"); } }, async dispose() {} };
    },
  }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl -s -OJ -w '%{stderr}%header{x-result}%{stdout}%{http_code}:%{filename_effective}:%{time_connect}' https://example.test/download > /summary 2> /diagnostic");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(requests, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/summary")), "200:result.txt:");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/diagnostic")), "ready");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result.txt")), "body");
});
