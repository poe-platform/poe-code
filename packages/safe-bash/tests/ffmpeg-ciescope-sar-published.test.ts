import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-ciescope-sar.json" with { type: "json" };

// FFmpeg 7.0.2 recordings. Compare stream metadata independently of chart pixels.
for (const input of reference.inputs) {
  for (const [size, headers] of Object.entries(reference.headers)) {
    for (const option of ["s", "size"]) {
      it(`marks ${input.size}px input rendered as ciescope ${option}=${size} as square pixels`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/in", Buffer.from(input.hex, "hex"));
          let stderr = "", checks = 0, reserved = 0, peak = 0;
          const result = await createFfmpegCommand().execute({
            command: "ffmpeg",
            args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
              "-video_size", `${input.size}x${input.size}`, "-framerate", "3", "-i", "/in",
              "-vf", `ciescope=system=hdtv:cie=xyy:gamuts=0:intensity=0.02:contrast=0.75:corrgamma=1:showwhite=0:gamma=2.6:fill=1:${option}=${size}`,
              "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "framecrc", "/out"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
            checkBudget() { checks++; },
            memoryBudget: { reserve(bytes) {
              reserved += bytes;
              peak = Math.max(peak, reserved);
              return () => { reserved -= bytes; };
            } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          const lines = Buffer.from(await readFuseFile(fs, "/out")).toString().trim().split("\n");
          assert.deepEqual(lines.filter(line => line.startsWith("#")), headers);
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").slice(0, 5).map(Number)),
            [[0, 0, 0, 1, Number(size) ** 2 * 3]]);
          assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), input.hex);
          assert.ok(checks > 1);
          assert.ok(peak >= 512 * 1024 * 1024);
          assert.equal(reserved, 0);
        } finally { await fs.destroy(); }
      });
    }
  }
}

for (const stop of ["memory", "cancel", "budget"]) {
  it(`bundled ciescope honors ${stop} rejection and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputs[0]!.hex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop ciescope: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {},
      args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo", "-pixel_format", "rgb24",
        "-video_size", "8x8", "-framerate", "3", "-i", "/in", "-vf", "ciescope=s=256",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"],
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && writes) throw reason; },
      memoryBudget: { reserve(bytes) {
        assert.ok(bytes >= 512 * 1024 * 1024);
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(reserved, 0);
  });
}
