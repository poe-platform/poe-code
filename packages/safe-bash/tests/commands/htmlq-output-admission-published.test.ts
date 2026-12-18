import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { htmlqBytes, htmlqCommands } from "../../src/commands/htmlq/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled htmlq rejects projected bytes before encoding", async t => {
  const input = new TextEncoder().encode("<p>A</p>");
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  await assert.rejects(async () => {
    for await (const chunk of htmlqBytes((async function* () { yield input; })(), ["p", "-t"], {
      signal: new AbortController().signal, limits: { outputBytes: 0 }
    })) assert.fail(`Unexpected output: ${chunk}`);
  }, { code: "E_LIMIT", resource: "outputBytes" });
  assert.ok(!encode.mock.calls.some(call => call.arguments[0] === "A"));
});

test("bundled htmlq preserves its staged file when the newline exceeds the allowance", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlqCommands({ limits: { outputBytes: 2 } }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/result", new TextEncoder().encode("old"));
  const result = await shell.exec("htmlq p -t -o /result", { stdin: "<p>é</p>" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "old");
});
