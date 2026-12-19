import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-jpeg-yuv.json" with { type: "json" };

// Recorded independent FFmpeg 7.0.2 WASM output; no native tools run in tests.
const input = Buffer.from(fixture.inputHex, "hex");
const lut = "lutyuv=y=clipval:u=negval:v=maxval-minval";

for (const [filter, format, expected] of [
  ["showinfo", "rgb24", fixture.rgb],
  [`showinfo,${lut},showinfo`, "rgb24", undefined],
  ...Object.entries(fixture.lut).map(([plane, expected]) =>
    [`showinfo,${lut},showinfo,extractplanes=${plane}`, "gray", expected])
] as const) {
  it(`bundled FFmpeg retains full-range JPEG planes for ${filter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", "-f", "image2", "-i", "/in", "-vf", filter!,
          "-frames:v", "1", "-pix_fmt", format!, "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const frames = stderr.split("\n").filter(line => line.includes("fmt:"));
      assert.equal(frames.length, filter === "showinfo" ? 1 : 2, stderr);
      assert.ok(frames.every(line => line.includes("fmt:yuvj444p")), stderr);
      const output = await readFuseFile(fs, "/out");
      if (expected !== undefined) assert.equal(Buffer.from(output).toString("hex"), expected);
      else assert.equal(output.length, 4 * 2 * 3);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
