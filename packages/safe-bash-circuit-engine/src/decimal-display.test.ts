import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Independent live imports establish LSB-first terminals and mirrored geometry.
test.each([
  { flags: 0, pins: [[272, 192], [272, 160], [272, 128], [272, 96]] },
  { flags: 1, pins: [[272, 144], [272, 128], [272, 112], [272, 96]] },
  { flags: 1024, pins: [[400, 192], [400, 160], [400, 128], [400, 96]] },
  { flags: 1025, pins: [[336, 144], [336, 128], [336, 112], [336, 96]] },
  { flags: 2048, pins: [[272, 96], [272, 128], [272, 160], [272, 192]] }
])("decimal display geometry with flags $flags", ({ flags, pins }) => {
  for (const source of [`419 272 96 320 96 ${flags} 4`, `<cir><dd x="272 96 320 96" f="${flags}" bc="4" dm="0"/></cir>`]) {
    const circuit = parseCircuit(source);
    expect(elementPins(circuit.elements[0]!)).toEqual(pins);
  }
});

test.each([
  { mode: 0, bits: 4, bias: 5, value: "15" },
  { mode: 1, bits: 4, bias: 5, value: "F" },
  { mode: 2, bits: 4, bias: 5, value: "17" },
  { mode: 0, bits: 4, bias: 2.5, value: "0" },
  { mode: 0, bits: 4, bias: 2.500001, value: "15" },
  { mode: 0, bits: 1, bias: 5, value: "1" },
  { mode: 0, bits: 32, bias: 5, value: "4294967295" }
])("decimal display mode $mode, $bits bits, bias $bias", ({ mode, bits, bias, value }) => {
  const circuit = parseCircuit(`419 272 96 320 96 0 ${bits} ${mode}\n` + Array.from({ length: bits }, (_, bit) =>
    `R 272 ${96 + bit * 32} 240 ${96 + bit * 32} 0 0 40 ${bias}`).join("\n"));
  const sim = new CircuitSimulation(circuit);
  for (let reset = 0; reset < 2; reset++) {
    // Live first-step screenshot shows 0 even though the terminals already read 5 V.
    expect(renderCircuit(circuit, sim.step())).toContain('text-anchor="middle">0</text>');
    const state = sim.step();
    expect(state.elements[0]!.voltages).toEqual(Array(bits).fill(bias));
    expect(state.elements[0]!.current).toBe(0);
    expect(state.elements[0]!.currents.every(current => current === 0)).toBe(true);
    expect(renderCircuit(circuit, state)).toContain(`text-anchor="middle">${value}</text>`);
    sim.reset();
  }
});

test("decimal display inputs are independent and do not load their drivers", () => {
  const circuit = parseCircuit(`<cir><dd x="272 96 320 96" bc="4"/>
    <R x="240 96 208 96" maxv="1"/><r x="240 96 272 96" r="1000"/>
    <R x="240 128 208 128" maxv="2"/><r x="240 128 272 128" r="1000"/>
    <R x="240 160 208 160" maxv="3"/><r x="240 160 272 160" r="1000"/>
    <R x="240 192 208 192" maxv="4"/><r x="240 192 272 192" r="1000"/></cir>`);
  const sim = new CircuitSimulation(circuit);
  sim.step();
  const state = sim.step();
  expect(state.elements[0]!.voltages).toEqual([4, 3, 2, 1]);
  expect(state.elements.every(e => e.current === 0)).toBe(true);
  expect(renderCircuit(circuit, state)).toContain('text-anchor="middle">3</text>');
});

test("unconnected decimal display inputs settle independently at zero", () => {
  const circuit = parseCircuit("419 0 0 48 0 0 4");
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltages).toEqual([0, 0, 0, 0]);
});

