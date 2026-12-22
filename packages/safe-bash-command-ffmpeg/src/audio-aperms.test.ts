import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixtures from "./fixtures/aperms-random.json" with { type: "json" };
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

async function run(args: string[], input: string, options?: FfmpegCommandsOptions,
  controller = new AbortController(), cancelOnRead = false) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, cancelOnRead ? memory => observeFiles(memory, { read(path, bytes) {
    if (path === "/in") controller.abort(new Error("stop aperms"));
    return bytes;
  } }) : undefined);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2 PCM and verbose permission transitions, without addresses.
for (const fixture of fixtures) {
  it(`matches seeded ${fixture.name} PCM and frame permissions on repeated invocations`, async () => {
    for (let repeat = 0; repeat < 2; repeat++) {
      const actual = await run(fixture.args, fixture.inputHex);
      assert.equal(actual.result.exitCode, 0, actual.stderr);
      assert.equal(actual.output.toString("hex"), fixture.outputHex);
      assert.deepEqual(actual.stderr.split("\n").filter(line => line.includes(" -> R"))
        .map(line => line.slice(line.indexOf("] ") + 2)), fixture.permissions);
    }
  });
}

it("aperms retains memory, input and output limits without replacing existing output", async () => {
  const fixture = fixtures[0]!;
  for (const [limits, message] of [
    [{ maxMemoryBytes: 32 }, "maxMemoryBytes"],
    [{ maxInputBytes: 32 }, "EFBIG"],
    [{ maxOutputBytes: 32 }, "maxOutputBytes"]
  ] as const) {
    const actual = await run(fixture.args, fixture.inputHex, { limits });
    assert.notEqual(actual.result.exitCode, 0);
    assert.ok(actual.stderr.includes(message), actual.stderr);
    assert.equal(actual.output.toString(), "KEEP");
  }
});

it("aperms honors cancellation before replacing output", async () => {
  const fixture = fixtures[0]!;
  const controller = new AbortController();
  await assert.rejects(run(fixture.args, fixture.inputHex, undefined, controller, true),
    error => error === controller.signal.reason);
});

it("aperms accepts named filters in complex graphs and suppresses verbose reports at error level", async () => {
  const fixture = fixtures[5]!;
  const args = [...fixture.args];
  const index = args.indexOf("-af");
  args.splice(index, 2, "-filter_complex", `[0:a]${args[index + 1]!.replace("aperms=", "aperms@permissions=")}[a]`, "-map", "[a]");
  args[args.indexOf("-v") + 1] = "error";
  const actual = await run(args, fixture.inputHex);
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.equal(actual.output.toString("hex"), fixture.outputHex);
  assert.equal(actual.stderr, "");
});

it("aperms rejects invalid seeds and unknown options before replacing output", async () => {
  const fixture = fixtures[0]!;
  for (const filter of ["aperms=random:-2", "aperms=random:4294967296", "aperms=random:1.5",
    "aperms=mode=unknown", "aperms=random:seed=NaN", "aperms=random:unknown=1"]) {
    const args = [...fixture.args];
    args[args.indexOf("-af") + 1] = filter;
    const actual = await run(args, fixture.inputHex);
    assert.notEqual(actual.result.exitCode, 0, filter);
    assert.ok(actual.stderr.includes("aperms"), actual.stderr);
    assert.equal(actual.output.toString(), "KEEP");
  }
});
