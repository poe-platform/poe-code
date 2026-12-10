import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createWgetCommand, createWgetCommands, wgetCommands } from "./index.js";

async function run(command: CommandDefinition, args: string[], input = "", files: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(content));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

test("standalone wget works with only portable filesystem and command contracts", async () => {
  assert.equal(createWgetCommand().name, "wget");
  assert.ok(createWgetCommands().some(command => command.name === "wget"));
  assert.equal(wgetCommands().name, "wget-commands");
  const result = await run(createWgetCommand(), ["--help"], "");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.length > 0);
});

test("wget requires authorization before invoking an injected transport", async () => {
  let calls = 0;
  const command = createWgetCommand({ transport: async () => { calls++; throw new Error("unexpected transport"); } });
  const denied = await run(command, ["https://example.test/data"]);
  assert.notEqual(denied.exitCode, 0);
  assert.equal(calls, 0);
});

test("wget input accepts more than 4096 blank lines with default limits", async () => {
  let calls = 0;
  const command = createWgetCommand({ authorize: () => true, transport: async () => {
    calls++;
    return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), dispose: async () => {} };
  } });
  const result = await run(command, ["-i", "-", "-O", "-"], "\n".repeat(4097) + "https://example.test/data\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(calls, 1);
});

test("wget reads a bounded native URL input file", async () => {
  let calls = 0;
  const options = { authorize: () => true, transport: async () => {
    calls++;
    return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), dispose: async () => {} };
  } };
  const files = { "/urls": "https://example.test/data\n" };
  const result = await run(createWgetCommand(options), ["-i", "/urls", "-O", "-"], "", files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(calls, 1);
  const limited = await run(createWgetCommand({ ...options, limits: { maxBufferBytes: 16 } }), ["-i", "/urls", "-O", "-"], "", files);
  assert.notEqual(limited.exitCode, 0);
  assert.equal(calls, 1);
});
