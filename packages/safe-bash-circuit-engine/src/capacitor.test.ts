import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

test.each([0, 2])("capacitor series resistance equals a discrete resistor with integration flags %s", flags => {
  const external = `$ 1 .0001 1 50 5\nR 0 0 -40 0 0 0 40 5 0\nr 0 0 0 40 0 100\nc 0 40 0 120 ${flags | 4} .00001 1.25 .001 10\ng 0 120 0 140 0`;
  const discrete = `$ 1 .0001 1 50 5\nR 0 0 -40 0 0 0 40 5 0\nr 0 0 0 40 0 100\nr 0 40 0 80 0 10\nc 0 80 0 120 ${flags} .00001 1.25\ng 0 120 0 140 0`;
  const xml = `<cir ts=".0001"><R x="0 0 -40 0" maxv="5"/><r x="0 0 0 40" r="100"/><c x="0 40 0 120" f="${flags}" c=".00001" vd="1.25" iv=".001" sr="10"/><g x="0 120 0 140"/></cir>`;
  for (const source of [external, xml]) {
    const sim = new CircuitSimulation(parseCircuit(source)), reference = new CircuitSimulation(parseCircuit(discrete));
    for (let reset = 0; reset < 2; reset++) {
      for (let step = 0; step < 50; step++) {
        const actual = sim.step(), expected = reference.step();
        expect(actual.elements[2]!.current).toBeCloseTo(expected.elements[2]!.current, 10);
        expect(actual.elements[2]!.voltage).toBeCloseTo(expected.elements[2]!.voltage + expected.elements[3]!.voltage, 10);
        expect(actual.elements[1]!.current).toBeCloseTo(actual.elements[2]!.current, 10);
      }
      sim.reset(); reference.reset();
    }
  }
});

test("rejects negative capacitor series resistance in both public formats", () => {
  expect(() => parseCircuit("c 0 0 80 0 4 .00001 0 .001 -1")).toThrow("series resistance");
  expect(() => parseCircuit('<cir><c x="0 0 80 0" c=".00001" sr="-1"/></cir>')).toThrow("series resistance");
});

test("legacy capacitor records require flag 4 to enable their series resistance field", () => {
  const circuit = parseCircuit("c 0 0 80 0 0 .00001 1.25 .001 10");
  expect(circuit.elements[0]!.params[2]).toBe(0);
});

test.each([[0, 2.9308559764179876], [2, 2.9774129734117794]])("series resistance matches live Falstad at 0.6 ms, flags %s", (flags, voltage) => {
  const circuit = parseCircuit(`<cir ts=".0001"><R x="100 100 60 100" maxv="5"/><r x="100 100 100 180" r="100"/><c x="100 180 100 260" f="${flags}" c=".00001" vd="1.25" iv=".001" sr="10"/><g x="100 260 100 292"/></cir>`);
  const state = new CircuitSimulation(circuit).advance(.0006);
  expect(state.elements[2]!.voltage).toBeCloseTo(voltage!, 10);
  expect(state.elements[2]!.current).toBeCloseTo((5 - voltage!) / 100, 10);
});

test("ideal capacitor loops receive the reference simulator's 0.1 ohm series resistance", () => {
  const circuit = parseCircuit("$ 1 .0001 1 50 5\nR 0 0 -40 0 0 0 40 5 0\nr 0 0 0 80 0 100\nc 0 80 80 80 0 .00001 1\nc 0 80 80 80 0 .00002 2\ng 80 80 80 112 0");
  const state = new CircuitSimulation(circuit).advance(.0006);
  expect(state.elements[2]!.voltage).toBeCloseTo(2.2210485774482422, 9);
  // The first capacitor carries the loop's series resistance; its internal
  // voltage is distinct from the terminal voltage, as exported by live Falstad.
  expect(state.elements[2]!.voltage - .1 * state.elements[2]!.current).toBeCloseTo(2.231624792874651, 9);
  expect(circuit.elements[2]!.params[2]).toBe(0); // Source data remains unchanged.
});

test("capacitors directly across an ideal voltage source also break the lossless loop", () => {
  const circuit = parseCircuit("$ 1 .0001 1 50 5\nR 0 0 -40 0 0 0 40 5 0\nc 0 0 0 80 0 .00001 1\ng 0 80 0 112 0");
  const state = new CircuitSimulation(circuit).advance(.0007);
  expect(state.elements[1]!.voltage).toBe(5);
  expect(5 - .1 * state.elements[1]!.current).toBeCloseTo(4.938305671895301, 9);
});
