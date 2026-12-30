import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Live first-step probes: an op-amp crossing a rail requests another gate solve.
test.each([
  {
    "bias": -5,
    "low": 0,
    "outputs": [
      5,
      5,
      5,
      5
    ]
  },
  {
    "bias": -5,
    "low": -15,
    "outputs": [
      5,
      5,
      5,
      5
    ]
  },
  {
    "bias": 0,
    "low": 0,
    "outputs": [
      0,
      5,
      5,
      5
    ]
  },
  {
    "bias": 0,
    "low": -15,
    "outputs": [
      0,
      5,
      5,
      5
    ]
  },
  {
    "bias": 5,
    "low": 0,
    "outputs": [
      5,
      5,
      5,
      5
    ]
  },
  {
    "bias": 5,
    "low": -15,
    "outputs": [
      5,
      5,
      5,
      5
    ]
  }
])("gate startup beside op-amp with input $bias and low rail $low", ({ bias, low, outputs }) => {
  const circuit = parseCircuit(`<cir ts="1e-6"><And x="0 0 100 0"/><R x="0 -16 -32 -16" maxv="5"/><R x="0 16 -32 16" maxv="5"/><r x="100 0 100 64" r="1000"/><g x="100 64 100 96"/><a x="300 0 400 0" ma="5" mi="${low}" ga="100000"/><R x="300 -16 268 -16" maxv="0"/><R x="300 16 268 16" maxv="${bias}"/></cir>`);
  const sim = new CircuitSimulation(circuit);
  for (const output of outputs) expect(sim.step().elements[0]!.voltages[2]).toBe(output);
});

