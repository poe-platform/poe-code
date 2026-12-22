import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2: relative terms use the previous numeric term, so both
// expressions cut at 1,3,6. All four pads retain their original timestamps.
const partitions = [[0], [1, 2], [3, 4, 5], [6, 7]];
const checksums = [1509761216, 866918912, 3091996992, 2901155712, 1535909568, 2736594432, 1220353856, 1851596928];
const input = Buffer.from(Array.from({ length: 512 }, (_, i) =>
  (Math.floor(i / 64) * 37 + Math.floor(i % 64 / 8) * 29 + i % 8 * 13) % 256));

for (const points of ["1|3|6", "1|+2|+4"]) {
  for (const [selected, frames] of partitions.entries()) {
    it(`segment frames=${points} preserves pad ${selected} packets and checksums`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      const graph = `[0:v]segment=frames=${points}[s0][s1][s2][s3]` +
        partitions.flatMap((_, i) => i === selected ? [] : [`;[s${i}]nullsink`]).join("");
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-filter_complex", graph,
          "-map", `[s${selected}]`, "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "framecrc", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes; peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
      assert.ok(lines.includes("#tb 0: 1/4"));
      assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
        frames.map(frame => [0, frame, frame, 1, 64, checksums[frame]]));
      for (const frame of frames) {
        let a = 0, b = 0;
        for (const byte of input.subarray(frame * 64, (frame + 1) * 64)) {
          a = (a + byte) % 65521; b = (b + a) % 65521;
        }
        assert.equal(b * 65536 + a, checksums[frame], "independent zero-initialized Adler-32");
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}

it("cancels the active final segment and releases retained runtime memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  const controller = new AbortController();
  const reason = new Error("cancel segment output");
  let reserved = 0, writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", fs, args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-filter_complex",
      "[0:v]segment=frames=1|+2|+4[a][b][c][d];[a]nullsink;[b]nullsink;[c]nullsink",
      "-map", "[d]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
    cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) {
      assert.ok(bytes.length > 0);
      assert.ok(reserved > 0);
      writes++;
      controller.abort(reason);
    } }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(reserved, 0);
});
