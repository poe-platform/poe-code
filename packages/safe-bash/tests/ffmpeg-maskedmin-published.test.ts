import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-maskedmin.json" with { type: "json" };

// Recorded FFmpeg WASM 5.1.4 results, matching the n7.0.2 integer sample contract.
// Two independent 4x2 frames per input at 5 fps; ties select the first candidate.
for (const { format, inputs, outputs } of fixtures) {
  for (const mode of ["all", "none", "luma", "swapped", "disabled"] as const) {
    test(`bundled maskedmin preserves ${format} samples and clock with ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
      try {
        for (const [index, hex] of inputs.entries()) await writeFuseFile(fs, `/in${index}`, Buffer.from(hex, "hex"));
        const inputArgs = inputs.map((_, index) =>
          `-f rawvideo -pix_fmt ${format} -s 4x2 -r 5 -i /in${index}`).join(" ");
        const pads = mode === "swapped" ? "[0:v][2:v][1:v]" : "[0:v][1:v][2:v]";
        const planes = mode === "none" ? 0 : mode === "luma" ? 1 : 15;
        const filter = `${pads}maskedmin=planes=${planes}${mode === "disabled" ? ":enable=0" : ""}[out]`;
        const expected = outputs[mode === "disabled" ? "none" : mode];
        for (const outputFormat of ["rawvideo", "framecrc"]) {
          const result = await shell.exec(`ffmpeg -v error -y ${inputArgs} -filter_complex '${filter}' -map '[out]' -fps_mode passthrough -pix_fmt ${format} -f ${outputFormat} /out`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          const output = Buffer.from(await readFuseFile(fs, "/out"));
          if (outputFormat === "rawvideo") assert.equal(output.toString("hex"), expected.hex);
          else {
            const lines = output.toString().trim().split("\n");
            assert.ok(lines.includes("#tb 0: 1/5"));
            assert.ok(lines.includes("#dimensions 0: 4x2"));
            assert.deepEqual(lines.filter(line => !line.startsWith("#")), expected.crc);
          }
        }
        for (const [index, hex] of inputs.entries()) {
          assert.equal(Buffer.from(await readFuseFile(fs, `/in${index}`)).toString("hex"), hex);
        }
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
