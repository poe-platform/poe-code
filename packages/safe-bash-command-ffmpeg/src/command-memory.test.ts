import assert from "node:assert/strict";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import type { CommandContext } from "safe-bash-contracts/command";

const video = Uint8Array.from({ length: 32 * 32 }, (_, i) => (37 * i + 71 * Math.floor(i / 32)) % 256);
const audio = new Uint8Array(new Int16Array([100, -200, 300, -400]).buffer);
const cases = [
  ...["hflip", "vflip", "transpose", "reverse"].map(filter => ({
    filter, input: video,
    args: ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "32x32", "-i", "/in", "-vf", filter, "-pix_fmt", "gray", "-f", "rawvideo", "/out"]
  })),
  ...["acopy", "apad=pad_len=4", "areverse", "volume=0.5"].map(filter => ({
    filter, input: audio,
    args: ["-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in", "-af", filter, "-f", "s16le", "/out"]
  }))
];

function run(fixture: typeof cases[number], memoryBudget?: CommandContext["memoryBudget"], limits = {}, signal = new AbortController().signal) {
  const files = new Map([["/in", fixture.input]]);
  let stderr = "";
  const execution = executeWithFiles(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: ["-v", "error", ...fixture.args], cwd: "/", env: {}, signal,
    ...(memoryBudget ? { memoryBudget } : {}),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  return { files, execution, stderr: () => stderr };
}

for (const fixture of cases) {
  it(`rejects ${fixture.filter} when the caller denies memory, without publishing`, async () => {
    const denied = new Error("caller memory denied");
    let calls = 0;
    const result = run(fixture, { reserve(bytes) {
      assert.ok(bytes > 0);
      calls++;
      throw denied;
    } });
    await assert.rejects(result.execution, error => error === denied);
    assert.equal(calls, 1);
    assert.equal(result.files.has("/out"), false);
  });

  it(`preserves ${fixture.filter} output with admitted memory and releases every reservation`, async () => {
    const control = run(fixture);
    assert.equal((await control.execution).exitCode, 0, control.stderr());
    let live = 0, calls = 0, releases = 0;
    const result = run(fixture, { reserve(bytes) {
      calls++;
      live += bytes;
      let released = false;
      return () => {
        assert.equal(released, false);
        released = true;
        releases++;
        live -= bytes;
      };
    } });
    assert.equal((await result.execution).exitCode, 0, result.stderr());
    assert.ok(calls > 0);
    assert.equal(releases, calls);
    assert.equal(live, 0);
    assert.deepEqual(result.files.get("/out"), control.files.get("/out"));
    if (fixture.filter === "hflip") assert.deepEqual(result.files.get("/out"),
      Uint8Array.from(video, (_, i) => video[Math.floor(i / 32) * 32 + 31 - i % 32]!));
  });
}

it("releases admitted input when a later frame allocation is rejected", async () => {
  const denied = { message: "frame denied" };
  let calls = 0, live = 0;
  const result = run(cases[0]!, { reserve(bytes) {
    if (++calls === 2) throw denied;
    live += bytes;
    return () => { live -= bytes; };
  } });
  await assert.rejects(result.execution, error => error === denied);
  assert.equal(calls, 2);
  assert.equal(live, 0);
  assert.equal(result.files.has("/out"), false);
});

it("keeps the local memory limit and releases the caller's admitted memory on failure", async () => {
  let live = 0;
  const result = run(cases[0]!, { reserve(bytes) {
    live += bytes;
    return () => { live -= bytes; };
  } }, { maxMemoryBytes: 2048 });
  assert.notEqual((await result.execution).exitCode, 0);
  assert.match(result.stderr(), /maxMemoryBytes/);
  assert.equal(live, 0);
  assert.equal(result.files.has("/out"), false);
});

it("releases the caller's memory on cancellation after admission", async () => {
  const controller = new AbortController();
  const cancelled = new Error("cancel admitted frame");
  let live = 0;
  const result = run(cases[0]!, { reserve(bytes) {
    live += bytes;
    controller.abort(cancelled);
    return () => { live -= bytes; };
  } }, {}, controller.signal);
  await assert.rejects(result.execution, error => error === cancelled);
  assert.equal(live, 0);
  assert.equal(result.files.has("/out"), false);
});

for (const fixture of cases.slice(0, 2)) {
  it(`rejects ${fixture.filter} working storage before allocating flipped pixels`, async t => {
    let pixelAllocations = 0;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (args[0] === video.byteLength * 4) pixelAllocations++;
        return Reflect.construct(target, args);
      }
    }));
    const denied = new Error("no filter storage available");
    let live = 0;
    const result = run(fixture, { reserve(bytes) {
      if (live + bytes > video.byteLength * 5 + 128) throw denied;
      live += bytes;
      return () => { live -= bytes; };
    } });
    await assert.rejects(result.execution, error => error === denied);
    assert.equal(live, 0);
    assert.equal(result.files.has("/out"), false);
    assert.equal(pixelAllocations, 1, "only the decoded frame may be allocated");
  });
}
