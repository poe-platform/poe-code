import assert from "node:assert/strict";
import { it } from "node:test";
import { parseY4m, y4mAst } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";

const input = Buffer.concat([
  Buffer.from("YUV4MPEG2 W4 H2 F25:1 Ip A1:1 C420jpeg\n"),
  ...Array.from({ length: 4 }, (_, i) => [Buffer.from("FRAME\n"),
    Buffer.from(Array.from({ length: 12 }, (_, j) => i + j))]).flat()
]);

for (const maxCpuMs of [2, 3]) {
  it(`uses the elapsed shared Y4M probe budget at ${maxCpuMs} ms`, t => {
    t.mock.method(Date, "now", () => 0);
    const budget = new MediaBudgetTracker({ maxCpuMs });
    t.mock.method(Date, "now", () => 3);
    const probe = () => y4mAst().probe(input, { budget, showPackets: true });
    if (maxCpuMs === 2) assert.throws(probe, /maxCpuMs/);
    else assert.deepEqual(probe().packets?.map(({ pts, dts, duration, size, pos }) =>
      ({ pts, dts, duration, size, pos })), [0, 1, 2, 3].map(i =>
      ({ pts: i, dts: i, duration: 1, size: "12", pos: String(45 + i * 18) })));
  });
}

for (const route of ["parse", "probe"] as const) for (const frameCount of [1, 4]) {
  it(`stops Y4M ${route} when CPU expires while reading a frame (${frameCount} frames)`, t => {
    let now = 0, payloads = 0;
    t.mock.method(Date, "now", () => now);
    const bytes = input.subarray(0, 39 + frameCount * 18);
    const subarray = bytes.subarray.bind(bytes);
    t.mock.method(bytes, "subarray", (start: number, end: number) => {
      if (start >= 45 && end - start === 12) { now = 3; payloads++; }
      return subarray(start, end);
    });
    const budget = new MediaBudgetTracker({ maxCpuMs: 2 });
    assert.throws(() => route === "parse"
      ? y4mAst().parse(bytes, { budget })
      : y4mAst().probe(bytes, { budget, showPackets: true }), /maxCpuMs/);
    assert.equal(payloads, 1);
  });
}

it("applies CPU limits supplied directly to Y4M parsing", () => {
  assert.throws(() => parseY4m(input, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});
