import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import native from "./scope-adaptive-native.json" with { type: "json" };

// Public screenshots of an isolated sine source while a loaded UJT changes
// the global timestep. Scope speed 4 completes a bucket every nominal 20 us.
test.each([
  [33, "0 V"], [34, "0 V"], [35, "0 V"], [36, "2.94 V"],
  [37, "2.94 V"], [38, "2.94 V"], [39, "2.94 V"], [40, "4.76 V"],
  [41, "4.76 V"], [42, "4.76 V"], [43, "4.76 V"], [44, "5 V"]
] as const)("adaptive scope completed maximum at step %s is %s", (steps, maximum) => {
  const circuit = parseCircuit(native.source), simulation = new CircuitSimulation(circuit);
  for (let i = 0; i < steps; i++) {
    const state = simulation.step();
    expect(state.time).toBeCloseTo(native.frames[i]!.time, 15);
    expect(state.elements[5]!.voltage).toBeCloseTo(native.frames[i]!.v, 12);
  }
  expect(renderCircuit(circuit, simulation.snapshot())).toContain(`max ${maximum}`);
});

test.each([[32, 0], [36, 1], [40, 2], [44, 3], [256, 56]] as const)(
  "adaptive scope retains %s steps in %s completed time buckets", (steps, buckets) => {
    const simulation = new CircuitSimulation(parseCircuit(native.source));
    for (let i = 0; i < steps; i++) simulation.step();
    const scope = simulation.snapshot().scopes![0]!;
    expect(scope.samples.length - (scope.pending ? 1 : 0)).toBe(buckets);
  }
);

test("partial adaptive scope history remains immutable and Reset clears its clock", () => {
  const circuit = parseCircuit(native.source), simulation = new CircuitSimulation(circuit);
  for (let i = 0; i < 32; i++) simulation.step();
  const early = simulation.snapshot(), saved = structuredClone(early);
  expect(early.scopes![0]!.pending).toBe(true);
  expect(early.scopes![0]!.samples).toHaveLength(1);
  for (let i = 0; i < 32; i++) simulation.step();
  expect(early).toEqual(saved);
  simulation.reset();
  for (let i = 0; i < 32; i++) simulation.step();
  expect(simulation.snapshot()).toEqual(saved);
});

test("adaptive scope charges only the retained time bucket against its sample budget", () => {
  const simulation = new CircuitSimulation(parseCircuit(native.source), { maxScopeSamples: 1 });
  for (let i = 0; i < 36; i++) simulation.step();
  expect(simulation.snapshot().scopes![0]!.samples).toHaveLength(1);
  expect(() => simulation.step()).toThrow("scope sample limit");
});

test("an enabled adaptive clock at its maximum preserves fixed-step scope buckets", () => {
  const body = '<R x="320 320 240 320" wf="1" fr="5000" maxv="5"/><r x="320 320 448 320" r="1000"/><g x="448 320 480 320"/><o en="1" sp="4" f="x12" p="0"><p e="1" v="0" sc="5"/></o>';
  const fixed = new CircuitSimulation(parseCircuit(`<cir f="1" ts="5e-6">${body}</cir>`));
  const adaptive = new CircuitSimulation(parseCircuit(`<cir f="65" ts="5e-6">${body}</cir>`));
  for (let i = 0; i < 256; i++) expect(adaptive.step().scopes).toEqual(fixed.step().scopes);
});
