import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

test.each(Array.from({ length: 16 }, (_, address) => address))("ROM address %s preserves loaded output resistance, enable and reset", address => {
  for (const enable of [0, 5]) {
    const inputs = Array.from({ length: 4 }, (_, pin) => `<R x="160 ${160 + pin * 32} 128 ${160 + pin * 32}" maxv="${address & (8 >> pin) ? 5 : 0}"/>`).join('');
    const loads = Array.from({ length: 4 }, (_, pin) => `<r x="256 ${160 + pin * 32} 320 ${160 + pin * 32}" r="1000"/><R x="320 ${160 + pin * 32} 352 ${160 + pin * 32}" maxv="3.3"/>`).join('');
    const sim = new CircuitSimulation(parseCircuit(`<cir><ROM x="160 128 240 128" ab="4" db="4">0: 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15</ROM><R x="160 128 128 128" maxv="${enable}"/>${inputs}${loads}</cir>`));
    for (let run = 0; run < 2; run++) {
      const first = sim.step().elements[0]!;
      first.voltages.slice(5).forEach(v => expect(v).toBeCloseTo(3.3 / 1001, 12));
      const state = sim.step().elements[0]!;
      expect(state.current).toBe(0);
      expect(state.currents.slice(0, 5)).toEqual([0, 0, 0, 0, 0]);
      for (let pin = 0; pin < 4; pin++) {
        const target = address & (8 >> pin) ? 5 : 0;
        const expected = enable ? 3.3 * 1e8 / (1e8 + 1000) : (target * 1000 + 3.3) / 1001;
        expect(state.voltages[pin + 5]).toBeCloseTo(expected, 12);
        expect(state.currents[pin + 5]).toBeCloseTo((3.3 - expected) / 1000, 12);
      }
      sim.reset();
    }
  }
});

test.each([2.499999, 2.5, 2.500001])("ROM enable threshold at %s V differs from address threshold", enable => {
  for (const input of [2.5, 2.500001]) {
    const sim = new CircuitSimulation(parseCircuit(`<cir><ROM x="160 128 240 128" ab="1" db="1">0: 0 1</ROM><R x="160 128 128 128" maxv="${enable}"/><R x="160 160 128 160" maxv="${input}"/><r x="256 160 320 160" r="1000"/><R x="320 160 352 160" maxv="3.3"/></cir>`));
    sim.step();
    expect(sim.step().elements[0]!.voltages[2]).toBeCloseTo(enable >= 2.5 ? 3.3 * 1e8 / (1e8 + 1000) : ((input > 2.5 ? 5 : 0) * 1000 + 3.3) / 1001, 12);
  }
});

test.each([false, true])("ROM output sampling with analog iterations: %s", analog => {
  const extra = analog ? '<a x="500 208 600 208"/><R x="500 224 460 224" maxv="1"/><g x="500 192 460 192"/>' : '';
  const sim = new CircuitSimulation(parseCircuit(`<cir><ROM x="160 128 240 128" ab="1" db="1">0: 0 1</ROM><R x="160 160 128 160" wf="2" fr="10000" maxv="2.5" bias="2.5"/><r x="256 160 320 160" r="1000"/><g x="320 160 352 160"/>${extra}</cir>`));
  let previousInput = 0;
  for (let step = 0; step < 50; step++) {
    const state = sim.step();
    expect(state.elements[0]!.voltages[2]).toBeCloseTo((step === 0 && analog || previousInput > 2.5) ? 5000 / 1001 : 0, 12);
    previousInput = state.elements[1]!.voltages[0]!;
  }
});

test.each([0, 1, 1024, 2048, 3073])("ROM pin layout at flags %s aligns both buses at the bottom", flags => {
  const spacing = flags & 1 ? 16 : 32;
  for (const [ab, db] of [[1, 4], [4, 1], [4, 4], [8, 4]]) {
    const h = Math.max(ab!, db!);
    const pins = [[0, 0], ...Array.from({ length: ab! }, (_, i) => [0, h - ab! + i + 1]), ...Array.from({ length: db! }, (_, i) => [3, h - db! + i + 1])];
    const expected = pins.map(([x, y]) => [160 + (flags & 1024 ? 3 - x! : x!) * spacing, 128 + (flags & 2048 ? h - y! : y!) * spacing]);
    expect(elementPins(parseCircuit(`<cir><ROM x="160 128 240 128" f="${flags}" ab="${ab}" db="${db}"/></cir>`).elements[0]!)).toEqual(expected);
  }
});

test.each([['', 0], ['1 2 3', 0], ['0: 1\n0: 2', 2], ['0: 0x3', 3], ['0: -1', 15], ['0: 65535', 15], ['8: 3', 0]])("ROM sparse memory %s retains address zero value %s", (memory, expected) => {
  const circuit = parseCircuit(`<cir><ROM x="160 128 240 128">${memory}</ROM></cir>`);
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltages.slice(5)).toEqual([3, 2, 1, 0].map(bit => Number(expected) & (1 << bit) ? 5 : 0));
});

test.each([8, 16, 32])("ROM retains signed words at %s data bits", bits => {
  const circuit = parseCircuit(`<cir><ROM x="160 128 240 128" ab="4" db="${bits}">0: -1</ROM></cir>`);
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltages.slice(5)).toEqual(Array(bits).fill(5));
});

test("ROM render labels, bounds and resource limits include every pin", () => {
  const circuit = parseCircuit('<cir><ROM x="160 128 240 128" em="1"/></cir>');
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  for (const label of ['OE', 'A3', 'A0', 'D3', 'D0']) expect(svg).toContain(`>${label}</text>`);
  expect(svg).toContain('text-decoration="overline"');
  expect(svg).not.toContain('style=');
  expect(() => new CircuitSimulation(circuit, { maxMatrixSize: 8 })).toThrow('matrix size');
  expect(() => renderCircuit(circuit, new CircuitSimulation(circuit).step(), { limits: { maxOutputBytes: 100 } })).toThrow('output byte');
});

test.each(['ab="0"', 'db="33"', 'f="16"', 'em="2"'])("invalid ROM attributes fail: %s", attributes => {
  expect(() => parseCircuit(`<cir><ROM x="160 128 240 128" ${attributes}/></cir>`)).toThrow('ROM');
});

test.each(['0: NaN', '-2147483649: 0', '0: 4294967296', '4294967296: 1'])("invalid ROM memory fails: %s", memory => {
  expect(() => parseCircuit(`<cir><ROM x="160 128 240 128">${memory}</ROM></cir>`)).toThrow('ROM');
});
