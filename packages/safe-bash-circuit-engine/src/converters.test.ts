import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

test.each(Array.from({ length: 16 }, (_, value) => value))("DAC converts code %s with a loaded output and no reference current", value => {
  const inputs = Array.from({ length: 4 }, (_, pin) => `<R x="160 ${128 + pin * 32} 128 ${128 + pin * 32}" maxv="${value & (8 >> pin) ? 5 : 0}"/>`).join('');
  const sim = new CircuitSimulation(parseCircuit(`<cir><DAC x="160 128 240 128" bi="4"/>${inputs}<R x="256 224 288 224" maxv="5"/><r x="256 128 320 128" r="1000"/><g x="320 128 352 128"/></cir>`));
  for (let run = 0; run < 2; run++) {
    expect(sim.step().elements[0]!.voltages[4]).toBe(0);
    const state = sim.step(), dac = state.elements[0]!;
    expect(dac.voltages[4]).toBeCloseTo(value * 5 / 15, 12);
    expect(dac.currents[4]).toBeCloseTo(-value * 5 / 15000, 12);
    expect(dac.current).toBe(0);
    expect(dac.currents.slice(0, 4)).toEqual([0, 0, 0, 0]);
    expect(dac.currents[5]).toBe(0);
    expect(state.elements[5]!.current).toBe(0);
    sim.reset();
  }
});

test.each([
  [-1, 5, 0], [0, 5, 0], [.1, 5, 0], [1 / 3, 5, 1], [1, 5, 3], [2.5, 5, 7], [4.999, 5, 14], [5, 5, 15], [6, 5, 15],
  [-1, 0, 0], [0, 0, 0], [.1, 0, 15], [-1, -5, 3], [1, -5, 0]
])("ADC input %s V with %s V reference produces code %s", (input, reference, value) => {
  const loads = Array.from({ length: 4 }, (_, pin) => `<r x="256 ${128 + pin * 32} 304 ${128 + pin * 32}" r="1000"/><g x="304 ${128 + pin * 32} 336 ${128 + pin * 32}"/>`).join('');
  const sim = new CircuitSimulation(parseCircuit(`<cir><ADC x="160 128 240 128" bi="4"/><R x="160 128 128 128" maxv="${input}"/><R x="160 224 128 224" maxv="${reference}"/>${loads}</cir>`));
  for (let run = 0; run < 2; run++) {
    expect(sim.step().elements[0]!.voltages.slice(0, 4)).toEqual([0, 0, 0, 0]);
    const adc = sim.step().elements[0]!;
    for (let pin = 0; pin < 4; pin++) {
      const voltage = value & (1 << pin) ? 5 : 0;
      expect(adc.voltages[pin]).toBe(voltage);
      expect(adc.currents[pin]).toBeCloseTo(-voltage / 1000, 12);
    }
    expect(adc.currents.slice(4)).toEqual([0, 0]);
    expect(adc.current).toBe(0);
    sim.reset();
  }
});

test.each([2.5, 2.50001])("DAC digital input threshold is strict at %s V", input => {
  for (const reference of [0, 3.3, -5]) {
    const sim = new CircuitSimulation(parseCircuit(`<cir><DAC x="160 128 240 128" bi="4"/><R x="160 224 128 224" maxv="${input}"/><R x="256 224 288 224" maxv="${reference}"/></cir>`));
    sim.step();
    expect(sim.step().elements[0]!.voltages[4]).toBeCloseTo(input > 2.5 ? reference / 15 : 0, 12);
  }
});

