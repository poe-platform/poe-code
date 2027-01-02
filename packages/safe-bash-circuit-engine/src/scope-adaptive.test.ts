import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import native from "./scope-adaptive-native.json" with { type: "json" };

// The native capture supplies the isolated 5 V, 5 kHz sine source and loaded UJT.
// Adaptive error refinement changes accepted steps, but scope speed 4 still
// completes a bucket every nominal 20 us. Sources are evaluated at step start.
test.each([10, 30, 50, 70, 1130])("adaptive scope buckets and maxima follow physical time at %s us", microseconds => {
  const circuit = parseCircuit(native.source), simulation = new CircuitSimulation(circuit);
  const accepted: { start: number; time: number; voltage: number }[] = [];
  let state = simulation.snapshot();
  for (let i = 0; i < 2048 && state.time < microseconds * 1e-6; i++) {
    const start = state.time;
    state = simulation.step();
    const voltage = 5 * Math.sin(2 * Math.PI * 5000 * start);
    expect(state.elements[5]!.voltage).toBeCloseTo(voltage, 12);
    accepted.push({ start, time: state.time, voltage });
  }
  expect(state.time).toBeGreaterThanOrEqual(microseconds * 1e-6);
  expect(state.time).toBeLessThan((microseconds + 5) * 1e-6);
  const scope = state.scopes![0]!;
  const completed = scope.pending ? scope.samples.slice(0, -1) : scope.samples;
  expect(completed).toHaveLength(Math.floor(microseconds / 20));
  expect(scope.pending).toBe(true);
  for (const [index, sample] of completed.entries()) {
    // A completed bucket ends at the first accepted interval crossing its
    // scheduled boundary, within one nominal step (including clock roundoff).
    expect(sample.time).toBeGreaterThanOrEqual((index + 1) * 20e-6 - 1e-15);
    expect(sample.time).toBeLessThanOrEqual((index + 1) * 20e-6 + circuit.timeStep + 1e-15);
    expect(sample.start).toBe(completed[index - 1]?.time ?? 0);
    const measurements = accepted.filter(point => point.start >= sample.start && point.time <= sample.time);
    expect(measurements.at(-1)!.start).toBeLessThanOrEqual((index + 1) * 20e-6 + 1e-15);
    expect(sample.minimum[0]).toBeCloseTo(Math.min(...measurements.map(point => point.voltage)), 12);
    expect(sample.maximum[0]).toBeCloseTo(Math.max(...measurements.map(point => point.voltage)), 12);
    expect(sample.values[0]).toBeCloseTo(measurements.at(-1)!.voltage, 12);
  }
  const completedTime = completed.at(-1)?.time ?? 0;
  const maximum = Math.max(0, ...accepted.filter(point => point.time <= completedTime).map(point => point.voltage));
  expect(renderCircuit(circuit, state)).toContain(`max ${Number(maximum.toPrecision(3))} V`);
  if (microseconds < 50) {
    // The rising sine's unfinished bucket has a larger value, which must not
    // leak into the completed-only label.
    expect(scope.samples.at(-1)!.maximum[0]).toBeGreaterThan(maximum);
  }
});

test("partial adaptive scope history remains immutable and Reset clears its clock", () => {
  const circuit = parseCircuit(native.source), simulation = new CircuitSimulation(circuit);
  const early = simulation.advance(10e-6), saved = structuredClone(early);
  expect(early.scopes![0]!.pending).toBe(true);
  expect(early.scopes![0]!.samples).toHaveLength(1);
  simulation.advance(60e-6);
  expect(early).toEqual(saved);
  simulation.reset();
  expect(simulation.advance(10e-6)).toEqual(saved);
});

test("adaptive scope charges only the retained time bucket against its sample budget", () => {
  const simulation = new CircuitSimulation(parseCircuit(native.source), { maxScopeSamples: 1 });
  let state = simulation.snapshot(), steps = 0;
  while (state.time < 20e-6 && steps < 2048) {
    state = simulation.step();
    steps++;
    expect(state.scopes![0]!.samples).toHaveLength(1);
  }
  expect(steps).toBeGreaterThan(4);
  expect(state.time).toBeGreaterThanOrEqual(20e-6);
  expect(state.time).toBeLessThan(25e-6);
  expect(state.scopes![0]!.pending).toBeUndefined();
  expect(() => simulation.step()).toThrow("scope sample limit");
});

test("an enabled adaptive clock at its maximum preserves fixed-step scope buckets", () => {
  const body = '<R x="320 320 240 320" wf="1" fr="5000" maxv="5"/><r x="320 320 448 320" r="1000"/><g x="448 320 480 320"/><o en="1" sp="4" f="x12" p="0"><p e="1" v="0" sc="5"/></o>';
  const fixed = new CircuitSimulation(parseCircuit(`<cir f="1" ts="5e-6">${body}</cir>`));
  const adaptive = new CircuitSimulation(parseCircuit(`<cir f="65" ts="5e-6">${body}</cir>`));
  for (let i = 0; i < 256; i++) expect(adaptive.step().scopes).toEqual(fixed.step().scopes);
});
