import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

test("settled silicon diode load solves Shockley and Kirchhoff equations", () => {
  const circuit = parseCircuit("R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 0 100 80 0\ng 100 80 100 96 0");
  const state = new CircuitSimulation(circuit).advance(4 * circuit.timeStep);
  const diode = state.elements[2]!;
  expect(diode.voltage).toBeGreaterThan(0.5);
  expect(diode.voltage).toBeLessThan(0.8);
  expect(diode.current).toBeCloseTo((5 - diode.voltage) / 1000, 8);
});

test("reverse diode blocks and a red LED has a higher forward drop", () => {
  const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 80 100 0 0\ng 100 80 100 96 0";
  const reverse = new CircuitSimulation(parseCircuit(source)).step();
  expect(reverse.elements[2]!.current).toBeCloseTo(-1.7143528192808883e-7, 10);
  const ledCircuit = parseCircuit(source.replace("d 100 80 100 0 0", "162 100 0 100 80 0 1 0 0"));
  const led = new CircuitSimulation(ledCircuit).advance(4 * ledCircuit.timeStep);
  expect(led.elements[2]!.voltage).toBeGreaterThan(1.5);
  expect(led.elements[2]!.voltage).toBeLessThan(2.2);
  expect(led.elements[1]!.current).toBeCloseTo(led.elements[2]!.current, 8);
});

test("op-amp negative feedback follows its input and open loop saturates at its rails", () => {
  const source = "a 100 100 200 100 0 15 -15\nR 100 116 68 116 0 0 40 3 0\nw 100 84 200 84 0\nw 200 84 200 100 0\nr 200 100 200 180 0 1000\ng 200 180 200 196 0";
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[4]!.voltage).toBeCloseTo(3, 3);
  const saturated = new CircuitSimulation(parseCircuit("a 100 100 200 100 0 15 -15\nR 100 116 68 116 0 0 40 4 0\nR 100 84 68 84 0 0 40 3 0\nr 200 100 200 180 0 1000\ng 200 180 200 196 0")).step();
  expect(saturated.elements[3]!.voltage).toBeCloseTo(15.000099985, 10);
});

test.each([[0, 1], [4, .01], [6, .01]])("legacy op-amp flag %s preserves its measured open-loop gain", (flags, voltage) => {
  const offset = flags! & 2 ? 8 : 16;
  const source = `a 200 200 320 200 ${flags}\nR 200 ${200 - offset} 160 ${200 - offset} 0 0 40 0 0\nR 200 ${200 + offset} 160 ${200 + offset} 0 0 40 .00001 0\nr 320 200 320 280 0 1000\ng 320 280 320 300 0`;
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[0]!.voltage).toBeCloseTo(voltage!, 12);
  expect(state.elements[3]!.current).toBeCloseTo(voltage! / 1000, 12);
});

test.each([false, true])("diode OR gate with second input %s", high => {
  const source = `R 0 0 -32 0 0 0 40 0 0\nR 0 80 -32 80 0 0 40 ${high ? 5 : 0} 0\nd 0 0 100 0 0\nd 0 80 100 80 0\nw 100 0 100 80 0\nr 100 80 100 160 0 1000\ng 100 160 100 176 0`;
  const state = new CircuitSimulation(parseCircuit(source)).step();
  expect(state.elements[5]!.voltage).toBeGreaterThanOrEqual(high ? 4 : -1e-6);
  expect(state.elements[5]!.voltage).toBeLessThan(high ? 5 : 1e-6);
});

test("reports nonlinear convergence failure instead of returning guessed measurements", () => {
  const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 0 100 80 0\ng 100 80 100 96 0";
  expect(() => new CircuitSimulation(parseCircuit(source), { maxIterations: 1 }).step()).toThrow("converge");
});

