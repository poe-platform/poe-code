import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { fileCommands } from "../../src/commands/file/index.js";

test("bundled file closes ICO stdin before requesting the raster", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(fileCommands({ limits: { maxSteps: 160 } }));
  let reads = 0, closed = false;
  const stdin = (async function* () {
    try {
      const header = Buffer.alloc(64);
      header.set(Buffer.from("00000100010040400000010020002842000016000000", "hex"));
      header.set(Buffer.from("28000000400000008000000001002000000000000042000000000000000000000000000000000000", "hex"), 22);
      reads++;
      yield header;
      reads++;
      yield new Uint8Array(16894);
    } finally { closed = true; }
  })();
  try {
    const result = await shell.exec("file -b --mime-type -", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "image/vnd.microsoft.icon\n");
    assert.equal(result.stderr, "");
    assert.equal(reads, 1);
    assert.equal(closed, true);
  } finally { await shell.dispose(); }
});
