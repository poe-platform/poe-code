import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { llmCommands } from "../../src/commands/llm/index.js";
import { fileCommands } from "../../src/commands/file/index.js";

test("bundled LLM attachment routing recognizes complete JSON beyond the header", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new TextEncoder().encode(JSON.stringify({ message: "x".repeat(600) }));
  await writeFuseFile(fs, "/attachment", bytes);
  let calls = 0;
  const shell = new Shell({ fs }).use(llmCommands({ defaultModel: "fixture", providers: [{
    name: "fixture", models: [{ id: "fixture", attachmentTypes: ["application/json"] }],
    async *complete(request) {
      calls++;
      assert.deepEqual(request.attachments, [{ mimeType: "application/json", bytes }]);
      yield "accepted";
    },
  }] }));
  t.after(() => shell.dispose());
  const result = await shell.exec("llm --no-stream --no-log -a /attachment inspect");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "accepted\n");
  assert.equal(calls, 1);
  assert.deepEqual(await readFuseFile(fs, "/attachment"), bytes);
});

test("bundled file command recognizes scalar JSON and respects the sniff limit", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(fileCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("file -b --mime-type -", { stdin: "true" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "application/json\n");
  const bounded = new Shell({ fs }).use(fileCommands({ limits: { maxSniffBytes: 4 } }));
  t.after(() => bounded.dispose());
  const prefix = await bounded.exec("file -b --mime-type -", { stdin: "true trailing" });
  assert.equal(prefix.exitCode, 0);
  assert.equal(prefix.stderr, "");
  assert.equal(prefix.stdout, "text/plain\n");
});
