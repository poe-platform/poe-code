import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

const unique = [20, 50, 65, 100, 140, 170, 180, 205, 221];
const clean = [20, 50, 50, 100, 140, 170, 170, 205, 221];
function frames(values: number[], patterned = false) {
  return values.map((value, frame) => Buffer.from(Array.from({ length: 3072 }, (_, pixel) => {
    const plane = Math.floor(pixel / 1024), row = Math.floor(pixel % 1024 / 32);
    return patterned ? plane === 0 ? 16 + frame * 16 + row % 2 * 16
      : 40 + plane * 30 + frame * 8 + row % 2 * 8 : plane ? 128 : value;
  })));
}
function y4m(pictures: Buffer[]) {
  return Buffer.concat([Buffer.from("YUV4MPEG2 W32 H32 F10:1 Ip A1:1 C444\n"),
    ...pictures.flatMap(frame => [Buffer.from("FRAME\n"), frame])]);
}

async function run(graph: string, options: Parameters<typeof createFfmpegCommand>[0] = {}, matching = frames(unique)) {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  try {
    for (const [name, pictures] of [["a", matching], ["b", frames(clean)]] as const) {
      await writeFuseFile(fs, `/${name}.y4m`, y4m(pictures));
    }
    const result = await createFfmpegCommand(options).execute({ command: "ffmpeg",
      args: ["-v", "error", "-y", "-i", "/a.y4m", "-i", "/b.y4m",
        "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough",
        "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    return { ...result, stderr: Buffer.concat(errors).toString(),
      output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out")) : undefined };
  } finally { await fs.destroy(); }
}

// FFmpeg's two-input fieldmatch emits eight frames from these nine-frame clips.
// The separate inputs must reach EOF without flushing a still-pending frame twice.
test("fieldmatch accepts separate matching and clean inputs through EOF", async () => {
  const result = await run("[0:v][1:v]fieldmatch=ppsrc=1[out]");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.concat(frames(clean).slice(0, -1)));
});

test("fieldmatch takes decisions from input zero and pixels from the clean input", async () => {
  const pictures = frames(clean);
  const expected = pictures.slice(0, -1).map((frame, index) => {
    const output = Buffer.from(frame);
    for (let plane = 0; plane < 3; plane++) {
      for (let row = 1; row < 32; row += 2) {
        const offset = plane * 1024 + row * 32;
        output.set(pictures[Math.max(0, index - 1)]!.subarray(offset, offset + 32), offset);
      }
    }
    return output;
  });
  const result = await run("[0:v][1:v]fieldmatch=ppsrc=1:mode=pc:combmatch=none[out]", {}, frames(unique, true));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.concat(expected));
});

for (const command of [createFfmpegCommand(), createFfprobeCommand()]) {
  test(`${command.name} lists fieldmatch as N->V`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [];
    try {
      const result = await command.execute({ command: command.name, args: ["-filters"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write() {} }
      });
      assert.equal(result.exitCode, 0);
      const line = Buffer.concat(stdout).toString().split("\n").find(line => line.includes("fieldmatch"));
      assert.ok(line?.includes("N->V"), line);
    } finally { await fs.destroy(); }
  });
}

for (const [graph, expected] of [
  ["[0:v]fieldmatch=ppsrc=0[out]", frames(unique)],
  ["[0:v]split[a][b];[a][b]fieldmatch=ppsrc=1[out]", frames(unique).slice(0, -1)],
  ["[0:v][1:v]fieldmatch=ppsrc=1,select='between(t,0.29,0.31)'[out]", [frames(clean)[3]!]],
  ["[1:v][0:v]fieldmatch=ppsrc=1[out]", frames(unique).slice(0, -1)]
] as const) {
  test(`fieldmatch preserves pixels and timing: ${graph}`, async () => {
    const result = await run(graph);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.concat(expected));
  });
}

for (const graph of [
  "[0:v][1:v]fieldmatch=ppsrc=0[out]",
  "[0:v][1:v][0:v]fieldmatch=ppsrc=1[out]",
  "[0:v][1:v]fieldmatch=ppsrc=2[out]"
]) {
  test(`fieldmatch rejects invalid inputs: ${graph}`, async () => {
    const result = await run(graph);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("fieldmatch"), result.stderr);
    assert.ok(!result.stderr.includes("Assertion"), result.stderr);
  });
}

test("fieldmatch clean output observes the file byte limit", async () => {
  const result = await run("[0:v][1:v]fieldmatch=ppsrc=1[out]", { limits: { maxFileBytes: 3072 } });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("file write limit exceeded"), result.stderr);
});

test("cancelling clean field matching releases the reserved Wasm memory", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("stop field matching");
  let reservation = 0;
  try {
    const result = createFfmpegCommand().execute({ command: "ffmpeg",
      args: ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=32x32:r=10",
        "-filter_complex", "split[a][b];[a][b]fieldmatch=ppsrc=1[out]", "-map", "[out]",
        "-pix_fmt", "yuv444p", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() { assert.ok(reservation > 0); controller.abort(reason); } },
      stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reservation += bytes; return () => { reservation -= bytes; }; } }
    });
    await assert.rejects(Promise.resolve(result), error => error === reason);
    assert.equal(reservation, 0);
  } finally { await fs.destroy(); }
});

test("fieldmatch rejects ppsrc in a single-input simple filter chain", async () => {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  try {
    const result = await createFfmpegCommand().execute({ command: "ffmpeg",
      args: ["-v", "error", "-f", "lavfi", "-i", "color=s=32x32:d=0.1",
        "-vf", "fieldmatch=ppsrc=1", "-f", "null", "-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.notEqual(result.exitCode, 0);
    const error = Buffer.concat(errors).toString();
    assert.ok(error.includes("2 input(s)"), error);
  } finally { await fs.destroy(); }
});
