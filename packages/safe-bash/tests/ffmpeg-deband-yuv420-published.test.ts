import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

const input = Buffer.alloc(4 * 1536);
for (let t = 0; t < 4; t++) {
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 32; x++) input[t * 1536 + y * 32 + x] = 20 + (x * 3 + y * 5 + t * 19) % 200;
  }
  input.fill(90 + t * 7, t * 1536 + 1024, t * 1536 + 1280);
  input.fill(150 - t * 5, t * 1536 + 1280, (t + 1) * 1536);
}
const inputArgs = ["-v", "info", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", "32x32", "-r", "4", "-i", "/in"];

test("bundled deband preserves every YUV420P sample at minimum thresholds through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    for (const filter of ["null", "deband=1thr=0.00003:2thr=0.00003:3thr=0.00003"]) {
      const result = await shell.exec(`ffmpeg ${inputArgs.join(" ")} -vf ${filter} -pix_fmt yuv420p -f rawvideo /out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  } finally {
    await fs.destroy();
  }
});

test("bundled deband admits subsampled input for range, direction, blur and coupling aliases", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    for (const aliases of [["r=-4", "range=-4"], ["d=0", "direction=0"], ["b=0", "blur=0"], ["c=1", "coupling=1"]]) {
      let previous: string[][] | undefined;
      for (const options of aliases) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: [...inputArgs, "-vf", `deband=${options}`, "-pix_fmt", "yuv420p", "-f", "framemd5", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, `${options}: ${stderr}`);
        const text = new TextDecoder().decode(await readFuseFile(fs, "/out"));
        const records = text.trim().split("\n").filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim()));
        assert.equal(records.length, 4);
        assert.deepEqual(records.map(row => row.slice(0, 5)), [0, 1, 2, 3].map(n => ["0", String(n), String(n), "1", "1536"]));
        if (previous) assert.deepEqual(records, previous);
        previous = records;
      }
    }
  } finally {
    await fs.destroy();
  }
});

// Recorded with @ffmpeg/core 0.12.10 (FFmpeg 5.1.4 WASM). Fixed range and
// direction avoid cross-build sinf differences in randomized sample positions.
for (const coupling of [0, 1]) {
  test(`bundled deband matches recorded YUV420P smoothing with coupling=${coupling}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: [...inputArgs, "-vf", `deband=r=-4:d=-1:1thr=0.1:c=${coupling}`, "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), "0fa8865cf28567d14ec2eabc03906f9aff07b45d33bd98dfd2e7dd276b001926");
      assert.equal(output.filter((value, i) => value !== input[i]).length, 999);
      for (let t = 0; t < 4; t++) {
        assert.deepEqual(output.subarray(t * 1536 + 1024, (t + 1) * 1536), input.subarray(t * 1536 + 1024, (t + 1) * 1536));
      }
    } finally {
      await fs.destroy();
    }
  });
}
