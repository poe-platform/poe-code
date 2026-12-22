import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { adrcSteps } from "./audio-adrc.js";
import { createFfmpegCommand } from "./index.js";

// Recorded FFmpeg 7.0.2 output, with 8 kHz stereo f64le input.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/adrc-attack.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; outputHex: string;
}[];

for (const fixture of cases) {
  it(`matches recorded ${fixture.name} within one PCM16 unit`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      args: fixture.args, command: "ffmpeg", cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const actual = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = Buffer.from(fixture.outputHex, "hex");
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < expected.length; i += 2) {
      assert.ok(Math.abs(actual.readInt16LE(i) - expected.readInt16LE(i)) <= 1,
        `sample ${i / 2}: ${actual.readInt16LE(i)} != ${expected.readInt16LE(i)}`);
    }
  });
}

it("reaches positive gain sooner with a 1 ms attack", () => {
  const input = [new Float32Array(512).fill(0.1)];
  const outputs: Float32Array[] = [];
  for (const attack of [1, 50]) {
    const steps = adrcSteps(input, 8000, `adrc=transfer=p+6:attack=${attack}`,
      [{ start: 0, end: 512, pts: 0 }], new MediaBudgetTracker());
    let step = steps.next();
    while (!step.done) step = steps.next();
    outputs.push(step.value.channels[0]!);
  }
  assert.ok(outputs[0]![256]! > outputs[1]![256]!);
  assert.ok(outputs[1]![256]! > 0.1);
});

it("reserves memory before allocating channel state and checks CPU at each hop", () => {
  const channels = [new Float32Array(512), new Float32Array(512)];
  const frames = [{ start: 0, end: 512, pts: 0 }];
  const limited = adrcSteps(channels, 8000, "adrc=transfer=p+6", frames,
    new MediaBudgetTracker({ maxMemoryBytes: 64 }));
  assert.throws(() => limited.next(), /maxMemoryBytes/);
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { checks++; };
  const steps = adrcSteps(channels, 8000, "adrc=transfer=p+6", frames, budget);
  let step = steps.next();
  let yields = 0;
  while (!step.done) { yields++; step = steps.next(); }
  assert.ok(yields >= 8, "must cooperate at every 64-sample hop");
  assert.ok(checks >= 8, "must check CPU at every hop");
});

it("cancels during processing without replacing the output", async () => {
  const fixture = cases.at(-1)!;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const controller = new AbortController();
  const pending = createFfmpegCommand().execute({
    args: fixture.args, command: "ffmpeg", cwd: "/", env: {}, fs,
    signal: controller.signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} }
  });
  setImmediate(() => controller.abort());
  await assert.rejects(async () => pending, { name: "AbortError" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
});
