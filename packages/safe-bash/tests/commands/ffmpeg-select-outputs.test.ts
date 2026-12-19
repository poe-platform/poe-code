import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand, createFfprobeCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// FFmpeg 5.1.4 reference: nine 32x32 YUV444 frames at 10 fps.
const levels = [20, 50, 65, 100, 140, 170, 180, 205, 221];
const frames = levels.map(y => Buffer.concat([Buffer.alloc(1024, y), Buffer.alloc(2048, 128)]));
const input = Buffer.concat([Buffer.from("YUV4MPEG2 W32 H32 F10:1 Ip A1:1 C444\n"),
  ...frames.flatMap(frame => [Buffer.from("FRAME\n"), frame])]);
const args = ["-v", "error", "-y", "-i", "/work/in.y4m", "-filter_complex",
  "[0:v]select=outputs=2:expr='1+mod(n,2)'[out][skip];[skip]nullsink", "-map", "[out]",
  "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/work/out"];

test("bundled ffmpeg routes alternating YUV frames to the first select pad", async t => {
  const fs = await fixture({ "in.y4m": input });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", args, { fs, commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const output = Buffer.from(await readFuseFile(fs, "/work/out"));
  assert.equal(output.length, 15360);
  assert.deepEqual(output, Buffer.concat([0, 2, 4, 6, 8].map(i => frames[i]!)));
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.y4m")), input);
});

for (const format of ["rawvideo", "framecrc"]) {
  test(`bundled select preserves both output pads and timestamps (${format})`, async t => {
    const fs = await fixture({ "in.y4m": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-i", "in.y4m", "-filter_complex",
      "[0:v]select=n=2:e='1+mod(n,2)'[a][b]",
      "-map", "[a]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", format, "a.out",
      "-map", "[b]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", format, "b.out"],
    { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    for (const [path, indices] of [["a.out", [0, 2, 4, 6, 8]], ["b.out", [1, 3, 5, 7]]] as const) {
      const output = Buffer.from(await readFuseFile(fs, `/work/${path}`));
      if (format === "rawvideo") assert.deepEqual(output, Buffer.concat(indices.map(i => frames[i]!)));
      else {
        assert.ok(output.toString().includes("#tb 0: 1/10"));
        const rows = output.toString().split("\n").filter(line => line && !line.startsWith("#"))
          .map(line => line.split(",").slice(1, 5).map(Number));
        assert.deepEqual(rows, indices.map(i => [i, i, 1, 3072]));
      }
    }
  });
}

for (const command of [createFfmpegCommand(), createFfprobeCommand()]) {
  test(`bundled ${command.name} lists select as V->N`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const result = await run(command.name, ["-filters"], { fs, commands: [command] });
    assert.equal(result.exitCode, 0, result.stderr);
    const line = result.stdout.split("\n").find(line => line.includes(" select "));
    assert.ok(line?.includes("V->N"), line);
  });
}

for (const [expression, indices] of [
  ["0", [[], []]],
  ["1+mod(selected_n,2)", [[0, 2, 4, 6, 8], [1, 3, 5, 7]]],
  ["0.5+mod(n,2)", [[0, 2, 4, 6, 8], [1, 3, 5, 7]]]
] as const) {
  test(`bundled select routes ${expression} with shared selection history`, async t => {
    const fs = await fixture({ "in.y4m": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-i", "in.y4m", "-filter_complex",
      `[0:v]select=outputs=2:expr='${expression}'[a][b]`,
      "-map", "[a]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "a.out",
      "-map", "[b]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "b.out"],
    { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    for (const [pad, path] of ["a.out", "b.out"].entries()) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/work/${path}`)),
        Buffer.concat(indices[pad]!.map(i => frames[i]!)));
    }
  });
}

for (const expression of ["-1", "0/0"]) {
  test(`bundled select sends ${expression} to the first pad`, async t => {
    const fs = await fixture({ "in.y4m": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", args.map(value => value.includes("select=outputs=")
      ? `[0:v]select=outputs=2:expr='${expression}'[out][skip];[skip]nullsink` : value),
    { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/out")), Buffer.concat(frames));
  });
}

test("bundled select retains single-output selection", async t => {
  const fs = await fixture({ "in.y4m": input });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", ["-v", "error", "-i", "in.y4m", "-vf", "select='not(mod(n,2))'",
    "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "pipe:1"],
  { fs, commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdoutBytes, Buffer.concat([0, 2, 4, 6, 8].map(i => frames[i]!)));
});

for (const [limit, message] of [["maxInputBytes", "input limit exceeded"], ["maxFileBytes", "file write limit exceeded"]] as const) {
  test(`bundled select enforces ${limit}`, async t => {
    const fs = await fixture({ "in.y4m": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", args, { fs, commands: [createFfmpegCommand({ limits: { [limit]: 1024 } })] });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(message), result.stderr);
  });
}

test("select admits its memory ceiling before allocating worker buffers or reading input", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const reason = new Error("selection memory refused");
  let allocations = 0, reads = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, parameters) { allocations++; return Reflect.construct(target, parameters); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: args.map(value => value === "/work/in.y4m" ? "pipe:0" : value),
    fs, cwd: "/work", env: {}, signal: new AbortController().signal,
    stdin: (async function* () { reads++; yield input; })(),
    stdout: { async write() { assert.fail("unexpected output"); } }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.equal(reads, 0);
});

for (const stop of ["cancellation", "processing budget"]) {
  test(`select stops on ${stop} and releases its memory reservation`, async t => {
    const fs = await fixture({ "in.y4m": input });
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error(stop);
    let reserved = 0, peak = 0, output = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args.slice(0, -1), "pipe:1"], fs, cwd: "/work", env: {},
      signal: controller.signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        output += bytes.length;
        if (stop === "cancellation") controller.abort(reason);
      } }, stderr: { async write() {} },
      checkBudget() { if (stop === "processing budget" && output) throw reason; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.ok(output > 0);
    assert.ok(peak >= 512 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}
