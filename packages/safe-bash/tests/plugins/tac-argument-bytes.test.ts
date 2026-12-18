import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tacCommands } from "../../src/commands/tac/index.js";

test("published tac admits owned separator bytes at its argument limit", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(tacCommands({ limits: { maxArgumentBytes: 3 } }));
  t.after(() => shell.dispose());
  for (const [source, stdin, expected] of [
    ["tac -s $'\\xff'", [97, 255, 98, 255], [98, 255, 97, 255]],
    ["tac -s ':'", [97, 58, 98, 58], [98, 58, 97, 58]],
  ] as const) {
    const output: number[] = [];
    const result = await shell.exec(source, {
      stdin: Uint8Array.from(stdin),
      stdout: { async write(bytes) { output.push(...bytes); } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(output, expected);
  }
  let read = false;
  const rejected = await shell.exec("tac -s $'\\xff\\xfe'", {
    stdin: (async function* () { read = true; yield Uint8Array.of(97); })(),
  });
  assert.equal(rejected.exitCode, 1);
  assert.equal(rejected.stdout, "");
  assert.equal(rejected.stderr, "tac: EFBIG: stream-inspection argument limit exceeded\n");
  assert.equal(read, false);
});
