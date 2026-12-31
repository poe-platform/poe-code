import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";

// Public API voltage probes locate each contact independently of our geometry.
const contacts = [
  [0], [-16, 16], [-16, 0, 16], [-16, 0, 16, 32],
  [-32, -16, 0, 16, 32], [-32, -16, 0, 16, 32, 48],
  [-48, -32, -16, 0, 16, 32, 48, 64],
  [-112, -96, -80, -64, -48, -32, -16, 0, 16, 32, 48, 64, 80, 96, 112, 128]
];
for (const offsets of contacts) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
  test(`${offsets.length}-throw switch matches public pins and loaded contacts in ${dx},${dy}`, () => {
    const point = (along: number, across: number) => [320 + dx! * along - dy! * across, 320 + dy! * along + dx! * across];
    const end = point(96, 0);
    for (let position = 0; position < offsets.length; position++) {
      const source = `<cir><S x="320 320 ${end.join(" ")}" p="${position}" th="${offsets.length}"/><R x="320 320 240 240" maxv="5"/>` +
        offsets.map(offset => { const pin = point(96, offset), ground = point(128, offset); return `<r x="${pin.join(" ")} ${ground.join(" ")}" r="1000"/><g x="${ground.join(" ")} ${point(144, offset).join(" ")}"/>`; }).join("") + '</cir>';
      const circuit = parseCircuit(source), state = new CircuitSimulation(circuit).step();
      expect(elementPins(circuit.elements[0]!)).toEqual([[320, 320], ...offsets.map(offset => point(96, offset))]);
      expect(state.elements[0]!.voltages).toEqual([5, ...offsets.map((_, pin) => pin === position ? 5 : 0)]);
      expect(state.elements[0]!.current).toBeCloseTo(.005, 12);
    }
  });
}
for (const offsets of contacts) test(`${offsets.length}-throw drawing reaches measured contacts`, () => {
  const circuit = parseCircuit(`<cir><S x="0 0 96 0" th="${offsets.length}"/></cir>`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).step());
  for (const offset of offsets) expect(svg).toContain(`d="M66 ${offset}H96"`);
});
