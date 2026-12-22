import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six translucent YUVA444P main frames at 4 fps
// and three fractional-alpha foreground frames at 3 fps, including odd offsets
// and nearest timestamp selection. Inputs are shared across each size's cases.
const references = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-overlay-coverage.json.gz", import.meta.url
))).toString()) as {
  size: number;
  inputHex: string;
  secondHex: string;
  cases: { name: string; args: string[]; expected: string }[];
}[];

for (const reference of references) {
  for (const fixture of reference.cases) {
    test(`bundled translucent YUVA444P overlay matches ${reference.size}x${reference.size} ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const main = Buffer.from(reference.inputHex, "hex");
      const foreground = Buffer.from(reference.secondHex, "hex");
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/in2", foreground);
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
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = Buffer.from(fixture.expected, "hex");
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((byte, index) => byte !== expected[index]), -1, "first differing recorded byte");
      if (reference.size === 8 && fixture.name === "base/eof_action") {
        assert.deepEqual([output[0], output[64], output[128], output[192]], [19, 156, 89, 223]);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), foreground);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
      assert.ok(checks > 1);
    });
  }
}

test("bundled translucent overlay admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reference = references[0]!;
  await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
  await writeFuseFile(fs, "/in2", Buffer.from(reference.secondHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("overlay memory refused");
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
  test(`bundled translucent overlay stops on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reference = references[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
    await writeFuseFile(fs, "/in2", Buffer.from(reference.secondHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop overlay: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...reference.cases[0]!.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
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
