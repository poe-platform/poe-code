import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./opamp-startup-rail-native.json" with { type: "json" };

// Public API measurements use five reproducible browser-random seeds. Some
// boundary crossings take an extra interval; compare whole observed paths,
// never a mixture of values selected independently from different runs.
test.each(controls)("positive-feedback startup: $name", ({ source, trajectories }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  const actual = trajectories[0]!.map(() => simulation.step().elements[0]!.voltages[2]!);
  const gap = Math.min(...trajectories.map(path => Math.max(...path.map((v, i) => Math.abs(v - actual[i]!)))));
  expect(gap).toBeLessThan(1e-8);
});

test.each(controls.filter(({ name }) => name.includes("feedback 0.5, bias 0")
  || name.includes("feedback 0.5, bias -1") || name.includes("feedback 0.5, bias 1")))(
  "reset restores rail startup: $name", ({ source }) => {
    const simulation = new CircuitSimulation(parseCircuit(source));
    const first = Array.from({ length: 4 }, () => simulation.step());
    simulation.reset();
    expect(Array.from({ length: 4 }, () => simulation.step())).toEqual(first);
  }
);
