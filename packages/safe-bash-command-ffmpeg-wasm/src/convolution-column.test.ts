import assert from "node:assert/strict";
import { before, test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import reference from "./fixtures/convolution-column.json" with { type: "json" };

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

async function run(input: Buffer, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  let checks = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data) { stderr += new TextDecoder().decode(data); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(reserved, 0);
    assert.ok(checks > 1);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}

// Recorded FFmpeg 7.0.2 bytes: three frames, each plane alone and all four together.
for (const { size, args, expected } of reference.cases) {
  test(`matches native ${args[args.indexOf("-vf") + 1]} at ${size}`, async () => {
    const input = inflateSync(Buffer.from(reference.inputs[size as keyof typeof reference.inputs], "base64"));
    const output = await run(input, args);
    const native = inflateSync(Buffer.from(expected, "base64"));
    assert.equal(output.length, native.length);
    assert.equal(output.findIndex((value, index) => value !== native[index]), -1, "first differing native byte");
  });
}

for (const size of Object.keys(reference.inputs)) {
  test(`preserves every input plane in the null control at ${size}`, async () => {
    const args = [...reference.cases.find(value => value.size === size)!.args];
    args[args.indexOf("-vf") + 1] = "null";
    const input = inflateSync(Buffer.from(reference.inputs[size as keyof typeof reference.inputs], "base64"));
    assert.deepEqual(await run(input, args), input);
  });
}

for (const depth of [8, 16]) {
  test(`bounds ${depth}-bit column blocks at partial tiles and thread slices`, async () => {
    const width = 35, height = 5, samples = width * height, bytes = depth / 8;
    const peak = 2 ** depth - 1;
    const input = Buffer.alloc(samples * 4 * bytes);
    const expected = Buffer.alloc(input.length);
    const value = (plane: number, x: number, y: number) => (plane * 61 + y * 137 + x * 53) % (peak + 1);
    for (let plane = 0; plane < 4; plane++) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const offset = (plane * samples + y * width + x) * bytes;
          const original = value(plane, x, y);
          // Independent vertical [1, 2, 1] calculation, reflecting the top and repeating the bottom.
          const filtered = Math.min(peak, Math.trunc((value(plane, x, y ? y - 1 : 1) +
            2 * original + value(plane, x, Math.min(height - 1, y + 1))) / 4 + 3 + plane + 0.5));
          if (depth === 8) { input[offset] = original; expected[offset] = filtered; }
          else { input.writeUInt16LE(original, offset); expected.writeUInt16LE(filtered, offset); }
        }
      }
    }
    const format = depth === 8 ? "yuva444p" : "yuva444p16le";
    const filter = Array.from({ length: 4 }, (_, plane) =>
      `${plane}m=1 2 1:${plane}rdiv=0.25:${plane}bias=${3 + plane}:${plane}mode=column`).join(":");
    for (const threads of [1, 2, 4]) {
      const output = await run(input, ["-v", "error", "-filter_threads", String(threads),
        "-f", "rawvideo", "-pixel_format", format, "-video_size", `${width}x${height}`,
        "-i", "/in", "-vf", `convolution=${filter}`, "-pix_fmt", format, "-f", "rawvideo", "/out"]);
      assert.deepEqual(output, expected, `${threads} filter threads`);
    }
  });
}

test("column convolution rejects memory admission before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = reference.cases[4]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference.inputs["8x8"], "base64")));
  const reason = new Error("convolution memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`column convolution stops active work on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = reference.cases[4]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(reference.inputs["8x8"], "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop convolution: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(data) {
        assert.ok(data.length > 0);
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
