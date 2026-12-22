import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { curves } from "./curves.js";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, independently checked against a natural cubic model.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/curves-override.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string;
}[];

async function run(fixture: typeof cases[number], limits: FfmpegLimits = {}, filter?: string) {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  const args = [...fixture.case.args];
  if (filter !== undefined) args[args.indexOf("-vf") + 1] = filter;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of cases) it(`matches recorded ${fixture.case.name}`, async () => {
  const output = await run(fixture);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.expectedHex);
});

for (const filter of ["curves=r=0/0 1/1:psfile=/file.acv", "curves=psfile=/file.acv:red=0/0 1/1"]) {
  it(`keeps explicit red precedence for ${filter}`, async () => {
    const output = await run(cases[0]!, {}, filter);
    assert.equal(output.result.exitCode, 0, output.stderr);
    assert.equal(output.bytes.toString("hex"), cases[0]!.expectedHex);
  });
}

it("accounts for both video and ACV input bytes", async () => {
  const fixture = cases[0]!;
  const bytes = Object.values(fixture.case.files).reduce((total, hex) => total + hex.length / 2, 0);
  for (const maxInputBytes of [bytes - 1, bytes]) {
    const output = await run(fixture, { maxInputBytes });
    if (maxInputBytes === bytes) {
      assert.equal(output.result.exitCode, 0, output.stderr);
      assert.equal(output.bytes.toString("hex"), fixture.expectedHex);
    } else {
      assert.notEqual(output.result.exitCode, 0);
      assert.match(output.stderr, /maxInputBytes|EFBIG/);
      assert.equal(output.bytes.toString(), "KEEP");
    }
  }
});

it("preserves output on lookup memory, output byte, and pixel limits", async () => {
  for (const limits of [{ maxMemoryBytes: 1023 }, { maxOutputBytes: 767 }, { maxPixelsPerFrame: 63 }]) {
    const output = await run(cases[0]!, limits);
    assert.notEqual(output.result.exitCode, 0);
    assert.ok(output.stderr.includes(Object.keys(limits)[0]!), output.stderr);
    assert.equal(output.bytes.toString(), "KEEP");
  }
});

for (const acv of ["", "00040004", "000400010101", "000400010002000000ff00ff0000"]) {
  it(`rejects malformed ACV ${acv} without replacing output`, async () => {
    const fixture = cases[0]!;
    const output = await run({ ...fixture, case: { ...fixture.case, files: { ...fixture.case.files, "/file.acv": acv } } });
    assert.notEqual(output.result.exitCode, 0);
    assert.match(output.stderr, /curves:/);
    assert.equal(output.bytes.toString(), "KEEP");
  });
}

for (const points of ["0/0 0/1", "0/0 2/1", "NaN/0 1/1", "0/ 1/1"]) {
  it(`rejects invalid explicit points ${points} without replacing output`, async () => {
    const output = await run(cases[0]!, {}, `curves=psfile=/file.acv:r=${points}`);
    assert.notEqual(output.result.exitCode, 0);
    assert.match(output.stderr, /curves:/);
    assert.equal(output.bytes.toString(), "KEEP");
  });
}

it("reserves point, lookup and frame buffers before allocation and releases scratch", async () => {
  const frame = { width: 8, height: 8, data: new Uint8Array(256).fill(128), ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  const read = async () => Buffer.from(cases[0]!.case.files["/file.acv"]!, "hex");
  for (const maxMemoryBytes of [159, 1183, 1439]) {
    await assert.rejects(curves([frame], "psfile=/file.acv:r=0/0 1/1", new MediaBudgetTracker({ maxMemoryBytes }), undefined, read),
      { limitName: "maxMemoryBytes" });
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1440 });
  await curves([frame], "psfile=/file.acv:r=0/0 1/1", budget, undefined, read);
  assert.equal(budget.getStats().peakMemoryBytes, 1440);
  assert.equal(budget.getStats().currentMemoryBytes, 256);
  assert.equal(budget.getStats().decodedFrames, 1);
});

it("checks CPU and cancellation while loading ACV and processing pixels", async () => {
  const frame = { width: 256, height: 256, data: new Uint8Array(256 * 256 * 4), ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const mode of ["file", "pixels", "cpu"]) {
    const controller = new AbortController();
    const reason = new Error(`stop curves ${mode}`);
    const budget = new MediaBudgetTracker();
    let checks = 0;
    const read = async () => {
      if (mode === "file") controller.abort(reason);
      return Buffer.from(cases[0]!.case.files["/file.acv"]!, "hex");
    };
    budget.checkCpu = () => {
      checks++;
      // Points and lookups are complete before the first frame is charged.
      if (budget.getStats().decodedFrames === 0) return;
      if (mode === "cpu") throw reason;
      controller.abort(reason);
    };
    await assert.rejects(curves([frame], "psfile=/file.acv:r=0/0 1/1", budget, controller.signal, read), error => error === reason);
    assert.ok(checks > 0);
  }
});
