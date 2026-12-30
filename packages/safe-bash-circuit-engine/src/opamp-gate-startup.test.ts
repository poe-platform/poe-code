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


test("Schmitt-driven PWM feedback keeps ideal outputs fixed during analog damping", () => {
  const circuit = parseCircuit(`$ 3 0.000005 3.046768661252054 48 5 50
w 520 168 520 216 0
w 440 168 440 200 0
a 440 216 520 216 0 15 -15 1000000 0.000033177019031387954 0
c 440 168 520 168 0 0.0000057999999999999995 3.3177350801578274
r 400 200 440 200 0 1000
a 208 200 280 200 0 15 -15 1000000 -1.6588515874906469 -1.658850951569398
r 208 152 280 152 0 100
r 208 184 160 184 0 100
r 208 216 160 216 0 100
r 208 216 208 264 0 100
w 208 184 208 152 0
w 280 152 280 200 0
g 208 264 208 280 0
w 160 296 160 216 0
g 440 232 440 256 0
w 520 216 520 296 0
w 520 296 160 296 0
R 160 184 128 184 0 1 40 5 0 0 0.5
a 344 200 400 200 2 15 -15 1000000 5 2.5
R 344 208 344 240 0 0 40 2.5 0 0 0.5
183 280 200 328 200 0 0.5 -0.1 0.1
w 328 200 328 192 0
w 328 192 344 192 0
207 280 152 280 112 0 difference
207 520 296 520 328 0 decoded
207 344 192 344 152 0 encoded
o 17 16 0 4098 5 0.05 0 2 17 3
o 24 16 0 4098 10.200869587341785 0.0001 1 2 24 3
o 23 2 0 4098 0.2269145894737822 0.0001 2 2 23 3
o 25 2 0 4098 5 0.00009765625 3 2 25 3`);
  const sim = new CircuitSimulation(circuit);
  const expected = [{"step": 1, "output": -15.000249985000002, "input": -3.3111701051263354}, {"step": 2, "output": -15.000249985000002, "input": -3.304522272571518}, {"step": 100, "output": -15.000249985000002, "input": -2.651432107467134}, {"step": 400, "output": -15.000249985000002, "input": -0.5549660363561434}, {"step": 529, "output": -15.000249985000002, "input": 0.10077634258622936}];
  for (let step = 1; step <= 529; step++) {
    const state = sim.step(), sample = expected.find(value => value.step === step);
    if (sample) {
      expect(state.elements[18]!.voltages[2]).toBeCloseTo(sample.output, 8);
      expect(state.elements[20]!.voltages[0]).toBeCloseTo(sample.input, 8);
    }
  }
});
