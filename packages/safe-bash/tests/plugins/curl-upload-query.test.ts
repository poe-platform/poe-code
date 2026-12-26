import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl preserves queried upload destinations and quoted filename globs", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  for (const name of ["a b.txt", "c.txt"]) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(name));
  const requests: { url: string; method: string; body: string }[] = [];
  const shell = new api.Shell({ fs }).use(api.curlCommands({ authorize: () => true, transport: async request => {
    let body = "";
    for await (const bytes of request.body!) body += new TextDecoder().decode(bytes);
    requests.push({ url: request.url, method: request.method, body });
    return { status: 200, statusText: "OK", headers: [],
      body: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("ok\n"); } }, async dispose() {} };
  } }));
  context.after(() => shell.dispose());
  for (const query of ["?mode=1", ""]) {
    requests.length = 0;
    const result = await shell.exec(`curl -q -s -T '/{a b,c}.txt' 'https://example.test/upload/${query}'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "ok\nok\n");
    assert.deepEqual(requests, ["a b.txt", "c.txt"].map(name => ({
      url: `https://example.test/upload/${query || encodeURIComponent(name)}`, method: "PUT", body: name,
    })));
  }
  for (const name of ["a b.txt", "c.txt"])
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${name}`)), name);
});
