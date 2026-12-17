import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { stringsCommands } from "../../src/commands/strings/index.js";

test("published strings streams qualifying runs through the shell before EOF", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(stringsCommands());
  t.after(() => shell.dispose());
  let output = "";
  const observed: string[] = [];
  const result = await shell.exec("strings -t x -s '|'", {
    stdin: (async function* () {
      for (const text of ["\0abc", "d", "ef", "\0xy\0next"]) {
        yield new TextEncoder().encode(text);
        observed.push(output);
      }
    })(),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(observed, ["", "      1 abcd", "      1 abcdef", "      1 abcdef|      b next"]);
  assert.equal(output, "      1 abcdef|      b next|");
});
