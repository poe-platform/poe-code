import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { applyFeedback, parseFeedbackGraph } from "./feedback.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fixture: {
  cases: { name: string; inputHex: string; secondHex: string; args: string[]; filter: string; limits: MediaResourceLimits }[];
  proof: { framesWhenDelivered: string[]; cropsWhenDelivered: string[] }[];
} = JSON.parse(readFileSync(new URL("./fixtures/feedback-disabled.json", import.meta.url), "utf8"));

it("admits the disabled independent input with both feedback pads mapped", () => {
  assert.ok(parseFeedbackGraph(fixture.cases[0]!.filter, ["[main]", "[crop]"]));
  assert.ok(parseFeedbackGraph(fixture.cases[0]!.filter, ["[crop]", "[main]"]));
});

it("rejects enabled independent inputs, invalid selectors and disconnected pads", () => {
  const graph = fixture.cases[0]!.filter;
  for (const invalid of [graph.replace("enable=0", "enable=1"), graph.replace("enable=0", "enable=n"),
    graph.replace("[1:v]", "[1:a]"), graph.replace("[1:v]", "[1:v:bad]"), `${graph};[2:v]null[unused]`]) {
    assert.throws(() => parseFeedbackGraph(invalid, ["[main]", "[crop]"]), /feedback:/);
  }
  for (const maps of [["[main]"], ["[crop]"], ["[main]", "[main]"], ["[main]", "[missing]"]]) {
    assert.throws(() => parseFeedbackGraph(graph, maps), /feedback:/);
  }
});

it("forwards each disabled main-pad arrival without allocating crops or requesting return frames", async () => {
  const parsed = parseFeedbackGraph(fixture.cases[0]!.filter, ["[main]", "[crop]"])!;
  for (const [index, hex] of fixture.proof[0]!.framesWhenDelivered.entries()) {
    const gray = Buffer.from(hex, "hex");
    const data = Uint8Array.from({ length: gray.length * 4 }, (_, offset) =>
      offset % 4 === 3 ? 255 : gray[Math.floor(offset / 4)]!);
    const original = data.slice();
    const frame = { width: 8, height: 6, data, ptsSeconds: index / 2, durationSeconds: 0.5, keyframe: true };
    const budget = new MediaBudgetTracker({ maxMemoryBytes: data.length });
    budget.allocateMemory(data.length);
    const result = await applyFeedback([frame], parsed.rectangle, async () => {
      assert.fail("a disabled main arrival must not produce a crop or request a return frame");
    }, budget, undefined, parsed.disabled);
    assert.equal(result[0], frame);
    assert.deepEqual(frame.data, original);
  }
});

it("checks cancellation and CPU budgets on the disabled path", async () => {
  const frame = { width: 8, height: 6, data: new Uint8Array(192), ptsSeconds: 0, durationSeconds: 0.5, keyframe: true };
  const rectangle = { x: 1, y: 1, w: 3, h: 3 };
  const noReturn = async () => { assert.fail("must not request the return input"); };
  await assert.rejects(applyFeedback([frame], rectangle, noReturn,
    new MediaBudgetTracker(), AbortSignal.abort(), true), { name: "AbortError" });
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU exhausted"); };
  await assert.rejects(applyFeedback([frame], rectangle, noReturn, budget, undefined, true), /CPU exhausted/);
});

for (const [index, recording] of fixture.cases.entries()) for (const emptyReturn of [false, true]) {
  it(`bypasses feedback for ${recording.name} through the public command (empty return: ${emptyReturn})`, async () => {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in", Buffer.from(recording.inputHex, "hex"));
    const secondHex = emptyReturn ? "" : recording.secondHex;
    volume.writeFileSync("/in2", Buffer.from(secondHex, "hex"));
    let stderr = "", reserved = 0, peak = 0;
    const result = await executeWithVolume(createFfmpegCommand({ limits: recording.limits }), {
      command: "ffmpeg", args: recording.args, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes; peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const delivered = volume.readFileSync("/out") as Buffer;
    assert.equal(delivered.length % 48, 0);
    for (let frame = 0; frame < delivered.length / 48; frame++) {
      assert.equal(delivered.subarray(frame * 48, (frame + 1) * 48).toString("hex"),
        fixture.proof[index]!.framesWhenDelivered[frame]);
    }
    assert.equal((volume.readFileSync("/out2") as Buffer).length, 0);
    assert.equal(volume.readFileSync("/in").toString("hex"), recording.inputHex);
    assert.equal(volume.readFileSync("/in2").toString("hex"), secondHex);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
