import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("network public entry runs curl and wget with Fetch and no Node globals", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => {
      if (request.credentials !== "omit" || request.redirect !== "manual") throw new Error("unsafe fetch defaults");
      return new Response("portable response");
    };
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export * from "./src/commands/network/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  const shell = new api.Shell({ fs: fs }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  for (const command of ["curl example.com/", "curl https://example.com/", "wget -O - https://example.com/"]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "portable response");
  }
});

test("default root loads without Node globals and executes shell variables", async context => {
  const { api } = await portableRuntime('export * from "./src/index.ts";');
  const shell = new api.Shell({ fs: (api.createMemoryFuseFileSystem()) }).use(api.standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("x=10; echo $x");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "10\n");
});

test("bundled curl keeps per-operation methods and supports parallel transfers", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(request.method);
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { networkCommands } from "./src/commands/network/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.networkCommands({ authorize: () => true }));
  context.after(() => shell.dispose());
  for (const mode of ["", "--parallel --parallel-max 2"]) {
    const result = await shell.exec(`curl ${mode} -d payload https://example.test/one --next https://example.test/two`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(["POSTGET", "GETPOST"].includes(result.stdout), result.stdout);
  }
});
