import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

const cases = [
  {"value": 0, "source": "<cir><Xnor x=\"160 128 224 128\" in=\"3\" o=\"5\"/><R x=\"160 112 96 112\" maxv=\"0\"/><R x=\"160 128 96 128\" maxv=\"0\"/><R x=\"160 144 96 144\" maxv=\"0\"/><r x=\"224 128 320 128\" r=\"1000\"/><g x=\"320 128 352 128\"/></cir>", "frames": [{"v": [0, 0, 0, 5], "current": 0.005}, {"v": [0, 0, 0, 5], "current": 0.005}, {"v": [0, 0, 0, 5], "current": 0.005}, {"v": [0, 0, 0, 5], "current": 0.005}]},
  {"value": 1, "source": "<cir><Xnor x=\"160 128 224 128\" in=\"3\" o=\"5\"/><R x=\"160 112 96 112\" maxv=\"5\"/><R x=\"160 128 96 128\" maxv=\"0\"/><R x=\"160 144 96 144\" maxv=\"0\"/><r x=\"224 128 320 128\" r=\"1000\"/><g x=\"320 128 352 128\"/></cir>", "frames": [{"v": [0, 0, 5, 5], "current": 0.005}, {"v": [0, 0, 5, 0], "current": 0}, {"v": [0, 0, 5, 0], "current": 0}, {"v": [0, 0, 5, 0], "current": 0}]},
  {"value": 2, "source": "<cir><Xnor x=\"160 128 224 128\" in=\"3\" o=\"5\"/><R x=\"160 112 96 112\" maxv=\"0\"/><R x=\"160 128 96 128\" maxv=\"5\"/><R x=\"160 144 96 144\" maxv=\"0\"/><r x=\"224 128 320 128\" r=\"1000\"/><g x=\"320 128 352 128\"/></cir>", "frames": [{"v": [0, 5, 0, 5], "current": 0.005}, {"v": [0, 5, 0, 0], "current": 0}, {"v": [0, 5, 0, 0], "current": 0}, {"v": [0, 5, 0, 0], "current": 0}]},
  {"value": 3, "source": "<cir><Xnor x=\"160 128 224 128\" in=\"3\" o=\"5\"/><R x=\"160 112 96 112\" maxv=\"5\"/><R x=\"160 128 96 128\" maxv=\"5\"/><R x=\"160 144 96 144\" maxv=\"0\"/><r x=\"224 128 320 128\" r=\"1000\"/><g x=\"320 128 352 128\"/></cir>", "frames": [{"v": [0, 5, 5, 5], "current": 0.005}, {"v": [0, 5, 5, 5], "current": 0.005}, {"v": [0, 5, 5, 5], "current": 0.005}, {"v": [0, 5, 5, 5], "current": 0.005}]},
  {"value": 4, "source": "<cir><Xnor x=\"160 128 224 128\" in=\"3\" o=\"5\"/><R x=\"160 112 96 112\" maxv=\"0\"/><R x=\"160 128 96 128\" maxv=\"0\"/><R x=\"160 144 96 144\" maxv=\"5\"/><r x=\"224 128 320 128\" r=\"1000\"/><g x=\"320 128 352 128\"/></cir>", "frames": [{"v": [5, 0, 0, 5], "current": 0.005}, {"v": [5, 0, 0, 0], "current": 0}, {"v": [5, 0, 0, 0], "current": 0}, {"v": [5, 0, 0, 0], "current": 0}]},
  {"value": 5, "source": "<cir><Xnor x=\"160 128 224 128\" in=\"3\" o=\"5\"/><R x=\"160 112 96 112\" maxv=\"5\"/><R x=\"160 128 96 128\" maxv=\"0\"/><R x=\"160 144 96 144\" maxv=\"5\"/><r x=\"224 128 320 128\" r=\"1000\"/><g x=\"320 128 352 128\"/></cir>", "frames": [{"v": [5, 0, 5, 5], "current": 0.005}, {"v": [5, 0, 5, 5], "current": 0.005}, {"v": [5, 0, 5, 5], "current": 0.005}, {"v": [5, 0, 5, 5], "current": 0.005}]},
  {"value": 6, "source": "<cir><Xnor x=\"160 128 224 128\" in=\"3\" o=\"5\"/><R x=\"160 112 96 112\" maxv=\"0\"/><R x=\"160 128 96 128\" maxv=\"5\"/><R x=\"160 144 96 144\" maxv=\"5\"/><r x=\"224 128 320 128\" r=\"1000\"/><g x=\"320 128 352 128\"/></cir>", "frames": [{"v": [5, 5, 0, 5], "current": 0.005}, {"v": [5, 5, 0, 5], "current": 0.005}, {"v": [5, 5, 0, 5], "current": 0.005}, {"v": [5, 5, 0, 5], "current": 0.005}]},
  {"value": 7, "source": "<cir><Xnor x=\"160 128 224 128\" in=\"3\" o=\"5\"/><R x=\"160 112 96 112\" maxv=\"5\"/><R x=\"160 128 96 128\" maxv=\"5\"/><R x=\"160 144 96 144\" maxv=\"5\"/><r x=\"224 128 320 128\" r=\"1000\"/><g x=\"320 128 352 128\"/></cir>", "frames": [{"v": [5, 5, 5, 5], "current": 0.005}, {"v": [5, 5, 5, 0], "current": 0}, {"v": [5, 5, 5, 0], "current": 0}, {"v": [5, 5, 5, 0], "current": 0}]}
];
test.each(cases)("XNOR input code $value preserves saved output then computes even parity", ({ source, frames }) => {
  const c = parseCircuit(source), sim = new CircuitSimulation(c);
  for (const f of frames) {
    const actual = sim.step().elements[0]!;
    expect(actual.voltages).toEqual(f.v);
    expect(actual.currents.slice(0, 3)).toEqual([0, 0, 0]);
    expect(actual.currents[3]).toBeCloseTo(-f.current, 12);
  }
  const svg = renderCircuit(c, sim.snapshot());
  expect(svg).toContain("=1"); expect(svg).toContain('r="3.5"');
});
