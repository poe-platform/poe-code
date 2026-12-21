import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded FFmpeg 7.0.2 output for stationary pairs separated by a moving frame.
// Covers zero-initialized history, original-input history, and both temporal kernels.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/kerndeint-order.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { operation: string; args: string[]; order: number; outputHex: string }[];
};

for (const { operation, args, order, outputHex } of fixture.cases) {
  test(`kerndeint ${operation} preserves field rows and reconstructs YUV420P with recorded timing`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.ok(checks > 1);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(outputHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(output.length, 4 * 1536);
    assert.ok(stderr.includes("config in time_base: 1/4, frame_rate: 4/1"), stderr);
    const info = stderr.split("\n").filter(line => line.includes("pts_time:"))
      .map(line => line.split(" ").filter(Boolean).join(" "));
    assert.equal(info.length, 4, stderr);
    for (let n = 0; n < 4; n++) {
      assert.ok(info[n]!.includes(`pts_time:${n / 4} duration: 1 duration_time:0.25`), info[n]);
      assert.ok(info[n]!.includes("i:P"), info[n]);
      let offset = n * 1536;
      for (const size of [32, 16, 16]) {
        for (let y = 0; y < size; y++) {
          if (y % 2 !== order || y < 4 || y >= size - 4) {
            const sourceY = y % 2 !== order ? y : y + 1 - 2 * order;
            assert.deepEqual(output.subarray(offset + y * size, offset + (y + 1) * size),
              input.subarray(offset + sourceY * size, offset + (sourceY + 1) * size));
          } else if (n % 2 === 1) {
            // Duplicate input frames bypass reconstruction, including in twoway mode.
            assert.deepEqual(output.subarray(offset + y * size, offset + (y + 1) * size),
              input.subarray(offset + y * size, offset + (y + 1) * size));
          }
        }
        offset += size * size;
      }
    }
  });
}

const temporal = fixture.cases.find(({ operation }) => operation === "all-kernel")!;

for (const stop of ["cancel", "budget"]) {
  test(`kerndeint stops active pixel work on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop kerndeint: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...temporal.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}

test("kerndeint rejects memory admission before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  const reason = new Error("kerndeint memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: temporal.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});
