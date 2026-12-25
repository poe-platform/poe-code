import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { CommandRegistry, createCommandArguments, toByteSource } from "safe-bash-contracts";
import { curlCommands } from "./index.js";

// curl/libcurl 8.5.0 accepts both representations of "hello\n".
for (const [framing, hex, exitCode] of [
  ["raw", "cb48cdc9c9e70200", 0],
  ["zlib", "789ccb48cdc9c9e70200084b021f", 0],
  ["truncated raw", "cb48cdc9c9e702", 61],
  ["bad checksum", "789ccb48cdc9c9e70200084b021e", 61],
] as const) test(`curl plugin handles ${framing} DEFLATE and disposes once`, async () => {
  const bytes = Buffer.from(hex, "hex");
  let requests = 0, disposed = 0, closed = 0;
  const commands = new CommandRegistry();
  await curlCommands({ authorize: () => true, transport: async () => {
    requests++;
    return {
      status: 200, statusText: "OK",
      headers: [["Content-Encoding", "deflate"], ["Content-Length", String(bytes.length)]],
      body: (async function* () {
        try { for (const byte of bytes) yield Uint8Array.of(byte); }
        finally { closed++; }
      })(),
      async dispose() { disposed++; },
    };
  } }).setup({ commands, use() {}, registerFileSystem() {} });
  const values = createCommandArguments(["-q", "--compressed", "https://example.test/"]);
  let stdout = "", stderr = "";
  const result = await commands.get("curl")!.execute({
    command: "curl", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, exitCode, stderr);
  if (exitCode === 0) { assert.equal(stdout, "hello\n"); assert.equal(stderr, ""); }
  else assert.match(stderr, /Invalid compressed response body/);
  assert.equal(requests, 1);
  assert.equal(disposed, 1);
  assert.equal(closed, 1);
});
