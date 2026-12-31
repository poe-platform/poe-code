import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

const pins = [[160, 128], [240, 128], [160, 192], [240, 192]] as const;
const groundedCurrents = [
  [-.00020833333333333343, .00011458333333333337],
  [.0002222222222222223, -.00007638888888888894],
  [.00020833333333333337, -.00005208333333333338],
  [.00019444444444444451, -.00005902777777777782]
] as const;

// Live imports retain c0/c1 until analysis. Grounding any winding terminal
// clears both histories, but a zero-volt rail is still a voltage-source node.
test.each([0, 1, 2, 3])("transformer terminal %s distinguishes ground from a zero-volt rail", pin => {
  for (const kind of ["ground", "wire-ground", "zero-rail"]) {
    const source = ['T 160 128 240 192 2 .2 2 .003 -.004 .8', ...pins.map(([x, y], i) => {
      if (i === pin && kind === "ground") return `g ${x} ${y} ${x} ${y + 16} 0`;
      if (i === pin && kind === "wire-ground") return `w ${x} ${y} ${x - 16} ${y + 16} 0\ng ${x - 16} ${y + 16} ${x - 16} ${y + 32} 0`;
      return `R ${x} ${y} ${x - 32} ${y} 0 0 40 ${i === pin ? 0 : [5, 3, 1, -2][i]}`;
    })].join('\n');
    const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
    expect(circuit.elements[0]!.params.slice(2, 4)).toEqual([.003, -.004]);
    for (let run = 0; run < 2; run++) {
      const currents = sim.step().elements[0]!.currents;
      const [a, b] = groundedCurrents[pin]!;
      expect(currents[0]).toBeCloseTo(a + (kind === "zero-rail" && run === 0 ? .003 : 0), 12);
      expect(currents[1]).toBeCloseTo(b - (kind === "zero-rail" && run === 0 ? .004 : 0), 12);
      expect(currents[2]).toBeCloseTo(-currents[0]!, 12);
      expect(currents[3]).toBeCloseTo(-currents[1]!, 12);
      sim.reset();
    }
  }
});

test.each([0, 2, 4])("transformer fallback ground resets both histories with flags %s", flags => {
  const circuit = parseCircuit(`T 160 128 240 192 ${flags} .2 2 .003 -.004 .8\nv 160 192 160 128 0 0 40 5\nr 240 128 240 192 0 1000`);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.currents[0]).toBeCloseTo(flags === 2 ? .000343430034129693 : .00017265490533562827, 12);
  expect(state.elements[0]!.currents[1]).toBeCloseTo(flags === 2 ? -.0001365187713310581 : -.00006884681583476767, 12);
});
