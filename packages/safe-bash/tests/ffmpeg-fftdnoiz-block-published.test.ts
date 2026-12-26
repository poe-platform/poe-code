import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: two YUV444P frames, sigma=40, block=8 and block=16.
// Scalar CPU recordings are byte-identical to the default CPU recordings.
// One filter thread reproduces the recordings: overlapping in-place blocks
// otherwise depend on slice scheduling in both native FFmpeg and Wasm.
// Copy first so decoder-held references cannot select the separate-output path.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-fftdnoiz-block.json.gz", import.meta.url
))).toString()) as {
  size: string; args: string[]; inputHex: string;
  profiles: { block: number; expectedHex: string }[]; differences: number;
}[];

for (const fixture of cases) {
  test(`bundled fftdnoiz honors transform block size on ${fixture.size} YUV444P`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    const outputs: Buffer[] = [];
    for (const profile of [{ block: 0, expectedHex: fixture.inputHex }, ...fixture.profiles]) {
      const args = [...fixture.args];
      args[args.indexOf("-vf") + 1] = profile.block ? `copy,fftdnoiz=sigma=40:block=${profile.block}` : "null";
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", "-filter_threads", "1", ...args], fs, cwd: "/", env: {},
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
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = Buffer.from(profile.expectedHex, "hex");
      assert.equal(output.length, input.length);
      assert.equal(output.findIndex((value, i) => value !== expected[i]), -1, `block=${profile.block}: first differing byte`);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak > input.length, "accounts for runtime and frame storage");
      assert.ok(checks > 1, "checks the execution budget while running");
      assert.equal(reserved, 0, "releases runtime memory");
      if (profile.block) outputs.push(output);
    }
    assert.equal(outputs[0]!.reduce((count, byte, i) => count + Number(byte !== outputs[1]![i]), 0), fixture.differences);
  });

  test(`bundled fftdnoiz accepts both block sizes with default threading on ${fixture.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    for (const profile of fixture.profiles) {
      const args = [...fixture.args];
      args[args.indexOf("-vf") + 1] = `fftdnoiz=sigma=40:block=${profile.block}`;
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", ...args], fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.notDeepEqual(output, input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    }
  });
}
