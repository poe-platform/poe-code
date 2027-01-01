import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Toggling "Show Negative Peak Value" in the public scope dialog exports
// f="x102" from f="x2". f="x12" selects manual scaling instead.
const xml = (flags: string, embedded = false, width = 128) => {
  const scope = `<o en="1" sp="4" f="x${flags}" p="${embedded ? -1 : 0}"><p v="0" sc="5"/></o>`;
  return `<cir f="1" ts=".0009765625"><R x="160 208 128 208" maxv="-5"/><r x="160 208 160 336" r="1000"/><g x="160 336 160 368"/>${embedded ? `<Scope x="320 240 ${320 + width} 320">${scope}</Scope>` : scope}</cir>`;
};
const legacy = (flags: number) => `$ 1 .0009765625\nR 160 208 128 208 0 0 40 -5 0\nr 160 208 160 336 0 1000\ng 160 336 160 368 0\no 1 4 0 ${flags} 5 .005 0 -1`;

for (const theme of ["light", "dark"] as const) {
  test.each([xml("102"), legacy(258)])(`${theme} requested negative peak uses its own display flag: %s`, source => {
    const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
    for (let step = 0; step < 4; step++) sim.step();
    expect(renderCircuit(circuit, sim.snapshot(), { theme })).toContain("min -5 V");
  });
  test.each([xml("12"), legacy(18)])(`${theme} manual scaling does not invent a negative peak label: %s`, source => {
    const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
    for (let step = 0; step < 4; step++) sim.step();
    expect(renderCircuit(circuit, sim.snapshot(), { theme })).not.toContain("min ");
  });
}

test.each(["102", "106"])("embedded scope keeps its requested negative peak with flags %s", flags => {
  const circuit = parseCircuit(xml(flags, true)), sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 4; step++) sim.step();
  const svg = renderCircuit(circuit, sim.snapshot());
  expect(svg).toContain("min -5 V");
  expect(svg.includes("max ")).toBe(flags === "102");
});

test("a narrow embedded plot does not clip an extrema label", () => {
  const circuit = parseCircuit(xml("102", true, 32)), sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 4; step++) sim.step();
  const svg = renderCircuit(circuit, sim.snapshot());
  expect(svg).not.toContain("min ");
  expect(svg).not.toContain("max ");
});
