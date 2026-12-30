import { expect, test } from "vitest";
import { elementPins } from "./geometry.js";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Pin positions measured through independent voltage rails in the live public API.
test.each([
  ["159", 32, 0, 0, [[240, 240], [272, 240], [256, 256]]],
  ["159", 32, 0, 4, [[240, 240], [272, 240], [256, 224]]],
  ["159", 48, 0, 0, [[240, 240], [288, 240], [256, 256]]],
  ["159", 48, 0, 4, [[240, 240], [288, 240], [272, 224]]],
  ["159", 64, 0, 0, [[240, 240], [304, 240], [272, 256]]],
  ["159", 64, 0, 4, [[240, 240], [304, 240], [272, 224]]],
  ["159", 80, 0, 0, [[240, 240], [320, 240], [272, 256]]],
  ["159", 80, 0, 4, [[240, 240], [320, 240], [288, 224]]],
  ["159", 96, 0, 0, [[240, 240], [336, 240], [288, 256]]],
  ["159", 96, 0, 4, [[240, 240], [336, 240], [288, 224]]],
  ["159", 112, 0, 0, [[240, 240], [352, 240], [288, 256]]],
  ["159", 112, 0, 4, [[240, 240], [352, 240], [304, 224]]],
  ["159", 160, 0, 0, [[240, 240], [400, 240], [320, 256]]],
  ["159", 160, 0, 4, [[240, 240], [400, 240], [320, 224]]],
  ["159", -80, 0, 0, [[240, 240], [160, 240], [192, 224]]],
  ["159", -80, 0, 4, [[240, 240], [160, 240], [208, 256]]],
  ["159", 0, 80, 0, [[240, 240], [240, 320], [224, 272]]],
  ["159", 0, 80, 4, [[240, 240], [240, 320], [256, 272]]],
  ["159", 0, -80, 0, [[240, 240], [240, 160], [256, 192]]],
  ["159", 0, -80, 4, [[240, 240], [240, 160], [224, 192]]],
  ["160", 32, 0, 0, [[240, 240], [272, 224], [272, 256], [256, 224]]],
  ["160", 32, 0, 4, [[240, 240], [272, 256], [272, 224], [256, 256]]],
  ["160", 48, 0, 0, [[240, 240], [288, 224], [288, 256], [256, 224]]],
  ["160", 48, 0, 4, [[240, 240], [288, 256], [288, 224], [272, 256]]],
  ["160", 64, 0, 0, [[240, 240], [304, 224], [304, 256], [272, 224]]],
  ["160", 64, 0, 4, [[240, 240], [304, 256], [304, 224], [272, 256]]],
  ["160", 80, 0, 0, [[240, 240], [320, 224], [320, 256], [272, 224]]],
  ["160", 80, 0, 4, [[240, 240], [320, 256], [320, 224], [288, 256]]],
  ["160", 96, 0, 0, [[240, 240], [336, 224], [336, 256], [288, 224]]],
  ["160", 96, 0, 4, [[240, 240], [336, 256], [336, 224], [288, 256]]],
  ["160", 112, 0, 0, [[240, 240], [352, 224], [352, 256], [288, 224]]],
  ["160", 112, 0, 4, [[240, 240], [352, 256], [352, 224], [304, 256]]],
  ["160", 160, 0, 0, [[240, 240], [400, 224], [400, 256], [320, 224]]],
  ["160", 160, 0, 4, [[240, 240], [400, 256], [400, 224], [320, 256]]],
  ["160", -80, 0, 0, [[240, 240], [160, 256], [160, 224], [192, 256]]],
  ["160", -80, 0, 4, [[240, 240], [160, 224], [160, 256], [208, 224]]],
  ["160", 0, 80, 0, [[240, 240], [256, 320], [224, 320], [256, 272]]],
  ["160", 0, 80, 4, [[240, 240], [224, 320], [256, 320], [224, 272]]],
  ["160", 0, -80, 0, [[240, 240], [224, 160], [256, 160], [224, 192]]],
  ["160", 0, -80, 4, [[240, 240], [256, 160], [224, 160], [256, 192]]]
] as const)("analog switch %s direction %s,%s flags %s matches imported terminals", (type, dx, dy, flags, pins) => {
  expect(elementPins(parseCircuit(`${type} 240 240 ${240 + dx} ${240 + dy} ${flags}`).elements[0]!)).toEqual(pins);
});

