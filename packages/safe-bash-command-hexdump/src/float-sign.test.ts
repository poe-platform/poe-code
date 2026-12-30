import assert from "node:assert/strict";
import { endianness } from "node:os";
import test from "node:test";
import { run } from "./test-helpers.js";

function nativeWord(hex: string): Buffer {
  const word = Buffer.from(hex, "hex");
  return endianness() === "LE" ? word.reverse() : word;
}

// Recorded util-linux 2.39.3 output for fixed IEEE words, not arithmetic NaNs.
for (const [bytes, quiet, signaling, controls] of [
  [4, "ffc00000", "ff800001", ["7fc00000", "7f800001", "80000000", "00000000", "7f800000", "ff800000", "3fa00000", "bfa00000"]],
  [8, "fff8000000000000", "fff0000000000001", ["7ff8000000000000", "7ff0000000000001", "8000000000000000", "0000000000000000", "7ff0000000000000", "fff0000000000000", "3ff4000000000000", "bff4000000000000"]],
] as const) {
  for (const [kind, hex] of [["quiet", quiet], ["signaling", signaling]] as const) {
    for (const [layout, expected] of [
      ["%f", "-nan\n"],
      ["%+10.2e", "      -nan\n"],
      ["% 010E", "      -NAN\n"],
      ["%-+10g", "-nan      \n"],
      ["% 10G", "      -NAN\n"],
    ] as const) {
      test(`${bytes}-byte negative ${kind} NaN: ${layout}`, async () => {
        assert.deepEqual(await run(["-e", `1/${bytes} "${layout}\\n"`], nativeWord(hex)),
          { exitCode: 0, stderr: "", stdout: Buffer.from(expected).toString("hex") });
      });
    }
  }

  test(`${bytes}-byte positive NaNs, signed zeros, infinities and finite values`, async () => {
    assert.deepEqual(await run(["-v", "-e", `1/${bytes} "%+.2f\\n"`], Buffer.concat(controls.map(nativeWord))),
      { exitCode: 0, stderr: "", stdout: Buffer.from("+nan\n+nan\n-0.00\n+0.00\n+inf\n-inf\n+1.25\n-1.25\n").toString("hex") });
  });

  test(`${bytes}-byte negative NaN squeezing and zero-padded partial word`, async () => {
    const word = nativeWord(quiet);
    assert.deepEqual(await run(["-e", `1/${bytes} "%f\\n"`], Buffer.concat([word, word, word, Buffer.from([0])])),
      { exitCode: 0, stderr: "", stdout: Buffer.from("-nan\n*\n0.000000\n").toString("hex") });
  });
}
