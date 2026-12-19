import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const bytes = new TextEncoder().encode(
  "00:00:01:25,00:00:02:75,First|line\n00:00:03:00,00:00:04:50,Last & final\n"
);

test("bundled ffprobe probes explicit Spruce STL and rejects ambiguous STL/VPlayer clocks", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input", bytes);
    await writeFuseFile(fs, "/input.stl", bytes);
    for (const input of ["/input", "/input.stl", "pipe:0"]) for (const forced of [true, false]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", ...(forced ? ["-f", "stl"] : []),
          "-count_packets", "-show_packets", "-show_entries",
          "stream=codec_name,codec_type,time_base,nb_read_packets:format=format_name:packet=pts,dts,duration,size",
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
      if (!forced) {
        // STL and VPlayer both score 100 for this clock syntax.
        // Upstream format selection rejects their tied probe scores.
        assert.notEqual(result.exitCode, 0, label);
        assert.match(stderr, /Invalid data found when processing input/, label);
        continue;
      }
      assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
      assert.equal(stderr, "", label);
      const report = JSON.parse(stdout);
      assert.deepEqual(report.streams, [{ codec_name: "stl", codec_type: "subtitle",
        time_base: "1/100", nb_read_packets: "2" }], label);
      assert.deepEqual(report.format, { format_name: "stl" }, label);
      assert.deepEqual(report.packets, [
        { pts: 125, dts: 125, duration: 150, size: "10" },
        { pts: 300, dts: 300, duration: 150, size: "12" }
      ], label);
    }
  } finally {
    await fs.destroy();
  }
});
