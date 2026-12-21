import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const route of ["sync", "async", "segment"]) {
  for (const [flags, bitexact] of [
    [[], false],
    [["-bitexact"], true],
    [["-fflags", "+bitexact"], true],
    [["-bitexact", "-fflags", "-bitexact"], false]
  ] as const) {
    it(`honors output WAV peak bitexact flags ${flags.join(" ")} (${route})`, async t => {
      t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 0, 2, 3, 4, 5, 6) });
      const input = Buffer.alloc(257 * 4);
      for (let i = 0; i < 257; i++) {
        input.writeInt16LE((i % 17 - 8) * 1028, i * 4);
        input.writeInt16LE((i % 13 - 6) * 516, i * 4 + 2);
      }
      const volume = Volume.fromJSON({ "/in.pcm": input });
      // Input format flags must not enable bitexact output.
      const args = ["-v", "error", "-y", "-fflags", "+bitexact", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in.pcm",
        ...flags, "-write_peak", "1", "-c:a", "pcm_s16le",
        ...(route === "segment" ? ["-f", "segment", "-segment_time", "1", "/out%d.wav"] : ["-f", "wav", "/out.wav"])];
      if (route === "sync") {
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      const output = volume.readFileSync(route === "segment" ? "/out0.wav" : "/out.wav") as Buffer;
      const chunks = new Map<string, Buffer>();
      for (let offset = 12; offset < output.length;) {
        const size = output.readUInt32LE(offset + 4);
        chunks.set(output.toString("ascii", offset, offset + 4), output.subarray(offset + 8, offset + 8 + size));
        offset += 8 + size + size % 2;
      }
      assert.deepEqual(chunks.get("data"), input);
      const peak = chunks.get("levl")!;
      assert.ok(peak);
      assert.equal(peak.readUInt32LE(20), 2);
      const timestamp = Buffer.alloc(28);
      if (!bitexact) timestamp.write("2026:01:02:03:04:05:006");
      assert.deepEqual(peak.subarray(32, 60), timestamp);
    });
  }
}
