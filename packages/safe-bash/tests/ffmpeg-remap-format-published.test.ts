import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled remap negotiates gray16 from RGB24 with independent coordinate maps", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from([
    0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 255, 0,
    0, 0, 255, 128, 128, 128, 20, 70, 190, 220, 35, 70
  ]));
  await writeFuseFile(fs, "/x", Buffer.from("04000300020001000400030002000100", "hex"));
  await writeFuseFile(fs, "/y", Buffer.from("00000000000000000100010001000100", "hex"));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", ...[["/in", "rgb24"], ["/x", "gray16le"], ["/y", "gray16le"]].flatMap(([path, format]) =>
      ["-f", "rawvideo", "-pixel_format", format!, "-video_size", "4x2", "-i", path!]),
    "-filter_complex", "[0:v][1:v][2:v]remap=format=gray:fill=black[out]", "-map", "[out]", "-bitexact", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  // Recorded FFmpeg 7.0.2: black border followed by reflected grayscale words.
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from("0010ac95404cfdfe00104c5ebc44fd7f", "hex"));
});
