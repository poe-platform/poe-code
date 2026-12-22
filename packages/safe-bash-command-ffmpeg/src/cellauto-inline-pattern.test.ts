import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { renderCellauto } from "./cellauto.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: both aliases, X X versus XXX, and three frame sizes.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/cellauto-inline-pattern.json.gz", import.meta.url))).toString()) as
  Record<string, { case: { args: string[] }; expected: string }>;

for (const [name, fixture] of Object.entries(fixtures)) {
  it(`inline cellauto matches FFmpeg 7.0.2: ${name}`, async () => {
    const files = new Map<string, Uint8Array>();
    let errors = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, errors);
    assert.deepEqual(files.get("/out"), new Uint8Array(Buffer.from(fixture.expected, "hex")));
  });
}

for (const pattern of ["X X", "XXX", ""]) {
  it(`initializes only the centered first row from ${JSON.stringify(pattern)}`, async () => {
    const files = new Map<string, Uint8Array>();
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-f", "lavfi", "-i", `cellauto=s=16x8:p=${pattern}:start_full=0`,
        "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }, files);
    assert.equal(result.exitCode, 0);
    const expected = new Uint8Array(16 * 8 * 3);
    for (let x = 0; x < pattern.length; x++) {
      if (pattern[x] !== " ") expected.fill(255, (6 + x) * 3, (7 + x) * 3);
    }
    assert.deepEqual(files.get("/out"), expected);
  });
}

for (const [option, message] of [
  ["p=XXXXXXXXXXXXXXXXX", "pattern is wider than the frame"],
  ["p=X:filename=/pattern", "Only one of the filename or pattern options can be used"]
]) {
  it(`rejects invalid inline cellauto ${option}`, async () => {
    const files = new Map([["/pattern", new TextEncoder().encode("XXX")]]);
    let errors = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-f", "lavfi", "-i", `cellauto=s=16x8:${option}`,
        "-frames:v", "1", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(errors.includes(message!), errors);
    assert.equal(files.has("/out"), false);
  });
}

for (const [limit, value] of [["maxMemoryBytes", 100], ["maxMemoryBytes", 1800], ["maxFrames", 2], ["maxPixelsPerFrame", 100], ["maxOutputBytes", 100]] as const) {
  it(`enforces inline cellauto ${limit}=${value}`, async () => {
    const files = new Map<string, Uint8Array>();
    let errors = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: { [limit]: value } }), {
      command: "ffmpeg", args: fixtures["16/cellauto/p/active"]!.case.args,
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors += new TextDecoder().decode(bytes); } }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(errors.includes(limit), errors);
    assert.equal(files.has("/out"), false);
  });
}

it("cancels inline cellauto generation before writing output", async () => {
  const files = new Map<string, Uint8Array>();
  const controller = new AbortController();
  const run = executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-f", "lavfi", "-i", "cellauto=s=1024x1024:p=X X", "-frames:v", "4", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, files);
  const timer = setImmediate(() => controller.abort(new Error("cancel inline cellauto")));
  try {
    await assert.rejects(run, /cancel inline cellauto/);
    assert.equal(files.has("/out"), false);
  } finally { clearImmediate(timer); }
});

it("checks the CPU budget while evolving an inline pattern", context => {
  context.mock.timers.enable({ apis: ["Date"], now: 0 });
  const budget = new MediaBudgetTracker({ maxCpuMs: 10 });
  const steps = renderCellauto(16, 8, 1, 4, { p: "X X" }, budget);
  assert.equal(steps.next().done, false);
  context.mock.timers.tick(11);
  assert.throws(() => steps.next(), /maxCpuMs/);
});
