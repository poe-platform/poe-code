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

test("scope traces stay at zero until completed buckets while snapshots retain partial measurements", () => {
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  for (let i = 0; i < 3; i++) simulation.step();
  const partial = simulation.snapshot();
  expect(partial.scopes![0]!.samples[0]!.values[0]).toBeCloseTo(.31395259764656686, 12);
  const trace = (svg: string): string | undefined => {
    const queue = [parseXml(svg)];
    while (queue.length) {
      const node = queue.pop()!;
      if (node.attributes.some(a => a.name === "data-scope-trace")) return node.attributes.find(a => a.name === "d")!.value;
      queue.push(...node.children);
    }
  };
  expect(trace(renderCircuit(circuit, partial))).toBe("M0 55H362");
  const completed = trace(renderCircuit(circuit, simulation.step()));
  expect(completed).toBeDefined();
  expect(completed).not.toBe("M0 55H362");
  expect(trace(renderCircuit(circuit, simulation.step()))).toBe(completed);
  expect(trace(renderCircuit(circuit, partial))).toBe("M0 55H362");
});

test.each([[.0001, 41], [.0005, 8]])("short intervals %s complete the nominal time bucket at step %s", (timeStep, steps) => {
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  for (let i = 1; i < steps; i++) simulation.step(timeStep);
  expect(renderCircuit(circuit, simulation.snapshot())).toContain('data-scope-trace="0" d="M0 55H362"');
  const completed = renderCircuit(circuit, simulation.step(timeStep));
  expect(completed).toContain('data-scope-trace');
  expect(completed).not.toContain('data-scope-trace="0" d="M0 55H362"');
});
