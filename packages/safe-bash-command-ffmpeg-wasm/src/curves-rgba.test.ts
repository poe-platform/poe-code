import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { inflateSync } from "node:zlib";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import recordings from "./fixtures/curves-rgba.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2: three RGBA frames per case, also verified by independent calculations.
for (const recording of recordings) {
  test(`${recording.filter} at ${recording.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(recording.input, "base64"));
    const expected = inflateSync(Buffer.from(recording.output, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", recording.size,
        "-framerate", "4", "-i", "/in", "-vf", recording.filter, "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, expected);
    const changed = [["red", "r"], ["green", "g"], ["blue", "b"]]
      .map(keys => keys.some(key => recording.filter.includes(`:${key}=`)));
    const master = ["master", "m"].some(key => recording.filter.includes(`:${key}=`));
    for (let offset = 0; offset < input.length; offset++) {
      if (offset % 4 === 3) assert.equal(output[offset], input[offset], `alpha at ${offset}`);
      else if (!changed[offset % 4]) {
        const expected = master ? Math.floor(input[offset]! / 2) : input[offset];
        assert.equal(output[offset], expected, `unspecified component at ${offset}`);
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}

test("curves reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("curves memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-f", "lavfi", "-i", "color=s=8x6", "-vf", recordings.at(-1)!.filter, "-f", "rawvideo", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`curves stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const recording = recordings.at(-1)!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(recording.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop curves: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", recording.size, "-framerate", "4", "-i", "/in", "-vf", recording.filter,
        "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "pipe:1"],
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
