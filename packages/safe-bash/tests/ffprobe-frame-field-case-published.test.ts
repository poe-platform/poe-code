import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2 frame rows for this 100-sample, 8 kHz mono WAV.
const bytes = Buffer.concat([
  Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000", "hex"),
  Buffer.alloc(200)
]);

for (const route of ["auto", "explicit", "pipe"]) {
  test(`bundled ffprobe matches mixed-case frame fields (${route})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.wav", bytes);
      const expected = { media_type: "audio", nb_samples: 100, pts: 0 };
      const selections: [string, object][] = Object.entries(expected).flatMap(([field, value]) =>
        [field, field.toUpperCase(), field[0]!.toUpperCase() + field.slice(1)]
          .map(selection => [`frame=${selection}`, { frames: [{ [field]: value }] }] as [string, object]));
      selections.push(["frame=PTS,Media_Type,NB_SAMPLES", { frames: [expected] }], ["FRAME=pts", {}]);
      for (const [selection, reference] of selections) {
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand({ limits: {
          maxInputBytes: bytes.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
        } }).execute({
          command: "ffprobe", args: ["-v", "error", "-show_entries", selection, "-of", "json",
            ...(route === "explicit" ? ["-f", "wav"] : []), route === "pipe" ? "pipe:0" : "/in.wav"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {
            assert.equal(route, "pipe", "file input must not consume stdin");
            for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          } },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        if (selection.startsWith("FRAME=")) {
          assert.equal(result.exitCode, 1);
          assert.ok(stderr.includes("No match for section 'FRAME'"), stderr);
        } else {
          assert.equal(result.exitCode, 0, `${selection}: ${stderr}`);
          assert.equal(stderr, "", selection);
          assert.deepEqual(JSON.parse(stdout), reference, selection);
        }
      }
    } finally { await fs.destroy(); }
  });
}

test("bundled ffprobe preserves frame order and numeric samples with mixed-case selection", async () => {
  const input = Buffer.concat([bytes.subarray(0, 100), Buffer.alloc(10000)]);
  input.writeUInt32LE(input.length - 8, 4);
  input.writeUInt32LE(10000, 96);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in.wav", input);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      maxInputBytes: input.length, maxOutputBytes: 8192, memoryBytes: 40 * 1024 * 1024
    } }).execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "frame=PTS,Nb_Samples,MEDIA_TYPE", "-of", "json", "/in.wav"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("File input must not consume stdin"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const { frames } = JSON.parse(stdout);
    assert.ok(frames.length > 1);
    let samples = 0;
    for (const frame of frames) {
      assert.deepEqual(Object.keys(frame).sort(), ["media_type", "nb_samples", "pts"]);
      assert.equal(frame.media_type, "audio");
      assert.equal(frame.pts, samples);
      assert.equal(typeof frame.nb_samples, "number");
      assert.ok(frame.nb_samples > 0);
      samples += frame.nb_samples;
    }
    assert.equal(samples, 5000);
  } finally { await fs.destroy(); }
});
