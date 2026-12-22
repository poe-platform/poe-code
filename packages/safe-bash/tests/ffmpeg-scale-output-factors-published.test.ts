import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

function input(chroma: string, sar: string) {
  const chromaSize = chroma === "420jpeg" ? 24 : chroma === "422" ? 48 : 96;
  return Buffer.concat([
    Buffer.from(`YUV4MPEG2 W12 H8 F4:1 Ip A${sar} C${chroma}\n`),
    ...[[50, 80, 140], [121, 85, 150]].flatMap(([y, u, v]) => [
      Buffer.from("FRAME\n"), Buffer.alloc(96, y), Buffer.alloc(chromaSize, u), Buffer.alloc(chromaSize, v)
    ])
  ]);
}

function args(format: string, dimensions = "iw+ohsub:ih+ovsub") {
  return ["-v", "error", "-y", "-f", "yuv4mpegpipe", "-i", "/in", "-vf",
    `scale=${dimensions}:flags=neighbor:force_original_aspect_ratio=disable:force_divisible_by=1`,
    "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "framecrc", "/out"];
}

// Recorded FFmpeg 7.0.2 output for two constant-plane frames, including their
// timing, sample aspect ratios, packet sizes, and complete frame checksums.
for (const [format, chroma, size, squareSar, wideSar, packets] of [
  ["yuv420p", "420jpeg", "14x10", "15/14", "10/7",
    "0,          0,          0,        1,      210, 0x9f12396c\n0,          1,          1,        1,      210, 0x2c8d624d\n"],
  ["yuv422p", "422", "14x9", "27/28", "9/7",
    "0,          0,          0,        1,      252, 0xd5fd4ec0\n0,          1,          1,        1,      252, 0x795a7563\n"]
] as const) {
  for (const [source, sar, dimensions] of [
    [chroma, "1:1", "iw+ohsub:ih+ovsub"],
    [chroma, "4:3", "iw+ohsub:ih+ovsub"],
    [chroma, "1:1", size.replace("x", ":")],
    [chroma, "4:3", size.replace("x", ":")],
    ["444", "4:3", "iw+ohsub:ih+ovsub"]
  ] as const) {
    test(`bundled scale uses ${format} output chroma: C${source}, SAR ${sar}, ${dimensions}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const bytes = input(source, sar);
      await writeFuseFile(fs, "/in", bytes);
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: args(format, dimensions), fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(amount) { reserved += amount; return () => { reserved -= amount; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")),
        `#tb 0: 1/4\n#media_type 0: video\n#codec_id 0: rawvideo\n#dimensions 0: ${size}\n#sar 0: ${sar === "1:1" ? squareSar : wideSar}\n${packets}`);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}

test("bundled scale enforces file output admission", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input("420jpeg", "4:3"));
  let stderr = "", reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxFileBytes: 100 } }).execute({
    command: "ffmpeg", args: args("yuv420p"), fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("limit exceeded"), stderr);
  assert.equal((await readFuseFile(fs, "/out")).length, 0);
  assert.equal(reserved, 0);
});

test("bundled scale admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input("420jpeg", "4:3"));
  const reason = new Error("scale memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, values) { allocations++; return Reflect.construct(target, values); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: args("yuv420p"), fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 0); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled scale stops active output on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input("420jpeg", "4:3"));
    const controller = new AbortController();
    const reason = new Error(`stop scale: ${stop}`);
    let writes = 0, reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...args("yuv420p").slice(0, -1), "pipe:1"],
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
