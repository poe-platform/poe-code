import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled surround applies fc_in before routing 3.0 center to FC and LFE", async () => {
  const frames = 1537;
  const input = Buffer.alloc(frames * 3 * 2);
  for (let i = 0; i < frames; i++) for (let c = 0; c < 3; c++) {
    input.writeInt16LE(Math.round((i < 768 ? 3200 : 6000)
      * Math.sin((0.17 + c * 0.013) * i + c * 0.3)), (i * 3 + c) * 2);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    const outputs: Buffer[] = [];
    for (const gain of ["", "fc_in=0:"]) {
      let stderr = "";
      const result = await createFfmpegCommand({ limits: {
        memoryBytes: 64 * 1024 * 1024, timeoutMs: 10000,
        maxInputBytes: input.length, maxOutputBytes: frames * 8 * 2
      } }).execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(15000),
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "3",
          "-channel_layout", "3.0", "-i", "/in", "-af",
          `surround=${gain}chl_in=3.0:chl_out=7.1:win_size=1024`, "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frames * 8 * 2);
      outputs.push(output);
    }
    const control = outputs[0]!, muted = outputs[1]!;
    // Recorded FFmpeg 7.0.2 PCM16 around overlapping windows and the level change.
    for (const [frame, samples] of [
      [256, [-21, -131, 0, -1, -55, -181, -48, -133]],
      [511, [361, 20, 0, 719, -265, 144, -312, -173]],
      [512, [430, 507, 1279, 697, -201, 634, -240, 377]],
      [767, [-1333, 128, 699, 6, -905, 174, -1252, 40]],
      [768, [-1148, -146, 1105, 9, -785, -8, -1102, -170]],
      [1023, [-1663, -998, 505, 4, -844, -407, -1163, -460]],
      [1024, [-1455, -560, 926, 8, -754, -232, -1070, -207]],
      [1280, [-3589, 1038, 1380, 686, -1985, 310, -1985, 361]],
      [1535, [-3840, -3115, 195, 2, -1062, -1361, -1567, -1794]],
      [1536, [-4017, -2782, 1018, 9, -1113, -1170, -1660, -1534]]
    ] as const) for (const [channel, expected] of samples.entries()) {
      const actual = control.readInt16LE((frame * 8 + channel) * 2);
      // Native and WASM float transforms can round PCM16 one unit apart.
      assert.ok(Math.abs(actual - expected) <= 1,
        `frame ${frame}, channel ${channel}: ${actual}, expected ${expected}`);
    }
    const changed = Array<number>(8).fill(0);
    // 7.1 speaker order: FL FR FC LFE BL BR SL SR.
    for (let i = 0; i < frames; i++) for (let c = 0; c < 8; c++) {
      const offset = (i * 8 + c) * 2;
      const before = control.readInt16LE(offset), after = muted.readInt16LE(offset);
      assert.equal(after, c === 2 || c === 3 ? 0 : before, `frame ${i}, channel ${c}`);
      if (before !== after) changed[c]!++;
    }
    // Recorded native FFmpeg 7.0.2 counts for the same omitted/zero gain pair.
    assert.deepEqual(changed, [0, 0, 1025, 1327, 0, 0, 0, 0]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally { await fs.destroy(); }
});
