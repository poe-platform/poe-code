import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { fileCommands } from "../../src/commands/file/index.js";

test("bundled file closes WAVE stdin before requesting PCM payload within 128 steps", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(fileCommands({ limits: { maxSteps: 128 } }));
  let reads = 0, closed = false;
  const stdin = (async function* () {
    try {
      reads++;
      yield Buffer.from("524946467800000057415645666d74201000000001000100401f0000401f0000010008006461746154000000", "hex");
      reads++;
      yield new Uint8Array(84).fill(0x80);
    } finally { closed = true; }
  })();
  try {
    const result = await shell.exec("file -b --mime-type -", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "audio/x-wav\n");
    assert.equal(result.stderr, "");
    assert.equal(reads, 1);
    assert.equal(closed, true);
  } finally { await shell.dispose(); }
});
