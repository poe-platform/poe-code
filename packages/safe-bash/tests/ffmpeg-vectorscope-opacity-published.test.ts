import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-vectorscope-opacity.json" with { type: "json" };

for (const [option, background] of [["opacity", ""], ["o", ""], ["opacity", ":bgopacity=0"]]) {
  for (const fixture of reference.cases) {
    test(`bundled vectorscope blends YUV graticules with ${option}=${fixture.opacity}${background}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      let peak = 0;
      let checks = 0;
      try {
        const input = Buffer.from(reference.inputHex, "hex");
        const expected = gunzipSync(Buffer.from(fixture.expectedGzipBase64, "base64"));
        await writeFuseFile(fs, "/in", input);
        const args = [...reference.args];
        args[args.indexOf("-vf") + 1] = `vectorscope=${option}=${fixture.opacity}:graticule=green${background}`;
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(expected.length, 256 * 256 * 3);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(peak >= expected.length, "accounts for plot and runtime memory");
        assert.ok(checks > 1, "checks CPU budget during execution");
        assert.equal(reserved, 0, "releases memory reservations");
      } finally { await fs.destroy(); }
    });
  }
}

for (const opacity of [0.25, 0.75]) {
  test(`bundled RGB vectorscope preserves its plot with graticule opacity=${opacity}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      // Four RGB samples (20, 40, 60) accumulate at x=60, y=255-20.
      // FFmpeg's RGB vectorscope leaves YUV graticules disabled.
      const input = Buffer.from([20, 40, 60, 20, 40, 60, 20, 40, 60, 20, 40, 60]);
      const expected = Buffer.alloc(256 * 256 * 3);
      expected.fill(4, (235 * 256 + 60) * 3, (235 * 256 + 60) * 3 + 3);
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
          "-video_size", "2x2", "-i", "/in", "-vf", `vectorscope=opacity=${opacity}:graticule=green`,
          "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    } finally { await fs.destroy(); }
  });
}
