import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { fftdnoiz } from "./fftdnoiz.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/fftdnoiz-temporal.json" with { type: "json" };

async function run(fixture: typeof cases[number], filter: string) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "base64"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", fixture.format,
      "-video_size", `${fixture.width}x${fixture.height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", fixture.format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings, four frames each. Include unchanged chroma and count
// modified samples separately per plane, not just the beginning of the output.
for (const fixture of cases) {
  for (const profile of fixture.profiles) {
    it(`matches ${fixture.format} ${fixture.width}x${fixture.height} ${profile.filter}`, async () => {
      const result = await run(fixture, profile.filter);
      assert.equal(result.exitCode, 0, result.stderr);
      const source = Buffer.from(fixture.input, "base64"), expected = Buffer.from(profile.output, "base64");
      assert.equal(result.output.length, source.length);
      const size = fixture.width * fixture.height, gray = fixture.format === "gray";
      const frameSize = gray ? size : size * 1.5;
      const changes = gray ? [0] : [0, 0, 0];
      for (let frame = 0; frame < 4; frame++) {
        const start = frame * frameSize;
        const actual = result.output.subarray(start, start + frameSize);
        const differences = [...actual].flatMap((value, i) => value === expected[start + i] ? [] : [{ i, value, expected: expected[start + i] }]);
        assert.equal(differences.length, 0, JSON.stringify(differences.slice(0, 8)));
        for (let i = 0; i < frameSize; i++) {
          const plane = i < size ? 0 : i < size * 1.25 ? 1 : 2;
          changes[plane]! += Number(actual[i] !== source[start + i]);
        }
      }
      assert.deepEqual(changes, profile.changes);
    });
  }
  it(`preserves ${fixture.format} ${fixture.width}x${fixture.height} null control`, async () => {
    const result = await run(fixture, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(fixture.input, "base64"));
  });
}

function frames() {
  const fixture = cases[0]!, { width, height } = fixture, size = width * height;
  const input = Buffer.from(fixture.input, "base64");
  return Array.from({ length: 4 }, (_, index) => {
    const pixels = new Uint8Array(input.subarray(index * size, (index + 1) * size));
    const data = new Uint8Array(size * 4);
    return { width, height, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
      native: { width, height, pixels, rgba: data, format: 8, fullRange: 1, colorspace: 5 } };
  });
}

it("preserves timestamps and original history, including repeated endpoints", async () => {
  const input = frames(), original = input.map(frame => frame.native.pixels.slice());
  const options = "sigma=12:block=8:overlap=0.25:method=hard:prev=1:next=1";
  const output = await fftdnoiz(input, options, new MediaBudgetTracker());
  assert.equal(output.length, input.length);
  for (let i = 0; i < input.length; i++) {
    const neighbors = [input[Math.max(0, i - 1)]!, input[i]!, input[Math.min(input.length - 1, i + 1)]!];
    const isolated = await fftdnoiz(neighbors, options, new MediaBudgetTracker());
    assert.deepEqual(output[i]!.native!.pixels, isolated[1]!.native!.pixels);
    assert.deepEqual(input[i]!.native.pixels, original[i]);
    assert.equal(output[i]!.ptsSeconds, input[i]!.ptsSeconds);
    assert.equal(output[i]!.durationSeconds, input[i]!.durationSeconds);
    assert.equal(output[i]!.native!.rgba, output[i]!.data);
  }
  const singleton = await fftdnoiz([input[0]!], options, new MediaBudgetTracker());
  const repeated = await fftdnoiz([input[0]!, input[0]!, input[0]!], options, new MediaBudgetTracker());
  assert.equal(singleton.length, 1);
  assert.deepEqual(singleton[0]!.native!.pixels, repeated[1]!.native!.pixels);
});

it("uses the selected neighbor for previous-only and next-only windows", async () => {
  const input = frames(), options = "sigma=12:block=8:overlap=0.25:method=hard";
  const previous = await fftdnoiz(input, `${options}:prev=1`, new MediaBudgetTracker());
  const next = await fftdnoiz(input.slice().reverse(), `${options}:next=1`, new MediaBudgetTracker());
  assert.equal(previous.length, input.length);
  assert.equal(next.length, input.length);
  for (let i = 0; i < input.length; i++) assert.deepEqual(previous[i]!.native!.pixels, next[input.length - 1 - i]!.native!.pixels);
  const spatial = await fftdnoiz(input, options, new MediaBudgetTracker());
  assert.notDeepEqual(previous[1]!.native!.pixels, spatial[1]!.native!.pixels);
});

it("reuses fixed scratch across temporal windows and admits every retained output", async () => {
  const input = frames(), bytes = input[0]!.data.length + input[0]!.native.pixels.length;
  const overhead = [];
  for (const length of [1, 4]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: length * bytes + 8192 + 100 });
    budget.allocateMemory(100);
    const output = await fftdnoiz(input.slice(0, length), "block=16:prev=1:next=1", budget);
    assert.equal(output.length, length);
    const stats = budget.getStats();
    assert.equal(stats.currentMemoryBytes, length * bytes + 100);
    overhead.push(stats.peakMemoryBytes - stats.currentMemoryBytes);
  }
  assert.ok(overhead[0]! > 0 && overhead[0]! < 8192);
  assert.equal(overhead[0], overhead[1]);
  for (const maxMemoryBytes of [101, 10000, 25000]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(100);
    await assert.rejects(fftdnoiz(input, "block=16:prev=1:next=1", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("meters temporal processing and yields to cancellation without leaking reservations", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop temporal FFT");
    budget.allocateMemory(100);
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 12) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(fftdnoiz(frames(), "block=16:prev=1:next=1", budget, controller.signal), error => error === reason);
    assert.ok(checks >= 12);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("rejects incompatible lookahead before using its pixels", async () => {
  const input = frames(), budget = new MediaBudgetTracker();
  input[1]!.native.width--;
  await assert.rejects(fftdnoiz(input, "block=16:prev=1:next=1", budget), /matching native layouts/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
