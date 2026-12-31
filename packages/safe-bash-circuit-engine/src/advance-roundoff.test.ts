import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import controls from "./adaptive-timestep.native.json" with { type: "json" };

const feedback = (flags: number, timeStep: number) => parseCircuit(`<cir f="${flags}" ts="${timeStep}">
  <R x="240 240 160 240" maxv="0.05"/>
  <r x="240 240 320 240" r="490000"/>
  <VCCS x="320 240 416 240" ic="1" ex="0"/>
  <w x="416 240 320 240"/>
  <g x="416 272 480 272"/>
</cir>`);

for (const flags of [1, 65]) for (const timeStep of [2e-6, 8e-6, 1 / 131072]) {
  test.each([1, 8, 16, 32, 64, 128, 256])(`advance matches explicit steps with flags=${flags}, dt=${timeStep}, count=%s`, count => {
    const circuit = feedback(flags, timeStep), explicit = new CircuitSimulation(circuit);
    for (let i = 0; i < count; i++) explicit.step();
    for (const maxSteps of [count, count + 1]) {
      const simulation = new CircuitSimulation(circuit, { maxSteps });
      expect(simulation.advance(count * timeStep)).toEqual(explicit.snapshot());
    }
  });

  test(`incremental advances match explicit steps with flags=${flags}, dt=${timeStep}`, () => {
    const circuit = feedback(flags, timeStep), explicit = new CircuitSimulation(circuit);
    const simulation = new CircuitSimulation(circuit, { maxSteps: 1025 });
    expect(simulation.step()).toEqual(explicit.step());
    for (let frame = 0; frame < 8; frame++) {
      for (let i = 0; i < 128; i++) explicit.step();
      expect(simulation.advance(128 * timeStep)).toEqual(explicit.snapshot());
    }
  });

  test.each([[64, 1e-10], [512, 1e-12]])(`advance preserves a short final interval with flags=${flags}, dt=${timeStep}, count=%s, remainder=%s`, (count, remainder) => {
    const circuit = feedback(flags, timeStep), explicit = new CircuitSimulation(circuit);
    for (let i = 0; i < count; i++) explicit.step();
    const expected = explicit.step(timeStep * remainder);
    const simulation = new CircuitSimulation(circuit, { maxSteps: count + 1 });
    const actual = simulation.advance((count + remainder) * timeStep);
    for (const [index, element] of actual.elements.entries()) {
      expect(element.voltages).toEqual(expected.elements[index]!.voltages);
      expect(element.currents).toEqual(expected.elements[index]!.currents);
      expect(element.charge).toBeCloseTo(expected.elements[index]!.charge!, 20);
    }
    expect(Math.abs(actual.time - expected.time)).toBeLessThan(timeStep * 1e-12);
    expect(() => simulation.step()).toThrow("circuit step limit exceeded");
  });

  test(`tiny requested durations still solve with flags=${flags}, dt=${timeStep}`, () => {
    const circuit = feedback(flags, timeStep), explicit = new CircuitSimulation(circuit);
    const simulation = new CircuitSimulation(circuit, { maxSteps: 2 });
    for (let i = 0; i < 2; i++)
      expect(simulation.advance(1e-22)).toEqual(explicit.step(1e-22));
  });
}

test("advance accounts for actual adaptive reductions and subsequent timestep growth", () => {
  const growth = controls.find(row => row.name === "growth")!;
  const circuit = parseCircuit(growth.source), explicit = new CircuitSimulation(circuit);
  const simulation = new CircuitSimulation(circuit, { maxSteps: growth.frames.length });
  for (let start = 0; start < growth.frames.length; start += 64) {
    const before = explicit.snapshot().time;
    for (let i = 0; i < 64; i++) explicit.step();
    const expected = explicit.snapshot(), actual = simulation.advance(expected.time - before);
    expect(actual.elements).toEqual(expected.elements);
    expect(Math.abs(actual.time - expected.time)).toBeLessThan(1e-17);
  }
});
