import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

test.each([0, 1])("unlinked relay contact resets closed from saved position %s", position => {
  for (const flags of [0, 2, 4, 6]) for (const load of [100, 1000]) for (const label of ["Q1", "unlinked"]) {
    const circuit = parseCircuit(`<cir ts=".001">
      <RelayContact x="128 80 224 80" f="${flags}" lb="${label}" ip="${position}" ron=".25" roff="1000000"/>
      <R x="128 80 80 80" maxv="3.3"/>
      <r x="224 80 224 112" r="${load}"/>
      <g x="224 112 224 128"/>
    </cir>`);
    const original = structuredClone(circuit), simulation = new CircuitSimulation(circuit);
    for (const closed of [position === 0, true, true]) {
      const before = renderCircuit(circuit, simulation.snapshot());
      for (let step = 0; step < 32; step++) {
        const state = simulation.step(), contact = state.elements[0]!;
        const resistance = closed ? .25 : 1e6;
        expect(contact.voltages[1]).toBeCloseTo(3.3 * load / (load + resistance), 10);
        expect(contact.current).toBeCloseTo(closed ? 3.3 / (load + resistance) : 0, 10);
        expect(contact.relayPosition).toBe(closed ? 1 : 0);
        if (step === 0) expect(renderCircuit(circuit, state)).toContain(`data-relay-closed="${closed}"`);
      }
      expect(before).toContain(`data-relay-closed="${closed}"`);
      simulation.reset();
    }
    expect(circuit).toEqual(original);
    // Reset belongs to the simulation, not the imported circuit shared with a new run.
    expect(renderCircuit(circuit, new CircuitSimulation(circuit).step())).toContain(`data-relay-closed="${position === 0}"`);
  }
});

test("reset closes an imported open contact before the first step", () => {
  const circuit = parseCircuit('<cir><RelayContact x="0 0 96 0" ip="1" lb="Q1"/></cir>');
  const simulation = new CircuitSimulation(circuit);
  simulation.reset();
  expect(renderCircuit(circuit, simulation.snapshot())).toContain('data-relay-closed="true"');
  expect(simulation.step().elements[0]!.relayPosition).toBe(1);
});
