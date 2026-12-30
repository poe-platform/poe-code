import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Independent live BAT85 terminal measurements, including reverse leakage
// and forward series resistance. No upstream implementation was consulted.
test.each([
  [-10,[-2.076e-7,-2.076e-7,-2.076e-7,-2.076e-7]],
  [-1,[-2.076e-7,-2.076e-7,-2.076e-7,-2.076e-7]],
  [-0.1,[-2.028586282475338e-7,-2.0285862824753495e-7,-2.0285862824753495e-7,-2.0285862824753495e-7]],
  [0,[0,0,0,0]],
  [0.01,[9.534058636087984e-8,9.534013730605062e-8,9.534013730604846e-8,9.534013730604846e-8]],
  [0.05,[0.0000011659623519317117,0.0000011659623519308768,0.0000011659623519308768,0.0000011659623519308768]],
  [0.1,[0.00000887519690844669,0.000008875196906582047,0.000008875196906582047,0.000008875196906582047]],
  [0.15,[0.000059626344141401704,0.00005962633999339619,0.00005962633999339619,0.00005962633999339619]],
  [0.2,[0.00038457546516436743,0.0003845681759489614,0.00038456817594666827,0.00038456817594666827]],
  [0.25,[0.0021820968219640404,0.0021750799855860662,0.002175078170815738,0.0021750781708156064]],
  [0.3,[0.008388937931899335,0.008358257564188216,0.008358233744151835,0.008358233744137404]],
  [0.4,[0.03548833393586689,0.03504703803385158,0.0350449493678409,0.03504494932085039]],
  [0.5,[0.07026521733453824,0.0701435982244212,0.0701435075548993,0.07014350755484897]],
  [0.8,[0.19090093061284727,0.1879324292220303,0.18791043954021314,0.18791043832705998]],
  [1,[0.2785540574707514,0.2699123459298778,0.26978102739092724,0.2697809967287361]],
  [2,[0.6923841256670483,0.6890447431591292,0.6890367954777833,0.6890367954326884]]
] as const)("BAT85 at %s V matches all measured startup currents", (voltage, currents) => {
  const sources = [
    `<cir><d x="160 128 160 208" mo="BAT85"/><R x="160 128 112 128" maxv="${voltage}"/><g x="160 208 160 240"/></cir>`,
    `d 160 128 160 208 2 BAT85\nR 160 128 112 128 0 0 40 ${voltage}\ng 160 208 160 240 0`
  ];
  for (const source of sources) {
    const sim = new CircuitSimulation(parseCircuit(source));
    for (const current of currents) {
      const state = sim.step().elements[0]!;
      expect(state.voltage).toBe(voltage);
      expect(state.current).toBeCloseTo(current, 12);
      expect(state.currents[0]).toBeCloseTo(current, 12);
      expect(state.currents[1]).toBeCloseTo(-current, 12);
    }
  }
});

// Controlled 1 MHz rectifier trace from the live simulator.
test("BAT85 preserves its internal junction during transient solves and reset", () => {
  const circuit = parseCircuit("<cir ts=\"5e-8\"><R x=\"80 128 32 128\" wf=\"1\" fr=\"1000000\" maxv=\"1\" bias=\".2\"/><r x=\"80 128 160 128\" r=\"1000\"/><d x=\"160 128 240 128\" mo=\"BAT85\"/><c x=\"240 128 240 208\" c=\"1e-9\"/><r x=\"240 128 320 128\" r=\"47000\"/><g x=\"320 128 320 160\"/><g x=\"240 208 240 240\"/></cir>");
  const samples = [[1,[0.1487325524468755,0.001281004803294446],0.00005417227203418765],[2,[0.20570813436481122,0.010139337842032697],0.0003275699983149305],[10,[0.412726928396366,0.24985595531546928],0.00009679941909738937],[22,[0.4144289461751598,0.2513176206134698],0.000097699259007787],[43,[0.5962927210547165,0.41484141664164864],0.00019394058486346392],[44,[0.6291389755979027,0.42867700038296236],0.00039150660711358663],[63,[0.687983773011011,0.5228013919732105],0.00010562195264074427],[83,[0.7434677075196464,0.6007153868729486],0.00004535134270124472],[200,[-0.10880939437616921,0.8028512443357285],-2.0759999999999977e-7],[1000,[-0.1088093943714688,0.8780910103470095],-2.0759999999999998e-7]] as const;
  const sim = new CircuitSimulation(circuit);
  for (let run = 0; run < 2; run++) {
    let step = 0;
    for (const [target, voltages, current] of samples) {
      while (step < target) { sim.step(); step++; }
      const state = sim.snapshot().elements[2]!;
      state.voltages.forEach((v, i) => expect(v).toBeCloseTo(voltages[i]!, 10));
      expect(state.current).toBeCloseTo(current, 12);
    }
    sim.reset();
  }
});

test("BAT85 internal node counts against the circuit resource limit", () => {
  expect(() => new CircuitSimulation(parseCircuit('d 0 0 32 0 2 BAT85'), { maxNodes: 2 })).toThrow("node limit");
});
