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
