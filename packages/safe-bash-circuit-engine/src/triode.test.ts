import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";
import { scopeMeasurement } from "./scope-measurement.js";

// Independently measured public simulator controls, without implementation access.
test.each([
  {"grid": -8, "plate": 500, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 -8 0 0 .5\nR 368 208 368 160 0 0 40 500 0 0 .5\ng 352 272 352 320 0", "volts": [500, -8, 0], "current": 5e-06},
  {"grid": -2, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 -2 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, -2, 0], "current": 1e-06},
  {"grid": -1, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 -1 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, -1, 0], "current": 3.0367827547289178e-05},
  {"grid": 0, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 0 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, 0, 0], "current": 0.0016397085621923232},
  {"grid": 0.001, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 0.001 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, 0.001, 0], "current": 0.0016419964873731537},
  {"grid": 0.01, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 0.01 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, 0.01, 0], "current": 0.0016626355963866959},
  {"grid": 0.1, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 0.1 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, 0.1, 0], "current": 0.001890353079081062},
  {"grid": 1, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 1 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, 1, 0], "current": 0.004563121623007344},
  {"grid": 2, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 2 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, 2, 0], "current": 0.008264109890158007},
  {"grid": 0, "plate": 0, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 0 0 0 .5\nR 368 208 368 160 0 0 40 0 0 0 .5\ng 352 272 352 320 0", "volts": [0, 0, 0], "current": 0},
  {"grid": 1, "plate": 0, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 1 0 0 .5\nR 368 208 368 160 0 0 40 0 0 0 .5\ng 352 272 352 320 0", "volts": [0, 1, 0], "current": 0.0016372549019607844},
  {"grid": 0, "plate": -100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 680\nR 304 240 256 240 0 0 40 0 0 0 .5\nR 368 208 368 160 0 0 40 -100 0 0 .5\ng 352 272 352 320 0", "volts": [-100, 0, 0], "current": -1e-06},
  {"grid": -2, "plate": 500, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 93 1360\nR 304 240 256 240 0 0 40 -2 0 0 .5\nR 368 208 368 160 0 0 40 500 0 0 .5\ng 352 272 352 320 0", "volts": [500, -2, 0], "current": 0.004561746430660236},
  {"grid": 0, "plate": 100, "source": "$ 1 .000005 10 50 5 50\n173 304 240 368 240 0 50 1000\nR 304 240 256 240 0 0 40 0 0 0 .5\nR 368 208 368 160 0 0 40 100 0 0 .5\ng 352 272 352 320 0", "volts": [100, 0, 0], "current": 0.0028284271247461905}
])("triode at grid $grid V and plate $plate V", ({ source, volts, current }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  const state = sim.step().elements[0]!;
  expect(state.voltages).toEqual(volts);
  expect(state.current).toBeCloseTo(current, 12);
  expect(state.currents.reduce((sum, value) => sum + value, 0)).toBeCloseTo(0, 14);
  expect(state.currents[2]).toBeCloseTo(-current, 12);
  expect(scopeMeasurement(sim.circuit.elements[0]!, state, 0).value).toBeCloseTo(volts[0]! - volts[2]!, 12);
  sim.reset();
  expect(sim.step().elements[0]).toEqual(state);
});

test.each([
  {"name": "loaded-negative", "source": "<cir><Triode x=\"304 240 368 240\" mu=\"93\" kg=\"1360\"/><R x=\"224 240 176 240\" maxv=\"-1\"/><r x=\"224 240 304 240\" r=\"10000\"/><R x=\"368 112 368 64\" maxv=\"160\"/><r x=\"368 112 368 208\" r=\"100000\"/><g x=\"352 272 352 320\"/></cir>", "volts": [136.48379835970397, -0.9999000099990001, 0], "current": 0.00023516201640301428},
  {"name": "loaded-zero", "source": "<cir><Triode x=\"304 240 368 240\" mu=\"93\" kg=\"1360\"/><R x=\"224 240 176 240\" maxv=\"0\"/><r x=\"224 240 304 240\" r=\"10000\"/><R x=\"368 112 368 64\" maxv=\"160\"/><r x=\"368 112 368 208\" r=\"100000\"/><g x=\"352 272 352 320\"/></cir>", "volts": [89.99982198601803, 0, 0], "current": 0.0007000017801398198},
  {"name": "loaded-positive", "source": "<cir><Triode x=\"304 240 368 240\" mu=\"93\" kg=\"1360\"/><R x=\"224 240 176 240\" maxv=\"1\"/><r x=\"224 240 304 240\" r=\"10000\"/><R x=\"368 112 368 64\" maxv=\"160\"/><r x=\"368 112 368 208\" r=\"100000\"/><g x=\"352 272 352 320\"/></cir>", "volts": [70.86070755241367, 0.3749999999999999, 0], "current": 0.0009538929244758671}
])("loaded triode $name preserves grid leakage and startup", ({ source, volts, current }) => {
  const state = new CircuitSimulation(parseCircuit(source)).step().elements[0]!;
  state.voltages.forEach((voltage, pin) => expect(voltage).toBeCloseTo(volts[pin]!, 8));
  expect(state.current).toBeCloseTo(current, 12);
});

test.each([
  {"dx": 96, "dy": 0, "flags": 0, "pins": [[336, 208], [240, 240], [320, 272]]},
  {"dx": 96, "dy": 0, "flags": 1, "pins": [[336, 272], [240, 240], [320, 208]]},
  {"dx": 96, "dy": 0, "flags": 2, "pins": [[336, 208], [240, 240], [320, 272]]},
  {"dx": 96, "dy": 0, "flags": 3, "pins": [[336, 272], [240, 240], [320, 208]]},
  {"dx": 96, "dy": 0, "flags": 4, "pins": [[336, 208], [240, 240], [320, 272]]},
  {"dx": 96, "dy": 0, "flags": 8, "pins": [[336, 208], [240, 240], [320, 272]]},
  {"dx": -96, "dy": 0, "flags": 0, "pins": [[144, 272], [240, 240], [160, 208]]},
  {"dx": -96, "dy": 0, "flags": 1, "pins": [[144, 208], [240, 240], [160, 272]]},
  {"dx": -96, "dy": 0, "flags": 2, "pins": [[144, 208], [240, 240], [160, 272]]},
  {"dx": -96, "dy": 0, "flags": 3, "pins": [[144, 272], [240, 240], [160, 208]]},
  {"dx": -96, "dy": 0, "flags": 4, "pins": [[144, 272], [240, 240], [160, 208]]},
  {"dx": -96, "dy": 0, "flags": 8, "pins": [[144, 272], [240, 240], [160, 208]]},
  {"dx": 0, "dy": 96, "flags": 0, "pins": [[272, 336], [240, 240], [208, 320]]},
  {"dx": 0, "dy": 96, "flags": 1, "pins": [[208, 336], [240, 240], [272, 320]]},
  {"dx": 0, "dy": 96, "flags": 2, "pins": [[272, 336], [240, 240], [208, 320]]},
  {"dx": 0, "dy": 96, "flags": 3, "pins": [[208, 336], [240, 240], [272, 320]]},
  {"dx": 0, "dy": 96, "flags": 4, "pins": [[272, 336], [240, 240], [208, 320]]},
  {"dx": 0, "dy": 96, "flags": 8, "pins": [[272, 336], [240, 240], [208, 320]]},
  {"dx": 0, "dy": -96, "flags": 0, "pins": [[208, 144], [240, 240], [272, 160]]},
  {"dx": 0, "dy": -96, "flags": 1, "pins": [[272, 144], [240, 240], [208, 160]]},
  {"dx": 0, "dy": -96, "flags": 2, "pins": [[272, 144], [240, 240], [208, 160]]},
  {"dx": 0, "dy": -96, "flags": 3, "pins": [[208, 144], [240, 240], [272, 160]]},
  {"dx": 0, "dy": -96, "flags": 4, "pins": [[208, 144], [240, 240], [272, 160]]},
  {"dx": 0, "dy": -96, "flags": 8, "pins": [[208, 144], [240, 240], [272, 160]]}
])("triode terminals at $dx,$dy with flags $flags", ({ dx, dy, flags, pins }) => {
  const circuit = parseCircuit(`173 240 240 ${240 + dx} ${240 + dy} ${flags} 93 680`);
  expect(elementPins(circuit.elements[0]!)).toEqual(pins);
});

test("XML triode defaults and electrode rendering", () => {
  const circuit = parseCircuit('<cir><Triode x="240 240 336 240"/></cir>');
  expect(circuit.elements[0]!.params).toEqual([93, 680]);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain('data-kind="triode"');
  expect(svg).toContain('data-triode-grid="true"');
});

test.each(["0 680", "-1 680", "93 0", "93 -1"])("rejects invalid triode coefficients %s", params => {
  expect(() => parseCircuit(`173 0 0 64 0 0 ${params}`)).toThrow("triode coefficients must be positive");
});
