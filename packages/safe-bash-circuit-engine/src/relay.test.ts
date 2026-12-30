import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

function relay(coil = 5, saved = 0, position = 0, delay = .005, flags = 22): string {
  return `$ 1 .0001 10 50 5 50
178 80 208 240 208 ${flags} 1 .5 ${saved} .05 1000000 .0225 167 .003 ${delay} ${position}
R 80 208 48 208 0 0 40 5
r 240 192 320 192 0 1000
r 240 224 320 224 0 1000
g 320 192 336 192 0
g 320 224 336 224 0
R 80 240 48 240 0 0 40 ${coil}
g 240 240 272 240 0`;
}

// Live black-box traces: both contacts break during mechanical travel. Coil
// integration is backward Euler even when the display-box flag (2) is absent.
test.each([
  { name: "pickup", source: relay(), edges: [[1, 0], [44, 2], [94, 1]], first: .0009676795045480937 },
  { name: "dropout", source: relay(0, .0299, 1), edges: [[1, 1], [71, 2], [121, 0]], first: .028933617185988 },
  { name: "negative coil", source: relay(-5), edges: [[1, 0], [44, 2], [94, 1]], first: -.0009676795045480937 },
  { name: "short travel", source: relay(5, 0, 0, .001), edges: [[1, 0], [44, 2], [55, 1]], first: .0009676795045480937 },
  { name: "no box", source: relay(5, 0, 0, .005, 20), edges: [[1, 0], [44, 2], [94, 1]], first: .0009676795045480937 },
  { name: "saved moving", source: relay(0, 0, 2), edges: [[1, 2], [25, 0]], first: 0 },
  { name: "saved pickup", source: relay(5, .03), edges: [[1, 2], [51, 1]], first: .029998064640990904 },
  { name: "saved dropout", source: relay(0, 0, 1), edges: [[1, 2], [51, 0]], first: 0 },
  { name: "hysteresis", source: relay(1, .02, 1), edges: [[1, 1]], first: .019547125991871493 }
])("relay $name preserves coil current and contact timing", ({ source, edges, first }) => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit), observed: number[][] = [];
  let last = -1;
  for (let step = 1; step <= 160; step++) {
    const state = sim.step(), e = state.elements[0]!;
    if (step === 1) expect(e.current).toBeCloseTo(first, 13);
    const contact = e.voltages[1]! > 4 ? 0 : e.voltages[2]! > 4 ? 1 : 2;
    if (contact !== last) { observed.push([step, contact]); last = contact; }
    expect(e.currents.at(-2)).toBeCloseTo(e.current, 13);
    expect(e.currents.at(-1)).toBeCloseTo(-e.current, 13);
    expect(e.currents.reduce((a, b) => a + b, 0)).toBeCloseTo((e.voltages[1]! + e.voltages[2]!) / 1e6, 10);
  }
  expect(observed).toEqual(edges);
  const before = sim.snapshot(); sim.reset();
  for (let step = 0; step < 160; step++) sim.step();
  expect(sim.snapshot()).toEqual(before);
  expect(renderCircuit(circuit, before)).toContain('data-kind="relay"');
});

test.each([
  [22, [5, 4.999749762524385, 0, 5, 0]],
  [6, [5, 4.999750012499375, .004995004995004995, 5, 0]]
] as const)("relay flag %i preserves measured open-contact leakage", (flags, voltages) => {
  const state = new CircuitSimulation(parseCircuit(relay(5, 0, 0, .005, flags))).step();
  state.elements[0]!.voltages.forEach((v, pin) => expect(v).toBeCloseTo(voltages[pin]!, 11));
  expect(state.elements[1]!.current).toBeCloseTo(-state.elements[0]!.currents[0]!, 11);
});

