import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import native from "./capacitor-reset.native.json" with { type: "json" };

// CircuitJS118 CapacitorElm defaults initialVoltage to .001 in both constructors;
// undumpXml retains that default when iv is absent. Saved voltdiff is independent.
test.each(["c", "pc"])("%s preserves import and reset histories in both formats", type => {
  for (const saved of [-.5, 0, 1]) for (const reset of [undefined, -.5, 0, .5]) {
    for (const flags of [4, 6]) for (const series of [0, 5]) for (const xml of [false, true]) {
      // Legacy ESR follows the optional reset token, so omission also omits ESR.
      if (!xml && reset === undefined && series) continue;
      const source = xml
        ? `<cir ts="1e-5"><${type} x="160 100 160 160" f="${flags}" c="1e-6" vd="${saved}" ${reset === undefined ? "" : `iv="${reset}"`} sr="${series}"/><r x="100 100 160 100" r="1000"/><R x="100 100 60 100" maxv="2"/><g x="160 160 160 200"/></cir>`
        : `$ 1 1e-5 10 50 5 50\n${type} 160 100 160 160 ${flags} 1e-6 ${saved}${reset === undefined ? "" : ` ${reset} ${series} 1`}\nr 100 100 160 100 0 1000\nR 100 100 60 100 0 0 40 2\ng 160 160 160 200 0`;
      const circuit = parseCircuit(source), original = structuredClone(circuit);
      const sim = new CircuitSimulation(circuit);
      for (const initial of [saved, reset ?? .001, reset ?? .001]) {
        let internal = initial, current = 0;
        for (let step = 0; step < 16; step++) {
          // Independent RC companion equation, including internal ESR voltage.
          const h = circuit.timeStep / ((flags & 2 ? 1 : 2) * 1e-6);
          current = (2 - internal - (flags & 2 ? 0 : h * current)) / (1000 + series + h);
          const voltage = 2 - 1000 * current;
          internal = voltage - series * current;
          const state = sim.step();
          expect(state.time).toBeCloseTo((step + 1) * circuit.timeStep, 14);
          expect(state.elements[0]!.voltage).toBeCloseTo(voltage, 11);
          expect(state.elements[0]!.current).toBeCloseTo(current, 12);
        }
        sim.reset();
        expect(sim.snapshot().elements[0]!.current).toBe(0);
      }
      expect(circuit).toEqual(original);
    }
  }
});

test.each(["w", "370"])("reset keeps an ideal capacitor shorted through %s discharged", type => {
  const circuit = parseCircuit(`c 0 0 80 0 4 1e-6 1 .5 0\n${type} 0 0 80 0 0 0\ng 80 0 80 32 0`);
  const sim = new CircuitSimulation(circuit);
  for (let run = 0; run < 3; run++) {
    expect(sim.step().elements[0]!.current).toBe(0);
    sim.reset();
  }
});

test("reset preserves explicit ESR across a short", () => {
  const sim = new CircuitSimulation(parseCircuit('<cir ts="1e-5"><c x="0 0 80 0" c="1e-6" vd="1" iv=".5" sr="5"/><w x="0 0 80 0"/><g x="80 0 80 32"/></cir>'));
  expect(sim.step().elements[0]!.current).toBeCloseTo(-.1, 12);
  sim.reset();
  expect(sim.step().elements[0]!.current).toBeCloseTo(-.05, 12);
});

test.each(native.cases)("matches recorded coupled Zener/capacitor import and reset: $name", entry => {
  const circuit = parseCircuit(entry.source), original = structuredClone(circuit);
  const sim = new CircuitSimulation(circuit);
  for (const frames of [entry.frames, entry.resetFrames, entry.resetFrames]) {
    let step = 0;
    for (const frame of frames) {
      while (step < frame.step) { sim.step(); step++; }
      const state = sim.snapshot();
      frame.elements.forEach((expected, index) => {
        expect(state.elements[index]!.voltage).toBeCloseTo(expected.voltage, 9);
        if (index !== 3) expect(state.elements[index]!.current).toBeCloseTo(expected.current * (index === 2 ? -1 : 1), 9);
      });
    }
    sim.reset();
  }
  expect(circuit).toEqual(original);
});
