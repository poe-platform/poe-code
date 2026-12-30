import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Independent live transient samples, including the first loaded diode solve.
test("default diode follows the measured junction iteration through a loaded transient", () => {
  const sim = new CircuitSimulation(parseCircuit("<cir ts=\"5e-8\"><R x=\"80 128 32 128\" wf=\"1\" fr=\"1000000\" maxv=\"1\" bias=\".2\"/><r x=\"80 128 160 128\" r=\"1000\"/><d x=\"160 128 240 128\" mo=\"default\"/><c x=\"240 128 240 208\" c=\"1e-9\"/><r x=\"240 128 320 128\" r=\"47000\"/><g x=\"320 128 320 160\"/><g x=\"240 208 240 240\"/></cir>"));
  const samples = [
    [1, 0.19309048100147683, 0.000172646141908873, 6.968992602361806e-06],
    [2, 0.3558907862209882, 0.004171228748970463, 0.00015361908626098888],
    [3, 0.41497061585477457, 0.017308324569443586, 0.00037362709363918854],
    [8, 0.5669677104611053, 0.16057256307929071, 0.00044236953347286014],
    [16, -0.7998285647188702, 0.1838852743651182, -1.7143528098311303e-07],
    [32, -0.10884560961324179, 0.31152039493650463, -1.7138458800791132e-07],
    [64, 0.779786835421413, 0.407002121934424, 0.00023091803639355694],
    [128, 0.9190889702376485, 0.594070663135561, 9.161144139652812e-05],
    [256, -0.7998285647179268, 0.690740959452651, -1.7143528192803634e-07],
    [512, -0.10884555910545576, 0.742495221594003, -1.7143526971721972e-07],
    [1000, -0.10884555910106293, 0.7437489930973594, -1.7143527000961486e-07],
  ];
  let step = 0;
  for (const [target, anode, cathode, current] of samples) {
    while (step < target!) { sim.step(); step++; }
    const diode = sim.snapshot().elements[2]!;
    expect(diode.voltages[0]).toBeCloseTo(anode!, 11);
    expect(diode.voltages[1]).toBeCloseTo(cathode!, 11);
    expect(diode.current).toBeCloseTo(current!, 13);
  }
});

// Original public AM detector; all saved electrical records are retained.
test("AM detector retains the measured carrier and envelope startup", () => {
  const sim = new CircuitSimulation(parseCircuit(`$ 4 5.0E-6 25.23 50 5.0 50
r 144 272 208 272 0 3000.0
l 208 144 208 272 0 0.0010 0.18734471432590385
w 208 144 272 144 0
c 272 144 272 272 0 2.8144799999999998E-6 -2.5493952165122247
w 208 272 272 272 0
c 400 144 400 272 0 3.0E-7 3.6693609627456207
w 400 144 464 144 0
r 464 144 464 272 0 47000.0
w 400 272 464 272 0
w 144 144 208 144 0
A 144 144 144 112 0
g 144 272 144 320 0
p 144 144 144 272 0
d 336 144 400 144 0
w 272 144 336 144 0
w 272 272 336 272 0
w 336 272 400 272 0
p 336 144 336 272 0
x 260 127 276 127 0 20 C1
x 387 127 403 127 0 20 C2
o 12 8 0 6 40.0 9.765625E-5 0 antenna
o 17 4 0 14 10.0 9.765625E-5 1 carrier
o 7 256 0 14 10.0 9.765625E-5 2 out
h 1 1 3
`));
  const samples = [
    [1, 0, 6.37769776082573],
    [2, 1.2039577958697332, 7.886380796994016],
    [3, 2.4001491556136596, 9.359694151102758],
    [8, 7.977875806462072, 15.833376706814539],
    [16, 13.77400544543676, 21.12757787791592],
    [32, 8.025621572520329, 9.728911857587043],
    [64, -11.282724791553893, -6.071307126739636],
    [128, -5.61047991935558, -1.3150629189057617],
    [256, -2.8062595938422454, -0.5664206152657161],
    [512, -3.8617470673461787, -4.00706778409543],
  ];
  let step = 0;
  for (const [target, carrier, envelope] of samples) {
    while (step < target!) { sim.step(); step++; }
    const state = sim.snapshot();
    expect(state.elements[3]!.voltages[0]).toBeCloseTo(carrier!, 9);
    expect(state.elements[5]!.voltages[0]).toBeCloseTo(envelope!, 9);
  }
});

test.each([
  {"name": "diode", "source": "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nd 100 0 100 80 0\ng 100 80 100 96 0", "values": [[0.526852587893423, 0.004541784355001295], [0.5260796597591331, 0.004474424823777498], [0.526073894171028, 0.004473926133630226], [0.5260738938532609, 0.004473926106146732]]},
  {"name": "led", "source": "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\n162 100 0 100 80 0 1 0 0\ng 100 80 100 96 0", "values": [[1.8058059294790696, 0.0032341054562683986], [1.80517759126427, 0.003195060021390053], [1.8051738054627473, 0.003194826203093244], [1.805173805326418, 0.0031948261946735893]]}
])("$name loaded startup matches live samples before settling", ({ source, values }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (const [voltage, current] of values) {
    const state = sim.step().elements[2]!;
    expect(state.voltage).toBeCloseTo(voltage!, 12);
    expect(state.current).toBeCloseTo(current!, 13);
  }
});
