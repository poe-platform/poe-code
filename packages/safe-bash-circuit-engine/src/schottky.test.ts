import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Independent live BAT85 terminal measurements, including reverse leakage
// and forward series resistance. No upstream implementation was consulted.
test.each([
  [-10, -2.076e-7], [-1, -2.076e-7], [-.1, -2.0285862824753495e-7], [0, 0],
  [.01, 9.534013730604846e-8], [.05, .0000011659623519308768], [.1, .000008875196906582047],
  [.15, .00005962633999339619], [.2, .00038456817594666827], [.25, .0021750781708156064],
  [.3, .008358233744137404], [.4, .03504494932085039], [.5, .07014350755484897],
  [.8, .18791043832705998], [1, .2697809967287361], [2, .6890367954326884]
])("BAT85 at %s V matches the measured current", (voltage, current) => {
  const sources = [
    `<cir><d x="160 128 160 208" mo="BAT85"/><R x="160 128 112 128" maxv="${voltage}"/><g x="160 208 160 240"/></cir>`,
    `d 160 128 160 208 2 BAT85\nR 160 128 112 128 0 0 40 ${voltage}\ng 160 208 160 240 0`
  ];
  for (const source of sources) {
    const sim = new CircuitSimulation(parseCircuit(source));
    for (let step = 0; step < 4; step++) {
      const state = sim.step().elements[0]!;
      expect(state.voltage).toBe(voltage);
      expect(state.current).toBeCloseTo(current, 12);
      expect(state.currents[0]).toBeCloseTo(current, 12);
      expect(state.currents[1]).toBeCloseTo(-current, 12);
    }
  }
});
