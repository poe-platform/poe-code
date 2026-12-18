import assert from "node:assert/strict";
import test from "node:test";
import { jqCommands } from "../src/commands/jq/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

for (const maxOutputBytes of [1, 5]) test(`bundled jq admits raw UTF-8 output before encoding (limit=${maxOutputBytes})`, async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(jqCommands({ limits: { maxOutputBytes } }));
  t.after(() => shell.dispose());
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const result = await shell.exec(`jq -nr '"éé"'`);
  assert.equal(result.exitCode, maxOutputBytes === 5 ? 0 : 5);
  assert.equal(result.stdout, maxOutputBytes === 5 ? "éé\n" : "");
  if (maxOutputBytes === 1) {
    assert.ok(result.stderr.includes("maxOutputBytes"));
    assert.equal(encode.mock.calls.some(call => call.arguments[0] === "éé\n"), false);
  } else assert.equal(result.stderr, "");
});
