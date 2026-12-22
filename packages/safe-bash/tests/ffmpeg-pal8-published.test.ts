import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 PAL8 null and showpalette outputs at 8x8 and 12x12.
const fixtures: Record<string, {
  case: { name: string; args: string[]; inputHex: string };
  expectedHex: string;
}> = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-pal8.json.gz", import.meta.url))).toString());

for (const { case: fixture, expectedHex } of Object.values(fixtures)) {
  test(`bundled PAL8 rawvideo matches native: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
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
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(expectedHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}

for (const name of ["8/null/pal8/baseline", "8/showpalette/s/baseline", "8/showpalette/s/active"]) {
  test(`reads a new BGRA palette for each frame: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const { case: fixture, expectedHex } = fixtures[name]!;
    const first = Buffer.from(fixture.inputHex, "hex");
    const second = Buffer.from(first);
    // Change every palette channel, including alpha, while keeping indices fixed.
    for (let offset = 64; offset < second.length; offset++) second[offset] = 255 - second[offset]!;
    await writeFuseFile(fs, "/in", Buffer.concat([first, second]));
    const expectedFirst = Buffer.from(expectedHex, "hex");
    const expectedSecond = name.includes("/null/") ? second : expectedFirst.map(value => 255 - value);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat([expectedFirst, expectedSecond]));
  });
}

test("admits PAL8 frame and scratch memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = fixtures["8/showpalette/s/active"]!.case;
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  const reason = new Error("PAL8 memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`stops PAL8 processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures["8/showpalette/s/active"]!.case;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop PAL8: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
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
