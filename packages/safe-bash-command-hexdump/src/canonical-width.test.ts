import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./test-helpers.js";

// hexdump(1) -C defines exactly 16 hexadecimal and 16 character conversions.
for (const length of [8, 16, 24, 32]) {
  test(`canonical columns stay aligned with a 32-byte custom block and ${length} input bytes`, async () => {
    const input = Buffer.from("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef").subarray(0, length);
    const canonical = length === 8
      ? "00000000  41 42 43 44 45 46 47 48                           |ABCDEFGH|\n"
      : "00000000  41 42 43 44 45 46 47 48  49 4a 4b 4c 4d 4e 4f 50  |ABCDEFGHIJKLMNOP|\n";
    assert.deepEqual(await run(["-C", "-e", '32/1 "%c" "\\n"'], input), {
      exitCode: 0,
      stdout: Buffer.from(canonical + input.toString() + "\n" + length.toString(16).padStart(8, "0") + "\n").toString("hex"),
      stderr: "",
    });
  });
}
