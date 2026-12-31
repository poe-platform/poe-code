import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

test.each(["mux", "dmux"])("%s selects each loaded channel using LSB-first selectors", tag => {
  for (const bits of [1, 2, 3]) for (let selected = 0; selected < 2 ** bits; selected++) {
    const channels = 2 ** bits, width = (bits + 2) * 32;
    let source = `<cir><${tag} x="160 128 240 128" se="${bits}"/>`;
    for (let pin = 0; pin < (tag === "mux" ? channels : 1); pin++)
      source += `<R x="160 ${128 + pin * 32} 128 ${128 + pin * 32}" maxv="${tag === "mux" && pin !== selected ? 0 : 5}"/>`;
    for (let pin = 0; pin < bits; pin++) {
      const x = 160 + (pin + (tag === "mux" ? 2 : 1)) * 32, y = 128 + (channels + 1) * 32;
      source += `<R x="${x} ${y} ${x} ${y + 32}" maxv="${selected & (1 << pin) ? 5 : 0}"/>`;
    }
    for (let pin = 0; pin < (tag === "mux" ? 1 : channels); pin++)
      source += `<r x="${160 + width} ${128 + pin * 32} ${192 + width} ${128 + pin * 32}" r="1000"/><g x="${192 + width} ${128 + pin * 32} ${224 + width} ${128 + pin * 32}"/>`;
    const circuit = parseCircuit(source + '</cir>'), sim = new CircuitSimulation(circuit);
    for (let run = 0; run < 2; run++) {
      const first = sim.step().elements[0]!, state = sim.step().elements[0]!;
      expect(state.current).toBe(0);
      for (let pin = 0; pin < (tag === "mux" ? 1 : channels); pin++) {
        const index = tag === "mux" ? channels + bits : pin, voltage = tag === "mux" || pin === selected ? 5 : 0;
        expect(first.voltages[index]).toBe(0);
        expect(state.voltages[index]).toBe(voltage);
        expect(state.currents[index]).toBeCloseTo(-voltage / 1000, 12);
      }
      expect(state.currents.slice(channels, channels + bits)).toEqual(Array(bits).fill(0));
      sim.reset();
    }
  }
});

test.each(["mux", "dmux"])("%s samples data and selector thresholds strictly above 2.5 V", tag => {
  for (const voltage of [2.5, 2.50001]) for (const selector of [0, voltage]) {
    const x = tag === "mux" ? 224 : 192;
    const source = `<cir><${tag} x="160 128 240 128" se="1"/><R x="160 128 128 128" maxv="${voltage}"/><R x="160 160 128 160" maxv="0"/><R x="${x} 224 ${x} 256" maxv="${selector}"/></cir>`;
    const sim = new CircuitSimulation(parseCircuit(source)); sim.step();
    const state = sim.step().elements[0]!, high = voltage > 2.5 ? 5 : 0;
    expect(tag === "mux" ? [state.voltages.at(-1)] : state.voltages.slice(0, 2)).toEqual(tag === "mux"
      ? [selector > 2.5 ? 0 : high] : [selector > 2.5 ? 0 : high, selector > 2.5 ? high : 0]);
  }
});

test.each([0, 1, 1024, 2048, 3072])("multiplexer terminals preserve layout at flags %s", flags => {
  const spacing = flags & 1 ? 16 : 32;
  for (const [tag, type] of [["mux", "184"], ["dmux", "185"]]) for (const bits of [1, 2, 3]) {
    const channels = 2 ** bits, width = bits + 2;
    const points = [...Array.from({ length: channels }, (_, pin) => [tag === "mux" ? 0 : width, pin]),
      ...Array.from({ length: bits }, (_, pin) => [pin + (tag === "mux" ? 2 : 1), channels + 1]), [tag === "mux" ? width : 0, 0]];
    const expected = points.map(([x, y]) => [160 + (flags & 1024 ? width - x! : x!) * spacing, 128 + (flags & 2048 ? channels - y! : y!) * spacing]);
    for (const source of [`${type} 160 128 240 128 ${flags} ${bits}`, `<cir><${tag} x="160 128 240 128" f="${flags}" se="${bits}"/></cir>`])
      expect(elementPins(parseCircuit(source).elements[0]!)).toEqual(expected);
  }
});

test("demultiplexer inactive-high mode keeps the selected output equal to its input", () => {
  for (const input of [0, 5]) {
    const sim = new CircuitSimulation(parseCircuit(`<cir><dmux x="160 128 240 128" f="16" se="2"/><R x="160 128 128 128" maxv="${input}"/></cir>`));
    expect(sim.step().elements[0]!.voltages.slice(0, 4)).toEqual([0, 0, 0, 0]);
    expect(sim.step().elements[0]!.voltages.slice(0, 4)).toEqual([input, 5, 5, 5]);
  }
});

test("multiplexer rendering labels terminals without inline styles and respects budgets", () => {
  const circuit = parseCircuit('<cir><mux x="160 128 240 128" se="2"/></cir>'), state = new CircuitSimulation(circuit).step();
  const svg = renderCircuit(circuit, state);
  for (const label of ['I0', 'I3', 'S0', 'S1', 'Q']) expect(svg).toContain(`>${label}</text>`);
  expect(svg).not.toContain('style=');
  expect(() => renderCircuit(circuit, state, { limits: { maxOutputBytes: 100 } })).toThrow('output byte');
  expect(() => new CircuitSimulation(parseCircuit('<cir><dmux x="0 0 80 0" se="3"/></cir>'), { maxMatrixSize: 16 })).toThrow('matrix size');
});

test.each(['<mux x="0 0 80 0" se="0"/>', '<mux x="0 0 80 0" se="9"/>', '<mux x="0 0 80 0" im="1"/>', '<dmux x="0 0 80 0" f="32"/>'])("unsupported multiplexer modes fail explicitly: %s", element => {
  expect(() => parseCircuit(`<cir>${element}</cir>`)).toThrow('multiplexer');
});
