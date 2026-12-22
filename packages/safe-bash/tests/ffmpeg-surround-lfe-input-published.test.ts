import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled surround mutes only the existing 2.1 LFE input before 7.1 upmix", async () => {
  const input = Buffer.alloc(1537 * 3 * 2);
  for (let frame = 0; frame < 1537; frame++) for (let channel = 0; channel < 3; channel++) {
    input.writeInt16LE(Math.round((frame < 768 ? 3200 : 6000)
      * Math.sin((0.17 + channel * 0.013) * frame + channel * 0.3)), (frame * 3 + channel) * 2);
  }
  const fs = createMemoryFuseFileSystem();
  const outputs: Buffer[] = [];
  try {
    await writeFuseFile(fs, "/in", input);
    for (const gain of ["", "lfe_in=0:"]) {
      let stderr = "";
      let reserved = 0;
      let peak = 0;
      let checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "3",
          "-channel_layout", "2.1", "-i", "/in", "-af",
          `surround=${gain}chl_in=2.1:chl_out=7.1:win_size=1024`, "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 1537 * 8 * 2);
      outputs.push(output);
      assert.ok(peak > input.length, "accounts for runtime and output memory");
      assert.ok(checks > 1, "checks the execution budget while running");
      assert.equal(reserved, 0, "releases runtime memory");
    }
    const control = outputs[0]!, muted = outputs[1]!;
    // Recorded FFmpeg 7.0.2 PCM16LE at 8000 Hz. Speaker order:
    // FL, FR, FC, LFE, BL, BR, SL, SR; include overlap and amplitude boundaries.
    for (const [frame, samples] of [
      [511, [361, 20, 157, 0, -265, 144, -312, -173]],
      [512, [430, 507, 245, 1279, -201, 634, -240, 377]],
      [767, [-1333, 128, 2, 699, -905, 174, -1252, 40]],
      [768, [-1148, -146, -4, 1105, -785, -8, -1102, -170]],
      [1023, [-1663, -998, -268, 505, -844, -407, -1163, -460]],
      [1024, [-1455, -560, -183, 926, -754, -232, -1070, -207]],
      [1280, [-3589, 1038, -370, 1380, -1985, 310, -1985, 361]],
      [1536, [-4017, -2782, -1151, 1018, -1113, -1170, -1660, -1534]]
    ] as const) for (const [channel, expected] of samples.entries()) {
      const actual = control.readInt16LE((frame * 8 + channel) * 2);
      // Native and Wasm float transforms can straddle a PCM16 rounding boundary.
      assert.ok(Math.abs(actual - expected) <= 1,
        `frame ${frame}, channel ${channel}: ${actual}, expected ${expected}`);
    }
    let changed = 0;
    for (let frame = 0; frame < 1537; frame++) for (let channel = 0; channel < 8; channel++) {
      const offset = (frame * 8 + channel) * 2;
      const before = control.readInt16LE(offset);
      const after = muted.readInt16LE(offset);
      assert.equal(after, channel === 3 ? 0 : before, `frame ${frame}, channel ${channel}`);
      if (before !== after) changed++;
    }
    assert.equal(changed, 1025, "mutes every active native LFE sample");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await fs.destroy();
  }
});
