import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Public XML exports and 128-interval measurements: omitted frequency means 60 Hz.
test.each(["R", "v"])("XML %s retains the native default AC frequency", type => {
  const source = `<cir ts=".00001"><${type} x="${type === "R" ? "160 240 160 160" : "160 160 160 240"}" wf="1" maxv="1"/><r x="160 240 240 240" r="1000"/><g x="240 240 280 240"/>${type === "v" ? '<g x="160 160 120 160"/>' : ""}</cir>`;
  const simulation = new CircuitSimulation(parseCircuit(source));
  for (let i = 0; i < 128; i++) simulation.step();
  expect(simulation.snapshot().elements[0]!.voltages[type === "v" ? 1 : 0]).toBeCloseTo(0.46069556263527794, 12);
});

test("an XML variable rail without a saved voltage starts at its native 5 V", () => {
  const simulation = new CircuitSimulation(parseCircuit('<cir ts=".00001"><VarRail x="160 240 160 160"/><r x="160 240 240 240" r="1000"/><g x="240 240 280 240"/></cir>'));
  expect(simulation.step().elements[0]!.voltages[0]).toBe(5);
});

// Native slider controls retain their limits and saved explicit values.
test.each([
  ['maxv="2"', 2],
  ['maxv="10"', 5],
  ['maxv="10" bias="2"', 4.96],
  ['maxv="-1" bias="-5"', -1],
  ['maxv="10" fr="0"', 0],
  ['maxv="10" fr="7"', 7],
] as const)("XML variable rail %s preserves its measured output", (attributes, voltage) => {
  const simulation = new CircuitSimulation(parseCircuit(`<cir ts=".00001"><VarRail x="160 240 160 160" ${attributes}/><r x="160 240 240 240" r="1000"/><g x="240 240 280 240"/></cir>`));
  expect(simulation.step().elements[0]!.voltages[0]).toBe(voltage);
});
