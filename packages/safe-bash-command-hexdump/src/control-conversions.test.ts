import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./test-helpers.js";

// Compact C-locale expectations for util-linux 2.40.4 conv_c/conv_u.
const input = Uint8Array.of(0, 1, 7, 10, 31, 65, 46, 127, 128, 255);
for (const [format, expected] of [
  ["%_c", "[\\0][001][\\a][\\n][037][A][.][177][200][377]"],
  ["%.0_c", "[][][][][][A][.][][][]"],
  ["%.1_c", "[\\][0][\\][\\][0][A][.][1][2][3]"],
  ["%04.1_c", "[   \\][   0][   \\][   \\][   0][   A][   .][   1][   2][   3]"],
  ["%_u", "[nul][soh][bel][lf][us][A][.][del][80][ff]"],
  ["%.0_u", "[][][][][][A][.][][80][ff]"],
  ["%.1_u", "[n][s][b][l][u][A][.][d][80][ff]"],
  ["%#.4_u", "[nul][soh][bel][lf][us][A][.][del][0x0080][0x00ff]"],
  ["%#08_u", "[     nul][     soh][     bel][      lf][      us][       A][       .][     del][0x000080][0x0000ff]"],
  ["%#08.4_u", "[     nul][     soh][     bel][      lf][      us][       A][       .][     del][  0x0080][  0x00ff]"],
  ["%-#8.4_u", "[nul     ][soh     ][bel     ][lf      ][us      ][A       ][.       ][del     ][0x0080  ][0x00ff  ]"],
] as const) test(`control conversion ${format} selects printf semantics per byte`, async () => {
  const result = await run(["-v", "-e", `1/1 "[${format}]"`], input);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(expected).toString("hex"), stderr: "" });
});

for (const [format, byte, expected] of [
  ["%.1000_c", 0, "\\0"], ["%.1000_c", 65, "A"],
  ["%.1000_u", 0, "nul"], ["%.1000_u", 65, "A"],
  ["%#.4_u", 128, "0x0080"],
] as const) test(`${format} budgets the selected conversion for byte ${byte}`, async () => {
  const result = await run(["-e", `1/1 "${format}"`], Uint8Array.of(byte), {
    limits: { maxBufferedBytes: 4096, maxOutputBytes: 6, maxWork: 500 },
  });
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(expected).toString("hex"), stderr: "" });
});

for (const [format, limits, diagnostic] of [
  ["%#.4_u", { maxOutputBytes: 5 }, "output bytes"],
  ["%.1000000000_u", { maxOutputBytes: 20 }, "output bytes"],
  ["%.1000_u", { maxWork: 500 }, "work"],
  ["%#1000_u", { maxWork: 500 }, "work"],
  ["%.1000_u", { maxBufferedBytes: 4096 }, "buffered bytes"],
] as const) test(`control conversion ${format} refuses ${diagnostic} expansion before writing`, async () => {
  const result = await run(["-e", `1/1 "${format}"`], Uint8Array.of(128), { limits }, {
    stdout: { async write() { assert.fail("over-budget conversion must not write"); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderr, "hex").toString(), `hexdump: ${diagnostic} limit exceeded\n`);
});
