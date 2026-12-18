import assert from "node:assert/strict";
import test from "node:test";
import { createLlmConfiguration } from "../src/commands/llm/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";

test("bundled LLM configuration rejects oversized values before encoding or serialization", async t => {
  const fs = createMemoryFuseFileSystem();
  const configuration = createLlmConfiguration({ fs, cwd: "/", env: { LLM_USER_PATH: "/settings" }, signal: new AbortController().signal }, 8);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  await assert.rejects(configuration.setDefaultModel("x".repeat(32)), { code: "EFBIG" });
  assert.equal(encode.mock.callCount(), 0);
  const stringify = t.mock.method(JSON, "stringify");
  await assert.rejects(configuration.setAlias("tiny", "é".repeat(32)), { code: "EFBIG" });
  assert.equal(stringify.mock.callCount(), 0);
});
