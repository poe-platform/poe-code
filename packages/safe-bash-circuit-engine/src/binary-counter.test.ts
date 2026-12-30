import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Independent live traces, including the startup clock level and both edges.
test.each([
  {"flags": 0, "invert": false, "modulus": 0, "reset": 0, "direction": 0, "changes": [[1, 10], [12, 11], [22, 12], [32, 13], [43, 14], [53, 15], [63, 0], [73, 1]]},
  {"flags": 8, "invert": false, "modulus": 0, "reset": 0, "direction": 0, "changes": [[1, 10], [8, 11], [17, 12], [27, 13], [38, 14], [48, 15], [58, 0], [68, 1], [78, 2]]},
  {"flags": 0, "invert": false, "modulus": 0, "reset": 5, "direction": 0, "changes": [[1, 10], [2, 0]]},
  {"flags": 0, "invert": true, "modulus": 0, "reset": 0, "direction": 0, "changes": [[1, 10], [2, 0]]},
  {"flags": 0, "invert": true, "modulus": 0, "reset": 5, "direction": 0, "changes": [[1, 10], [12, 11], [22, 12], [32, 13], [43, 14], [53, 15], [63, 0], [73, 1]]},
  {"flags": 0, "invert": false, "modulus": 3, "reset": 0, "direction": 0, "changes": [[1, 10], [12, 2], [22, 0], [32, 1], [43, 2], [53, 0], [63, 1], [73, 2]]},
  {"flags": 4, "invert": false, "modulus": 0, "reset": 0, "direction": 0, "changes": [[1, 10], [12, 11], [22, 12], [32, 13], [43, 14], [53, 15], [63, 0], [73, 1]]},
  {"flags": 4, "invert": false, "modulus": 0, "reset": 0, "direction": 5, "changes": [[1, 10], [12, 9], [22, 8], [32, 7], [43, 6], [53, 5], [63, 4], [73, 3]]}
])("binary counter flags $flags, reset $reset, inverted $invert, modulus $modulus, direction $direction", ({ flags, invert, modulus, reset, direction, changes }) => {
  const source = `<cir ts="0.000001"><ctr x="272 96 320 96" f="${flags}" bi="4" in="${invert}" mo="${modulus}" v2="5" v4="5"/>
    <R x="272 96 240 96" wf="2" fr="100000" maxv="2.5" bias="2.5"/>
    <R x="272 192 240 192" maxv="${reset}"/>
    ${flags & 4 ? `<R x="272 160 240 160" maxv="${direction}"/>` : ""}</cir>`;
  const sim = new CircuitSimulation(parseCircuit(source));
  for (let resetRun = 0; resetRun < 2; resetRun++) {
    let change = 0;
    for (let step = 1; step <= 80; step++) {
      if (changes[change + 1]?.[0] === step) change++;
      const state = sim.step().elements[0]!;
      const value = state.voltages.slice(2, 6).reduce((sum, v) => 2 * sum + (v > 2.5 ? 1 : 0), 0);
      expect(value, `step ${step}`).toBe(changes[change]![1]);
      expect(state.currents.every(current => current === 0)).toBe(true);
    }
    sim.reset();
  }
});

test.each([
  { flags: 0, pins: [[272, 96], [272, 192], [368, 96], [368, 128], [368, 160], [368, 192]] },
  { flags: 1, pins: [[272, 96], [272, 144], [320, 96], [320, 112], [320, 128], [320, 144]] },
  { flags: 4, pins: [[272, 96], [272, 192], [368, 96], [368, 128], [368, 160], [368, 192], [272, 160]] },
  { flags: 1024, pins: [[368, 96], [368, 192], [272, 96], [272, 128], [272, 160], [272, 192]] },
  { flags: 2048, pins: [[272, 192], [272, 96], [368, 192], [368, 160], [368, 128], [368, 96]] },
  { flags: 3073, pins: [[320, 144], [320, 96], [272, 144], [272, 128], [272, 112], [272, 96]] }
])("binary counter terminal geometry with flags $flags", ({ flags, pins }) => {
  for (const source of [`164 272 96 320 96 ${flags} 4 5 0 5 0 false 0`, `<cir><ctr x="272 96 320 96" f="${flags}" bi="4" v2="5" v4="5"/></cir>`]) {
    const circuit = parseCircuit(source), counter = circuit.elements[0]!;
    expect(elementPins(counter)).toEqual(pins);
    const state = new CircuitSimulation(circuit).step();
    expect(state.elements[0]!.voltages.slice(2, 6)).toEqual([5, 0, 5, 0]);
    const svg = renderCircuit(circuit, state);
    for (const label of ["Q3", "Q2", "Q1", "Q0", "R", ...(flags & 4 ? ["U/D"] : [])]) expect(svg).toContain(`>${label}</text>`);
  }
});

