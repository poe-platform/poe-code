import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

test.each([[1, 5, 0], [.5, 5, 0], [0, 5, 0], [1, 10, 3], [1, 5, 2.5]])(
  "inverter slew matches live Falstad: %s V/ns, %s V high, %s V input", (slew, high, input) => {
    for (const source of [
      `<cir ts="5e-11"><R x="100 100 60 100" maxv="${input}"/><I x="100 100 200 100" sl="${slew}" hi="${high}"/><r x="200 100 200 180" r="1000"/><g x="200 180 200 212"/></cir>`,
      `$ 1 5e-11 1 50 5\nR 100 100 60 100 0 0 40 ${input}\nI 100 100 200 100 0 ${slew} ${high}\nr 200 100 200 180 0 1000\ng 200 180 200 212 0`
    ]) {
      const sim = new CircuitSimulation(parseCircuit(source));
      for (let reset = 0; reset < 2; reset++) {
        for (let step = 1; step <= 120; step++) {
          const state = sim.step(), expected = Math.min(high, slew * .05 * step);
          expect(state.elements[1]!.voltage).toBeCloseTo(expected, 11);
          expect(state.elements[1]!.currents[1]).toBeCloseTo(-expected / 1000, 12);
        }
        sim.reset();
      }
    }
  }
);

test("inverter slew scales with a shorter final integration step", () => {
  const sim = new CircuitSimulation(parseCircuit('$ 1 1e-9 1 50 5\nR 0 0 -40 0 0 0 40 0\nI 0 0 80 0 0 .5'));
  expect(sim.advance(1.5e-9).elements[1]!.voltage).toBeCloseTo(.75, 12);
});

test("inverter samples the previous interval's input before slewing up or down", () => {
  const sim = new CircuitSimulation(parseCircuit('<cir ts="5e-11"><R x="100 100 60 100" wf="2" fr="100000000" maxv="2.5" bias="2.5"/><I x="100 100 200 100" sl="1" hi="5"/><r x="200 100 200 180" r="1000"/><g x="200 180 200 212"/></cir>'));
  const expected = new Map([[1, .05], [2, 0], [102, 0], [103, .05], [120, .9], [202, 5], [220, 4.1], [301, .05], [320, 1], [400, 5]]);
  for (let step = 1; step <= 400; step++) {
    const state = sim.step();
    if (expected.has(step)) expect(state.elements[1]!.voltage).toBeCloseTo(expected.get(step)!, 11);
  }
});

test("inverter participates in analog iterations without forcing extra iterations of its own", () => {
  const source = '<cir ts="5e-11"><R x="100 100 60 100" wf="2" fr="100000000" maxv="2.5" bias="2.5"/><I x="100 100 200 100" sl="1" hi="5"/><r x="200 100 200 180" r="1000"/><g x="200 180 200 212"/><R x="400 100 360 100" maxv="1"/><r x="400 100 400 180" r="1000"/><d x="400 180 400 260"/><g x="400 260 400 292"/></cir>';
  const sim = new CircuitSimulation(parseCircuit(source));
  const expected = new Map([[1, 0], [102, 0], [103, .05], [202, 5], [203, 4.95], [301, .05], [302, .1]]);
  for (let step = 1; step <= 302; step++) {
    const state = sim.step();
    if (expected.has(step)) expect(state.elements[1]!.voltage).toBeCloseTo(expected.get(step)!, 11);
  }
});

test("an inverter with output feedback advances instead of seeking an impossible DC state", () => {
  const sim = new CircuitSimulation(parseCircuit('I 0 0 80 0 0 .5\nw 80 0 0 0 0'));
  expect(Array.from({ length: 5 }, () => sim.step().elements[0]!.voltage)).toEqual([5, 0, 5, 0, 5]);
});
