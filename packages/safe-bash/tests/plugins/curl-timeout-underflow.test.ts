import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl rejects timeout underflow before authorization", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async () => { throw new Error("Unexpected request"); };
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  let authorizations = 0;
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.curlCommands({
    authorize: () => { authorizations++; return false; },
  }));
  context.after(() => shell.dispose());
  for (const command of ["curl --max-time 1e-999", "curl --connect-timeout -0x1p-9999"]) {
    const result = await shell.exec(`${command} https://example.test/a`);
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(result.stdout, "");
  }
  assert.equal(authorizations, 0);
});
