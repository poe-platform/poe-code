import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Live public-API measurements: the meter imposes zero volts and reports
// conventional current entering its first terminal.
test.each([-5, 0, 5])("ammeter preserves the imposed current at %s V in both formats", voltage => {
  for (const source of [
    `<cir><R x="80 128 32 128" maxv="${voltage}"/><r x="80 128 160 128" r="1000"/><Ammeter x="160 128 240 128"/><g x="240 128 240 160"/></cir>`,
    `R 80 128 32 128 0 0 40 ${voltage}\nr 80 128 160 128 0 1000\n370 160 128 240 128 1 0\ng 240 128 240 160 0`
  ]) {
    const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
    expect(elementPins(circuit.elements[2]!)).toEqual([[160, 128], [240, 128]]);
    for (let run = 0; run < 2; run++) {
      const s = sim.step();
      expect(s.elements[2]!.voltage).toBe(0);
      expect(s.elements[2]!.current).toBeCloseTo(voltage / 1000, 12);
      expect(s.elements[2]!.currents).toEqual([voltage / 1000, -voltage / 1000]);
      expect(s.elements[0]!.current).toBeCloseTo(-voltage / 1000, 12);
      sim.reset();
    }
  }
});

test("unchanged public Wheatstone bridge has a balanced zero-current meter", () => {
  const circuit = parseCircuit(`$ 1 0.000005 1.0312258501325766 50 5 50
v 432 496 432 208 0 0 40 5 0 0 0.5
w 576 208 576 272 0
w 576 400 576 496 0
w 576 496 432 496 0
r 512 336 576 272 0 200
r 576 272 640 336 0 400
r 512 336 576 400 0 100
r 576 400 640 336 0 200
w 432 208 576 208 0
370 512 336 640 336 1 0`);
  const s = new CircuitSimulation(circuit).step();
  expect(s.elements[9]!.voltages).toEqual([5 / 3, 5 / 3]);
  expect(s.elements[9]!.current).toBeCloseTo(0, 12);
  expect(s.elements[0]!.current).toBeCloseTo(.025, 12);
  expect(renderCircuit(circuit, s)).toContain('>0 A</text>');
});

test.each([0, 1, 2, 3])("ammeter flag %s selects the measured arrow/circle without hiding its label", flags => {
  const circuit = parseCircuit(`<cir f="16"><Ammeter x="0 0 80 0" f="${flags}" lb="sense &amp; load"/></cir>`);
  const state = new CircuitSimulation(circuit).snapshot();
  const svg = renderCircuit(circuit, { ...state, elements: [{ ...state.elements[0]!, current: -.005 }] });
  expect(svg).toContain('>sense &amp; load -5 mA</text>');
  expect(svg.includes('>A</text>')).toBe(Boolean(flags & 2));
  expect(svg.includes('>+</text>')).toBe(Boolean(flags & 2));
});

test("XML ammeters default to the circle and retain their expression identifier", () => {
  const element = parseCircuit('<cir><Ammeter x="0 0 80 0" lb="a"/></cir>').elements[0]!;
  expect(element.flags).toBe(3);
  expect(element.label).toBe("a");
});

test("unsupported ammeter statistics fail explicitly", () => {
  expect(() => parseCircuit('370 0 0 80 0 1 1')).toThrow("measurement");
  expect(() => parseCircuit('<cir><Ammeter x="0 0 80 0" me="1"/></cir>')).toThrow("measurement");
});

test("ammeter voltage constraint counts against the matrix limit", () => {
  expect(() => new CircuitSimulation(parseCircuit('370 0 0 80 0 1 0'), { maxMatrixSize: 2 })).toThrow("matrix size");
});

// Live imports discard stored charge across a pure short, including an ammeter.
test.each(["w", "370"])("a capacitor shorted by %s starts discharged", type => {
  const circuit = parseCircuit(`c 0 0 80 0 0 .000001 10\n${type} 0 0 80 0 0 0\ng 80 0 80 32 0`);
  const sim = new CircuitSimulation(circuit);
  for (let run = 0; run < 2; run++) {
    const state = sim.step();
    expect(state.elements[0]!.current).toBe(0);
    expect(state.elements[1]!.current).toBeCloseTo(0, 12);
    sim.reset();
  }
});

test("a shorted capacitor with series resistance retains its stored charge", () => {
  const circuit = parseCircuit('<cir><c x="80 128 160 128" c="1e-6" vd="10" sr="2"/><Ammeter x="80 128 160 128"/><g x="160 128 160 160"/></cir>');
  const sim = new CircuitSimulation(circuit);
  for (const current of [2.2222222222222223, -.24691358024691373, .027434842249657098, -.0030483158055174563]) {
    const state = sim.step();
    expect(state.elements[1]!.current).toBeCloseTo(current, 12);
    expect(state.elements[0]!.current).toBeCloseTo(-current, 12);
  }
});
