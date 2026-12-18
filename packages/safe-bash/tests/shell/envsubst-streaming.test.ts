import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { envsubstCommands } from "../../src/commands/envsubst/index.js";

test("envsubst's bundled plugin emits substitutions before stdin closes", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(envsubstCommands());
  context.after(() => shell.dispose());
  const output: Uint8Array[] = [];
  const result = await shell.exec("NAME=world envsubst", {
    stdin: { async *[Symbol.asyncIterator]() {
      yield Buffer.from("hello ${NAME}! $");
      assert.equal(Buffer.concat(output).toString(), "hello world! ");
      yield Buffer.from("NAME");
    } },
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.concat(output).toString(), "hello world! world");
});

test("envsubst's bundled plugin enforces variable-list output limits without reading stdin", async context => {
  for (const maxOutputBytes of [1, 2]) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(envsubstCommands({ maxOutputBytes }));
    context.after(() => shell.dispose());
    let reads = 0;
    const result = await shell.exec("envsubst --variables '$A'", {
      stdin: { async *[Symbol.asyncIterator]() { reads++; yield Buffer.from("unread"); } },
    });
    assert.equal(reads, 0);
    assert.equal(result.exitCode, maxOutputBytes === 2 ? 0 : 1);
    assert.equal(result.stdout, maxOutputBytes === 2 ? "A\n" : "");
    assert.equal(result.stderr, maxOutputBytes === 2 ? "" : "envsubst: output byte budget exceeded\n");
  }
});
