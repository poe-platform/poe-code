import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Gate, source and drain loaded by independent rails in the live simulator.
for (const xml of [false, true]) test.each([
  [0, 0, 2, null, null, 0.0075, 0, -0.0075, 0.0075],
  [0, 0, 5, null, null, 0.01000001, 0, -0.01000001, 0.01000001],
  [0, -2, 2, null, null, 0.0025, -1.7143528192808883e-07, -0.002499828564718071, 0.0024999999999999996],
  [0, -4, 2, null, null, 2e-08, -1.7143528192808883e-07, 1.5143528192808883e-07, 2e-08],
  [0, -5, 2, null, null, 2e-08, -1.7143528192808883e-07, 1.5143528192808883e-07, 2e-08],
  [0, -3, 2, null, null, 0.0006250100000000001, -1.7143528192808883e-07, -0.0006248385647180714, 0.0006250099999999997],
  [0, 0, -0.2, null, null, -0.001025, 0, 0.0010250000000000003, -0.0010250000000000003],
  [0, 0, -2, null, null, -0.0125, 0, 0.0125, -0.0125],
  [1, 0, -2, null, null, -0.0075, 0, 0.0075, -0.0075],
  [1, 0, -5, null, null, -0.01000001, 0, 0.01000001, -0.01000001],
  [1, 2, -2, null, null, -0.0025, 1.7143528192808883e-07, 0.002499828564718071, -0.0024999999999999996],
  [0, 0.1, 2, null, null, 0.007749999999999999, 1.013353835299757e-06, -0.007751013353835299, 0.007749999999999999],
  [0, 0.5, 2, null, null, 0.00875, 0.0027025697392811555, -0.011452569739281158, 0.00875],
  [0, 0.6, 2, null, null, 0.009, 0.018678470990547008, -0.02767847099054701, 0.009],
  [0, 1, 2, null, null, 0.01, 42.60972271946146, -42.61972271946156, 0.01],
  [0, -1, 2, -2, 0.005, 0.00250001, -1.7143528123833883e-07, -0.0024998385647187612, 0.0025000099999999996],
  [8, -2, 2, null, null, 0.0025, -1.7143528192808883e-07, -0.002499828564718071, 0.0024999999999999996],
  [9, 2, -2, null, null, -0.0025, 1.7143528192808883e-07, 0.002499828564718071, -0.0024999999999999996]
])(`JFET currents match live ${xml ? "XML" : "text"} imports: flags=%s gate=%s drain=%s`, (flags, gate, drain, threshold, beta, current, gateCurrent, sourceCurrent, drainCurrent) => {
  const sy = flags! & 8 ? 224 : 256, dy = flags! & 8 ? 256 : 224;
  const source = xml
    ? `<cir><j x="240 240 320 240" f="${flags}"${threshold === null ? ' mo="default-jfet"' : ` vt="${threshold}" be="${beta}"`}/><R x="240 240 200 240" maxv="${gate}"/><R x="320 ${sy} 360 ${sy}" maxv="0"/><R x="320 ${dy} 360 ${dy}" maxv="${drain}"/></cir>`
    : `j 240 240 320 240 ${flags}${threshold === null ? "" : ` ${threshold} ${beta}`}\nR 240 240 200 240 0 0 40 ${gate}\nR 320 ${sy} 360 ${sy} 0 0 40 0\nR 320 ${dy} 360 ${dy} 0 0 40 ${drain}`;
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  sim.step(); sim.step();
  const state = sim.step(), fet = state.elements[0]!;
  fet.voltages.forEach((v, i) => expect(v).toBeCloseTo([gate, 0, drain][i]!, 10));
  expect(fet.current).toBeCloseTo(current!, 10);
  const currents = [gateCurrent!, sourceCurrent!, drainCurrent!];
  fet.currents.forEach((v, i) => expect(v).toBeCloseTo(currents[i]!, 9));
  state.elements.slice(1).forEach((rail, i) => expect(rail.current).toBeCloseTo(-currents[i]!, 9));
  const svg = renderCircuit(circuit, state);
  expect(svg).toContain(`<title>${flags! & 1 ? "P-JFET" : "N-JFET"}:`);
  expect(svg).not.toContain('style=');
});

test("JFET defaults, reflected terminals and XML model precedence", () => {
  const circuit = parseCircuit('j 240 240 320 240 8');
  expect(circuit.elements[0]!.params).toEqual([-4, .00125]);
  expect(elementPins(circuit.elements[0]!)).toEqual([[240, 240], [320, 224], [320, 256]]);
  const xml = parseCircuit('<cir><j x="240 240 320 240" mo="default-jfet" vt="-2" be=".02"/></cir>');
  expect(xml.elements[0]!.params).toEqual([-4, .00125]);
  expect(() => parseCircuit('<cir><j x="0 0 80 0" mo="custom"/></cir>')).toThrow("model");
  expect(() => parseCircuit('j 0 0 80 0 0 -4 0')).toThrow("beta");
});
