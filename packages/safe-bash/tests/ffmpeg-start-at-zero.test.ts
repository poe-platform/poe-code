import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Independently encoded H.264 B-frames: unsigned CTTS starts presentation at
// 200 ms without an edit list. Expected timestamps agree with FFmpeg 7.0.2.
const input = readFileSync(new URL("./fixtures/ffmpeg-bframes-noedit.mp4", import.meta.url));

for (const decode of [true, false]) {
  test(`bundled FFmpeg rebases ${decode ? "decoded frames" : "copied packets"} with start_at_zero`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.mp4", input);
      let original: string[][] | undefined;
      for (const zero of [false, true]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "info", "-y", "-copyts", ...(zero ? ["-start_at_zero"] : []), "-i", "/in.mp4",
            ...(decode ? ["-vf", "showinfo", "-vsync", "0", "-enc_time_base", "1:1000",
              "-c:v", "rawvideo", "-pix_fmt", "yuv420p"] : ["-c:v", "copy"]),
            "-f", "framecrc", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
        assert.ok(output.includes("#tb 0: 1/1000\n"), output);
        const rows = output.trim().split("\n").filter(line => !line.startsWith("#"))
          .map(line => line.split(",").map(field => field.trim()));
        const offset = zero ? 0 : 200;
        const pts = (decode ? [0, 100, 200, 300, 400, 500] : [0, 300, 100, 200, 500, 400])
          .map(value => value + offset);
        const dts = (decode ? [0, 100, 200, 300, 400, 500] : [-200, -100, 0, 100, 200, 300])
          .map(value => value + offset);
        assert.deepEqual(rows.map(row => Number(row[1])), dts);
        assert.deepEqual(rows.map(row => Number(row[2])), pts);
        assert.deepEqual(rows.map(row => Number(row[3])), [100, 100, 100, 100, 100, 100]);
        if (decode) {
          const filterTimes = stderr.split("\n").filter(line => line.includes("pts_time:"))
            .map(line => Number(line.split("pts_time:")[1]!.trim().split(" ")[0]));
          assert.deepEqual(filterTimes, pts.map(value => value / 1000));
        }
        if (original) {
          // Rebasing retains frame/packet count, durations, sizes, checksums and flags.
          assert.deepEqual(rows.map(row => row.slice(3)), original.map(row => row.slice(3)));
        } else original = rows;
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
    } finally { await fs.destroy(); }
  });
}
