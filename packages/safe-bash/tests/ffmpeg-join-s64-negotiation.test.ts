import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 output, with the format-selection code also checked in 7.0.2.
// These exact binary ties distinguish implicit s64p rounding from retaining doubles.
const samples = [2 ** -64, 3 * 2 ** -64, -(2 ** -64), -3 * 2 ** -64, 0.125 + 2 ** -30];
const rounded = [0, 2 ** -62, 0, -(2 ** -62), 0.125 + 2 ** -30];

for (const formats of [["f64le", "s16le", "s32le"], ["f64le", "s32le", "s16le"]]) {
  for (const mode of ["implicit", "s64p", "dblp", "volume"]) {
    test(`bundled ffmpeg joins ${formats.join("/")} with ${mode} negotiation`, async () => {
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      try {
        const input = Buffer.alloc(samples.length * 8);
        samples.forEach((sample, index) => input.writeDoubleLE(sample, index * 8));
        for (const [index, format] of formats.entries()) {
          await writeFuseFile(fs, `/in${index}`, index === 0 ? input
            : Buffer.alloc(samples.length * (format === "s16le" ? 2 : 4)));
        }
        const explicit = mode === "s64p" || mode === "dblp";
        const branches = explicit ? formats.map((_, index) =>
          `[${index}:a]aformat=sample_fmts=${mode}:channel_layouts=mono[x${index}];`).join("") : "";
        const links = formats.map((_, index) => explicit ? `[x${index}]` : `[${index}:a]`).join("");
        const filter = `${branches}${links}join=inputs=3:channel_layout=3.0:map=0.0-FL|1.0-FR|2.0-FC` +
          `${mode === "volume" ? ",volume=1:precision=double" : ""}[out]`;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg",
          args: ["-v", "error", ...formats.flatMap((format, index) =>
            ["-f", format, "-ar", "8000", "-ac", "1", "-i", `/in${index}`]),
          "-filter_complex", filter, "-map", "[out]", "-f", "f64le", "/out"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const expected = Buffer.alloc(samples.length * 3 * 8);
        (mode === "dblp" || mode === "volume" ? samples : rounded)
          .forEach((sample, index) => expected.writeDoubleLE(sample, index * 3 * 8));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      } finally {
        await fs.destroy();
      }
    });
  }
}
