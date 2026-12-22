import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recording from "./fixtures/ffmpeg-colormatrix-fcc.json" with { type: "json" };

// FFmpeg 7.0.2 recordings include varying luma and chroma, clipping and two frames.
for (const sample of recording.cases) {
  for (const format of ["rawvideo", "framecrc"]) {
    test(`matches native ${sample.name} ${format}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(recording.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      const args = [...sample.args];
      args[args.length - 2] = format;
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
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      if (format === "rawvideo") {
        assert.equal(output.length, recording.width * recording.height * 3 * recording.frames);
        assert.equal(output.toString("hex"), sample.expectedHex);
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes("#dimensions 0: 16x12"), output.toString());
        assert.ok(lines.includes("#tb 0: 1/2"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").slice(0, 5).map(Number)), [
          [0, 0, 0, 1, 576], [0, 1, 1, 1, 576]
        ]);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024 && peak <= 514 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}

test("FCC conversion reserves working memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("FCC conversion memory refused");
  let allocations = 0, reservations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...recording.cases[0]!.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { reservations++; assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(reservations, 1);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

for (const stop of ["cancel", "budget"]) {
  test(`FCC conversion releases memory after active ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(recording.inputHex, "hex"));
    const args = [...recording.cases[0]!.args];
    args.splice(args.indexOf("-i"), 0, "-stream_loop", "-1");
    args[args.length - 1] = "pipe:1";
    const controller = new AbortController();
    const reason = new Error(`stop FCC conversion: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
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
