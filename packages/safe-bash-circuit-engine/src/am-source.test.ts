import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

test.each([
  ["", 1000, 40, 5],
  ['cf="1000" sf="100" mv="2"', 1000, 100, 2],
  ['cf="0" sf="100" mv="2"', 0, 100, 2],
  ['cf="1000" sf="0" mv="2"', 1000, 0, 2],
  ['cf="1000" sf="100" mv="-2"', 1000, 100, -2]
] as const)("AM source %s matches independently measured modulation and load current", (attributes, carrier, signal, amplitude) => {
  const circuit = parseCircuit(`<cir ts=".0001"><AM x="160 128 112 128" ${attributes}/><r x="160 128 160 208" r="1000"/><g x="160 208 160 240"/></cir>`);
  expect(elementPins(circuit.elements[0]!)).toEqual([[160, 128]]);
  const sim = new CircuitSimulation(circuit);
  for (let run = 0; run < 2; run++) {
    for (let step = 0; step < 201; step++) {
      const time = sim.snapshot().time;
      const expected = amplitude / 2 * (1 + Math.sin(2 * Math.PI * signal * time)) * Math.sin(2 * Math.PI * carrier * time);
      const state = sim.step().elements[0]!;
      expect(state.voltages).toHaveLength(1);
      expect(state.voltage).toBeCloseTo(expected, 11);
      expect(state.current).toBeCloseTo(expected / 1000, 13);
      expect(state.currents[0]).toBeCloseTo(-expected / 1000, 13);
    }
    sim.reset();
  }
  expect(renderCircuit(circuit, sim.step())).toContain('>AM</text>');
});

test.each([
  '<cir ts=".0001"><AM x="160 128 112 128" cf="1000" sf="100" mv="2"/></cir>',
  '$ 1 .0001 50 50 5 50\n200 160 128 112 128 0 1000 100 2'
])("AM source retains measured startup samples: %s", source => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (const voltage of [0, .6246925936555862, 1.0702555047848274, 1.1292667365638591])
    expect(sim.step().elements[0]!.voltage).toBeCloseTo(voltage, 13);
});

test.each(['cf="-1"', 'sf="-1"', 'mv="NaN"'])("reject invalid AM parameters %s", attributes => {
  expect(() => parseCircuit(`<cir><AM x="0 0 32 0" ${attributes}/></cir>`)).toThrow();
});

test("AM delivered current animates from the source toward its load", () => {
  const circuit = parseCircuit('<cir ts=".0001"><AM x="160 128 32 128"/><r x="160 128 160 208" r="1000"/><g x="160 208 160 240"/></cir>');
  const sim = new CircuitSimulation(circuit); sim.step();
  const state = sim.step();
  const positions = [1e-6, 2e-6].map(charge => {
    const svg = renderCircuit(circuit, { ...state, elements: state.elements.map((e, i) => i ? e : { ...e, charge }) });
    const source = svg.split('data-kind="am-source"')[1]!.split('data-kind=')[0]!;
    return Number(source.match(/<circle cx="([^"]+)" cy="0" r="2.5"/)![1]);
  });
  expect(positions[1]).toBeLessThan(positions[0]!);
});
