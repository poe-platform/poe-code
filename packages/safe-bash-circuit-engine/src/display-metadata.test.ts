import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Measured public API controls: inherited bi does not change decimal-display pins.
const cases = [
  {
    "attributes": "",
    "volts": [
      5,
      0,
      5,
      0
    ]
  },
  {
    "attributes": "bi=\"2\"",
    "volts": [
      5,
      0,
      5,
      0
    ]
  },
  {
    "attributes": "bc=\"2\"",
    "volts": [
      5,
      0
    ]
  },
  {
    "attributes": "bi=\"2\" bc=\"4\"",
    "volts": [
      5,
      0,
      5,
      0
    ]
  },
  {
    "attributes": "bi=\"4\" bc=\"2\"",
    "volts": [
      5,
      0
    ]
  },
  {
    "attributes": "bi=\"8\" bc=\"4\"",
    "volts": [
      5,
      0,
      5,
      0
    ]
  },
  {
    "attributes": "bi=\"0\" bc=\"4\"",
    "volts": [
      5,
      0,
      5,
      0
    ]
  },
  {
    "attributes": "bi=\"40\" bc=\"4\"",
    "volts": [
      5,
      0,
      5,
      0
    ]
  }
];

test.each(cases)("decimal-display inherited metadata: $attributes", ({ attributes, volts }) => {
  const rails = Array.from({ length: 8 }, (_, bit) =>
    `<R x="224 ${160 + 32 * bit} 192 ${160 + 32 * bit}" maxv="${bit % 2 ? 5 : 0}"/>`).join("");
  const circuit = parseCircuit(`<cir><dd x="224 160 320 160" ${attributes}/>${rails}</cir>`);
  const simulation = new CircuitSimulation(circuit);
  expect(elementPins(circuit.elements[0]!)).toEqual(
    Array.from({ length: volts.length }, (_, bit) => [224, 160 + 32 * (volts.length - 1 - bit)]));
  expect(simulation.step().elements[0]!.voltages).toEqual(volts);
  const baseline = new CircuitSimulation(parseCircuit(`<cir><dd x="224 160 320 160" bc="${volts.length}"/>${rails}</cir>`));
  expect(renderCircuit(circuit, simulation.snapshot())).toEqual(renderCircuit(baseline.circuit, baseline.step()));
});
