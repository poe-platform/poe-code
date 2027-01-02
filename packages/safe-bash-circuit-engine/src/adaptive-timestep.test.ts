import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./adaptive-timestep.native.json" with { type: "json" };

// Public API measurements: independent constant-output feedback determines
// iteration/retry thresholds; isolated passive branches reveal retry history.
for (const row of controls.filter(row => !row.name.startsWith("passives-"))) test(`adaptive timestep: ${row.name}`, () => {
  const simulation = new CircuitSimulation(parseCircuit(row.source));
  for (const frame of row.frames) {
    const state = simulation.step();
    expect(Math.abs(state.time - frame.time)).toBeLessThan(1e-14);
    for (const [pin, index] of row.indices.entries()) {
      expect(Math.abs(state.elements[index]!.voltages[0]! - frame.v[pin]!)).toBeLessThan(1e-10);
      if ("i" in frame && frame.i && pin > 0)
        expect(Math.abs(state.elements[index]!.current - frame.i[pin - 1]!)).toBeLessThan(1e-12);
    }
  }
});

// Keep the native captures intact: passives-* records charge/flux loss during
// retries. Physical conservation replaces parity only for these three controls.
// Accepted times can differ because error control now refines reactive steps.
for (const row of controls.filter(row => row.name.startsWith("passives-")))
  test(`adaptive timestep preserves physical history: ${row.name}`, () => {
    const circuit = parseCircuit(row.source), simulation = new CircuitSimulation(circuit);
    let previous = simulation.snapshot();
    for (let step = 0; step < row.frames.length; step++) {
      const state = simulation.step(), dt = state.time - previous.time;
      expect(dt).toBeGreaterThanOrEqual(circuit.minimumTimeStep! * (1 - 1e-10));
      expect(dt).toBeLessThanOrEqual(circuit.timeStep * (1 + 1e-10));
      for (const [i, element] of circuit.elements.entries()) {
        const old = previous.elements[i]!, now = state.elements[i]!;
        const backwardEuler = !!(element.flags & 2);
        if (element.kind === "capacitor") {
          const series = element.params[2] ?? 0;
          const change = now.voltage - series * now.current - (old.voltage - series * old.current);
          const integrated = dt * (backwardEuler ? now.current : (now.current + old.current) / 2) / element.params[0]!;
          expect(Math.abs(change - integrated)).toBeLessThan(1e-11);
        } else if (element.kind === "inductor") {
          const integrated = dt * (backwardEuler ? now.voltage : (now.voltage + old.voltage) / 2) / element.params[0]!;
          expect(Math.abs(now.current - old.current - integrated)).toBeLessThan(1e-12);
        }
      }
      previous = state;
    }
  });

for (const source of [
  '<cir f="65" ts="5e-6" mts="1e-7"><r x="0 0 64 0" r="1000"/></cir>',
  "$ 65 5e-6 1 50 5 50 1e-7\nr 0 0 64 0 0 1000"
]) test(`preserves the imported minimum timestep: ${source.slice(0, 12)}`, () => {
  expect(parseCircuit(source).minimumTimeStep).toBe(1e-7);
});

for (const minimum of ["0", "-1", "NaN", "Infinity"])
  test(`rejects invalid minimum timestep ${minimum}`, () => {
    expect(() => parseCircuit(`<cir f="65" mts="${minimum}"><r x="0 0 64 0" r="1000"/></cir>`)).toThrow(/time step|number/);
  });

const growth = controls.find(row => row.name === "growth")!;
test("Reset restores the initial adaptive clock and feedback history", () => {
  const simulation = new CircuitSimulation(parseCircuit(growth.source));
  for (let i = 0; i < 64; i++) simulation.step();
  simulation.reset();
  for (const frame of growth.frames.slice(0, 16)) {
    const state = simulation.step();
    expect(Math.abs(state.time - frame.time)).toBeLessThan(1e-15);
    expect(Math.abs(state.elements[2]!.voltages[0]! - frame.v[0]!)).toBeLessThan(1e-12);
  }
});

test("advance completes the requested duration through adaptive steps", () => {
  const simulation = new CircuitSimulation(parseCircuit(growth.source));
  const frame = growth.frames[2]!;
  const first = simulation.step();
  const state = simulation.advance(frame.time - first.time);
  expect(Math.abs(state.time - frame.time)).toBeLessThan(1e-20);
  expect(Math.abs(state.elements[2]!.voltages[0]! - frame.v[0]!)).toBeLessThan(1e-12);
});

test("failed retries do not consume completed-step slots", () => {
  const simulation = new CircuitSimulation(parseCircuit(growth.source), { maxSteps: 1 });
  expect(simulation.step().time).toBe(growth.frames[0]!.time);
  expect(() => simulation.step()).toThrow("circuit step limit exceeded");
});

test("failed retry work remains charged and leaves the visible state unchanged", () => {
  const simulation = new CircuitSimulation(parseCircuit(growth.source), { maxWork: 2000 });
  const before = simulation.snapshot();
  expect(() => simulation.step()).toThrow("circuit work limit exceeded");
  expect(simulation.snapshot()).toEqual(before);
  expect(() => simulation.step()).toThrow("circuit work limit exceeded");
});

test("adaptive retries respect an explicitly smaller iteration limit", () => {
  const simulation = new CircuitSimulation(parseCircuit(growth.source), { maxIterations: 2 });
  expect(() => simulation.step()).toThrow("circuit did not converge within the iteration limit");
  expect(simulation.snapshot().time).toBe(0);
});

test("a short advance remainder does not shrink the next automatic timestep", () => {
  const simulation = new CircuitSimulation(parseCircuit('<cir f="65" ts="5e-6"><R x="0 0 64 0" maxv="1"/></cir>'));
  const partial = simulation.advance(1e-12);
  const next = simulation.step();
  expect(next.time - partial.time).toBe(5e-6);
});