test.each([
  ["80 208 240 208", [[80, 208], [240, 192], [240, 224], [80, 160], [240, 144], [240, 176], [80, 240], [240, 240]]],
  ["240 208 80 208", [[240, 208], [80, 192], [80, 224], [240, 160], [80, 144], [80, 176], [240, 240], [80, 240]]],
  ["160 80 160 240", [[160, 80], [176, 240], [144, 240], [208, 80], [224, 240], [192, 240], [128, 80], [128, 240]]],
  ["160 240 160 80", [[160, 240], [176, 80], [144, 80], [208, 240], [224, 80], [192, 80], [128, 240], [128, 80]]]
])("relay poles and coil preserve terminal order for %s", (coordinates, pins) => {
  expect(elementPins(parseCircuit(`178 ${coordinates} 22 2 .5 0 .05 1000000 .0225 167 .003 .005 0`).elements[0]!)).toEqual(pins);
});

test("XML relay models preserve saved state and override legacy display flags", () => {
  const source = `<cir><rlm nm="coil" f="0" in=".5" ron=".05" rof="1000000" on=".0225" of=".003" coR="167" sw=".005" cs="0" sb="1" pd="1" po="2"/>
<rl x="80 208 240 208" f="0" mo="coil" i=".0299" ip="1"/></cir>`;
  const xml = parseCircuit(source).elements[0]!, legacy = parseCircuit('178 80 208 240 208 22 2 .5 .0299 .05 1000000 .0225 167 .003 .005 1').elements[0]!;
  expect(xml.params).toEqual(legacy.params);
  expect(xml.flags).toBe(legacy.flags);
  expect(elementPins(xml)).toEqual(elementPins(legacy));
});

test.each([
  ["0 .5 0 .05 1000000 .0225 167 .003 .005 0", "pole"],
  ["17 .5 0 .05 1000000 .0225 167 .003 .005 0", "pole"],
  ["1 0 0 .05 1000000 .0225 167 .003 .005 0", "inductance"],
  ["1 .5 0 0 1000000 .0225 167 .003 .005 0", "resistance"],
  ["1 .5 0 .05 1000000 .002 167 .003 .005 0", "threshold"],
  ["1 .5 0 .05 1000000 .0225 167 .003 -.005 0", "time"],
  ["1 .5 0 .05 1000000 .0225 167 .003 .005 3", "position"]
])("invalid relay parameters fail explicitly: %s", (params, error) => {
  expect(() => parseCircuit(`178 80 208 240 208 22 ${params}`)).toThrow(error);
});

// Unchanged public relay oscillator: the charged coil drives an RC network
// while the saved arm is between contacts.
test("relay oscillator preserves the saved coil and coupled capacitor transient", () => {
  const sim = new CircuitSimulation(parseCircuit("$ 1 0.000005 124.26481670549957 50 5 50 5e-11\n178 624 304 752 304 22 1 2 -0.0167 0.05 1000000 0.007 720 0.0017 0.005 2\nc 752 448 624 448 0 0.0001 0 0.001\nw 752 336 752 448 0\ng 624 448 624 496 0 0\nr 752 336 848 336 0 680\nw 752 288 848 288 0\nw 848 288 848 336 0\nR 624 304 560 304 0 0 40 12 0 0 0.5\nw 624 336 624 448 0\nO 848 336 912 336 0 0\no 9 64 0 4098 5 0.1 0 1\no 4 64 0 4099 5 0.05 1 2 4 3\n"));
  let step = 0;
  for (const sample of [{"step": 1, "voltages": [12, 0.007733032864364679, 6, 0, -0.00041645021093978643], "current": -0.016669992971525726}, {"step": 500, "voltages": [12, -0.26472676270284856, 6, 0, -0.2732467911001244], "current": -0.006649358832239293}, {"step": 1000, "voltages": [11.999999999999998, -0.37884217394028047, 11.999999400000029, 0, -0.3790997866185598], "current": -0.0024234231524869997}, {"step": 5000, "voltages": [12, 11.999252075004371, 0, 0, 1.8356316258619751], "current": -0.0020140143936203847}, {"step": 10000, "voltages": [11.999999999999996, 11.999419690620599, 0, 0, 4.115371736180599], "current": -0.005457619258079079}]) {
    while (step < sample.step) { sim.step(); step++; }
    const state = sim.snapshot().elements[0]!;
    state.voltages.forEach((voltage, pin) => expect(voltage).toBeCloseTo(sample.voltages[pin]!, 9));
    expect(state.current).toBeCloseTo(sample.current, 12);
  }
});
