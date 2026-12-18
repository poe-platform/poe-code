import assert from "node:assert/strict";
import test from "node:test";
import { createLlmToolRegistry, serializeOpenAiChatRequest, type LlmRegisteredTool } from "../src/commands/llm/index.js";

test("bundled LLM admits shared JSON controls without expanding every path", async () => {
  let scans = 0;
  let schema: LlmRegisteredTool["inputSchema"] = new Proxy({ type: "string" }, {
    ownKeys(target) {
      scans++;
      return Reflect.ownKeys(target);
    },
  });
  for (let level = 0; level < 6; level++) schema = { a: schema, b: schema };
  createLlmToolRegistry([{ name: "fixture", inputSchema: schema }]);
  assert.equal(scans, 1);

  scans = 0;
  const body = serializeOpenAiChatRequest({
    model: "fixture",
    options: { shared: schema },
    prompt: {
      bytes: { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { return assert.fail("over-budget controls read prompt"); } },
      async dispose() {},
    },
    attachments: [],
    signal: new AbortController().signal,
  }, 32);
  assert.equal(scans, 1);
  await assert.rejects(async () => {
    for await (const chunk of body) assert.ok(chunk.byteLength <= 32);
  }, /Provider request byte limit exceeded/);
  assert.equal(scans, 1);
});
