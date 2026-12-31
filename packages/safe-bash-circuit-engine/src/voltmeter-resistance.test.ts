import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit, CircuitSimulation, renderCircuit } from "./index.js";

test.each([
  {
    "name": "meter-null-false",
    "source": "<cir><R x=\"160 160 128 160\" maxv=\"5\"/><r x=\"160 160 320 160\" r=\"1000\"/><p x=\"320 160 320 288\" f=\"3\"  lb=\"sense\"/><g x=\"320 288 320 320\"/></cir>",
    "volts": [
      5,
      0
    ],
    "current": 0
  },
  {
    "name": "meter-null-true",
    "source": "<cir><R x=\"160 160 128 160\" maxv=\"5\"/><r x=\"160 160 320 160\" r=\"1000\"/><p x=\"320 288 320 160\" f=\"3\"  lb=\"sense\"/><g x=\"320 288 320 320\"/></cir>",
    "volts": [
      0,
      5
    ],
    "current": 0
  },
  {
    "name": "meter-0-false",
    "source": "<cir><R x=\"160 160 128 160\" maxv=\"5\"/><r x=\"160 160 320 160\" r=\"1000\"/><p x=\"320 160 320 288\" f=\"3\" re=\"0\" lb=\"sense\"/><g x=\"320 288 320 320\"/></cir>",
    "volts": [
      5,
      0
    ],
    "current": 0
  },
  {
    "name": "meter-0-true",
    "source": "<cir><R x=\"160 160 128 160\" maxv=\"5\"/><r x=\"160 160 320 160\" r=\"1000\"/><p x=\"320 288 320 160\" f=\"3\" re=\"0\" lb=\"sense\"/><g x=\"320 288 320 320\"/></cir>",
    "volts": [
      0,
      5
    ],
    "current": 0
  },
  {
    "name": "meter-1000-false",
    "source": "<cir><R x=\"160 160 128 160\" maxv=\"5\"/><r x=\"160 160 320 160\" r=\"1000\"/><p x=\"320 160 320 288\" f=\"3\" re=\"1000\" lb=\"sense\"/><g x=\"320 288 320 320\"/></cir>",
    "volts": [
      2.5,
      0
    ],
    "current": 0.0025
  },
  {
    "name": "meter-1000-true",
    "source": "<cir><R x=\"160 160 128 160\" maxv=\"5\"/><r x=\"160 160 320 160\" r=\"1000\"/><p x=\"320 288 320 160\" f=\"3\" re=\"1000\" lb=\"sense\"/><g x=\"320 288 320 320\"/></cir>",
    "volts": [
      0,
      2.5
    ],
    "current": -0.0025
  },
  {
    "name": "meter-10000000-false",
    "source": "<cir><R x=\"160 160 128 160\" maxv=\"5\"/><r x=\"160 160 320 160\" r=\"1000\"/><p x=\"320 160 320 288\" f=\"3\" re=\"10000000\" lb=\"sense\"/><g x=\"320 288 320 320\"/></cir>",
    "volts": [
      4.999500049995,
      0
    ],
    "current": 4.999500049995e-07
  },
  {
    "name": "meter-10000000-true",
    "source": "<cir><R x=\"160 160 128 160\" maxv=\"5\"/><r x=\"160 160 320 160\" r=\"1000\"/><p x=\"320 288 320 160\" f=\"3\" re=\"10000000\" lb=\"sense\"/><g x=\"320 288 320 320\"/></cir>",
    "volts": [
      0,
      4.999500049995
    ],
    "current": -4.999500049995e-07
  }
])('voltmeter loading and label: $name', ({source,volts,current}) => {
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  expect(circuit.elements[2]!.label).toBe('sense');
  for (let step = 0; step < 16; step++) {
    const state = simulation.step(), meter = state.elements[2]!;
    for (const [pin, voltage] of volts.entries()) expect(meter.voltages[pin]).toBeCloseTo(voltage, 12);
    expect(meter.current).toBeCloseTo(current, 14);
    expect(meter.currents[0]).toBeCloseTo(current, 14);
    expect(meter.currents[1]).toBeCloseTo(-current, 14);
  }
  expect(renderCircuit(circuit, simulation.snapshot())).toContain('sense');
});

test.each([0, 1, 2, 3])("voltmeter label remains visible with flags %i", flags => {
  const circuit = parseCircuit(`<cir><R x="160 160 128 160" maxv="5"/><r x="160 160 320 160" r="1000"/><p x="320 160 320 288" f="${flags}" re="1000" lb="sense"/><g x="320 288 320 320"/></cir>`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  expect(svg).toContain(flags & 1 ? '>sense 2.5 V<' : '>sense<');
});

test("loaded probe animation stays on its short visible lead", () => {
  const circuit = parseCircuit('<cir><R x="160 160 128 160" maxv="5"/><r x="160 160 320 160" r="1000"/><p x="320 160 320 288" f="0" re="1000" lb="sense"/><g x="320 288 320 320"/></cir>');
  const simulation = new CircuitSimulation(circuit), state = simulation.advance(.005);
  const svg = parseXml(renderCircuit(circuit, state));
  const body = svg.children.find(node => node.name === 'g')!;
  const meter = body.children.find(node => node.attributes.some(a => a.name === 'data-element' && a.value === '2'))!;
  const drawing = meter.children.find(node => node.name === 'g')!;
  const dot = drawing.children.find(node => node.name === 'circle' && node.attributes.some(a => a.name === 'r' && a.value === '2.5'))!;
  expect(Number(dot.attributes.find(a => a.name === 'cx')!.value)).toBeLessThanOrEqual(16);
});