test.each(["159", "160"])("analog switch %s respects threshold, inversion, resistance and terminal KCL", type => {
  for (const xml of [false, true]) for (const flags of [0, 1, 4, 5]) for (const control of [0, 1.24999, 1.25, 1.25001, 5]) {
    const side = flags & 4 ? -1 : 1, cy = 240 + (type === "159" ? 16 : -16) * side;
    const outputs = type === "159" ? [[304, 240]] : [[304, 240 - 16 * side], [304, 240 + 16 * side]];
    const source = xml ? `<cir><${type === "159" ? "as" : "as2"} x="240 240 304 240" f="${flags}" ron="50" roff="10000" th="1.25"/><R x="240 240 208 208" maxv="5"/><R x="272 ${cy} 256 ${cy + 32}" maxv="${control}"/>` + outputs.map(([x, y], i) => `<r x="${x} ${y} ${x! + 48} ${y}" r="${(i + 1) * 1000}"/><g x="${x! + 48} ${y} ${x! + 64} ${y}"/>`).join("") + "</cir>"
      : `${type} 240 240 304 240 ${flags} 50 10000 1.25\nR 240 240 208 208 0 0 40 5\nR 272 ${cy} 256 ${cy + 32} 0 0 40 ${control}\n` + outputs.map(([x, y], i) => `r ${x} ${y} ${x! + 48} ${y} 0 ${(i + 1) * 1000}\ng ${x! + 48} ${y} ${x! + 64} ${y} 0`).join("\n");
    const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).advance(.00002), sw = state.elements[0]!;
    const closed = (control >= 1.25) !== !!(flags & 1);
    const currents = outputs.map((_, i) => 5 / ((i + 1) * 1000 + ((i === 0 ? closed : !closed) ? 50 : 10000)));
    expect(sw.voltages.at(-1)).toBe(control);
    for (const [i, current] of currents.entries()) {
      expect(sw.voltages[i + 1]).toBeCloseTo(current * (i + 1) * 1000, 10);
      expect(sw.currents[i + 1]).toBeCloseTo(-current, 12);
    }
    expect(sw.currents[0]).toBeCloseTo(currents.reduce((a, b) => a + b, 0), 12);
    expect(sw.currents.at(-1)).toBe(0);
    expect(sw.current).toBeCloseTo(currents[type === "160" && !closed ? 1 : 0]!, 12);
    expect(state.elements[1]!.current + sw.currents[0]!).toBeCloseTo(0, 12);
    const svg = renderCircuit(circuit, state);
    expect(svg).toContain('data-kind="analog-switch"');
    expect(svg).not.toContain("NaN");
  }
});

test("legacy abbreviated and XML analog switches share their default electrical model", () => {
  for (const type of ["159", "160"]) {
    expect(parseCircuit(`${type} 0 0 64 0 0`).elements[0]!.params).toEqual([20, 1e10, 2.5]);
    expect(parseCircuit(`<cir><${type === "159" ? "as" : "as2"} x="0 0 64 0"/></cir>`).elements[0]!.params).toEqual([20, 1e10, 2.5]);
  }
});

test.each(["0 0 10000 2.5", "0 20 0 2.5", "0 -20 10000 2.5", "2 20 10000 2.5"])("rejects unsupported analog switch parameters %s", fields => {
  expect(() => parseCircuit(`159 0 0 64 0 ${fields}`)).toThrow("analog switch");
});

