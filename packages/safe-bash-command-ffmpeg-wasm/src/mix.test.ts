import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import cases from "./fixtures/mix.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg outputs: two 4x2 frames at 5 fps, with exact native samples.
// Gray16 includes both nearest-even tie directions; YUV masks preserve input 0.
for (const fixture of cases) {
  it(`mix preserves ${fixture.name} samples and frame timing`, async () => {
    for (const format of ["rawvideo", "framecrc"]) {
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      try {
        for (const [index, hex] of fixture.inputs.entries()) await writeFuseFile(fs, `/in${index}`, Buffer.from(hex, "hex"));
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", ...fixture.inputs.flatMap((_, index) => [
            "-f", "rawvideo", "-pix_fmt", fixture.format, "-s", "4x2", "-r", "5", "-i", `/in${index}`
          ]), "-filter_complex", fixture.filter, "-map", "[out]", "-fps_mode", "passthrough",
          "-pix_fmt", fixture.format, "-f", format, "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (format === "rawvideo") assert.equal(output.toString("hex"), fixture.output);
        else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes("#tb 0: 1/5"));
          assert.deepEqual(lines.filter(line => !line.startsWith("#")), fixture.crc);
        }
        for (const [index, hex] of fixture.inputs.entries()) {
          assert.equal(Buffer.from(await readFuseFile(fs, `/in${index}`)).toString("hex"), hex);
        }
      } finally {
        await fs.destroy();
      }
    }
  });
}