test("a charged bridge filter converges through the interval when all diodes block", () => {
  // Unchanged electrical records from the public fullrectf.txt example.
  const source = `$ 1 0.000019999999999999998 3.1763992386181834 50 5 48
v 96 336 96 48 0 1 40 5 0 0 0.5
w 96 48 224 48 0
w 224 48 224 112 0
d 224 112 288 176 1 0.805904783
d 224 240 288 176 1 0.805904783
d 160 176 224 112 1 0.805904783
d 160 176 224 240 1 0.805904783
w 224 240 224 336 0
w 224 336 96 336 0
w 160 176 160 272 0
w 288 176 336 176 0
w 160 272 336 272 0
c 336 176 336 272 0 0.000102 3.5256269570800893
w 336 176 416 176 0
w 336 272 416 272 0
r 416 176 416 272 0 430`;
  const sim = new CircuitSimulation(parseCircuit(source));
  // Live junction iterations stop within 10 mV; the sampled physical currents
  // therefore have a small transient KCL residual. Compare measured capacitor
  // voltage/current instead of imposing a tighter solver stopping rule.
  const samples = [
    [0, 3.5248232701889517, -0.008197606289606085],
    [31, 3.4753452140869, -0.008082541042853109],
    [63, 3.4249994433169713, -0.00796545785501479],
    [127, 3.326485259751217, -0.007736349114033203],
    [255, 3.4933645770265156, 0.04062070691748687],
    [511, 3.571787963678514, -0.008306826465307893],
    [1023, 3.7599537077352814, -0.008406253260808683],
    [1499, 3.44040167306587, 0.04456580477167904],
  ];
  for (let i = 0; i < 1500; i++) {
    const state = sim.step(), e = state.elements;
    expect(e[12]!.voltage).toBeGreaterThan(0);
    expect(e[12]!.voltage).toBeLessThan(5);
    const sample = samples.find(sample => sample[0] === i);
    if (sample) {
      expect(e[12]!.voltage).toBeCloseTo(sample[1]!, 8);
      expect(e[12]!.current).toBeCloseTo(sample[2]!, 9);
    }
  }
});

// Black-box measurements from the public simulator, with ideal voltage bias.
test.each([
  ["d", "0", 0.4, 0.0003909067646292978],
  ["d", "1 0.805904783", 0.5, 0.0027025697392811547],
  ["d", "2 default", 0.6, 0.018678470990546998],
  ["d", "1 0.6", 0.5, 0.14468902409886228],
  ["162", "0 1 0 0", 1.6, 0.000060524237472170514],
  ["162", "1 2.1024259 1 0 0 0.01", 1.8, 0.00289075328181242],
  ["162", "2 old-default-led 1 0 0 0.01", 2.1024259, 1]
])("%s %s reproduces the measured current at %s V", (type, fields, voltage, current) => {
  const source = `R 0 0 -32 0 0 0 40 ${voltage} 0\n${type} 0 0 0 80 ${fields}\ng 0 80 0 96 0`;
  expect(new CircuitSimulation(parseCircuit(source)).step().elements[1]!.current).toBeCloseTo(current, 10);
});

test.each([[60, 0], [-60, 0], [0, 60], [0, -60]])("op-amp pin polarity follows Falstad mirroring at %s,%s", (dx, dy) => {
  const sign = Math.sign(dy || dx);
  const nx = 100 + dy / 60 * 16 * sign, ny = 100 - dx / 60 * 16 * sign;
  const px = 100 - dy / 60 * 16 * sign, py = 100 + dx / 60 * 16 * sign;
  for (const flags of [0, 1]) {
    const circuit = parseCircuit(`a 100 100 ${100 + dx} ${100 + dy} ${flags} 15 -15 100000
R ${nx} ${ny} ${nx - 32} ${ny} 0 0 40 .000001 0
g ${px} ${py} ${px} ${py + 16} 0`);
    const pins = new CircuitSimulation(circuit).step().elements[0]!.voltages;
    expect(pins[0]).toBe(flags ? 0 : 0.000001);
    expect(pins[1]).toBe(flags ? 0.000001 : 0);
    expect(pins[2]).toBeCloseTo(flags ? 0.1 : -0.1, 12);
  }
});

// https://www.falstad.com/circuit/circuitjs118/circuits/chaos1.txt
test("the unchanged chaotic oscillator survives its first switching cycles", () => {
  const circuit = parseCircuit(`$ 1 0.000005 5.023272298708815 50 5 50
w 208 96 240 96 0
w 240 96 240 128 0
w 240 96 240 64 0
r 240 64 352 64 0 8333
a 352 128 288 128 0 15 -15 1000000 -2.778358581696736 0
r 240 128 288 128 0 45000
g 352 144 352 176 0
a 432 112 352 112 0 15 -15 1000000 0.000027783585816967362 0
w 432 96 432 64 0
r 352 64 432 64 0 1000
r 432 96 480 96 0 1000
w 352 112 352 64 0
g 432 128 432 176 0
a 112 320 208 320 0 15 -15 1000000 4.27072281188641e-7 0
w 208 320 240 320 0
w 240 320 240 256 0
c 240 256 112 256 0 2e-8 -0.042707655191145284
w 112 304 112 256 0
w 112 256 112 192 0
r 112 192 304 192 0 1000
r 240 320 304 320 0 1000
w 304 320 304 192 0
c 304 320 304 368 0 5e-7 -0.04932181628873002
g 112 336 112 384 0
g 304 368 304 384 0
r 304 320 416 320 0 1000
a 416 336 512 336 0 15 -15 1000000 -0.0000277841414886837 0
w 512 336 512 272 0
w 416 320 416 272 0
c 416 272 512 272 0 1e-8 -2.778441933009859
g 416 352 416 384 0
w 512 272 512 96 0
w 512 96 480 96 0
w 208 96 112 96 0
w 112 96 112 192 0
O 304 192 336 192 0
O 512 272 544 272 0
o 36 8 0 4298 10 0.8 0 2 35 0
o 16 8 0 4290 5 0.8 1 2 35 0
`);
  const state = new CircuitSimulation(circuit).advance(0.005);
  expect(state.time).toBeCloseTo(0.005, 12);
  expect(state.elements.flatMap(e => e.voltages).every(Number.isFinite)).toBe(true);
});

