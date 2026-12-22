import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav, type MediaBudgetTracker } from "@poe-code/mp4-ast";
import { allMediaAsts, createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function evaluate(t: TestContext, filter: string, remaining: number, failure?: "cancel" | "cpu" | "allocation") {
  const volume = Volume.fromJSON({});
  volume.writeFileSync("/in.wav", encodeWav({ sampleRate: 8000, channels: [new Float64Array(4)] }));
  const limits = { maxMemoryBytes: Infinity, maxCpuMs: Infinity };
  const controller = new AbortController();
  let budget: MediaBudgetTracker | undefined;
  let baseline = 0;
  const allocations: number[] = [];
  const admitted: number[] = [];
  const released: number[] = [];
  let randomAllocations = 0;
  t.mock.method(globalThis, "Float64Array", new Proxy(Float64Array, {
    construct(target, args) {
      if (budget) {
        allocations.push(Number(args[0]));
        if (failure === "allocation" && allocations.length === 2) throw new Error("typed allocation failed");
        if (allocations.length === 4) {
          if (failure === "cancel") controller.abort(new Error("cancel aeval"));
          if (failure === "cpu") limits.maxCpuMs = -1;
        }
      }
      return Reflect.construct(target, args);
    }
  }));
  t.mock.method(globalThis, "BigUint64Array", new Proxy(BigUint64Array, {
    construct(target, args) {
      if (budget) randomAllocations++;
      return Reflect.construct(target, args);
    }
  }));
  const asts = allMediaAsts().map(ast => ast.id !== "wav" ? ast : {
    ...ast,
    parse(bytes: Uint8Array, options?: Parameters<typeof ast.parse>[1]) {
      const doc = ast.parse(bytes, options);
      budget = options!.budget!;
      baseline = budget.getStats().currentMemoryBytes;
      limits.maxMemoryBytes = baseline + remaining;
      const allocateMemory = budget.allocateMemory.bind(budget);
      const releaseMemory = budget.releaseMemory.bind(budget);
      t.mock.method(budget, "allocateMemory", (bytes: number) => {
        admitted.push(budget!.getStats().currentMemoryBytes - baseline + bytes);
        allocateMemory(bytes);
      });
      t.mock.method(budget, "releaseMemory", (bytes: number) => {
        releaseMemory(bytes);
        released.push(budget!.getStats().currentMemoryBytes - baseline);
      });
      return doc;
    }
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ asts, limits }), {
    command: "ffmpeg", args: ["-v", "error", "-i", "/in.wav", "-af", filter, "/out.wav"],
    cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume).catch(error => {
    assert.equal(failure, "cancel");
    assert.equal(error, controller.signal.reason);
    return undefined;
  });
  assert.ok(budget, "the fixture must reach decoded audio");
  assert.equal(budget.getStats().currentMemoryBytes, 0, "execution releases the decoded inputs and expression buffers");
  return { result, stderr, volume, allocations, randomAllocations, admitted, released };
}

for (const remaining of [0, 223]) {
  it(`rejects aeval before output/register allocation with ${remaining} bytes remaining after decode`, async t => {
    const { result, stderr, volume, allocations } = await evaluate(t, "aeval=val(0)|val(0)", remaining);
    assert.notEqual(result?.exitCode, 0, stderr);
    assert.match(stderr, /maxMemoryBytes/);
    assert.deepEqual(allocations, []);
    assert.equal(volume.existsSync("/out.wav"), false);
  });
}

for (const stages of [1, 2, 3]) {
  it(`admits exactly the live aeval buffers across ${stages} stages`, async t => {
    const filter = Array(stages).fill("aeval=val(0)|val(0)").join(",");
    const { result, stderr, volume, admitted, released } = await evaluate(t, filter, stages === 1 ? 224 : 288);
    assert.equal(result?.exitCode, 0, stderr);
    const audio = parseWav(volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!;
    assert.deepEqual(audio.channelData.map(channel => Array.from(channel)), [[0, 0, 0, 0], [0, 0, 0, 0]]);
    assert.deepEqual(admitted.slice(0, stages), stages === 1 ? [224] : stages === 2 ? [224, 288] : [224, 288, 288]);
    assert.ok(admitted.every(bytes => bytes <= (stages === 1 ? 224 : 288)), "muxing stays within the same memory limit");
    assert.equal(released[0], 64, "scratch is released while the first output is still live");
  });
}

it("retains the first stage's output charge while admitting the second stage", async t => {
  const { result, stderr, allocations, volume } = await evaluate(t, "aeval=val(0)|val(0),aeval=val(0)|val(0)", 287);
  assert.notEqual(result?.exitCode, 0, stderr);
  assert.match(stderr, /maxMemoryBytes/);
  assert.deepEqual(allocations, [4, 4, 10, 10]);
  assert.equal(volume.existsSync("/out.wav"), false);
});

for (const failure of ["cancel", "cpu", "allocation"] as const) {
  it(`releases aeval reservations after ${failure} failure`, async t => {
    const { result, volume } = await evaluate(t, "aeval=val(0)|val(0)", 224, failure);
    if (failure === "cancel") assert.equal(result, undefined);
    else assert.notEqual(result?.exitCode, 0);
    assert.equal(volume.existsSync("/out.wav"), false);
  });
}

it("releases both stages after a downstream expression error", async t => {
  const { result, stderr } = await evaluate(t, "aeval=val(0)|val(0),aeval=missing(0)|val(0)", 288);
  assert.notEqual(result?.exitCode, 0);
  assert.match(stderr, /aeval: invalid/);
});

it("admits random state before construction and releases it on rejection", async t => {
  const { result, stderr, randomAllocations } = await evaluate(t, "aeval=random(0)*0|random(0)*0", 255);
  assert.notEqual(result?.exitCode, 0);
  assert.match(stderr, /maxMemoryBytes/);
  assert.equal(randomAllocations, 0);
});

it("releases random state when st resets it and after evaluation", async t => {
  const { result, stderr, randomAllocations, volume } = await evaluate(t,
    "aeval=(st(0\\,0)+random(0))*0|(st(0\\,0)+random(0))*0", 288);
  assert.equal(result?.exitCode, 0, stderr);
  assert.equal(randomAllocations, 8);
  const audio = parseWav(volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!;
  assert.deepEqual(audio.channelData.map(channel => Array.from(channel)), [[0, 0, 0, 0], [0, 0, 0, 0]]);
});