test("legacy and XML counters retain their different default reset polarity", () => {
  const legacy = "164 272 96 320 96 0 4 5 0 5 0\nR 272 192 240 192 0 0 40 2";
  const xml = '<cir><ctr x="272 96 320 96" bi="4" v2="5" v4="5"/><R x="272 192 240 192" maxv="2"/></cir>';
  for (const [source, outputs] of [[legacy, [0, 0, 0, 0]], [xml, [5, 0, 5, 0]]] as const) {
    const sim = new CircuitSimulation(parseCircuit(source));
    expect(sim.step().elements[0]!.voltages.slice(2)).toEqual([5, 0, 5, 0]);
    expect(sim.step().elements[0]!.voltages.slice(2)).toEqual(outputs);
  }
});

test.each([1, 2, 4, 8, 32])("%s-bit counter outputs supply independent loads", bits => {
  const source = `<cir><ctr x="272 96 320 96" f="1" bi="${bits}" ${Array.from({ length: bits }, (_, i) => `v${i + 2}="${i % 2 ? 0 : 5}"`).join(" ")}/>` +
    Array.from({ length: bits }, (_, i) => `<r x="320 ${96 + i * 16} 336 ${96 + i * 16}" r="1000"/><g x="336 ${96 + i * 16} 336 ${104 + i * 16}"/>`).join("") + "</cir>";
  const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).step();
  for (let i = 0; i < bits; i++) {
    const current = i % 2 ? 0 : .005;
    expect(state.elements[1 + 2 * i]!.current).toBeCloseTo(current, 12);
    expect(state.elements[0]!.currents[i + 2]).toBeCloseTo(-current, 12);
  }
});

test.each([0, -1, 1.5, 33])("reject invalid binary counter bit count %s", bits => {
  expect(() => parseCircuit(`<cir><ctr x="0 0 48 0" bi="${bits}"/></cir>`)).toThrow("counter bit count");
});

test.each([-1, 1.5, 17])("reject invalid binary counter modulus %s", modulus => {
  expect(() => parseCircuit(`<cir><ctr x="0 0 48 0" bi="4" mo="${modulus}"/></cir>`)).toThrow("counter modulus");
});

test("unchanged public Gray-code counter preserves startup and XOR propagation", () => {
  const sim = new CircuitSimulation(parseCircuit(`$ 3 5.0E-6 23 50 5.0 50
R 144 152 104 152 1 2 200.0 2.5 2.5
154 304 152 432 152 0 2 0.0
154 304 224 432 224 0 2 5.0
154 304 296 432 296 0 2 0.0
w 240 312 304 312 0
w 304 240 304 280 0
w 240 96 304 96 0
w 304 96 304 136 0
w 304 96 432 96 0
M 432 96 472 96 0 2.5
M 432 152 472 152 0 2.5
M 432 224 472 224 0 2.5
M 432 296 472 296 0 2.5
164 144 152 224 152 0 4 0.0 5.0 0.0 0.0
w 240 96 240 152 0
w 240 184 304 184 0
w 304 184 304 168 0
w 304 184 304 208 0
w 240 248 240 312 0
w 240 216 264 216 0
w 264 216 264 240 0
w 264 240 304 240 0
R 144 248 104 248 0 0 40.0 5.0 0.0
o 9 64 0 6 5.0 9.765625E-5 0
o 10 64 0 6 5.0 9.765625E-5 0
o 11 64 0 6 5.0 9.765625E-5 0
o 12 64 0 6 5.0 9.765625E-5 0
`));
  const samples = [
    [1, [0, 0, 5, 0]],
    [2, [0, 5, 5, 0]],
    [3, [0, 5, 5, 0]],
    [1001, [0, 5, 5, 0]],
    [1002, [0, 5, 5, 0]],
    [1003, [0, 5, 5, 0]],
    [1004, [0, 5, 5, 5]],
  ] as const;
  let step = 0;
  for (const [target, outputs] of samples) {
    while (step < target) { sim.step(); step++; }
    const state = sim.snapshot();
    expect([9, 10, 11, 12].map(i => state.elements[i]!.voltages[0])).toEqual(outputs);
  }
});
