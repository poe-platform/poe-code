import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(layout: string, gains = "") {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.alloc(1537 * 6 * 2);
  for (let frame = 0; frame < 1537; frame++) for (let channel = 0; channel < 6; channel++) {
    input.writeInt16LE(Math.round((frame < 768 ? 3200 : 6000)
      * Math.sin((0.17 + channel * 0.013) * frame + channel * 0.3)), (frame * 6 + channel) * 2);
  }
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "6",
        "-channel_layout", layout, "-i", "/in", "-af",
        `surround=chl_in=${layout}:chl_out=7.1:win_size=1024${gains}`, "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 1537 * 8 * 2);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return output;
  } finally {
    await fs.destroy();
  }
}

test("bundled ffmpeg applies side input gains before the 5.1(side) to 7.1 upmix", async () => {
  // FFmpeg 7.0.2 reference frames straddle transform boundaries and include
  // the final partial frame. Speaker order: FL, FR, FC, LFE, BL, BR, SL, SR.
  const references = [
    [[31, -44, 0, 0, -42, 36, 56, -65], [195, -312, 0, 0, -241, -145, 360, -529],
      [351, 680, 1279, 1774, 1519, 1854, 468, 837], [-1803, -787, 505, 1752, 2124, 1810, -55, 113],
      [-1595, -431, 926, 2012, 2097, 1476, -16, 143], [-3912, -3061, 1018, 4077, 2775, -1213, -3, -420]],
    [[0, -44, 0, 0, 0, 36, 0, -65], [0, -312, 0, 0, 0, -145, 0, -529],
      [0, 680, 1279, 1774, 0, 1854, 0, 837], [-2013, -787, 505, 1752, 0, 1810, 0, 113],
      [-1808, -431, 926, 2012, 0, 1476, 0, 143], [-4082, -3061, 1018, 4077, 0, -1213, 0, -420]],
    [[31, 0, 0, 0, -42, 0, 56, 0], [195, 0, 0, 0, -241, 0, 360, 0],
      [351, 669, 1279, 1774, 1519, 0, 468, 0], [-1803, -954, 505, 1752, 2124, 0, -55, 0],
      [-1595, -564, 926, 2012, 2097, 0, -16, 0], [-3912, -3056, 1018, 4077, 2775, 0, -3, 0]]
  ];
  const baseline = await render("5.1(side)");
  for (const [index, option] of ["", "sl_in", "sr_in"].entries()) {
    const output = option ? await render("5.1(side)", `:${option}=0`) : baseline;
    for (const [sample, frame] of [256, 511, 512, 1023, 1024, 1536].entries()) {
      for (const [channel, expected] of references[index]![sample]!.entries()) {
        const actual = output.readInt16LE((frame * 8 + channel) * 2);
        // Native and WASM transforms can round one PCM16 unit apart.
        assert.ok(Math.abs(actual - expected) <= 1,
          `${option || "control"}, frame ${frame}, channel ${channel}: ${actual}, expected ${expected}`);
      }
    }
    if (!option) continue;
    const side = option === "sl_in" ? 0 : 1;
    const changed = new Set<number>();
    for (let frame = 0; frame < 1537; frame++) for (let channel = 0; channel < 8; channel++) {
      const offset = (frame * 8 + channel) * 2;
      const actual = output.readInt16LE(offset);
      if (actual !== baseline.readInt16LE(offset)) changed.add(channel);
      if (channel === side + 4 || channel === side + 6) assert.equal(actual, 0);
    }
    assert.deepEqual([...changed].sort(), [side, side + 4, side + 6]);
  }
});

test("bundled ffmpeg keeps absent side gains inert for back 5.1 input", async () => {
  assert.deepEqual(await render("5.1", ":sl_in=0:sr_in=0"), await render("5.1"));
});
