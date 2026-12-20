import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFprobe 7.0.2 (@libav.js/variant-default-cli 6.0.7) failures
// for the unchanged 44100/48000 Hz inputs without SEEKTABLE metadata.
// FFprobe 5.1.4 succeeds; the bundled 8.0.1 retains the 7.0.2 failures.
// The 8000 Hz control was encoded with bundled FFmpeg 8.0.1:
// sine=frequency=440:sample_rate=8000, atrim=end_sample=9217.
const fixtures = [
  { rate: 44100, samples: [4608, 4608, 1], sizes: [4335, 4330, 15], seekFails: true },
  { rate: 48000, samples: [4608, 392], sizes: [2181, 188], seekFails: true },
  { rate: 8000, samples: [576, 576], sizes: [266, 267], seekFails: false }
];

for (const fixture of fixtures) for (const frames of [false, true]) for (const seek of [false, true]) {
  test(`FFprobe FLAC ${fixture.rate} Hz ${frames ? "frames" : "packets"}, seek=${seek}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const bytes = readFileSync(new URL(`./fixtures/flac-seek/${fixture.rate}.flac`, import.meta.url));
      await writeFuseFile(fs, "/in.flac", bytes);
      let output = "", diagnostic = "";
      const interval = seek ? "0.05%+#2" : fixture.seekFails ? "%" : "%+#2";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args: ["-v", "error", "-read_intervals", interval,
          "-show_entries", frames ? "frame=nb_samples,pts" : "packet=pts,duration,size", "-of", "json", "/in.flac"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      const failed = seek && fixture.seekFails;
      assert.equal(result.exitCode, failed ? 1 : 0, diagnostic);
      let pts = 0;
      const rows = failed ? [] : fixture.samples.map((samples, index) => {
        const row = frames ? { pts, nb_samples: samples } : { pts, duration: samples, size: String(fixture.sizes[index]) };
        pts += samples;
        return row;
      });
      assert.deepEqual(JSON.parse(output), { [frames ? "frames" : "packets"]: rows });
      if (failed) assert.ok(diagnostic.includes("Could not seek to position 50000"), diagnostic);
      else assert.equal(diagnostic, "");
    } finally { await fs.destroy(); }
  });
}
