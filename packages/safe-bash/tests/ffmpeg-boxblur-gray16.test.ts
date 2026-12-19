import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recording from "./fixtures/ffmpeg-boxblur-gray16.json" with { type: "json" };

// Independent @ffmpeg/core 0.12.10 recordings: 16x12 gray16le at 4 fps.
const input = Buffer.from(recording.inputHex, "hex");

async function run(filter: string, pixels = input, format = "rawvideo") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", pixels);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray16le",
        "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-vsync", "0", "-pix_fmt", "gray16le", "-f", format, "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), pixels);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally { await fs.destroy(); }
}

for (const { filter, expectedHex } of recording.cases) {
  test(`bundled gray16le ${filter} matches every recorded sample including reflected edges`, async () => {
    assert.deepEqual(await run(filter), Buffer.from(expectedHex, "hex"));
  });
}

test("bundled gray16le boxblur bypass preserves both bytes of every sample", async () => {
  for (const filter of ["null", "boxblur=0:2", "boxblur=2:0", "boxblur=1:1:enable=0"]) {
    assert.deepEqual(await run(filter), input);
  }
});

test("bundled gray16le boxblur preserves frame timing and timeline selection", async () => {
  const blurred = Buffer.from(recording.cases[0]!.expectedHex, "hex");
  const output = await run("boxblur=1:1:enable='eq(t,0.25)'", Buffer.concat([input, input]), "framemd5");
  const lines = output.toString().trim().split("\n");
  assert.ok(lines.includes("#tb 0: 1/4"));
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
    line.split(",").map(value => value.trim())), [input, blurred].map((frame, n) =>
    ["0", String(n), String(n), "1", String(input.length), createHash("md5").update(frame).digest("hex")]));
});
