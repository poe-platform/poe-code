import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.concat([20, 37, 54, 71].map(value => Buffer.alloc(4, value)));

async function run(rate: string, timeBase: string, filter: string, format = "rawvideo") {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "2x2", "-framerate", rate, "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-enc_time_base", timeBase,
        "-pix_fmt", "gray", "-f", format, "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    const stderr = Buffer.concat(errors).toString();
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return { output: Buffer.from(await readFuseFile(fs, "/out")), stderr };
  } finally {
    await fs.destroy();
  }
}

// FFmpeg settb.c uses av_rescale_q: integer ticks, nearest with ties away from zero.
// Doubling the clock maps [1,3,5,7] to [1,2,3,4], and [-7,-5,-3,-1] to [-4,-3,-2,-1].
for (const [rate, timeBase] of [["24", "1:12"], ["24000/1001", "1001:12000"]] as const) {
  for (const [shift, expected] of [[1, [37, 71]], [-7, [20, 54]]] as const) {
    it(`bundled ffmpeg settb retains exact half-tick selections at ${rate} with shift ${shift}`, async () => {
      const filter = `setpts=2*PTS+${shift},settb=intb*2,select='not(mod(pts,2))',setpts=N`;
      const result = await run(rate, timeBase, filter);
      assert.deepEqual(result.output, Buffer.concat(expected.map(value => Buffer.alloc(4, value))));
    });
  }

  it(`bundled ffmpeg settb preserves exact frame hashes at ${rate}`, async () => {
    const result = await run(rate, timeBase,
      "setpts=2*PTS+1,settb=intb*2,select='not(mod(pts,2))',setpts=N", "framehash");
    const lines = result.output.toString().trim().split("\n");
    assert.ok(lines.includes(`#tb 0: ${timeBase.replace(":", "/")}`));
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim())), [
      ["0", "0", "0", "1", "4", "9047d738dd9dddc68213b4aef41e59f4fa8a5014ad0e6d4fbac5819902f2a5d9"],
      ["0", "1", "1", "1", "4", "93ccf25b78706fdc6a82f98b6b7a1ca441de9d5522fd27d7ed7913c19b6fb944"]
    ]);
  });

  it(`bundled ffmpeg settb rounds half-tick durations at ${rate}`, async () => {
    const result = await run(rate, timeBase, "settb=intb*2,showinfo=checksum=0");
    const lines = result.stderr.split("\n").filter(line => line.includes(" n:"));
    assert.equal(lines.length, 4);
    assert.deepEqual(lines.map(line => Number(line.split("pts:")[1]!.trimStart().split(" ")[0])), [0, 1, 1, 2]);
    assert.deepEqual(lines.map(line => Number(line.split("duration:")[1]!.trimStart().split(" ")[0])), [1, 1, 1, 1]);
    assert.deepEqual(result.output, input);
  });

  it(`bundled ffmpeg settb rounds EOF independently of the selected frames at ${rate}`, async () => {
    const result = await run(rate, timeBase, `trim=end_frame=3,select='eq(n,0)',settb=intb*2,fps=${rate}`);
    // EOF at input tick 3 rounds up to output tick 2: four original-rate frames.
    assert.deepEqual(result.output, Buffer.alloc(16, 20));
  });
}
