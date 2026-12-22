import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import reference from "./fixtures/showfreqs-delay.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2: 256 stereo samples, 32-sample Hann windows, no overlap.
// Delay uses adjacent frequency bins; compare every RGBA byte through EOF.
test("showfreqs plots group delay separately from magnitude", async t => {
  const input = inflateSync(Buffer.from(reference.input, "base64"));
  const outputs: Buffer[] = [];
  for (const fixture of reference.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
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
    const expected = inflateSync(Buffer.from(fixture.output, "base64"));
    assert.equal(output.length, 8 * 32 * 32 * 4);
    assert.equal(output.length, expected.length);
    assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing recorded RGBA byte");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "checks the execution budget during processing");
    assert.ok(peak >= 512 * 1024 * 1024, "charges the runtime heap, including live frames and FFT scratch");
    assert.equal(reserved, 0, "releases runtime memory");
    outputs.push(output);
  }
  const [magnitude, delay] = outputs;
  assert.ok(magnitude && delay);
  assert.equal(delay.reduce((count, value, index) => count + Number(value !== magnitude[index]), 0), 9428);
});

for (const [sample, row] of [[8192, 23], [-8192, 7], [0, 15]] as const) {
  test(`showfreqs delay anchors DC sample ${sample} to zero phase`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(32 * 2);
    for (let offset = 0; offset < input.length; offset += 2) input.writeInt16LE(sample, offset);
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-filter_complex", "showfreqs=size=32x32:rate=250:win_size=32:overlap=0:data=delay:mode=dot:ascale=lin",
        "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, 32 * 32 * 4);
    for (let y = 0; y < 32; y++) {
      assert.deepEqual([...output.subarray(y * 128, y * 128 + 4)], y === row ? [255, 0, 0, 255] : [0, 0, 0, 0]);
    }
  });
}

test("showfreqs delay stops on the execution budget and releases live frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference.input, "base64")));
  const reason = new Error("showfreqs execution budget exhausted");
  let reserved = 0, writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-stream_loop", "-1", ...reference.cases[1]!.args.slice(0, -1), "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes) {
      assert.ok(bytes.length > 0);
      assert.ok(reserved > 0, "accounts for frames while output is live");
      writes++;
    } },
    stderr: { async write() {} },
    checkBudget() { if (writes > 0) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(reserved, 0);
});
