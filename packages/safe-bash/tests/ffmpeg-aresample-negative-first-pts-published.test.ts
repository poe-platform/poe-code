import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 packet checksums cover all 257 output samples, including the tail.
// At -7 input ticks, round each packet's clock: -3.5 -> -4, 236.5 -> 237.
for (const channels of [1, 2]) {
  for (const [firstPts, firstPacket, tailPacket] of [[-7, -4, 237], [7, 4, 244], [-8, -4, 236], [0, 0, 240]]) {
    it(`bundled ffmpeg resamples first_pts=${firstPts} from ${channels} channels to mono`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.alloc(513 * channels * 2);
      for (let i = 0; i < 513; i++) {
        const sample = (i * 127) % 10007 - 5003;
        const side = channels === 2 ? (i * 293) % 4011 : 0;
        input.writeInt16LE(sample + side, i * channels * 2);
        if (channels === 2) input.writeInt16LE(sample - side, (i * channels + 1) * 2);
      }
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
          "-i", "/in", "-af", `aresample=4000:first_pts=${firstPts}${channels === 2 ? ":ochl=mono" : ""}`,
          "-f", "framecrc", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
      assert.ok(output.includes("#tb 0: 1/4000\n"), output);
      assert.ok(output.includes("#channel_layout_name 0: mono\n"), output);
      assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim())), [
        ["0", String(firstPacket), String(firstPacket), "240", "480", "0x656cec01"],
        ["0", String(tailPacket), String(tailPacket), "17", "34", "0xabb01b41"]
      ]);
    });
  }
}