// Uniquely driven pins were measured through the live simulator's public API.
test.each([
  { flags: 4098, pins: [[288, 96], [256, 96], [224, 96], [192, 96]] },
  { flags: 5122, pins: [[192, 96], [224, 96], [256, 96], [288, 96]] },
  { flags: 6146, pins: [[288, 224], [256, 224], [224, 224], [192, 224]] },
  { flags: 7171, pins: [[176, 176], [192, 176], [208, 176], [224, 176]] }
])("rotated decimal display keeps independent inputs with flags $flags", ({ flags, pins }) => {
  const circuit = parseCircuit(`<cir><dd x="160 128 224 128" f="${flags}" bc="4"/>${pins.map(([x, y], bit) =>
    `<R x="${x} ${y} ${x! + 3} ${y! + 7}" maxv="${bit + 1}"/>`).join("")}</cir>`);
  expect(elementPins(circuit.elements[0]!)).toEqual(pins);
  const sim = new CircuitSimulation(circuit);
  for (let reset = 0; reset < 2; reset++) {
    expect(sim.step().elements[0]!.displayValue).toBe(0);
    const state = sim.step();
    expect(state.elements[0]!.voltages).toEqual([1, 2, 3, 4]);
    expect(state.elements[0]!.displayValue).toBe(12);
    expect(state.elements.every(e => e.current === 0)).toBe(true);
    sim.reset();
  }
});

test("the unchanged UART receiver's rotated display imports", () => {
  const circuit = parseCircuit('<cir><dd x="256 32 304 32" f="6147" bc="8" dm="0"/></cir>');
  expect(elementPins(circuit.elements[0]!)).toEqual([[384, 80], [368, 80], [352, 80], [336, 80],
    [320, 80], [304, 80], [288, 80], [272, 80]]);
});

test.each(["0", "33", "1.5", "-1"])("reject invalid decimal display width %s", bits => {
  expect(() => parseCircuit(`419 0 0 48 0 0 ${bits}`)).toThrow("display bit count");
});

test.each(["-1", "1.5", "3"])("reject unsupported display mode %s", mode => {
  expect(() => parseCircuit(`419 0 0 48 0 0 4 ${mode}`)).toThrow("display mode");
});

test("unchanged public ripple counter renders its value and wraps", () => {
  const circuit = parseCircuit("$ 1 0.000005 10.20027730826997 50 5 50 5e-11\n156 80 224 128 224 0 5\n156 208 224 240 224 0 5\n156 336 224 368 224 0 5\n156 464 224 480 224 0 5\nw 176 224 176 256 0\nw 176 256 208 256 0\nw 304 224 304 256 0\nw 304 256 336 256 0\nw 432 224 432 256 0\nw 432 256 464 256 0\nw 464 224 448 224 0\nw 448 224 448 288 0\nw 448 288 464 288 0\nw 448 288 448 336 0\nw 448 336 320 336 0\nw 320 336 320 288 0\nw 320 288 336 288 0\nw 320 288 320 224 0\nw 320 224 336 224 0\nw 208 224 192 224 0\nw 192 224 192 288 0\nw 192 288 208 288 0\nw 192 288 192 336 0\nw 192 336 320 336 0\nw 80 224 64 224 0\nw 64 224 64 288 0\nw 64 288 80 288 0\nw 64 288 64 336 0\nw 64 336 192 336 0\nR 80 256 32 256 1 2 200 2.5 2.5 0 0.5\nR 64 336 32 336 0 0 40 5 0 0 0.5\nw 560 224 560 64 0\nw 432 224 432 96 0\nw 304 224 304 128 0\nw 176 224 176 160 0\nM 560 64 48 64 2 2.5\nM 432 96 48 96 2 2.5\nM 304 128 48 128 2 2.5\nM 176 160 48 160 2 2.5\n419 592 64 640 64 0 4\nw 560 64 592 64 0\nw 432 96 592 96 0\nw 304 128 592 128 0\nw 176 160 592 160 0\no 35 64 0 4102 5 0.00009765625 0 1\no 36 64 0 4102 5 0.00009765625 0 1\no 37 64 0 4102 5 0.00009765625 0 1\no 38 64 0 4102 5 0.00009765625 0 1\n");
  const sim = new CircuitSimulation(circuit);
  const display = circuit.elements.findIndex(e => e.kind === "decimal-display");
  expect(sim.advance(.01).elements[display]!.displayValue).toBe(1);
  expect(sim.advance(.07).elements[display]!.displayValue).toBe(15);
  expect(sim.advance(.01).elements[display]!.displayValue).toBe(1);
});