test.each([-1, 1])("saturated op-amps retain the measured small output slope: %s", input => {
  const circuit = parseCircuit(`a 100 100 160 100 1 15 -15 100000
R 100 84 60 84 0 0 40 ${input} 0
g 100 116 100 132 0`);
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltages[2]).toBeCloseTo(input * 15.000099985, 10);
});

// https://www.falstad.com/circuit/circuitjs118/circuits/foldback.txt
test("the unchanged foldback current limiter starts with its correctly oriented op-amps", () => {
  const circuit = parseCircuit(`<cir f="1" ts="0.000005" ic="19.867427341514983" cb="44" pb="50" vr="20" mts="5e-11">
  <R x="128 96 80 96" f="0" wf="0" maxv="20"/>
  <w x="128 96 192 96" f="0"/>
  <t x="208 160 208 96" f="1" pn="1" be="200" mo="default" vBE="0.7216736543643876" vBC="-8.870724798330441"/>
  <w x="224 96 256 96" f="0"/>
  <r x="256 96 336 96" f="0" r="3.3"/>
  <r x="256 96 256 176" f="0" r="270"/>
  <w x="256 176 256 256" f="0"/>
  <r x="256 256 256 336" f="0" r="1000"/>
  <g x="256 336 256 352" f="0"/>
  <t x="256 176 304 176" f="1" pn="1" be="100" mo="default" vBE="-1.8050024589683602" vBC="-2.934313352748628"/>
  <w x="304 160 336 160" f="0"/>
  <w x="336 160 336 96" f="0"/>
  <w x="304 192 304 224" f="0"/>
  <w x="304 224 208 224" f="0"/>
  <w x="208 224 208 160" f="0"/>
  <r x="208 224 208 304" f="0" r="1000"/>
  <w x="208 304 208 400" f="0"/>
  <w x="208 400 288 400" f="0"/>
  <a x="400 400 288 400" f="8" ma="20" mi="0" ga="100000" vd="0.00001784605535259942"/>
  <w x="336 96 448 96" f="0"/>
  <w x="448 96 560 96" f="3"/>
  <r x="448 96 448 224" f="0" r="10000"/>
  <w x="448 224 448 384" f="0"/>
  <w x="448 384 400 384" f="0"/>
  <r x="448 384 448 480" f="0" r="10000"/>
  <g x="448 480 448 496" f="0"/>
  <w x="400 416 400 448" f="0"/>
  <R x="400 448 400 480" f="0" wf="0" maxv="5"/>
  <r x="560 96 560 224" f="0" r="81.28305161640989"/>
  <g x="560 224 560 240" f="0"/>
  <x x="606 166 636 169" f="4" si="16" te="load"/>
  <x x="254 67 350 70" f="4" si="16" te="current sense"/>
  <x x="20 130 143 133" f="4" si="16" te="unregulated input"/>
  <x x="290 472 357 475" f="4" si="16" te="reference"/>
  <o en="28" sp="64" f="xc2" p="0" xy2x="1" xy2y="0" x="output voltage vs current">
    <p v="0" sc="20"/>
    <p v="3" sc="1.6"/>
  </o>
  <o en="28" sp="64" f="x2" p="1" x="output voltage">
    <p v="0" sc="10"/>
  </o>
  <o en="28" sp="64" f="x1" p="1" x="output current">
    <p v="3" sc="1.6"/>
  </o>
  <o en="2" sp="64" f="x2" p="2" x="pass transistor power">
    <p v="7" sc="10"/>
  </o>
  <adj e="28" ei="0" en="Resistance (ohms)" mn="0.1" mx="100" st="Load Resistance" log="1"/>
</cir>
`);
  const state = new CircuitSimulation(circuit).advance(0.001);
  // Live trace at 1 ms: asymmetric rails center the op-amp's linear segment.
  expect(state.elements[28]!.voltage).toBeCloseTo(9.999964307889291, 10);
  expect(state.elements[18]!.voltage).toBeCloseTo(11.784606, 3);
  expect(state.elements).toHaveLength(34);
  expect(state.elements.flatMap(e => e.voltages).every(Number.isFinite)).toBe(true);
});
