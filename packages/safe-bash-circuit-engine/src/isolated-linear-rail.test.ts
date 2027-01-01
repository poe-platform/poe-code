import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import fixtures from "./isolated-linear-rail.json" with { type: "json" };

// The live reference retains every original terminal voltage when the unrelated
// DC rail is added. A linear source must not change another circuit's damping.
for (const [name, fixture] of Object.entries(fixtures)) {
  test.each([100, 1000])(`${name} ignores an isolated %s V rail`, voltage => {
    const baseline = new CircuitSimulation(parseCircuit(fixture.source));
    const extended = new CircuitSimulation(parseCircuit(`${fixture.source}\nR 1000 1000 1000 1032 0 0 40 ${voltage} 0 0 0.5`));
    for (let step = 0; step < fixture.steps; step++) {
      const expected = baseline.step(), actual = extended.step();
      expect(actual.elements.slice(0, expected.elements.length).map(e => e.voltages))
        .toEqual(expected.elements.map(e => e.voltages));
    }
  });
}

test("a disconnected RC load cannot change log-converter startup", () => {
  const source = fixtures.logconvert.source;
  const baseline = new CircuitSimulation(parseCircuit(source));
  const extended = new CircuitSimulation(parseCircuit(`${source}
R 1000 1000 1000 968 0 0 40 1000 0 0 0.5
r 1000 1000 1064 1000 0 1000
c 1064 1000 1064 1064 0 0.000001 0
g 1064 1064 1064 1096 0`));
  for (let step = 0; step < 32; step++) {
    const expected = baseline.step(), actual = extended.step();
    expect(actual.elements.slice(0, expected.elements.length).map(e => e.voltages))
      .toEqual(expected.elements.map(e => e.voltages));
  }
});

test("nonlinear topology analysis respects the construction work budget", () => {
  expect(() => new CircuitSimulation(parseCircuit(fixtures.logconvert.source), { maxWork: 1 }))
    .toThrow("circuit work limit exceeded");
});