// Switches follow the last stamp, including a control transition during a step.
test("analog switch live transient with linear network ", () => {
  const simulation = new CircuitSimulation(parseCircuit(`159 240 240 304 240 0
R 240 240 208 208 0 0 40 5
R 272 256 256 288 0 2 50000 2.5 2.5
r 304 240 368 240 0 1000
g 368 240 400 240 0`));
  const expected = [[4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752]];
  for (const [output, control, current] of expected) {
    const state = simulation.step().elements[0]!;
    expect(state.voltages[1]).toBeCloseTo(output!, 10);
    expect(state.voltages[2]).toBeCloseTo(control!, 10);
    expect(state.current).toBeCloseTo(current!, 12);
  }
});
test("analog switch live transient with linear network and inverter", () => {
  const simulation = new CircuitSimulation(parseCircuit(`159 240 240 304 240 0
R 240 240 208 208 0 0 40 5
R 176 256 160 288 0 2 50000 2.5 2.5
I 176 256 272 256 0
r 304 240 368 240 0 1000
g 368 240 400 240 0`));
  const expected = [[4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 0, 0.004901960784313752], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 0, 4.99999950000005e-10]];
  for (const [output, control, current] of expected) {
    const state = simulation.step().elements[0]!;
    expect(state.voltages[1]).toBeCloseTo(output!, 10);
    expect(state.voltages[2]).toBeCloseTo(control!, 10);
    expect(state.current).toBeCloseTo(current!, 12);
  }
});
test("analog switch live transient with diode ", () => {
  const simulation = new CircuitSimulation(parseCircuit(`159 240 240 304 240 0
R 240 240 208 208 0 0 40 5
R 272 256 256 288 0 2 50000 2.5 2.5
r 304 240 368 240 0 1000
g 368 240 400 240 0
R 500 240 500 208 0 0 40 5
r 500 240 600 240 0 1000
d 600 240 600 320 0
g 600 320 600 352 0`));
  const expected = [[4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752]];
  for (const [output, control, current] of expected) {
    const state = simulation.step().elements[0]!;
    expect(state.voltages[1]).toBeCloseTo(output!, 10);
    expect(state.voltages[2]).toBeCloseTo(control!, 10);
    expect(state.current).toBeCloseTo(current!, 12);
  }
});
test("analog switch live transient with diode and inverter", () => {
  const simulation = new CircuitSimulation(parseCircuit(`159 240 240 304 240 0
R 240 240 208 208 0 0 40 5
R 176 256 160 288 0 2 50000 2.5 2.5
I 176 256 272 256 0
r 304 240 368 240 0 1000
g 368 240 400 240 0
R 500 240 500 208 0 0 40 5
r 500 240 600 240 0 1000
d 600 240 600 320 0
g 600 320 600 352 0`));
  const expected = [[4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 0, 4.99999950000005e-10]];
  for (const [output, control, current] of expected) {
    const state = simulation.step().elements[0]!;
    expect(state.voltages[1]).toBeCloseTo(output!, 10);
    expect(state.voltages[2]).toBeCloseTo(control!, 10);
    expect(state.current).toBeCloseTo(current!, 12);
  }
});
test("analog switch live transient with opamp ", () => {
  const simulation = new CircuitSimulation(parseCircuit(`159 240 240 304 240 0
R 240 240 208 208 0 0 40 5
R 272 256 256 288 0 2 50000 2.5 2.5
r 304 240 368 240 0 1000
g 368 240 400 240 0
a 500 240 600 240 0
g 500 224 500 192 0
g 500 256 500 288 0`));
  const expected = [[4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752]];
  for (const [output, control, current] of expected) {
    const state = simulation.step().elements[0]!;
    expect(state.voltages[1]).toBeCloseTo(output!, 10);
    expect(state.voltages[2]).toBeCloseTo(control!, 10);
    expect(state.current).toBeCloseTo(current!, 12);
  }
});
test("analog switch live transient with opamp and inverter", () => {
  const simulation = new CircuitSimulation(parseCircuit(`159 240 240 304 240 0
R 240 240 208 208 0 0 40 5
R 176 256 160 288 0 2 50000 2.5 2.5
I 176 256 272 256 0
r 304 240 368 240 0 1000
g 368 240 400 240 0
a 500 240 600 240 0
g 500 224 500 192 0
g 500 256 500 288 0`));
  const expected = [[4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 0, 0.004901960784313752], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 5, 4.99999950000005e-10], [4.901960784313725, 5, 0.004901960784313752], [4.901960784313725, 0, 0.004901960784313752], [4.99999950000005e-07, 0, 4.99999950000005e-10], [4.99999950000005e-07, 0, 4.99999950000005e-10]];
  for (const [output, control, current] of expected) {
    const state = simulation.step().elements[0]!;
    expect(state.voltages[1]).toBeCloseTo(output!, 10);
    expect(state.voltages[2]).toBeCloseTo(control!, 10);
    expect(state.current).toBeCloseTo(current!, 12);
  }
});

