import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg n7.0.2 jacosubdec.c uses integer truncation and a 1/100 packet clock.
for (const [format, text, timeBase, packets] of [
  ["jacosub", "#T 30\n@15 @45 JL First\\nline\n@60 @105 JL Last & final\n", "1/100", [[50, 50, 100], [200, 200, 150]]],
  ["jacosub", "#T 30\n@2 @4 JL Fraction\n", "1/100", [[6, 6, 7]]],
  ["microdvd", "{1}{1}25\n{25}{50}First\n{75}{100}Last\n", "1/25", [[25, 25, 25], [75, 75, 25]]],
  ["mpl2", "[10][20]First\n[30][40]Next\n[50][60]Last\n", "1/10", [[10, 10, 10], [30, 30, 10], [50, 50, 10]]],
  ["pjs", '10,20,"First"\n30,40,"Last"\n', "1/10", [[10, 10, 10], [30, 30, 10]]]
] as const) {
  test(`bundled ffprobe retains ${format} packet clock ${timeBase} (${packets[0][0]})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode(text);
    try {
      await writeFuseFile(fs, "/input", bytes);
      for (const input of ["/input", "pipe:0"]) for (const forced of [false, true]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", ...(forced ? ["-f", format] : []),
            "-count_packets", "-show_packets", "-show_entries",
            "stream=codec_name,codec_type,time_base,nb_read_packets:format=format_name:packet=pts,dts,duration",
            "-of", "json", input],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(input, "pipe:0", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        const label = `${input}, forced=${forced}`;
        assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
        assert.equal(stderr, "", label);
        const report = JSON.parse(stdout);
        assert.deepEqual(report.streams, [{ codec_name: format, codec_type: "subtitle",
          time_base: timeBase, nb_read_packets: String(packets.length) }], label);
        assert.deepEqual(report.format, { format_name: format }, label);
        assert.deepEqual(report.packets, packets.map(([pts, dts, duration]) => ({ pts, dts, duration })), label);
      }
      if (format === "jacosub") {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-i", "/input", "/out.vtt"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.vtt")), packets.length === 2
          ? "WEBVTT\n\n00:00.500 --> 00:01.500\nFirst\nline\n\n00:02.000 --> 00:03.500\nLast & final\n"
          : "WEBVTT\n\n00:00.060 --> 00:00.130\nFraction\n");
      }
    } finally {
      await fs.destroy();
    }
  });
}
