import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";

// Recorded SoX 14.4.2: mono PCM16, 8000 Hz; FIR [.25,.5,.25] centers the impulse.
const input = Buffer.from("524946463400000057415645666d74201000000001000100401f0000803e000002001000646174611000000000000000401f00000000000000000000", "hex");
const expected = Buffer.from("524946463400000057415645666d74201000000001000100401f0000803e00000200100064617461100000000000d007a00fd0070000000000000000", "hex");

test("bundled SoX reads FIR stdin and preserves output on coefficient budget failure", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", input);
    for (const args of [[], ["-"]]) {
      const context = {
        command: "sox", args: ["-D", "/in.wav", "/out.wav", "fir", ...args],
        cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
        stdin: (async function* () { yield Buffer.from("0.25\n0.50\n0.25\n"); })(),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write() {} }
      };
      assert.equal((await createSoxCommand().execute(context)).exitCode, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.wav")), expected);
    }
    const failed = await createSoxCommand({ limits: { maxInputBytes: input.length + 4 } }).execute({
      command: "sox", args: ["-D", "/in.wav", "/out.wav", "fir"],
      cwd: "/", env: {}, fs, signal: AbortSignal.timeout(5000),
      stdin: (async function* () { yield Buffer.from("0.25\n0.50\n0.25\n"); })(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() {} }
    });
    assert.equal(failed.exitCode, 1);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.wav")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
  } finally { await fs.destroy(); }
});
