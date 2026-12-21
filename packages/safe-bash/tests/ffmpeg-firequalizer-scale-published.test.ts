import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const recordings: {
  case: { samples: number; inputHex: string; args: string[] };
  reference: { expectedHex: string };
}[] = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-firequalizer-scale.json.gz", import.meta.url))).toString());

// FFmpeg 7.0.2 recordings: stereo f32le, 8 kHz, gain=0.5, delay=0.01.
// Float FFT rounding may differ by 1e-7 absolute amplitude; lengths are exact.
for (const { case: input, reference } of recordings) {
  test(`bundled firequalizer applies linear half gain to ${input.samples} stereo frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const pcm = Buffer.from(input.inputHex, "hex");
    await writeFuseFile(fs, "/in", pcm);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: input.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = Buffer.from(reference.expectedHex, "hex");
    assert.equal(actual.length, (input.samples + 160) * 8);
    assert.equal(actual.length, expected.length);
    for (let offset = 0; offset < actual.length; offset += 4) {
      const sample = actual.readFloatLE(offset);
      assert.ok(Math.abs(sample - expected.readFloatLE(offset)) < 1e-7,
        `recorded sample ${offset / 4}`);
      // Independent scalar model also checks 80 leading and trailing frames.
      const source = offset - 80 * 8;
      const scaled = source >= 0 && source < pcm.length ? pcm.readFloatLE(source) * 0.5 : 0;
      assert.ok(Math.abs(sample - scaled) < 1e-7, `half-amplitude sample ${offset / 4}`);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), pcm);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
