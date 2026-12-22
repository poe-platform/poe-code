import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function checksum(clock: number, start: number, format = "framecrc", options: string[] = []) {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(128) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
      "-af", `asettb=1/${clock},atrim=start_sample=${start}`, "-c:a", "pcm_s16le",
      ...options, "-f", format, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const output = volume.readFileSync("/out", "utf8") as string;
  assert.ok(output.includes("#sample_rate 0: 8000\n"), output);
  return {
    clock: output.split("\n").find(line => line.startsWith("#tb 0:")),
    rows: output.trim().split("\n").filter(line => !line.startsWith("#"))
      .map(line => line.split(",").map(field => field.trim()))
  };
}

// Recorded FFmpeg 7.0.2 behavior: an encoder that receives no audio frames
// retains the filter clock; encoding PCM switches to the sample-rate clock.
for (const clock of [1000, 2000, 8000]) {
  for (const start of [0, 64, 80]) {
    it(`retains the empty audio filter clock 1/${clock} after trimming ${start} samples`, async () => {
      const output = await checksum(clock, start);
      assert.equal(output.clock, `#tb 0: 1/${start === 0 ? 8000 : clock}`);
      assert.deepEqual(output.rows, start === 0 ? [["0", "0", "0", "64", "128", "0x00000000"]] : []);
    });
  }
}

for (const [mode, clock] of [["1:4000", 4000], ["filter", 1000], ["demux", 8000], ["0", 1000]] as const) {
  it(`preserves encoder clock selection ${mode} for empty audio`, async () => {
    const output = await checksum(1000, 64, "framecrc", ["-enc_time_base:a", mode]);
    assert.equal(output.clock, `#tb 0: 1/${clock}`);
    assert.deepEqual(output.rows, []);
  });
}

for (const format of ["framemd5", "framehash"]) {
  it(`${format} shares empty and nonempty audio clock handling`, async () => {
    const empty = await checksum(2000, 80, format);
    assert.equal(empty.clock, "#tb 0: 1/2000");
    assert.deepEqual(empty.rows, []);
    const nonempty = await checksum(2000, 0, format);
    assert.equal(nonempty.clock, "#tb 0: 1/8000");
    assert.deepEqual(nonempty.rows.map(row => row.slice(0, 5)), [["0", "0", "0", "64", "128"]]);
  });
}
