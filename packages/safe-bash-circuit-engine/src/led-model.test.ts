import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Unmodified built-in LED model, sampled with live Falstad's public current API.
test.each([
  [-5, -9.32e-11], [-1, -9.319706332157298e-11], [.5, 1.6510147935908846e-8],
  [0, 0], [1, 2.9577481270704666e-6], [1.6, .0014846716512766998],
  [1.8, .011749021791145512], [2, .09025491474272733],
  [2.2, .5797450694848872], [2.4, 2.238443977732196]
])("modern LED model current at %s V matches live Falstad in both formats", (voltage, current) => {
  for (const source of [
    `<cir><R x="100 100 100 60" maxv="${voltage}"/><LED x="100 100 100 180" mo="default-led"/><g x="100 180 100 212"/></cir>`,
    `<cir><R x="100 100 100 60" maxv="${voltage}"/><LED x="100 100 100 180"/><g x="100 180 100 212"/></cir>`,
    `R 100 100 100 60 0 0 40 ${voltage}\n162 100 100 100 180 2 default-led 1 0 0 .01\ng 100 180 100 212 0`
  ]) {
    const simulation = new CircuitSimulation(parseCircuit(source));
    // Five recorded steps reach the measured DC operating point.
    let state = simulation.snapshot();
    for (let step = 0; step < 5; step++) state = simulation.step();
    expect(state.elements[1]!.voltage).toBeCloseTo(voltage, 10);
    expect(state.elements[1]!.current).toBeCloseTo(current, Math.abs(current) < 1e-7 ? 13 : 9);
    expect(state.elements[0]!.current + state.elements[1]!.current).toBeCloseTo(0, 9);
  }
});

test("modern LED series resistance limits large forward current", () => {
  const circuit = parseCircuit('<cir><R x="100 100 100 60" maxv="5"/><LED x="100 100 100 180" mo="default-led"/><g x="100 180 100 212"/></cir>');
  const sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 5; step++) sim.step();
  const current = sim.snapshot().elements[1]!.current;
  expect(current).toBeGreaterThan(50);
  expect(current).toBeLessThan(60);
  // Shockley voltage plus the 42 mΩ internal resistance reproduces the applied bias.
  expect(3.73 * .025865 * Math.log1p(current / 9.32e-11) + .042 * current).toBeCloseTo(5, 9);
});

// Live public-API samples distinguish the internal junction from its series resistor.
test.each([
  [1, [[2.9577481270704666e-06,2.9577481270678997e-06],[2.9577481270704666e-06,2.957748127070464e-06],[2.9577481270704666e-06,2.957748127070464e-06],[2.9577481270704666e-06,2.957748127070464e-06],[2.9577481270704666e-06,2.957748127070464e-06]]],
  [1.8, [[0.01174902257586577,0.011748868370021863],[0.011749021791145512,0.011749021791145498],[0.011749021791145512,0.011749021791145516],[0.011749021791145512,0.011749021791145516],[0.011749021791145512,0.011749021791145516]]],
  [2, [[0.09025562286129307,0.09023689264082668],[0.09025491474283218,0.09025491474005438],[0.09025491474272733,0.09025491474272725],[0.09025491474272701,0.09025491474272736],[0.09025491474272733,0.09025491474272716]]],
  [2.4, [[2.238625157880545,2.2382580608489753],[2.2384439813507573,2.2384439740188786],[2.238443977732196,2.238443977732198],[2.238443977732196,2.23844397773219],[2.238443977732196,2.23844397773219]]],
  [5, [[56.82984635037022,56.713874494370934],[56.71848920197644,56.71837995799545],[56.718384210188965,56.71838421009185],[56.71838421009568,56.71838421009564],[56.71838421009547,56.718384210095635]]]
] as const)("modern LED at %s V matches measured startup and reset", (voltage, samples) => {
  for (const source of [
    `<cir><R x="100 100 100 60" maxv="${voltage}"/><LED x="100 100 100 180" mo="default-led"/><g x="100 180 100 212"/></cir>`,
    `R 100 100 100 60 0 0 40 ${voltage}\n162 100 100 100 180 2 default-led 1 0 0 .01\ng 100 180 100 212 0`
  ]) {
    const sim = new CircuitSimulation(parseCircuit(source));
    for (let run = 0; run < 2; run++) {
      for (const [current, supplied] of samples) {
        const state = sim.step();
        expect(state.elements[1]!.voltage).toBeCloseTo(voltage, 10);
        expect(state.elements[1]!.current).toBeCloseTo(current, 11);
        expect(state.elements[0]!.current).toBeCloseTo(-supplied, 11);
      }
      sim.reset();
    }
  }
});

test("modern LED series-resistor matches measured startup and reset", () => {
  const sim = new CircuitSimulation(parseCircuit("<cir ts=\"2e-6\"><R x=\"100 100 100 60\" maxv=\"5\"/><r x=\"100 100 180 100\" r=\"330\"/><LED x=\"180 100 180 180\" mo=\"default-led\"/><g x=\"180 180 180 212\"/></cir>"));
  const samples = [[1,1.782328721850364,0.009791094588397362,0.009750519024695866],[2,1.7819405507805035,0.009751774465654948,0.009751695300665143],[3,1.7819397904741865,0.009751697604926583,0.00975169760462368],[4,1.781939790471277,0.009751697604632448,0.009751697604632494],[5,1.7819397904712773,0.009751697604632483,0.009751697604632492]] as const;
  for (let run = 0; run < 2; run++) {
    let step = 0;
    for (const [target, voltage, current, supplied] of samples) {
      while (step < target) { sim.step(); step++; }
      const state = sim.snapshot();
      expect(state.elements[2]!.voltage).toBeCloseTo(voltage, 10);
      expect(state.elements[2]!.current).toBeCloseTo(current, 11);
      expect(state.elements[0]!.current).toBeCloseTo(-supplied, 11);
    }
    sim.reset();
  }
});

