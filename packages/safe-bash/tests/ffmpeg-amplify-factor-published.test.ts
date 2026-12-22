import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: factors 0.5/2 at threshold 200, YUV444P at 16x16/24x24.
// Repeated native recordings and scalar CPU output agree byte for byte.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-amplify-factor.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; inputHex: string; expected: string }[];

for (const fixture of cases) {
  for (const control of fixture.args.includes("amplify=threshold=200:factor=0.5") ? [true, false] : [false]) {
    test(`bundled amplify ${control ? "null control" : "factor"}: ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      const args = [...fixture.args];
      if (control) args[args.indexOf("-vf") + 1] = "null";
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
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), control ? input : Buffer.from(fixture.expected, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak >= 512 * 1024 * 1024, "reserves the bounded worker heap, including frames and scratch storage");
      assert.ok(checks > 1, "checks the execution budget while processing");
      assert.equal(reserved, 0, "releases runtime memory");
    });
  }
}

test("bundled fractional amplify preserves the temporal window's output timestamp", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[0]!, args = [...fixture.args];
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  args[args.indexOf("-v") + 1] = "info";
  args[args.indexOf("-vf") + 1] += ",showinfo";
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expected, "hex"));
  const timestamps = stderr.split("\n").filter(line => line.includes("pts_time:")).map(line =>
    Number(line.split("pts_time:")[1]!.trim().split(" ")[0]));
  assert.deepEqual(timestamps, [0.25]);
});

test("bundled amplify rejects memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("amplify memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled amplify stops between output frames on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    const input = Buffer.from(fixture.inputHex, "hex"), expected = Buffer.from(fixture.expected, "hex");
    // The recording emits one frame; append its last input frame to allow a second output.
    await writeFuseFile(fs, "/in", Buffer.concat([input, input.subarray(-expected.length)]));
    const controller = new AbortController(), reason = new Error(`stop amplify: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "-flush_packets", "1", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.deepEqual(Buffer.from(bytes), expected);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
