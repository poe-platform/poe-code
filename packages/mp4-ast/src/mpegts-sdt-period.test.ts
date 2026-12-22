import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, parseMp4, serializeMpegTs, MediaBudgetTracker, MediaLimitExceededError } from "./index.js";

const source = parseMp4(createSyntheticMp4({ width: 16, height: 16, fps: 10, frameCount: 11, includeAudio: false }), { decodeFrames: false });

function sdtPackets(bytes: Uint8Array) {
  const positions: number[] = [];
  let frames = 0;
  for (let offset = 0; offset < bytes.length; offset += 188) {
    const pid = ((bytes[offset + 1]! & 31) << 8) | bytes[offset + 2]!;
    if (pid === 17) positions.push(frames);
    if (pid === 256 && bytes[offset + 1]! & 64) frames++;
  }
  return positions;
}

it("schedules SDT on decode time, independently of PAT/PMT and video presentation time", () => {
  const doc = { ...source, tracks: source.tracks.map(track => ({ ...track,
    samples: track.samples.map((sample, index) => ({ ...sample,
      dts: sample.dts + track.timescale,
      pts: sample.pts + track.timescale * (index % 2 ? 2 : 1)
    }))
  })) };
  assert.deepEqual(sdtPackets(serializeMpegTs(doc)), [0, 5, 10]);
  assert.deepEqual(sdtPackets(serializeMpegTs(doc, { sdtPeriod: 1, patPeriod: 0 })), [0, 10]);
  assert.deepEqual(sdtPackets(serializeMpegTs(doc, { sdtPeriod: 0.2, patPmtAtFrames: true })), [0, 2, 4, 6, 8, 10]);
});

it("validates SDT periods in the serializer SDK", () => {
  for (const sdtPeriod of [-1, NaN, Infinity]) {
    assert.throws(() => serializeMpegTs(source, { sdtPeriod }), /sdt_period/);
  }
});

it("charges repeated SDT packets to output, memory and CPU budgets", (t) => {
  const baselineBudget = new MediaBudgetTracker();
  const allocations = t.mock.method(baselineBudget, "allocateMemory");
  const cpu = t.mock.method(baselineBudget, "checkCpu");
  const baseline = serializeMpegTs(source, { sdtPeriod: 2, budget: baselineBudget });
  const baselineAllocations = allocations.mock.calls.reduce((sum, call) => sum + call.arguments[0]!, 0);
  const baselineCpu = cpu.mock.callCount();
  allocations.mock.resetCalls();
  cpu.mock.resetCalls();
  const repeated = serializeMpegTs(source, { sdtPeriod: 0, budget: baselineBudget });
  const extraBytes = repeated.length - baseline.length;
  assert.ok(extraBytes > 0);
  assert.equal(allocations.mock.calls.reduce((sum, call) => sum + call.arguments[0]!, 0) - baselineAllocations, extraBytes * 2);
  assert.equal(cpu.mock.callCount() - baselineCpu, extraBytes / 188);
  for (const limits of [{ maxOutputBytes: baseline.length }, { maxMemoryBytes: baseline.length * 2 + 100 }]) {
    assert.doesNotThrow(() => serializeMpegTs(source, { sdtPeriod: 2, limits }));
    assert.throws(() => serializeMpegTs(source, { sdtPeriod: 0, limits }), MediaLimitExceededError);
  }
  const budget = new MediaBudgetTracker({ maxCpuMs: 1 });
  let checks = 0;
  t.mock.method(Date, "now", () => budget.startTimeMs + (++checks > baselineCpu ? 2 : 0));
  assert.throws(() => serializeMpegTs(source, { sdtPeriod: 0, budget }), /maxCpuMs/);
});