test.each([0, 1, 1024, 2048, 3072])("converter pins preserve mirrored LSB-first order at flags %s", flags => {
  const spacing = flags & 1 ? 16 : 32;
  for (const bits of [1, 2, 4, 8]) for (const [tag, type] of [["ADC", "167"], ["DAC", "166"]]) {
    const height = Math.max(2, bits) - 1, dac = tag === "DAC";
    const points = [...Array.from({ length: bits }, (_, pin) => [dac ? 0 : 3, bits - 1 - pin]), [dac ? 3 : 0, 0], [dac ? 3 : 0, height]];
    const expected = points.map(([x, y]) => [160 + (flags & 1024 ? 3 - x! : x!) * spacing, 128 + (flags & 2048 ? height - y! : y!) * spacing]);
    for (const source of [`${type} 160 128 240 128 ${flags} ${bits}`, `<cir><${tag} x="160 128 240 128" f="${flags}" bi="${bits}"/></cir>`])
      expect(elementPins(parseCircuit(source).elements[0]!)).toEqual(expected);
  }
});

test.each([8, 16])("%s-bit converters preserve their full resolution", bits => {
  const height = 128 + (bits - 1) * 32;
  const dac = new CircuitSimulation(parseCircuit(`<cir><DAC x="160 128 240 128" bi="${bits}"/><R x="160 128 128 128" maxv="5"/><R x="256 ${height} 288 ${height}" maxv="5"/></cir>`));
  dac.step(); expect(dac.step().elements[0]!.voltages[bits]).toBeCloseTo(5 * 2 ** (bits - 1) / (2 ** bits - 1), 12);
  const adc = new CircuitSimulation(parseCircuit(`<cir><ADC x="160 128 240 128" bi="${bits}"/><R x="160 128 128 128" maxv="2.5"/><R x="160 ${height} 128 ${height}" maxv="5"/></cir>`));
  adc.step(); expect(adc.step().elements[0]!.voltages.slice(0, bits)).toEqual([...Array(bits - 1).fill(5), 0]);
});

test("converters render terminal labels and account for all output branches", () => {
  const circuit = parseCircuit('<cir><ADC x="160 128 240 128"/></cir>'), state = new CircuitSimulation(circuit).step();
  const svg = renderCircuit(circuit, state);
  for (const label of ['In', 'V+', 'D0', 'D3']) expect(svg).toContain(`>${label}</text>`);
  expect(svg).not.toContain('style=');
  expect(() => new CircuitSimulation(circuit, { maxMatrixSize: 9 })).toThrow('matrix size');
  expect(() => renderCircuit(circuit, state, { limits: { maxOutputBytes: 100 } })).toThrow('output byte');
});

test.each(['<ADC x="0 0 80 0" bi="0"/>', '<DAC x="0 0 80 0" bi="32"/>', '<ADC x="0 0 80 0" f="16"/>'])("unsupported converter modes fail explicitly: %s", element => {
  expect(() => parseCircuit(`<cir>${element}</cir>`)).toThrow('converter');
});

// ADCs latch once per interval; DACs can propagate during analog iterations.
test.each(['ADC', 'DAC'])("%s sampling with an unrelated saturated amplifier", tag => {
  const converter = tag === 'ADC'
    ? '<ADC x="160 128 256 128" bi="4"/><R x="160 128 128 128" wf="2" fr="10000" maxv="2.5" bias="2.5"/><R x="160 224 128 224" maxv="5"/>'
    : '<DAC x="160 128 256 128" bi="4"/><R x="160 128 128 128" wf="2" fr="10000" maxv="2.5" bias="2.5"/><R x="256 224 288 224" maxv="5"/>';
  const sim = new CircuitSimulation(parseCircuit(`<cir>${converter}<a x="500 208 600 208"/><R x="500 224 460 224" maxv="1"/><g x="500 192 460 192"/></cir>`));
  for (let run = 0; run < 2; run++) {
    let previousInput = 0;
    for (let step = 0; step < 50; step++) {
      const state = sim.step();
      if (tag === 'ADC') expect(state.elements[0]!.voltages.slice(0, 4)).toEqual(Array(4).fill(previousInput > 2.5 ? 5 : 0));
      else expect(state.elements[0]!.voltages[4]).toBeCloseTo((step === 0 || previousInput > 2.5) ? 8 * 5 / 15 : 0, 12);
      previousInput = state.elements[1]!.voltages[0]!;
    }
    sim.reset();
  }
});