test("unchanged public cmosmsff startup and switching match the live terminal trace", () => {
  const simulation = new CircuitSimulation(parseCircuit(`$ 0 5.0E-6 9 50 5.0 50
159 144 112 208 112 0
w 208 112 208 192 0
159 208 192 272 192 0
I 208 112 272 112 0 2.0E-4
I 272 112 272 192 0 2.0E-4
159 272 112 336 112 0
159 336 192 400 192 0
w 336 112 336 192 0
I 336 112 400 112 0 2.0E-4
I 400 112 400 192 0 2.0E-4
I 400 112 464 112 0 0.5
I 400 192 464 192 0 0.5
w 176 128 176 336 0
w 240 208 240 240 0
w 368 240 368 208 0
I 240 336 240 240 0 0.5
w 176 336 240 336 0
w 240 336 368 336 0
w 240 240 304 240 0
w 304 240 304 128 0
w 368 240 368 336 0
R 176 336 80 336 1 2 100.0 2.5 2.5
L 144 112 80 112 0 true false 5.0 0.0
M 464 112 512 112 0 2.5
M 464 192 512 192 0 2.5
x 71 80 87 80 0 24 D
x 543 122 559 122 2 24 Q
x 542 202 558 202 0 24 Q
`));
  const expected = [[1, [[0, 0.5, 5]]], [2, [[0, 1, 5]]], [3, [[0, 5.999999988e-09, 5]]], [8, [[0, 0, 5]]], [513, [[0, 0, 5]]]] as const;
  let step = 0;
  for (const [target, voltages] of expected) {
    while (step < target) { simulation.step(); step++; }
    const state = simulation.snapshot();
    voltages.forEach((pins, element) => pins.forEach((voltage, pin) =>
      expect(state.elements[element]!.voltages[pin]).toBeCloseTo(voltage, 6)));
  }
});

test("unchanged public voltinvert startup and switching match the live terminal trace", () => {
  const simulation = new CircuitSimulation(parseCircuit(`$ 1 5.0E-6 3.5 62 5.0
159 176 112 272 112 0
159 272 112 368 112 0
c 272 112 272 208 0 1.0E-5 0
159 176 208 272 208 0
159 272 208 368 208 0
g 368 112 368 144 0
c 368 208 368 304 0 1.0E-5 0
g 368 304 368 320 0
g 176 208 176 240 0
R 176 112 128 112 0 0 40.0 5.0 0.0
w 224 128 224 224 0
w 320 128 320 224 0
w 224 224 224 288 0
w 320 224 320 288 0
I 224 288 320 288 0
R 224 288 128 288 1 2 400.0 2.5 2.5
w 368 208 432 208 0
r 432 208 432 304 0 30000.0
g 432 304 432 320 0
O 432 208 496 208 1
`));
  const expected = [[1, [[5, 1.2499998965823573, 5]]], [2, [[5, 1.2692072160608818, 5]]], [3, [[5, 2.546106648109062, 5]]], [8, [[5, 2.6947824062004058, 5]]], [513, [[5, 3.849173121777379, 5]]]] as const;
  let step = 0;
  for (const [target, voltages] of expected) {
    while (step < target) { simulation.step(); step++; }
    const state = simulation.snapshot();
    voltages.forEach((pins, element) => pins.forEach((voltage, pin) =>
      expect(state.elements[element]!.voltages[pin]).toBeCloseTo(voltage, 6)));
  }
});

test("unchanged public r2rladder startup and switching match the live terminal trace", () => {
  const simulation = new CircuitSimulation(parseCircuit(`<cir f="1" ts="0.000005" ic="10.20027730826997" cb="64" pb="50" vr="5" mts="5e-11">
  <as2 x="160 144 160 240" f="0" ron="20" roff="10000000000" th="2.5"/>
  <as2 x="240 144 240 240" f="0" ron="20" roff="10000000000" th="2.5"/>
  <as2 x="320 144 320 240" f="0" ron="20" roff="10000000000" th="2.5"/>
  <g x="144 240 144 288" f="0"/>
  <g x="224 240 224 288" f="0"/>
  <g x="304 240 304 288" f="0"/>
  <w x="176 192 192 192" f="0"/>
  <w x="176 240 176 256" f="0"/>
  <w x="176 256 256 256" f="0"/>
  <w x="256 256 256 240" f="0"/>
  <w x="256 256 336 256" f="0"/>
  <w x="336 256 336 240" f="0"/>
  <w x="192 192 192 320" f="0"/>
  <w x="256 192 272 192" f="0"/>
  <w x="272 192 272 320" f="0"/>
  <w x="336 192 352 192" f="0"/>
  <w x="352 192 352 320" f="0"/>
  <L x="192 320 192 352" f="0" p="1"/>
  <L x="272 320 272 352" f="0" p="1"/>
  <L x="352 320 352 352" f="0" p="0"/>
  <r x="160 144 160 80" f="0" r="100000"/>
  <r x="240 144 240 80" f="0" r="100000"/>
  <r x="320 144 320 80" f="0" r="100000"/>
  <r x="160 48 240 48" f="0" r="50000"/>
  <r x="240 48 320 48" f="0" r="50000"/>
  <r x="320 48 400 48" f="0" r="100000"/>
  <g x="400 48 400 80" f="0"/>
  <w x="416 256 416 224" f="0"/>
  <w x="528 224 528 272" f="0"/>
  <O x="528 272 592 272" f="1" sc="1"/>
  <w x="336 256 416 256" f="0"/>
  <r x="416 224 528 224" f="0" r="50100"/>
  <g x="416 288 416 320" f="0"/>
  <a x="416 272 528 272" f="0" ma="20" mi="-20" ga="100000" vd="-0.000060112216041821934"/>
  <r x="160 48 80 48" f="0" r="50000"/>
  <r x="80 80 80 144" f="0" r="100000"/>
  <as2 x="80 144 80 240" f="0" ron="20" roff="10000000000" th="2.5"/>
  <w x="96 192 112 192" f="0"/>
  <w x="112 192 112 320" f="0"/>
  <g x="64 240 64 288" f="0"/>
  <L x="112 320 112 352" f="0" p="0"/>
  <R x="80 48 32 48" f="0" wf="0" maxv="16"/>
  <w x="96 240 96 256" f="0"/>
  <w x="96 256 176 256" f="0"/>
  <w x="80 48 80 80" f="0"/>
  <w x="160 48 160 80" f="2"/>
  <w x="240 48 240 80" f="2"/>
  <w x="320 48 320 80" f="2"/>
</cir>
`));
  const expected = [[1, [[0.0015997850274993952, 3.0055084710221607e-13, 0, 5]]], [2, [[0.0016598897303847949, 6.0112216041821934e-05, 0, 5]]], [3, [[0.0016598897303847949, 6.0112216041821934e-05, 0, 5]]], [8, [[0.0016598897303847949, 6.0112216041821934e-05, 0, 5]]], [513, [[0.0016598897303847949, 6.0112216041821934e-05, 0, 5]]]] as const;
  let step = 0;
  for (const [target, voltages] of expected) {
    while (step < target) { simulation.step(); step++; }
    const state = simulation.snapshot();
    voltages.forEach((pins, element) => pins.forEach((voltage, pin) =>
      expect(state.elements[element]!.voltages[pin]).toBeCloseTo(voltage, 6)));
  }
});

