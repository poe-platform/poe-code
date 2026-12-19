import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const first = Buffer.from("0a0a0a0a141414141e1e1e1e28282828323232323c3c3c3c", "hex");
const second = Buffer.from("646464646e6e6e6e78787878828282828c8c8c8c96969696", "hex");
const firstInput = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2", "-framerate", "2", "-i", "/in"];
const secondInput = [...firstInput.slice(0, -1), "/in2"];
const output = ["-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"];

async function run(args: string[], signal = AbortSignal.timeout(10000)) {
  const fs = createMemoryFuseFileSystem();
  let stderr = "", reserved = 0;
  try {
    await writeFuseFile(fs, "/in", first);
    await writeFuseFile(fs, "/in2", second);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    await writeFuseFile(fs, "/out2", new TextEncoder().encode("keep"));
    const result = await createFfmpegCommand({ limits: {
      memoryBytes: 256 * 1024 * 1024, maxInputBytes: 4096,
      maxFileBytes: 4096, timeoutMs: 10000
    } }).execute({
      command: "ffmpeg", args: ["-hide_banner", "-v", "verbose", "-y", ...args], fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        assert.ok(reserved <= 256 * 1024 * 1024 + 2 * 65536);
        return () => { reserved -= bytes; };
      } }
    });
    return { result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")),
      secondOutput: Buffer.from(await readFuseFile(fs, "/out2")) };
  } finally {
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), first);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
    await fs.destroy();
  }
}

for (const extra of [[], secondInput]) {
  test(`bundled ffmpeg decodes only six mapped frames with ${extra.length ? "two inputs" : "one input"}`, async () => {
    const { result, stderr, output: bytes } = await run([...firstInput, ...extra, "-map", "0:v", ...output]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(bytes, first);
    const decoded = stderr.split("\n").filter(line => line.includes("frames decoded;"));
    assert.equal(decoded.length, 1, stderr);
    assert.ok(decoded[0]!.includes("Input stream #0:0 (video): 6 packets read (24 bytes); 6 frames decoded;"), stderr);
    if (extra.length) assert.ok(stderr.includes("Input #1, rawvideo"), stderr);
  });
}

test("bundled ffmpeg validates the unused rawvideo input's dimensions", async () => {
  const invalid = [...secondInput];
  invalid[5] = "0x2";
  const { result, stderr, output: bytes } = await run([...firstInput, ...invalid, "-map", "0:v", ...output]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("Error opening input file /in2"), stderr);
  assert.equal(bytes.toString(), "keep");
});

test("bundled ffmpeg preserves independent output maps and input settings", async () => {
  const distinct = [...secondInput];
  distinct[5] = "4x1";
  distinct[7] = "3";
  const { result, stderr, output: bytes, secondOutput } = await run([
    ...firstInput, ...distinct, "-map", "0:v", ...output,
    "-map", "1:v", ...output.slice(0, -1), "/out2"
  ]);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(bytes, first);
  assert.deepEqual(secondOutput, second);
  assert.ok(stderr.includes("4x1"), stderr);
  assert.ok(stderr.includes("3 fps"), stderr);
  const decoded = stderr.split("\n").filter(line => line.includes("frames decoded;"));
  assert.equal(decoded.length, 2, stderr);
  for (const line of decoded) assert.ok(line.includes("6 frames decoded;"), line);
});

test("bundled ffmpeg decodes a second input used by the mapped filter graph", async () => {
  const { result, stderr, output: bytes } = await run([
    ...firstInput, ...secondInput, "-filter_complex", "[0:v][1:v]hstack[v]", "-map", "[v]", ...output
  ]);
  assert.equal(result.exitCode, 0, stderr);
  const expected = Buffer.concat(Array.from({ length: 12 }, (_, row) =>
    Buffer.concat([first.subarray(row * 2, row * 2 + 2), second.subarray(row * 2, row * 2 + 2)])));
  assert.deepEqual(bytes, expected);
  assert.equal(stderr.split("\n").filter(line => line.includes("6 frames decoded;")).length, 2, stderr);
});

test("bundled ffmpeg honors cancellation before loading mapped inputs", async () => {
  const reason = new Error("cancel mapped rawvideo");
  await assert.rejects(run([...firstInput, ...secondInput, "-map", "0:v", ...output], AbortSignal.abort(reason)),
    error => error === reason);
});
