import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: two YUV444P frames, p=3, s=25, and no rc override.
// Native scalar and SIMD recordings are byte-identical for all four cases.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-nlmeans-search-width.json.gz", import.meta.url
))).toString()) as {
  size: string; args: string[]; inputHex: string;
  outputs: { filter: string; expectedHex: string }[]; changedBytes: number;
}[];

for (const fixture of cases) {
  test(`bundled nlmeans search width matches native luma and inherited chroma at ${fixture.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    const outputs: Buffer[] = [];
    for (const { filter, expectedHex } of [{ filter: "null", expectedHex: fixture.inputHex }, ...fixture.outputs]) {
      const args = ["-y", ...fixture.args];
      args[args.indexOf("-vf") + 1] = filter;
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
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
      assert.deepEqual(output, Buffer.from(expectedHex, "hex"), filter);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak > input.length, "admits runtime, frame and scratch storage");
      assert.ok(checks > 1, "checks the execution budget during processing");
      assert.equal(reserved, 0, "releases runtime memory");
      if (filter !== "null") outputs.push(output);
    }
    const [narrow, wide] = outputs;
    assert.equal(wide!.reduce((count, byte, index) => count + Number(byte !== narrow![index]), 0), fixture.changedBytes);
    // Each frame has three equal planes. Changing r must also change both chroma planes.
    const planeBytes = input.length / 6;
    for (let plane = 0; plane < 6; plane++) {
      const start = plane * planeBytes, end = start + planeBytes;
      assert.notDeepEqual(wide!.subarray(start, end), narrow!.subarray(start, end), `plane ${plane}`);
    }
  });
}

test("bundled nlmeans admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[0]!;
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  const reason = new Error("nlmeans memory refused");
  let allocations = 0, reservations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      assert.ok(bytes > 0);
      reservations++;
      throw reason;
    } }
  })), error => error === reason);
  assert.equal(reservations, 1);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled nlmeans stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const args = ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"];
    args[args.indexOf("-vf") + 1] = fixture.outputs[1]!.filter;
    const controller = new AbortController(), reason = new Error(`stop nlmeans: ${stop}`);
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