test("unchanged public switchedcap startup and switching match the live terminal trace", () => {
  const simulation = new CircuitSimulation(parseCircuit(`$ 1 5.0E-6 17.50203994009402 50 5.0 50
159 160 176 256 176 0
159 256 176 352 176 0
c 352 176 352 240 0 4.876999999999999E-6 0
w 352 176 416 176 0
a 416 192 512 192 1 15.0 -15.0
w 416 208 416 240 0
w 416 240 512 240 0
w 512 240 512 192 0
O 512 192 576 192 0
g 256 240 256 256 0
g 352 240 352 256 0
w 304 192 304 288 0
I 208 288 304 288 0 0.5
w 208 192 208 288 0
R 208 288 112 288 1 2 2000.0 2.5 2.5 0.0 0.5
c 256 240 256 176 0 9.5123E-5 0
p 160 176 160 240 0
g 160 240 160 256 0
170 160 176 112 176 3 10.0 400.0 5.0 0.2
o 16 64 0 34 5.0 9.765625E-5 0 -1
o 8 64 0 34 5.0 4.8828125E-5 1 -1
`));
  const expected = [[1, [[0, 0, 5], [0, 0, 5]]], [2, [[0.001570796300956333, 2.058821352623603e-06, 5], [2.058821352623603e-06, 5.144995383405648e-08, 0]]], [3, [[0.0031417373154900364, 8.235340285207579e-06, 5], [8.235340285207579e-06, 1.0289990808499013e-07, 0]]], [8, [[0.010998608126631084, 0.00010053245869744558, 5], [0.00010053245869744558, 1.0289993172572775e-07, 0]]], [513, [[0.8197814967956489, 0.20359586176910668, 5], [0.20359586176910668, 0.18161125757269347, 0]]]] as const;
  let step = 0;
  for (const [target, voltages] of expected) {
    while (step < target) { simulation.step(); step++; }
    const state = simulation.snapshot();
    voltages.forEach((pins, element) => pins.forEach((voltage, pin) =>
      expect(state.elements[element]!.voltages[pin]).toBeCloseTo(voltage, 6)));
  }
});

test("the switch arm follows the displayed control while current retains the completed solve", () => {
  const circuit = parseCircuit("159 240 240 304 240 0\nR 240 240 208 208 0 0 40 5\nR 272 256 256 288 0 0 40 5\nr 304 240 368 240 0 1000\ng 368 240 400 240 0");
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.current).toBeCloseTo(5e-10, 13);
  expect(renderCircuit(circuit, state)).toContain('<path d="M14 0L50 0"/>');
});
