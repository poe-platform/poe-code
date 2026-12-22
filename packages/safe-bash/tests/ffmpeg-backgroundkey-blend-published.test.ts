import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 outputs for three YUVA444P frames at each size.
const fixtures: { size: number; input: string; outputs: { filter: string; sha256: string }[] }[] =
  JSON.parse(readFileSync(new URL("./fixtures/ffmpeg-backgroundkey-blend.json", import.meta.url), "utf8"));

for (const { size, input, outputs } of fixtures) {
  test(`bundled backgroundkey blends first-frame alpha to 170 at ${size}x${size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = inflateSync(Buffer.from(input, "base64"));
    await writeFuseFile(fs, "/in", bytes);
    const actual: Uint8Array[] = [];
    let reserved = 0, checks = 0;
    for (const { filter, sha256 } of outputs) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(count) { reserved += count; return () => { reserved -= count; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 3 * size * size * 4);
      assert.equal(createHash("sha256").update(output).digest("hex"), sha256, filter);
      assert.equal(reserved, 0);
      actual.push(output);
    }
    assert.ok(bytes.equals(actual[0]!));
    assert.ok(actual[2]!.subarray(3 * size * size, 4 * size * size).every(alpha => alpha === 170));
    assert.equal(actual[2]!.reduce((count, value, index) => count + Number(value !== actual[1]![index]), 0), size * size);
    assert.ok(bytes.equals(await readFuseFile(fs, "/in")));
    assert.ok(checks > outputs.length);
  });
}

test("bundled backgroundkey reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixtures[0]!.input, "base64")));
  const reason = new Error("backgroundkey memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
      "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf",
      "backgroundkey=threshold=1:similarity=0.1:blend=0.9", "-fps_mode", "passthrough",
      "-pix_fmt", "yuva444p", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled backgroundkey stops processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixtures[0]!.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop backgroundkey: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo",
        "-pixel_format", "yuva444p", "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf",
        "backgroundkey=threshold=1:similarity=0.1:blend=0.9", "-fps_mode", "passthrough",
        "-pix_fmt", "yuva444p", "-f", "rawvideo", "pipe:1"],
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
