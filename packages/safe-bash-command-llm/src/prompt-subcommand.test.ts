import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createLlmCommand } from "./command.js";

test("explicit prompt subcommand matches implicit prompt and preserves escaped literal text", async () => {
  const command = createLlmCommand({ defaultModel: "fixture-chat", providers: [{
    name: "fixture", models: [{ id: "fixture-chat", aliases: ["echo"] }],
    async *complete(request) { yield request.prompt; },
  }] });
  const cases: { args: string[]; expected: string }[] = [
    { args: ["hello", "-m", "echo", "--no-log"], expected: "hello\n" },
    { args: ["prompt", "hello", "-m", "echo", "--no-log"], expected: "hello\n" },
    { args: ["prompt", "--", "prompt hello"], expected: "prompt hello\n" },
  ];
  for (const { args, expected } of cases) {
    const chunks: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = await command.execute({
      command: "llm", args, fs: createMemoryFuseFileSystem(), cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
      stderr: { async write(chunk) { errors.push(chunk.slice()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(chunks).toString(), expected);
    assert.equal(Buffer.concat(errors).length, 0);
  }
});

test("discover generation providers only when needed, once per invocation", async () => {
  let calls = 0;
  const command = createLlmCommand({
    async loadProviders(signal) {
      signal.throwIfAborted();
      calls++;
      return [{ name: "fixture", models: [{ id: "chat" }], async *complete(request) { yield request.prompt; } }];
    },
  });
  const fs = createMemoryFuseFileSystem();
  async function run(...args: string[]) {
    const chunks: Uint8Array[] = [];
    const result = await command.execute({
      command: "llm", args, fs, cwd: "/", env: { HOME: "/" },
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
      stderr: { async write(chunk) { chunks.push(chunk.slice()); } },
    });
    const text = Buffer.concat(chunks).toString();
    assert.equal(result.exitCode, 0, text);
    return text;
  }
  await run("models", "list", "--help");
  await run("prompt", "ignored", "--help");
  await run("aliases", "set", "short", "chat");
  await run("hello", "--save", "local");
  assert.equal(calls, 0);
  assert.ok((await run("models")).includes("chat"));
  assert.equal(calls, 1);
  assert.equal(await run("-q", "chat", "hello"), "hello\n");
  assert.equal(calls, 2);
  await run("aliases", "set", "selected", "-q", "chat");
  await run("models", "default", "selected");
  assert.equal(calls, 4);
  assert.equal(await run("hello"), "hello\n");
  assert.equal(calls, 5);
});
