import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createLlmCommand } from "../src/commands/llm/index.js";

test("bundled LLM counts final usage and extraction bytes", async () => {
  for (const [flag, maxOutputBytes, expected] of [["--usage", 3, "ok\n"], ["--extract", 2, "ok"]] as const) {
    const command = createLlmCommand({defaultModel: "fixture", limits: {maxOutputBytes},
      providers: [{name: "fixture", models: [{id: "fixture"}], async *complete() {yield "ok"; return {usage: {input: 1, output: 2}};}}]});
    let stdout = "", stderr = "";
    const result = await command.execute({command: "llm", args: [flag, "hi"],
      fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: {async *[Symbol.asyncIterator]() {}},
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, expected);
    assert.match(stderr, /output byte limit exceeded/);
    assert.ok(!stderr.includes("Token usage:"));
  }
});
