import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 Y4M payloads, including all four FRAME tags and Y/U/V planes.
// Changing SAR from 1:1 to 3:2 changes only the header.
const cases = [
  [8, 6, "bd092e2d8d9aebdcf0076b51ce0b0b53c19ccdd45177cf793d68a2dbe6739dd8"],
  [16, 12, "8b226a17cf7cad1fc59e1c796f6ba7c8369808f672441f419b071911873fb1c5"],
  [24, 18, "965bf59ce4f0dcc3754fa20a198291a5f3c3c05f24b7bffde0f888b6a513c5b7"]
] as const;

for (const [width, height, digest] of cases) {
  for (const sar of ["1/1", "3/2"]) {
    test(`bundled zoneplate preserves full-range Y4M at ${width}x${height}, SAR ${sar}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const header = `YUV4MPEG2 W${width} H${height} F4:1 Ip A${sar.replace("/", ":")} C444 XYSCSS=444 XCOLORRANGE=FULL\n`;
      const frameSize = 6 + width * height * 3;
      let stderr = "";
      const result = await createFfmpegCommand({ limits: { maxOutputBytes: header.length + 4 * frameSize } }).execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "lavfi", "-i",
          `zoneplate=size=${width}x${height}:rate=4:duration=1:kx=13:ky=9:kt=7:kx2=12:ky2=11:kt2=9:precision=10:sar=${sar}`,
          "-frames:v", "8", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "yuv4mpegpipe", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.subarray(0, header.length).toString(), header);
      assert.equal(output.length, header.length + 4 * frameSize);
      for (let frame = 0; frame < 4; frame++) {
        const offset = header.length + frame * frameSize;
        assert.equal(output.subarray(offset, offset + 6).toString(), "FRAME\n");
      }
      assert.equal(createHash("sha256").update(output.subarray(header.length)).digest("hex"), digest);
    });
  }
}
