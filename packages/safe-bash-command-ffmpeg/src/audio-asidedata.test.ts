import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

async function run(filter: string, length = 65, graph = false, options?: FfmpegCommandsOptions,
  controller = new AbortController(), cancelOnRead = false) {
  const input = Buffer.alloc(length * 4);
  for (let i = 0; i < length; i++) {
    input.writeInt16LE((i % 7 - 3) * 256, i * 4);
    input.writeInt16LE((i % 11 - 5) * 128, i * 4 + 2);
  }
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", "-v", "info", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
      "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, cancelOnRead ? memory => observeFiles(memory, { read(path, bytes) {
    if (path === "/in") controller.abort(new Error("stop asidedata"));
    return bytes;
  } }) : undefined);
  return { result, stderr, input, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2 and WASM 5: raw PCM has no REPLAYGAIN frame side data.
for (const length of [65, 257, 1025]) for (const mode of ["delete", "select"]) {
  it(`asidedata ${mode} handles ${length} stereo samples without side data`, async () => {
    const actual = await run(`asetnsamples=n=32:p=0,asidedata=mode=${mode}:type=REPLAYGAIN`, length);
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, mode === "delete" ? actual.input : Buffer.alloc(0));
    assert.equal(actual.stderr, "");
  });
}

it("asidedata preserves timestamps, PCM and frame metadata in a named complex graph", async () => {
  const prefix = "asetnsamples=32:0,asetpts=PTS+32,ametadata=add:key=REPLAYGAIN:value=present";
  const control = await run(`${prefix},ashowinfo,ametadata=print`, 65, true);
  const deleted = await run(`${prefix},asidedata@side=delete,ashowinfo,ametadata=print`, 65, true);
  assert.equal(deleted.result.exitCode, 0, deleted.stderr);
  assert.deepEqual(deleted.output, deleted.input);
  assert.equal(deleted.stderr, control.stderr);
  const selected = await run(`${prefix},asidedata@side=type=REPLAYGAIN,ashowinfo,ametadata=print`, 65, true);
  assert.equal(selected.result.exitCode, 0, selected.stderr);
  assert.equal(selected.output.length, 0);
  assert.equal(selected.stderr, "");
});

it("asidedata accepts numeric modes and types and bypasses disabled frames", async () => {
  for (const [filter, start, end] of [
    ["asidedata=1:5", 0, 65],
    ["asidedata=0:5", 0, 0],
    ["asidedata=select:REPLAYGAIN:enable=0", 0, 65],
    ["asidedata=select:REPLAYGAIN:enable=NAN", 0, 65],
    ["asetpts=NAN,asidedata=select:REPLAYGAIN:enable='isnan(t)'", 0, 0],
    ["asidedata=select:REPLAYGAIN:enable='gt(st(0,ld(0)+1),2)'", 0, 32],
    ["asidedata=select:REPLAYGAIN:enable='gte(n,1)'", 0, 32],
    ["asetpts=PTS+8000,asidedata=select:REPLAYGAIN:enable='lt(t,1.004)'", 32, 65]
  ] as const) {
    const actual = await run(`asetnsamples=32:0,${filter}`);
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, actual.input.subarray(start * 4, end * 4));
  }
});

it("asidedata validates options even for empty input and preserves existing output", async () => {
  for (const filter of ["asidedata", "asidedata=delete:UNKNOWN", "asidedata=mode=2:type=5",
    "asidedata=select:-2", "asidedata=select:2147483648", "asidedata=delete:unknown=1", "asidedata=delete:enable=unknown"]) {
    const actual = await run(filter, 0);
    assert.notEqual(actual.result.exitCode, 0, filter);
    assert.ok(actual.stderr.includes("asidedata"), actual.stderr);
    assert.equal(actual.output.toString(), "KEEP");
  }
});

it("asidedata selection retains input limits and deletion retains output limits", async () => {
  for (const [limits, mode, message] of [
    [{ maxInputBytes: 32 }, "select", "EFBIG"],
    [{ maxMemoryBytes: 32 }, "select", "maxMemoryBytes"],
    [{ maxOutputBytes: 32 }, "delete", "maxOutputBytes"]
  ] as const) {
    const actual = await run(`asidedata=${mode}:REPLAYGAIN`, 65, false, { limits });
    assert.notEqual(actual.result.exitCode, 0);
    assert.ok(actual.stderr.includes(message), actual.stderr);
    assert.equal(actual.output.toString(), "KEEP");
  }
});

it("asidedata preserves cancellation before replacing output", async () => {
  const controller = new AbortController();
  await assert.rejects(run("asidedata=delete:REPLAYGAIN", 65, false, undefined, controller, true),
    error => error === controller.signal.reason);
});
