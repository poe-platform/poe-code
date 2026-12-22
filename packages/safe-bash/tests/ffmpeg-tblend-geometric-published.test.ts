import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output recorded with FFmpeg 7.0.2 for tblend=all_mode=geometric.
const blended = inflateSync(Buffer.from("eJwTtUlsW32BQcI+pXPdZWkZp/SDz1j1Q6vmH3nJZRRRu+j4G77sCVtvGSp75k3ecddSzadw2m5hq/iWlec+i9kmta+5yC/pkLr/ibtucMXcQ8/ZDcKqFxx9xZ3Zt/mGjqJ7zsRtt01UvPKn7BSwiG1afuajiHVC66rzX8Ttkvc+ctYOLJt94CmDXkjlvMMvONJ7Nl5Tk3fN6t9yU1/JI3fSdj7T6Ialp94LWcY1rzj7SdQmcfcDe03/kpn7HrvqBJXPAToztWv9FXlZ54zeTdc1FdyAzuQ2jqxbfOItv1lM47LTH4DO3HnPWt23aPqeh45aAaWzgM5M7lh7SUzKMa17w1VlORegMznc0L33Ad17s9C954LuvXfo3puB7j0ndO+9QffeNHTvOaB77xW696age88O3XsvOAzDaxYee81rElW/5CTQmZO23zFT9S6Yuuu+rYZfMdCZNqXo3pND995JdO8Vo3tPBt17x9G9V4juPUl07x1F914+uvfE0b13GN17uejeEyWcuFFTIdA81FQINA81FQLNQ02FQPNQUyEwNaGmQmBqQk2FwOBGTYXA4EaJJlBwo0QTKLiR/QEObmR/gIMbOZOCgxs5k4KDGzmTgoNbMRrde/bo3luP7r1IdO9Zo3tvLbr3wtG9Z4buvdXo3gtF954huvdWonsvGN17KGUQKDWhlEGg1BSIXobcQi9DWtDLEF30MuSGIbr37qB7rw3de/ro3ruF7r0WdO/ponvvBrr3mtC9R0TiBgAMW844", "base64"));
const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
  const i = offset % 256;
  const plane = Math.floor(offset / 256) % 3;
  const frame = Math.floor(offset / 768);
  return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * plane) % 256;
}));

for (const [mode, plane] of [["all_mode=geometric", -1], ["all_mode=34", -1], ["c0_mode=geometric", 0], ["c2_mode=34", 2]] as const) {
  test(`bundled tblend applies adjacent-frame geometric with ${mode}`, async t => {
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
