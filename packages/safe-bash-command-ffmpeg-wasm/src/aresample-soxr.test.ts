import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings, stereo float64 input at 8000 Hz, one filter thread.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/aresample-soxr.json.gz", import.meta.url))).toString()) as {
  inputHex: string; args: string[]; cases: { filters: string[]; expectedHex: string }[];
};

for (const { filters, expectedHex } of fixture.cases) for (const filter of filters) {
  test(`${filter} matches recorded floating samples`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    const args = [...fixture.args];
    args[args.indexOf("-af") + 1] = filter;
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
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
    const expected = Buffer.from(expectedHex, "hex");
    assert.equal(actual.length, expected.length);
    // libsoxr's scalar FFT and native SIMD differ by a few float32 ULPs.
    for (let offset = 0; offset < actual.length; offset += 8) {
      assert.ok(Math.abs(actual.readDoubleLE(offset) - expected.readDoubleLE(offset)) <=
        (filter.endsWith("=swr") || filter.endsWith("precision=28") ? 2e-15 : 2e-7),
        `sample ${offset / 8}: ${actual.readDoubleLE(offset)} != ${expected.readDoubleLE(offset)}`);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}

test("aresample supports numeric SoXR selection in a filter graph", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.alloc(256 * 16));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-filter_complex", "[0:a]aresample=16000:resampler=1:precision=28:cheby=1[a]", "-map", "[a]", "-f", "s16le", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.alloc(512 * 4));
});

for (const option of ["resampler=unknown", "precision=14", "precision=34", "cheby=2"]) {
  test(`aresample rejects ${option} before overwriting output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.alloc(256 * 16));
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    const args = [...fixture.args];
    args[args.indexOf("-af") + 1] = `aresample=11025:resampler=soxr:${option}`;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
  });
}

for (const stop of ["cancel", "budget"]) {
  test(`SoXR releases memory after active ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const args = [...fixture.args];
    args.splice(args.indexOf("-i"), 0, "-stream_loop", "-1");
    args[args.indexOf("-af") + 1] = "aresample=11025:resampler=soxr:precision=28:cheby=1";
    args[args.length - 1] = "pipe:1";
    const controller = new AbortController();
    const reason = new Error(`stop SoXR: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
