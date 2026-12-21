import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for four moving gray rectangles at 4 fps.
test("bundled fspp retains native threshold rounding through EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from("eNrt1LENAEAIAzH2n+zH+glQSiTwte5SpGq+18T5BT9f2ofzze4Awj6cb3YHEPbhfLOP9QHGDJfb", "base64"));
  const expected = inflateSync(Buffer.from("eNrtluEKwCAIhK/3f7DqrQYbxLJUXKEMMqIfxzrw+GbAXYls1ypPVXIWog+1Ua9ke/sfPVbX88/j7vTaLZP/zRxdFg7nX1s4DuUfCv/Q+reui/k7+B89Xhfzz4Xnv93P8I+s+KdF/sc7/sU/FP6h/T+36Hz+Pv5Hj9X1/Dn+xxeA0X+Z/9X5j1j+uwZN+g+tfzt0IX8X/6PH6e/ZM82/jfAp/5DnP/MC2Mg/0kf+L6ySmGA=", "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "fspp=quality=4:qp=3",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, 32 * 32 * 4);
  assert.equal(Buffer.compare(output, expected), 0);
});
