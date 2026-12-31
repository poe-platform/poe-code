import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Public sine-source measurements, with four integration steps per scope bucket.
const source = '<cir f="1" ts=".001"><R x="320 240 240 240" wf="1" fr="5" maxv="5"/><r x="320 240 448 240" r="1000"/><g x="448 240 496 240"/><o en="1" sp="4" f="x12" p="0"><p e="1" v="0" sc="5"/></o></cir>';

for (const [steps, maximum] of [[1, "0 V"], [3, "0 V"], [4, "471 mV"], [5, "471 mV"], [7, "471 mV"], [8, "1.09 V"], [9, "1.09 V"], [15, "1.69 V"], [16, "2.27 V"]] as const) {
  test(`scope maximum waits for a complete bucket at step ${steps}`, () => {
    const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
    for (let i = 0; i < steps; i++) simulation.step();
    expect(renderCircuit(circuit, simulation.snapshot())).toContain(`max ${maximum}`);
  });
}

test("scope traces wait for completed buckets while snapshots retain partial measurements", () => {
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  for (let i = 0; i < 3; i++) simulation.step();
  const partial = simulation.snapshot();
  expect(partial.scopes![0]!.samples[0]!.values[0]).toBeCloseTo(.31395259764656686, 12);
  expect(renderCircuit(circuit, partial)).not.toContain('data-scope-trace');
  const trace = (svg: string): string | undefined => {
    const queue = [parseXml(svg)];
    while (queue.length) {
      const node = queue.pop()!;
      if (node.attributes.some(a => a.name === "data-scope-trace")) return node.attributes.find(a => a.name === "d")!.value;
      queue.push(...node.children);
    }
  };
  const completed = trace(renderCircuit(circuit, simulation.step()));
  expect(completed).toBeDefined();
  expect(trace(renderCircuit(circuit, simulation.step()))).toBe(completed);
  expect(renderCircuit(circuit, partial)).not.toContain('data-scope-trace');
});

test.each([.0001, .0005])("bucket completion counts steps independently of interval %s", timeStep => {
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  simulation.step(timeStep);
  const partial = simulation.step(timeStep);
  expect(renderCircuit(circuit, partial)).not.toContain('data-scope-trace');
  simulation.step(timeStep);
  expect(renderCircuit(circuit, simulation.step(timeStep))).toContain('data-scope-trace');
});
