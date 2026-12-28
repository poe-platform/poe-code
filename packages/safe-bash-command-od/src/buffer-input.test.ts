import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createOdCommand } from "./index.js";

// Recorded GNU od -An -tx1 -w8 output for bytes 00 through 1f.
const expected = " 00 01 02 03 04 05 06 07\n 08 09 0a 0b 0c 0d 0e 0f\n" +
  " 10 11 12 13 14 15 16 17\n 18 19 1a 1b 1c 1d 1e 1f\n";
const input = Uint8Array.from({ length: 32 }, (_, i) => i);

async function run(stdin: AsyncIterable<Uint8Array>) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createOdCommand().execute({
      command: "od", args: createCommandArguments(["-An", "-tx1", "-w8"]).args,
      cwd: "/", env: {}, fs, stdin, signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { await setImmediate(); stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return stdout;
  } finally {
    await fs.destroy();
  }
}

for (const kind of ["Buffer", "Uint8Array"]) {
  test(`od preserves whole ${kind} input across two executions`, { timeout: 5000 }, async () => {
    const bytes = kind === "Buffer" ? Buffer.from(input) : new Uint8Array(input);
    for (let execution = 0; execution < 2; execution++) {
      assert.equal(await run((async function* () { yield bytes; })()), expected);
      assert.deepEqual(Uint8Array.from(bytes), input);
    }
  });

  for (const repeated of [false, true]) {
    test(`od compares reused ${kind} rows with ${repeated ? "repeated" : "distinct"} bytes`, { timeout: 5000 }, async () => {
      const bytes = kind === "Buffer" ? Buffer.alloc(8) : new Uint8Array(8);
      const stdout = await run((async function* () {
        for (const offset of repeated ? [0, 0, 0, 24] : [0, 8, 16, 24]) {
          const row = input.subarray(offset, offset + 8);
          bytes.set(row);
          yield bytes;
          assert.deepEqual(Uint8Array.from(bytes), row);
        }
      })());
      assert.equal(stdout, repeated ? " 00 01 02 03 04 05 06 07\n*\n 18 19 1a 1b 1c 1d 1e 1f\n" : expected);
    });
  }
}
