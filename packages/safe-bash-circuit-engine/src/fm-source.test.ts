import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Independent live measurements of FM phase integration, including legacy imports.
test.each([
  {"name":"default","source":"<cir ts=\".0001\"><FM x=\"160 128 112 128\" /><r x=\"160 128 160 208\" r=\"1000\"/><g x=\"160 208 160 240\"/></cir>","samples":[[1,0],[2,2.422592960346957],[3,4.246826172809824],[4,4.995184025866203],[11,-4.419029399614492],[101,1.682687402414076],[201,-1.2534060505399247]]},
  {"name":"custom","source":"<cir ts=\".0001\"><FM x=\"160 128 112 128\" cf=\"1000\" sf=\"100\" mv=\"2\" dv=\"200\"/><r x=\"160 128 160 208\" r=\"1000\"/><g x=\"160 208 160 240\"/></cir>","samples":[[1,0],[2,1.188300856918718],[3,1.9161907104182034],[4,1.8708431887305625],[11,0.8132777048042369],[101,-1.3279627963340744e-13],[201,-1.004557004457319e-12]]},
  {"name":"zero-signal","source":"<cir ts=\".0001\"><FM x=\"160 128 112 128\" cf=\"1000\" sf=\"0\" mv=\"2\" dv=\"200\"/><r x=\"160 128 160 208\" r=\"1000\"/><g x=\"160 208 160 240\"/></cir>","samples":[[1,0],[2,1.1755705045849463],[3,1.902113032590307],[4,1.902113032590307],[11,4.83921179854181e-15],[101,8.03665410946226e-14],[201,-1.2603523893309551e-12]]},
  {"name":"zero-carrier","source":"<cir ts=\".0001\"><FM x=\"160 128 112 128\" cf=\"0\" sf=\"100\" mv=\"2\" dv=\"200\"/><r x=\"160 128 160 208\" r=\"1000\"/><g x=\"160 208 160 240\"/></cir>","samples":[[1,0],[2,0.01578081503648921],[3,0.0472762522596616],[4,0.09433969766598786],[11,0.8132777048042349],[101,-3.3169377256373355e-15],[201,-7.336789949513922e-15]]},
  {"name":"negative-deviation","source":"<cir ts=\".0001\"><FM x=\"160 128 112 128\" cf=\"1000\" sf=\"100\" mv=\"2\" dv=\"-200\"/><r x=\"160 128 160 208\" r=\"1000\"/><g x=\"160 208 160 240\"/></cir>","samples":[[1,0],[2,1.162766961819503],[3,1.8869723796610187],[4,1.9291483283765318],[11,-0.8132777048042329],[101,-1.3279627963340744e-13],[201,-8.90870166735703e-13]]},
  {"name":"zero-deviation","source":"<cir ts=\".0001\"><FM x=\"160 128 112 128\" cf=\"1000\" sf=\"100\" mv=\"2\" dv=\"0\"/><r x=\"160 128 160 208\" r=\"1000\"/><g x=\"160 208 160 240\"/></cir>","samples":[[1,0],[2,1.1755705045849463],[3,1.902113032590307],[4,1.902113032590307],[11,4.83921179854181e-15],[101,8.03665410946226e-14],[201,-1.2603523893309551e-12]]},
  {"name":"legacy","source":"$ 1 .0001 50 50 5 50\n201 160 128 112 128 0 1000 100 2 200\nr 160 128 160 208 0 1000\ng 160 208 160 240 0","samples":[[1,0],[2,1.188300856918718],[3,1.9161907104182034],[4,1.8708431887305625],[11,0.8132777048042369],[101,-1.3279627963340744e-13],[201,-1.004557004457319e-12]]}
])("FM source $name preserves phase, loading and reset", ({ source, samples }) => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  for (let run = 0; run < 2; run++) {
    let step = 0;
    for (const [target, voltage] of samples) {
      while (step < target!) { sim.step(); step++; }
      const state = sim.snapshot().elements[0]!;
      expect(state.voltage).toBeCloseTo(voltage!, 10);
      expect(state.current).toBeCloseTo(voltage! / 1000, 12);
      expect(state.currents[0]).toBeCloseTo(-voltage! / 1000, 12);
    }
    sim.reset();
  }
  expect(renderCircuit(circuit, sim.step())).toContain('>FM</text>');
});

test.each(['cf="-1"', 'sf="-1"', 'dv="NaN"'])("reject invalid FM parameters %s", attributes => {
  expect(() => parseCircuit(`<cir><FM x="0 0 32 0" ${attributes}/></cir>`)).toThrow();
});

test("FM phase advances once per interval through nonlinear iterations", () => {
  const sim = new CircuitSimulation(parseCircuit('<cir ts=".0001"><FM x="160 128 112 128" cf="1000" sf="100" mv="2" dv="200"/><r x="160 128 240 128" r="1000"/><d x="240 128 240 208"/><g x="240 208 240 240"/></cir>'));
  for (const voltage of [0, 1.188300856918718, 1.9161907104182034, 1.8708431887305625])
    expect(sim.step().elements[0]!.voltage).toBeCloseTo(voltage, 12);
});
