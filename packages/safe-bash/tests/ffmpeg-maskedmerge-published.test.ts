import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-maskedmerge.json" with { type: "json" };

// Recorded FFmpeg reference: two 4x2 frames at 5 fps, with zero, full, half,
// near-endpoint and fractional masks. The high-depth samples are not 8-bit aligned.
for (const fixture of cases) {
  test(`bundled maskedmerge preserves native ${fixture.format} samples and timing`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [i, input] of fixture.inputs.entries()) await writeFuseFile(fs, `/in${i}`, Buffer.from(input, "hex"));
    for (const [mode, filter] of [["all", "planes=15"], ["none", "planes=0"], ["luma", "planes=1"], ["disabled", "enable=0"]] as const) {
      for (const output of mode === "all" ? ["rawvideo", "framecrc"] : ["rawvideo"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({ command: "ffmpeg",
          args: ["-v", "error", "-y", ...fixture.inputs.flatMap((_, i) => ["-f", "rawvideo",
            "-pix_fmt", fixture.format, "-s", "4x2", "-r", "5", "-i", `/in${i}`]),
          "-filter_complex", `[0:v][1:v][2:v]maskedmerge=${filter}[out]`, "-map", "[out]",
          "-fps_mode", "passthrough", "-pix_fmt", fixture.format, "-f", output, "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, `${mode} ${output}: ${stderr}`);
        const bytes = Buffer.from(await readFuseFile(fs, "/out"));
        if (output === "framecrc") {
          const lines = bytes.toString().trim().split("\n");
          assert.ok(lines.includes("#tb 0: 1/5"));
          assert.deepEqual(lines.filter(line => !line.startsWith("#")), fixture.framecrc);
        } else {
          const expected = mode === "none" || mode === "disabled" ? fixture.inputs[0]
            : mode === "luma" && fixture.format === "yuv420p10le" ? fixture.expected.luma : fixture.expected.all;
          assert.equal(bytes.toString("hex"), expected, mode);
        }
      }
    }
    for (const [i, input] of fixture.inputs.entries()) {
      assert.equal(Buffer.from(await readFuseFile(fs, `/in${i}`)).toString("hex"), input);
    }
  });
}
