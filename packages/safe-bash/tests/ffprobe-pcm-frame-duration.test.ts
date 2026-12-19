import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// FFmpeg 7.0.2: 4113 mono PCM24 samples at 8 kHz, with a short final frame.
for (const [format, header, packetSamples] of [
  ["wav", "524946465830000057415645666d74201000000001000100401f0000c05d0000030018006461746133300000", 512],
  ["aiff", "464f524d0000306241494646434f4d4d000000120001000010110018400bfa0000000000000053534e440000303b0000000000000000", 1365]
] as const) for (const route of ["file", "stdin"]) {
  test(`bundled ffprobe omits obsolete ${format} frame duration keys through ${route}`, async () => {
    const bytes = Buffer.alloc(header.length / 2 + 4113 * 3 + 1);
    bytes.set(Buffer.from(header, "hex"));
    const fs = createMemoryFuseFileSystem();
    try {
      const filename = `/input.${format}`;
      if (route === "file") await writeFuseFile(fs, filename, bytes);
      const expected = Array.from({ length: Math.ceil(4113 / packetSamples) }, (_, index) => {
        const duration = Math.min(packetSamples, 4113 - index * packetSamples);
        return { duration, duration_time: (duration / 8000).toFixed(6) };
      });
      for (const mode of ["full", "selected", "obsolete"]) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", args: ["-v", "error", "-count_frames", "-count_packets",
            ...(mode === "full" ? ["-show_frames", "-show_streams"] : ["-show_entries",
              `frame=pkt_duration,pkt_duration_time${mode === "selected" ? ",duration,duration_time" : ""}:stream=nb_read_frames,nb_read_packets`]),
            "-of", "json", route === "file" ? filename : "pipe:0"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            if (route === "stdin") for (let offset = 0; offset < bytes.length; offset += 509) yield bytes.subarray(offset, offset + 509);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const report = JSON.parse(stdout);
        assert.equal(report.streams[0].nb_read_frames, String(expected.length));
        assert.equal(report.streams[0].nb_read_packets, String(expected.length));
        if (mode !== "full") assert.deepEqual(report.frames, mode === "obsolete" ? expected.map(() => ({})) : expected);
        else {
          assert.equal(report.frames.length, expected.length);
          for (const [index, frame] of report.frames.entries()) {
            assert.equal(frame.duration, expected[index]!.duration);
            assert.equal(frame.duration_time, expected[index]!.duration_time);
            assert.equal(Object.hasOwn(frame, "pkt_duration"), false);
            assert.equal(Object.hasOwn(frame, "pkt_duration_time"), false);
          }
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}
