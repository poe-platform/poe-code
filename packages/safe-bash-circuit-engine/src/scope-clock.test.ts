import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import native from "./scope-clock-native.json" with { type: "json" };

// Independent public canvas labels identify completed samples. The 5 us clock
// crosses some floating-point boundaries one solve later than a step counter.
test.each(native)("scope clock follows measured boundaries at $dt s / $speed, flags $flags", ({ source, frames }) => {
  const simulation = new CircuitSimulation(parseCircuit(source));
  const times: number[] = [0];
  let steps = 0;
  for (const frame of frames) {
    while (steps < frame.step) {
      times.push(simulation.step().time);
      steps++;
    }
    const history = simulation.snapshot().scopes![0]!;
    const completed = history.pending ? history.samples.at(-2) : history.samples.at(-1);
    expect(completed?.time ?? 0, `last completed sample at step ${steps}`).toBe(times[frame.completed]);
  }
});

test("reset restarts the fixed scope clock without changing retained snapshots", () => {
  const simulation = new CircuitSimulation(parseCircuit(native[0]!.source));
  for (let step = 0; step < 512; step++) simulation.step();
  const before = simulation.snapshot(), saved = structuredClone(before);
  simulation.reset();
  for (let step = 0; step < 512; step++) simulation.step();
  expect(simulation.snapshot().scopes).toEqual(saved.scopes);
  expect(before).toEqual(saved);
});
