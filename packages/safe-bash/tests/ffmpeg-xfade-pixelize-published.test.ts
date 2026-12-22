import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 gray output at PTS 3..6. PTS 2 (the first of five
// transition ticks) preserves A; PTS 7..9 preserve B. Recorded bytes keep
// the float32 block selection and mixing oracle independent of the test.
const interiorFrames = [
  "S0uVlaysKSlzc5ivr0tLlZWsrCkpc3OYr6+hobi4NTV/f5aWuzg4oaG4uDU1f3+Wlrs4OMTEQUGLi6KiHx9Ejo7ExEFBi4uioh8fRI6OTU2Xl66uKyt1dZqxsU1Nl5eurisrdXWasbGjo7q6NzeBgZiYvTo6",
  "amqPc5iYI22Skrd2Jmpqj3OYmCNtkpK3diaVlbqeKSlOmL29fKFRhYWqWn9/pIitrThdp7CwO4Wqqs+zPj5jiNKwsDuFqqrPsz4+Y4jSQUFmsNXVlERpaY6zl5eXvKArK1Cav79+o1PCwoExVlZ7xYSEqTR+",
  "iYmuXoODQoyxsdZhRYmJrl6Dg0KMsbHWYUW0tNmJSEhtt9zcZ4xwcHAveZ6ew3MyMld8xjU1WqTJyVQ4XV2Cp1c1NVqkyclUOF1dgqdXYGCFz1paf2OIiK3Sgra224tKSm+53t5pjnLh4WxQdXWaSm9vLlOd",
  "qKglJTw8hobQ0Cg/P6ioJSU8PIaG0NAoPz8xMUhIkpLc3FlZS5WVMTFISJKS3NxZWUuVlVRUnp7o6GVlfHyh6+tUVJ6e6OhlZXx8oevrqqonJz4+iIjS0ipBQaqqJyc+PoiI0tIqQUEzM0pKlJTe3ltbTZeX"
];

test("bundled ffmpeg pixelize matches every native byte on odd non-square frames", async t => {
  const width = 13, height = 9;
  const frameBytes = width * height;
  const [first, second] = [0, 1].map(clip => Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => {
    const x = i % width;
    const y = Math.floor(i / width) % height;
    const frame = Math.floor(i / frameBytes);
    return (11 + 37 * x + 43 * y + 17 * frame + 103 * clip) % 256;
  })));
  const expected = Buffer.concat([
    first!.subarray(0, frameBytes * 3),
    ...interiorFrames.map(frame => Buffer.from(frame, "base64")),
    second!.subarray(frameBytes * 5)
  ]);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/a", first!);
  await writeFuseFile(fs, "/b", second!);
  const inputOptions = ["-f", "rawvideo", "-framerate", "5", "-pixel_format", "gray", "-video_size", "13x9"];
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", ...inputOptions, "-i", "/a", ...inputOptions, "-i", "/b",
      "-filter_complex", "[0:v][1:v]xfade=transition=pixelize:duration=1:offset=0.4",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, frameBytes * 10);
  assert.equal(output[3 * frameBytes + 9], 115);
  assert.deepEqual(output, expected);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), first);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), second);
});