test("modern LED rc-transient matches measured startup and reset", () => {
  const sim = new CircuitSimulation(parseCircuit("<cir ts=\"1e-6\"><R x=\"100 100 100 60\" wf=\"2\" fr=\"2000\" maxv=\"2.5\" bias=\"2.5\"/><r x=\"100 100 180 100\" r=\"330\"/><LED x=\"180 100 180 180\" mo=\"default-led\"/><c x=\"180 100 240 100\" c=\"1e-6\"/><w x=\"180 180 240 100\"/><g x=\"180 180 180 212\"/></cir>"));
  const samples = [[1,0.007564296516771906,7.601511273044072e-12,0.015128593040858267],[2,0.022670002108914032,2.4687097795813887e-11,0.015082818175427533],[3,0.03773000206794025,4.4603345850923435e-11,0.015037181811915334],[250,1.7819379712089312,0.009751514495342537,0.009751703117548692],[251,1.781938150534919,0.009751532544403802,0.009751702574136609],[252,1.7747359257511794,0.009052920036997095,-0.005377987653791453],[500,0.7867464087453895,3.242476397268716e-07,-0.0023840800265011804],[501,0.7919298996103759,3.4215047138874513e-07,0.012751727576938255],[750,1.781939785249131,0.009751697079017003,0.00975169762045718],[1000,0.7843658597906663,3.1634248626183234e-07,-0.002376866241789898]] as const;
  for (let run = 0; run < 2; run++) {
    let step = 0;
    for (const [target, voltage, current, supplied] of samples) {
      while (step < target) { sim.step(); step++; }
      const state = sim.snapshot();
      expect(state.elements[2]!.voltage).toBeCloseTo(voltage, 10);
      expect(state.elements[2]!.current).toBeCloseTo(current, 11);
      expect(state.elements[0]!.current).toBeCloseTo(-supplied, 11);
    }
    sim.reset();
  }
});

test("modern LED internal junction counts against the node limit", () => {
  expect(() => new CircuitSimulation(parseCircuit("162 0 0 32 0 2 default-led 1 0 0 .01"), { maxNodes: 2 })).toThrow("node limit");
});

// Disconnected devices must not change the LED's nonlinear startup trajectory.
test.each([
  ["inverter", "<cir ts=\"2e-6\"><R x=\"100 100 100 60\" maxv=\"5\"/><r x=\"100 100 180 100\" r=\"330\"/><LED x=\"180 100 180 180\" mo=\"default-led\"/><g x=\"180 180 180 212\"/><I x=\"100 300 180 300\"/><R x=\"100 300 60 300\" maxv=\"5\"/></cir>"],
  ["schmitt", "<cir ts=\"2e-6\"><R x=\"100 100 100 60\" maxv=\"5\"/><r x=\"100 100 180 100\" r=\"330\"/><LED x=\"180 100 180 180\" mo=\"default-led\"/><g x=\"180 180 180 212\"/><InvertingSchmitt x=\"100 300 180 300\"/><R x=\"100 300 60 300\" maxv=\"5\"/></cir>"],
  ["gate", "<cir ts=\"2e-6\"><R x=\"100 100 100 60\" maxv=\"5\"/><r x=\"100 100 180 100\" r=\"330\"/><LED x=\"180 100 180 180\" mo=\"default-led\"/><g x=\"180 180 180 212\"/><Xor x=\"400 300 480 300\"/><R x=\"400 316 360 316\" maxv=\"5\"/><g x=\"400 284 360 284\"/></cir>"],
  ["opamp", "<cir ts=\"2e-6\"><R x=\"100 100 100 60\" maxv=\"5\"/><r x=\"100 100 180 100\" r=\"330\"/><LED x=\"180 100 180 180\" mo=\"default-led\"/><g x=\"180 180 180 212\"/><a x=\"400 300 480 300\"/><R x=\"400 316 360 316\" maxv=\"5\"/><g x=\"400 284 360 284\"/></cir>"],
  ["legacy-diode", "<cir ts=\"2e-6\"><R x=\"100 100 100 60\" maxv=\"5\"/><r x=\"100 100 180 100\" r=\"330\"/><LED x=\"180 100 180 180\" mo=\"default-led\"/><g x=\"180 180 180 212\"/><d x=\"100 300 180 300\" mo=\"default\"/><R x=\"100 300 60 300\" maxv=\".5\"/><g x=\"180 300 200 300\"/></cir>"]
])("modern LED startup with %s matches the live solver", (_name, source) => {
  const sim = new CircuitSimulation(parseCircuit(source!));
  const voltages = [1.782328721850364, 1.7819405507805035, 1.7819397904741865];
  const currents = [.009791094588397362, .009751774465654948, .009751697604926583];
  for (const [i, voltage] of voltages.entries()) {
    const state = sim.step();
    expect(state.elements[2]!.voltage).toBeCloseTo(voltage, 10);
    expect(state.elements[2]!.current).toBeCloseTo(currents[i]!, 11);
  }
});
