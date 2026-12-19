import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { llmCommands } from "../../src/commands/llm/index.js";

test("bundled LLM attachment routing accepts extensionless Matroska audio", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from("1a45dfa38b4282886d6174726f736b6118538067ff1654ae6b85ae83838102", "hex");
  await writeFuseFile(fs, "/audio", bytes);
  let calls = 0;
  const shell = new Shell({ fs }).use(llmCommands({ defaultModel: "fixture", providers: [{
    name: "fixture", models: [{ id: "fixture", attachmentTypes: ["audio/*"] }],
    async *complete(request) {
      calls++;
      assert.equal(request.attachments?.[0]?.mimeType, "audio/matroska");
      assert.deepEqual(request.attachments?.[0]?.bytes, new Uint8Array(bytes));
      yield "accepted";
    },
  }] }));
  t.after(() => shell.dispose());
  const result = await shell.exec("llm --no-stream --no-log -a /audio inspect");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "accepted\n");
  assert.equal(calls, 1);
});
