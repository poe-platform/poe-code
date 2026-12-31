import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each([0, 1])("fuse reset matches thermal and electrical behavior with symbol flags %s", flags => {
  for (const dt of [.001, .01]) for (const load of [1, 10]) for (const drive of [0, 1, 3, -3])
    for (const savedHeat of [0, .01, .03]) for (const savedBlown of [false, true]) {
      const circuit = parseCircuit(`<cir ts="${dt}">
        <Fuse x="128 80 224 80" f="${flags}" re=".25" i2=".02" he="${savedHeat}" bl="${savedBlown}"/>
        <R x="128 80 80 80" maxv="${drive}"/>
        <r x="224 80 224 112" r="${load}"/>
        <g x="224 112 224 128"/>
      </cir>`);
      const original = structuredClone(circuit), simulation = new CircuitSimulation(circuit);
      let heat = savedHeat, blown = savedBlown, current = 0;
      // FuseElm clears heat/blown on Reset but keeps the preceding current.
      // Ohm's law and the thermal recurrence independently predict each frame.
      for (let run = 0; run < 3; run++) {
        expect(simulation.snapshot().elements[0]).toMatchObject({ fuseHeat: heat, fuseBlown: blown });
        expect(simulation.snapshot().elements[0]!.current).toBeCloseTo(current, 12);
        expect(renderCircuit(circuit, simulation.snapshot()).includes('data-fuse-link="true"')).toBe(!blown);
        for (let frame = 0; frame < 32; frame++) {
          heat = Math.max(0, heat + dt * (current ** 2 - .02 / 3));
          blown ||= heat > .02;
          current = drive / (load + (blown ? 1e9 : .25));
          const state = simulation.step(dt), fuse = state.elements[0]!, resistor = state.elements[2]!;
          expect(fuse.fuseHeat).toBeCloseTo(heat, 12);
          expect(fuse.fuseBlown).toBe(blown);
          expect(fuse.current).toBeCloseTo(current, 12);
          expect(resistor.current).toBeCloseTo(current, 12);
          expect(fuse.voltages[0]).toBeCloseTo(drive, 12);
          expect(fuse.voltages[1]).toBeCloseTo(current * load, 12);
          expect(resistor.voltages[0]).toBeCloseTo(current * load, 12);
        }
        simulation.reset();
        heat = 0; blown = false;
      }
      expect(circuit).toEqual(original);
      expect(new CircuitSimulation(circuit).snapshot().elements[0]).toMatchObject({
        fuseHeat: savedHeat, fuseBlown: savedBlown, current: 0
      });
    }
});

test("reset restores an imported blown fuse before any step", () => {
  const circuit = parseCircuit('<cir><Fuse x="0 0 96 0" he=".01" bl="true"/></cir>');
  const simulation = new CircuitSimulation(circuit);
  simulation.reset();
  expect(simulation.snapshot().elements[0]).toMatchObject({ fuseHeat: 0, fuseBlown: false, current: 0 });
  expect(renderCircuit(circuit, simulation.snapshot())).toContain('data-fuse-link="true"');
});

test("first post-reset heating retains the preceding load current and trip timing", () => {
  const simulation = new CircuitSimulation(parseCircuit(`<cir ts=".001">
    <Fuse x="128 80 224 80" re=".25" i2=".02"/>
    <R x="128 80 80 80" maxv="1"/>
    <r x="224 80 224 112" r="1"/>
    <g x="224 112 224 128"/>
  </cir>`));
  for (let frame = 0; frame < 32; frame++) simulation.step();
  expect(simulation.snapshot().elements[0]!.current).toBeCloseTo(.8, 12);
  simulation.reset();
  expect(simulation.step().elements[0]!.fuseHeat).toBeCloseTo(.0006333333333333331, 15);
  for (let frame = 1; frame < 31; frame++) expect(simulation.step().elements[0]!.fuseBlown).toBe(false);
  expect(simulation.step().elements[0]!.fuseBlown).toBe(true);
});
