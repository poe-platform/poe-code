import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

const source = `<cir f="64" ts=".002">
  <RelayCoil x="320 240 416 240" lb="Q1" tp="3"/>
  <R x="320 240 272 240" maxv="5"/><g x="416 240 448 240"/>
  <RelayContact x="320 368 416 368" lb="Q1" ip="0"/>
  <R x="320 368 272 368" maxv="5"/>
  <r x="416 368 416 448" r="100"/><g x="416 448 416 480"/>
  <cv x="0 0 0 96" ex="lastoutput+timestep"/>
  <g x="0 0 32 0"/><r x="0 96 0 0" r="1000"/>
  <cv x="200 0 200 96" ex="lastoutput+timestep"/>
  <g x="200 0 232 0"/><r x="200 96 200 0" r="1000"/>
</cir>`;

test("reset does not preserve relay motion from a step rejected by expression work exhaustion", () => {
  const circuit = parseCircuit(source);
  // Four steps fit; the fifth exhausts work while evaluating expression histories.
  const simulation = new CircuitSimulation(circuit, { maxWork: 10990 });
  const control = new CircuitSimulation(circuit);
  for (let i = 0; i < 4; i++) { simulation.step(); control.step(); }
  const before = simulation.snapshot();
  expect(() => simulation.step()).toThrow("circuit work limit exceeded");
  expect(simulation.snapshot()).toEqual(before);
  simulation.reset(); control.reset();
  const expected = control.step(), actual = simulation.step();
  expect(expected.elements[3]!.relayPosition).toBe(0);
  expect(expected.elements[3]!.current).toBe(0);
  expect(actual).toEqual(expected);
});
