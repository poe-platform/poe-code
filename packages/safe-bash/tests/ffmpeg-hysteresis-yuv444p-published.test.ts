import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six YUV444P primary frames at 4 fps and six
// secondary frames at 3 fps. Thresholds 60/160 and plane masks 1/6 exercise
// independent plane growth and the longer secondary stream.
const references = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-hysteresis-yuv444p.json.gz", import.meta.url
))).toString()) as {
  size: number;
  inputHex: string;
  secondHex: string;
  cases: { name: string; args: string[]; expected: string }[];
}[];

for (const reference of references) {
  for (const fixture of reference.cases) {
    test(`bundled YUV444P hysteresis matches ${reference.size}x${reference.size} ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const main = Buffer.from(reference.inputHex, "hex");
      const secondary = Buffer.from(reference.secondHex, "hex");
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/in2", secondary);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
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
      const expected = Buffer.from(fixture.expected, "hex");
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing recorded byte");
      assert.equal(output.length, 10 * reference.size * reference.size * 3, "keeps secondary timestamps after primary EOF");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
      assert.ok(peak >= 512 * 1024 * 1024, "admits the bounded heap including retained frames");
      assert.equal(reserved, 0);
      assert.ok(checks > 1);
    });
  }
}

test("bundled YUV444P hysteresis charges both input streams before retaining frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reference = references[0]!;
  const main = Buffer.from(reference.inputHex, "hex");
  const secondary = Buffer.from(reference.secondHex, "hex");
  await writeFuseFile(fs, "/in", main);
  await writeFuseFile(fs, "/in2", secondary);
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: {
    maxInputBytes: main.length + secondary.length - 1
  } }).execute({
    command: "ffmpeg", args: ["-y", ...reference.cases[0]!.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after input rejection"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 1, stderr);
  assert.ok(stderr.includes("Media input limit exceeded"), stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
  assert.equal(reserved, 0);
});

test("bundled YUV444P hysteresis admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reference = references[0]!;
  await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
  await writeFuseFile(fs, "/in2", Buffer.from(reference.secondHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("hysteresis memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...reference.cases[0]!.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled YUV444P hysteresis stops on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reference = references[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
    await writeFuseFile(fs, "/in2", Buffer.from(reference.secondHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop hysteresis: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...reference.cases[0]!.args.slice(0, -1), "-flush_packets", "1", "pipe:1"], fs, cwd: "/", env: {},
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
