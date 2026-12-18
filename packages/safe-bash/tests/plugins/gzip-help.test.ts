import assert from "node:assert/strict";
import test from "node:test";
import { createGzipCommands } from "../../src/commands/gzip/index.js";
import { createCommandArguments, type CommandContext } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled gzip aliases print help without accessing input, files, or codecs", async t => {
  let inputPulls = 0;
  let fileAccesses = 0;
  const stdin = { [Symbol.asyncIterator]() {
    return { async next(): Promise<IteratorResult<Uint8Array>> { inputPulls++; throw new Error("unexpected input"); } };
  } };
  const fs = new Proxy(createMemoryFuseFileSystem(), {
    get() { fileAccesses++; throw new Error("unexpected filesystem access"); },
  });
  const native = t.mock.method(WebAssembly, "Instance", function () { throw new Error("unexpected codec construction"); });
  const instantiate = t.mock.method(WebAssembly, "instantiate", async () => { throw new Error("unexpected codec construction"); });
  for (const command of createGzipCommands()) {
    const outputs: string[] = [];
    for (const flags of [["-hQ"], ["-HQ"], ["--help", "--bad"]]) {
      const chunks: Uint8Array[] = [];
      const context: CommandContext = {
        command: command.name, args: createCommandArguments([...flags, "-", "/missing"]).args,
        cwd: "/", env: {}, fs, stdin, signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      };
      assert.deepEqual(await command.execute(context), { exitCode: 0 });
      const output = Buffer.concat(chunks).toString();
      assert.ok(output.startsWith(`Usage: ${command.name} `));
      assert.ok(output.length < 2048);
      outputs.push(output);
    }
    assert.equal(outputs[1], outputs[0]);
    assert.equal(outputs[2], outputs[0]);
  }
  assert.equal(inputPulls, 0);
  assert.equal(fileAccesses, 0);
  assert.equal(native.mock.callCount(), 0);
  assert.equal(instantiate.mock.callCount(), 0);
});