test("unchanged ADSR attack starts on the reference timestep", () => {
  const circuit = parseCircuit("<cir f=\"1\" ts=\"0.00005\" ic=\"13.654669808981877\" cb=\"79\" pb=\"50\" vr=\"5\" mts=\"5e-11\">\n  <R x=\"112 96 64 96\" f=\"0\" wf=\"0\" maxv=\"10\"/>\n  <r x=\"112 96 208 96\" f=\"0\" r=\"68000\"/>\n  <as x=\"208 96 304 96\" f=\"0\" ron=\"20\" roff=\"10000000000\" th=\"2.5\"/>\n  <R x=\"112 208 64 208\" f=\"0\" wf=\"0\" maxv=\"3\"/>\n  <r x=\"112 208 208 208\" f=\"0\" r=\"68000\"/>\n  <as x=\"208 208 304 208\" f=\"0\" ron=\"20\" roff=\"10000000000\" th=\"2.5\"/>\n  <g x=\"112 320 112 336\" f=\"0\"/>\n  <r x=\"112 320 208 320\" f=\"0\" r=\"100000\"/>\n  <as x=\"208 320 304 320\" f=\"1\" ron=\"20\" roff=\"10000000000\" th=\"2.5\"/>\n  <w x=\"304 96 352 96\" f=\"0\"/>\n  <w x=\"352 96 352 208\" f=\"0\"/>\n  <w x=\"352 208 352 320\" f=\"0\"/>\n  <w x=\"352 320 304 320\" f=\"0\"/>\n  <w x=\"304 208 352 208\" f=\"0\"/>\n  <w x=\"352 208 400 208\" f=\"0\"/>\n  <w x=\"400 208 448 208\" f=\"0\"/>\n  <c x=\"400 208 400 288\" f=\"0\" c=\"0.000001\" iv=\"0.001\" sr=\"0\" />\n  <g x=\"400 288 400 304\" f=\"0\"/>\n  <a x=\"448 224 528 224\" f=\"9\" ma=\"15\" mi=\"-15\" ga=\"100000\" vd=\"0.000006934929033697301\"/>\n  <w x=\"448 240 448 272\" f=\"0\"/>\n  <w x=\"448 272 528 272\" f=\"0\"/>\n  <w x=\"528 272 528 224\" f=\"0\"/>\n  <O x=\"528 224 592 224\" f=\"0\" sc=\"0\"/>\n  <w x=\"400 208 400 80\" f=\"0\"/>\n  <w x=\"400 80 496 80\" f=\"0\"/>\n  <a x=\"496 96 576 96\" f=\"9\" ma=\"5\" mi=\"0\" ga=\"100000\" vd=\"-4.3065001617074055\"/>\n  <R x=\"496 112 448 112\" f=\"0\" wf=\"0\" maxv=\"5\"/>\n  <w x=\"576 96 656 96\" f=\"0\"/>\n  <w x=\"656 96 656 448\" f=\"0\"/>\n  <w x=\"656 448 400 448\" f=\"0\"/>\n  <DFlipFlop x=\"304 416 352 416\" f=\"1034\"/>\n  <R x=\"400 416 448 416\" f=\"0\" wf=\"0\" maxv=\"5\"/>\n  <R x=\"448 512 496 512\" f=\"0\" wf=\"2\" fr=\"2\" maxv=\"2.5\" bias=\"2.5\"/>\n  <w x=\"448 512 400 512\" f=\"0\"/>\n  <w x=\"400 512 400 480\" f=\"0\"/>\n  <w x=\"400 512 256 512\" f=\"0\"/>\n  <w x=\"256 512 224 512\" f=\"0\"/>\n  <w x=\"256 512 256 336\" f=\"0\"/>\n  <w x=\"304 480 224 480\" f=\"0\"/>\n  <And x=\"224 496 128 496\" f=\"0\"/>\n  <w x=\"128 496 -32 496\" f=\"0\"/>\n  <w x=\"-32 496 -32 144\" f=\"0\"/>\n  <w x=\"-32 144 256 144\" f=\"0\"/>\n  <w x=\"256 144 256 112\" f=\"0\"/>\n  <w x=\"304 416 0 416\" f=\"0\"/>\n  <w x=\"0 416 0 256\" f=\"0\"/>\n  <w x=\"0 256 256 256\" f=\"0\"/>\n  <w x=\"256 256 256 224\" f=\"0\"/>\n  <x x=\"139 67 176 70\" f=\"4\" si=\"14\" te=\"attack\"/>\n  <x x=\"141 177 178 180\" f=\"4\" si=\"14\" te=\"decay\"/>\n  <x x=\"138 291 183 294\" f=\"4\" si=\"14\" te=\"release\"/>\n  <x x=\"24 184 68 187\" f=\"4\" si=\"14\" te=\"sustain\"/>\n  <x x=\"482 548 509 551\" f=\"4\" si=\"14\" te=\"gate\"/>\n  <x x=\"494 48 566 51\" f=\"4\" si=\"14\" te=\"peak detect\"/>\n  <o en=\"22\" sp=\"16\" f=\"x2\" p=\"0\" x=\"envelope and gate\">\n    <p v=\"0\" sc=\"10\"/>\n    <p e=\"32\" v=\"0\" sc=\"10\"/>\n  </o>\n  <adj e=\"1\" ei=\"0\" en=\"Resistance (ohms)\" mn=\"5000\" mx=\"200000\" st=\"Attack\"/>\n  <adj e=\"4\" ei=\"0\" en=\"Resistance (ohms)\" mn=\"5000\" mx=\"300000\" st=\"Decay\"/>\n  <adj e=\"3\" ei=\"0\" en=\"Voltage\" mn=\"0\" mx=\"5\" st=\"Sustain\"/>\n  <adj e=\"7\" ei=\"0\" en=\"Resistance (ohms)\" mn=\"5000\" mx=\"300000\" st=\"Release\"/>\n</cir>\n");
  const sim = new CircuitSimulation(circuit);
  const expected = [
  {
    "gate": 5,
    "capacitor": 3.249977875775638e-08
  },
  {
    "gate": 5,
    "capacitor": 0.0036741116932453286
  },
  {
    "gate": 5,
    "capacitor": 0.011019505325564276
  },
  {
    "gate": 5,
    "capacitor": 0.01835950143159805
  },
  {
    "gate": 5,
    "capacitor": 0.02569410397754526
  },
  {
    "gate": 5,
    "capacitor": 0.033023316926690076
  },
  {
    "gate": 5,
    "capacitor": 0.04034714423940437
  },
  {
    "gate": 5,
    "capacitor": 0.047665589873149894
  }
];
  for (const { gate, capacitor } of expected) {
    const state = sim.step();
    expect(state.elements[39]!.voltages[2]).toBe(gate);
    expect(state.elements[16]!.voltages[0]).toBeCloseTo(capacitor, 10);
  }
});
