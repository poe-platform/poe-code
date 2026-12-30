import { expect, test } from "vitest";
import { elementPins } from "./geometry.js";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each([[80, 0], [-80, 0], [0, 80], [0, -80]])("changeover switch preserves terminals and KCL in direction %s,%s", (dx, dy) => {
  const pins = [[240, 240], [240 + dx! + dy! / 5, 240 + dy! - dx! / 5], [240 + dx! - dy! / 5, 240 + dy! + dx! / 5]];
  for (const position of [0, 1, 2]) {
    const source = `S 240 240 ${240 + dx!} ${240 + dy!} 1 ${position} false 0 2\nR 240 240 208 208 0 0 40 5 0\n` +
      pins.slice(1).map(([x, y]) => `r ${x} ${y} ${x! + 32} ${y! + 32} 0 1000\ng ${x! + 32} ${y! + 32} ${x! + 48} ${y! + 48} 0`).join("\n");
    const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).step();
    expect(elementPins(circuit.elements[0]!)).toEqual(pins);
    expect(state.elements[0]!.voltages).toEqual([5, position === 0 ? 5 : 0, position === 1 ? 5 : 0]);
    const currents = position === 2 ? [0, 0, 0] : [0.005, position === 0 ? -0.005 : 0, position === 1 ? -0.005 : 0];
    state.elements[0]!.currents.forEach((current, pin) => expect(current).toBeCloseTo(currents[pin]!, 12));
    expect(state.elements[0]!.current).toBe(position === 2 ? 0 : 0.005);
    expect(renderCircuit(circuit, state)).not.toContain("NaN");
  }
});

test("unchanged public capacitor example charges through its saved switch contact", () => {
  const source = `$ 1 0.000005 16.13108636308289 50 5 50
v 96 336 96 64 0 0 40 5 0 0 0.5
S 256 144 256 64 0 0 false 0 2
w 96 64 240 64 0
w 272 64 400 64 0
w 400 64 400 336 0
c 256 144 256 256 0 0.00019999999999999998 0
r 256 256 256 336 0 100
w 96 336 256 336 0
w 256 336 400 336 0
o 5 128 0 4099 5 0.05 0 2 5 3
& 5 0 0.000009999999999999999 0.00101 Capacitance
h 2 6 5`;
  const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).advance(.02);
  expect(state.elements[5]!.voltage).toBeCloseTo(5 * (1 - Math.exp(-(.02 - .0000025) / .02)), 6);
  expect(state.elements[1]!.currents[0]).toBeCloseTo(-state.elements[6]!.current, 10);
});

test("XML changeover switches retain multiple throws and legacy boolean positions", () => {
  expect(elementPins(parseCircuit('<cir><S x="0 0 80 0" p="1" li="0" th="3"/></cir>').elements[0]!))
    .toEqual([[0, 0], [80, -32], [80, 0], [80, 32]]);
  expect(parseCircuit("S 0 0 80 0 0 false false 1").elements[0]!.params[0]).toBe(0);
  expect(parseCircuit("S 0 0 80 0 0 true false 1").elements[0]!.params[0]).toBe(1);
});

test("unconnected switch contacts have independent floating references", () => {
  const circuit = parseCircuit("S 0 0 80 0 1 2 false 0 2");
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltages).toEqual([0, 0, 0]);
});

test.each(["0 2 false 0 2", "0 -1 false 0 2", "0 0 false 0 0", "0 0 false 0 999999"])("rejects invalid changeover fields %s", fields => {
  expect(() => parseCircuit(`S 0 0 80 0 ${fields}`)).toThrow("switch");
});

test.each(["false 0", "true 0", "false 1", "true 1"])("old changeover suffix %s keeps two throws", suffix => {
  for (const position of [0, 1]) {
    // Saved mr-crossbar uses this older suffix instead of a numeric throw count.
    const circuit = parseCircuit(`S 96 176 208 176 0 ${position} false 0 ${suffix}\nR 96 176 64 176 0 0 40 5\nr 208 160 272 160 0 1000\nr 208 192 272 192 0 2000\ng 272 160 304 160 0\ng 272 192 304 192 0`);
    expect(elementPins(circuit.elements[0]!)).toEqual([[96, 176], [208, 160], [208, 192]]);
    const state = new CircuitSimulation(circuit).step();
    expect(state.elements[0]!.voltages).toEqual(position ? [5, 0, 5] : [5, 5, 0]);
    expect(state.elements[0]!.current).toBe(position ? .0025 : .005);
  }
});
