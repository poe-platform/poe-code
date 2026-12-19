import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLlmCommand } from "../src/commands/llm/index.js";

test("bundled LLM routes extensionless ID3-prefixed AAC as audio/aac", async () => {
  const bytes = Uint8Array.from(Buffer.from("49443304000000000000fff14c4023bffc", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", bytes);
  let calls = 0;
  const command = createLlmCommand({ defaultModel: "fixture", providers: [{
    name: "fixture", models: [{ id: "fixture", attachmentTypes: ["audio/aac"] }],
    async *complete(request) {
      calls++;
      assert.deepEqual(request.attachments, [{ mimeType: "audio/aac", bytes }]);
      yield "accepted";
    },
  }] });
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: "llm", args: ["--no-stream", "--no-log", "-a", "/input", "inspect"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, "accepted\n");
  assert.equal(calls, 1);
});
