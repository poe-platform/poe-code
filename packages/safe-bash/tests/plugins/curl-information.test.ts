import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl stops at documentation before later options and virtual input", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({
    transport: async () => { throw new Error("Unexpected transport"); },
  }));
  context.after(() => shell.dispose());
  for (const option of ["--help", "--manual", "-M"]) {
    const result = await shell.exec(`curl ${option} --version -K /missing --not-real`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.startsWith("Usage: curl "), result.stdout);
    assert.equal(result.stderr, "");
  }
  const write = context.mock.fn(async () => {});
  await assert.rejects(shell.exec("curl --manual", {
    limits: { maxOutputBytes: 1 }, stdout: { write },
  }), { limit: "maxOutputBytes" });
  assert.equal(write.mock.callCount(), 0);
});

test("bundled curl transfers with negated information options", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(request.method + " " + request.url);
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  let authorizations = 0;
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({
    authorize: () => { authorizations++; return true; },
  }));
  context.after(() => shell.dispose());
  const result = await shell.exec("curl --no-help --no-version --no-manual https://example.test/a");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "GET https://example.test/a");
  assert.equal(result.stderr, "");
  assert.equal(authorizations, 1);
});
