import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 PCM16 recordings at window and input-amplitude boundaries.
// Speaker order: FL, FR, FC, LFE, BL, BR, SL, SR.
const positions = [256, 511, 512, 767, 768, 1023, 1024, 1535, 1536];
const reference = [
  { option: "", samples: [
    [31, -44, 0, 0, 4, -18, -32, 26],
    [195, -312, 0, 0, 157, 115, 362, -473],
    [351, 680, 1279, 1774, 1962, 2104, 497, 922],
    [-1268, 248, 699, -1602, 2069, -2185, 16, -43],
    [-939, -158, 1105, -1899, 2182, -2048, 29, -52],
    [-1803, -787, 505, 1752, 2076, 1776, 40, 177],
    [-1595, -431, 926, 2012, 2050, 1453, 81, 190],
    [-3617, -3485, 195, 3742, 3398, -222, 45, -408],
    [-3912, -3061, 1018, 4077, 2825, -1175, -42, -448]
  ] },
  { option: "bl_in", samples: [
    [0, -44, 0, 0, 0, -18, 0, 26],
    [0, -312, 0, 0, 0, 115, 0, -473],
    [0, 680, 1279, 1774, 0, 2104, 0, 922],
    [-1336, 248, 699, -1602, 0, -2185, 0, -43],
    [-1008, -158, 1105, -1899, 0, -2048, 0, -52],
    [-2013, -787, 505, 1752, 0, 1776, 0, 177],
    [-1808, -431, 926, 2012, 0, 1453, 0, 190],
    [-3826, -3485, 195, 3742, 0, -222, 0, -408],
    [-4082, -3061, 1018, 4077, 0, -1175, 0, -448]
  ] },
  { option: "br_in", samples: [
    [31, 0, 0, 0, 4, 0, -32, 0],
    [195, 0, 0, 0, 157, 0, 362, 0],
    [351, 669, 1279, 1774, 1962, 0, 497, 0],
    [-1268, 358, 699, -1602, 2069, 0, 16, 0],
    [-939, -54, 1105, -1899, 2182, 0, 29, 0],
    [-1803, -954, 505, 1752, 2076, 0, 40, 0],
    [-1595, -564, 926, 2012, 2050, 0, 81, 0],
    [-3617, -3542, 195, 3742, 3398, 0, 45, 0],
    [-3912, -3056, 1018, 4077, 2825, 0, -42, 0]
  ] }
];

async function render(input: Buffer, option = "", graph = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    const filter = `surround=chl_in=5.1:chl_out=7.1:win_size=1024${option ? `:${option}=0` : ""}`;
    let stderr = "";
    let reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "6", "-channel_layout", "5.1", "-i", "/in",
        ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]), "-f", "s16le", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 1537 * 8 * 2);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
    return output;
  } finally {
    await fs.destroy();
  }
}

test("bundled surround applies rear speaker gains before 5.1 to 7.1 upmixing", async () => {
  const input = Buffer.alloc(1537 * 6 * 2);
  for (let j = 0; j < 1537; j++) for (let k = 0; k < 6; k++) {
    input.writeInt16LE(Math.round((j < 768 ? 3200 : 6000) * Math.sin((0.17 + k * 0.013) * j + k * 0.3)), (j * 6 + k) * 2);
  }
  let control: Buffer | undefined;
  for (const { option, samples } of reference) {
    const output = await render(input, option);
    for (const [i, frame] of positions.entries()) for (const [channel, expected] of samples[i]!.entries()) {
      const actual = output.readInt16LE((frame * 8 + channel) * 2);
      // Native/WASM float transforms can straddle a PCM16 rounding boundary.
      assert.ok(Math.abs(actual - expected) <= 1, `${option || "control"}, frame ${frame}, channel ${channel}: ${actual}, expected ${expected}`);
    }
    if (!control) { control = output; continue; }
    const front = option === "bl_in" ? 0 : 1;
    const rear = front + 4, side = front + 6;
    const mutedInput = Buffer.from(input);
    const changed = new Set<number>();
    for (let frame = 0; frame < 1537; frame++) {
      mutedInput.writeInt16LE(0, (frame * 6 + rear) * 2);
      for (let channel = 0; channel < 8; channel++) {
        const offset = (frame * 8 + channel) * 2;
        const actual = output.readInt16LE(offset);
        if (actual !== control.readInt16LE(offset)) changed.add(channel);
        if (channel === rear || channel === side) assert.equal(actual, 0);
      }
    }
    assert.deepEqual([...changed].sort(), [front, rear, side]);
    // Muting the source speaker must also change the front mix; an output mute is insufficient.
    assert.deepEqual(output, await render(mutedInput, "", true));
  }
});
