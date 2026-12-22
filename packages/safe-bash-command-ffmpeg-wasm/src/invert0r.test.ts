import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { inflateSync } from "node:zlib";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import recordings from "./fixtures/invert0r.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2: three RGBA frames per case, also verified by independent calculations.
for (const recording of recordings) {
  for (const filter of ["frei0r=invert0r", "frei0r=filter_name=invert0r,frei0r=invert0r"]) {
    test(`${filter} at ${recording.size}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(recording.input, "base64"));
      const expected = inflateSync(Buffer.from(recording.output, "base64"));
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", recording.size,
          "-framerate", "4", "-i", "/in", "-vf", filter, "-frames:v", "3", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, filter.includes(",") ? input : expected);
      for (let offset = 3; offset < input.length; offset += 4) {
        assert.equal(output[offset], input[offset], `alpha at ${offset}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 0);
      assert.equal(reserved, 0);
    });
  }
}

test("invert0r reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("invert0r memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-f", "lavfi", "-i", "color=s=8x6", "-vf", "frei0r=invert0r", "-f", "rawvideo", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`invert0r stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const recording = recordings.at(-1)!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(recording.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop invert0r: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", recording.size, "-framerate", "4", "-i", "/in", "-vf", "frei0r=invert0r",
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

for (const filter of ["frei0r", "frei0r=unknown", "frei0r=invert0r:filter_params=1", "frei0r=invert0r:unknown=1"]) {
  test(`rejects ${filter} before replacing output`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "lavfi", "-i", "color=s=4x4",
        "-vf", filter, "-frames:v", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("frei0r"), stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
  });
}

test("inverts a split branch without modifying its sibling", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const recording = recordings[0]!;
  const input = inflateSync(Buffer.from(recording.input, "base64"));
  const inverted = inflateSync(Buffer.from(recording.output, "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
      "-video_size", recording.size, "-framerate", "4", "-i", "/in", "-filter_complex",
      "[0:v]split[a][b];[a]frei0r=filter_name=invert0r[left];[left][b]hstack[out]",
      "-map", "[out]", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const rowBytes = Number(recording.size.split("x")[0]) * 4;
  const rows = Array.from({ length: input.length / rowBytes }, (_, row) => [
    inverted.subarray(row * rowBytes, (row + 1) * rowBytes),
    input.subarray(row * rowBytes, (row + 1) * rowBytes)
  ]).flat();
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(rows));
});
