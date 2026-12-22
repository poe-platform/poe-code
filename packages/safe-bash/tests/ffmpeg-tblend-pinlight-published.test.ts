import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=pinlight.
const blended = inflateSync(Buffer.from("eJyTcs+ZuO32NQWv/Ck7791R8y0685HJOqF11fkvHHbJHWsvfecrm33g6Sv9kMp5h198MAqvWXhMzDWrf8vNfzIeuZO237mh5F1w6v0/y7jmFWc/sdgktq2+8JWrZOa+x890g8rnHHz2xiC0av4RIeeM3k3X/0i4ZU/Yeuu/nGfeibe/zGMal53+wGAV37Ly3Ge2oul7Hj7SDiidtf/JC73girmH+BzTujdc/SXiktm3+cZfKfecY6+/mUbVLzn57o9FbNNyoDMLpu66f0/Dr3jG3kdPdAKBzuSyT+lcd/mHgFN6z8Zrv4HOPPLyk3FE7aLjb36YRTcsBTozb/KOu7dUfAqn7X7wQMsf6Ey2QHTv/Ub33lJ07/mje+8nuvcWo3vPF91739G9txDde97o3vuK7r356N7zRPfeZzbbpPY1F7/xOKR2rb8CdObcQ8/fGYZVLzj66otJZB3Qme4N6N7TQvfeFXTv1aF7Tw3de5fQvVeD7j0ldO9dQPdeFbr35NC9dw7dexXo3pMinLhRUyHQPNRUCDQPNRUCzUNNhUDzUFMhMDWhpkJgakJNhcDgRk2FwOBGiSZQcKNEEyi4kf0BDm5kf4CDGzmTgoMbOZOCgxs5k4KDWzcN3Xvf0L23C917Keje+4TuvR3o3ktC9947dO9tQ/deArr3XqF7bwu69+LQvYdSBoFSE0oZBEpNMehlyFP0MqQfvQyxRC9DHtuie+85uvcmonvPGt17T9G914/uPUt07z1G914vuveISNwARw9j/w==", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=pinlight", -1], ["all_mode=18", -1], ["c0_mode=pinlight", 0], ["c2_mode=18", 2]] as const) {
  test(`bundled tblend applies adjacent-frame pinlight with ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", `tblend=${mode}`,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(input.subarray(768));
    for (let frame = 0; frame < 2; frame++) {
      for (let component = 0; component < 3; component++) {
        if (plane !== -1 && component !== plane) continue;
        const start = frame * 768 + component * 256;
        blended.copy(expected, start, start, start + 256);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.equal(reserved, 0);
  });
}
