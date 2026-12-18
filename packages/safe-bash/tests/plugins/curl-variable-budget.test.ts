import assert from "node:assert/strict";
import test from "node:test";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl admits actual variable transformation bytes and rejects overflow", async context => {
  const { api } = await portableRuntime(`
    globalThis.fetch = async request => new Response(await request.text());
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { networkCommands } from "./src/commands/network/index.ts";
  `);
  const shell = new api.Shell({ fs: api.createMemoryFuseFileSystem() }).use(api.networkCommands({
    authorize: () => true, limits: { maxBufferBytes: 128 },
  }));
  context.after(() => shell.dispose());
  for (const [transform, length] of [["json", 32], ["url", 48]] as const) {
    const value = "a".repeat(length);
    const result = await shell.exec(`curl --variable v=${value} --expand-data '{{v:${transform}}}' https://example.test/a`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, value);
    assert.equal(result.stderr, "");
  }
  const overflow = await shell.exec(`curl --variable 'v=${" ".repeat(43)}' --expand-data '{{v:url}}' https://example.test/a`);
  assert.equal(overflow.exitCode, 2);
  assert.equal(overflow.stdout, "");
  assert.equal(overflow.stderr, "curl: (2) Variable transformation exceeds host buffer limit\n");
});
