import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 output: absent YAVG metadata produces two entirely white
// RGB24 frames for this repeating four-sample stereo PCM16 input. Uncapped
// native runs drain seven frames for 2048 samples and thirteen for 4096 samples.
for (const [width, height, samples, capped, frames] of [
  [128, 96, 2048, true, 2], [192, 128, 2048, true, 2], [192, 128, 4096, true, 2],
  [128, 96, 2048, false, 7], [192, 128, 4096, false, 13]
] as const) {
  test(`adrawgraph renders ${width}x${height} RGB24 from ${samples} stereo samples (${capped ? "capped" : "EOF"})`, async t => {
    const cycle = Buffer.from("0000001000200000000000f000e00000", "hex");
    const input = Uint8Array.from({ length: samples * 4 }, (_, i) => cycle[i % cycle.length]!);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-filter_complex", `[0:a]adrawgraph=size=${width}x${height}:m1=lavfi.signalstats.YAVG[v]`,
        "-map", "[v]", ...(capped ? ["-frames:v", "2"] : []), "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, width * height * 3 * frames);
    assert.equal(output.findIndex(value => value !== 255), -1, "first differing native RGB24 byte");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

const args = ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
  "-filter_complex", "[0:a]adrawgraph=size=128x96:m1=lavfi.signalstats.YAVG[v]",
  "-map", "[v]", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"];

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOperations: 1 }]) {
  test(`adrawgraph preserves ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", new Uint8Array(8192));
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
  });
}

test("adrawgraph admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", new Uint8Array(8192));
  const reason = new Error("adrawgraph memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`adrawgraph stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", new Uint8Array(8192));
    const controller = new AbortController();
    const reason = new Error(`stop adrawgraph: ${stop}`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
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
