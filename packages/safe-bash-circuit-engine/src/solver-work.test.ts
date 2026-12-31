import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

function loads(count: number): string {
  return Array.from({ length: count }, (_, i) => {
    const x = i * 80;
    return `R ${x} 0 ${x} -32 0 0 40 5 0\nr ${x} 0 ${x} 64 0 1000\ng ${x} 64 ${x} 96 0`;
  }).join("\n");
}

test("independent loads do not consume dense elimination work", () => {
  const sim = new CircuitSimulation(parseCircuit(loads(24)), { maxWork: 1_000_000 });
  for (let i = 0; i < 100; i++) {
    const state = sim.step();
    expect(state.elements[1]!.current).toBeCloseTo(.005, 12);
    expect(state.elements.at(-2)!.current).toBeCloseTo(.005, 12);
  }
});

test("work remains cumulative and reset restores the budget", () => {
  const sim = new CircuitSimulation(parseCircuit(loads(24)), { maxWork: 20_000 });
  const first = sim.step();
  expect(() => { for (let i = 0; i < 100; i++) sim.step(); }).toThrow("work limit");
  sim.reset();
  expect(sim.step()).toEqual(first);
});

test("nonzero elimination rows remain bounded", () => {
  const records = Array.from({ length: 24 }, (_, i) => {
    const x = i * 80;
    return `i ${x} 64 ${x} 0 0 .001\nr ${x} 0 ${x} 64 0 1000\ng ${x} 64 ${x} 96 0`;
  });
  const bare = records.join("\n");
  for (let i = 0; i < 24; i++) for (let j = i + 1; j < 24; j++) records.push(`r ${i * 80} 0 ${j * 80} 0 0 1000`);
  expect(() => new CircuitSimulation(parseCircuit(bare), { maxWork: 6000 }).step()).not.toThrow();
  expect(() => new CircuitSimulation(parseCircuit(records.join("\n")), { maxWork: 6000 }).step()).toThrow("work limit");
});
