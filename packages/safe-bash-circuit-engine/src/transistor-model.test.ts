import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Independent live controls use supply currents because the public transistor
// getCurrent() reports zero; each rail measures its own terminal load.
const measured = [
  {"polarity":1,"vb":0,"vc":5,"model":[1e-13,1,1,0.02,0,1],"base":-5.100000000000002e-12,"collector":1.071e-11},
  {"polarity":1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0.02,0,1],"base":1.187107476325736e-05,"collector":0.0012915734332383383},
  {"polarity":1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0.02,0,1],"base":1.1871078763253884e-05,"collector":0.0011966047907402866},
  {"polarity":1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0.02,0,1],"base":3.672577842286062e-05,"collector":0.0011257759957348178},
  {"polarity":1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0.02,0,1],"base":0.0011989790055889418,"collector":-0.001187107926325686},
  {"polarity":1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0.02,0,1],"base":-5.6059999999999985e-12,"collector":1.1150000000000002e-11},
  {"polarity":1,"vb":0,"vc":5,"model":[1e-13,1,1,0.01,0,1],"base":-5.1000000000000005e-12,"collector":1.0455e-11},
  {"polarity":1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0.01,0,1],"base":1.187107476325736e-05,"collector":0.0012393406842820074},
  {"polarity":1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0.01,0,1],"base":1.1871078763257354e-05,"collector":0.001191856359032984},
  {"polarity":1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0.01,0,1],"base":3.672577842285368e-05,"collector":0.0011315872618706546},
  {"polarity":1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0.01,0,1],"base":0.0011989790055889314,"collector":-0.0011871079263256756},
  {"polarity":1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0.01,0,1],"base":-5.606e-12,"collector":1.0875000000000001e-11},
  {"polarity":1,"vb":0,"vc":5,"model":[1e-13,1,1,0,0.02,1],"base":-5.1e-12,"collector":1.02e-11},
  {"polarity":1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0,0.02,1],"base":1.187107476325736e-05,"collector":0.0011728626401557682},
  {"polarity":1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0,0.02,1],"base":1.1871078763257354e-05,"collector":0.001172862632203774},
  {"polarity":1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0,0.02,1],"base":3.672577842286062e-05,"collector":0.001123451489280487},
  {"polarity":1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0,0.02,1],"base":0.0011989790055889418,"collector":-0.001187107926325686},
  {"polarity":1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0,0.02,1],"base":-5.606000000000001e-12,"collector":1.065e-11},
  {"polarity":1,"vb":0,"vc":5,"model":[1e-13,1,1,0.02,0.03,1],"base":-5.100000000000002e-12,"collector":1.071e-11},
  {"polarity":1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0.02,0.03,1],"base":1.187107476325736e-05,"collector":0.0012702054904834756},
  {"polarity":1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0.02,0.03,1],"base":1.1871078763257354e-05,"collector":0.0011752368480574258},
  {"polarity":1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0.02,0.03,1],"base":3.672577842285715e-05,"collector":0.0011048554376458337},
  {"polarity":1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0.02,0.03,1],"base":0.0011989790055889349,"collector":-0.0011871079263256756},
  {"polarity":1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0.02,0.03,1],"base":-5.605999999999999e-12,"collector":1.1225000000000002e-11},
  {"polarity":1,"vb":0,"vc":5,"model":[2e-13,1,1,0.02,0,1],"base":-5.2000000000000005e-12,"collector":1.0920000000000001e-11},
  {"polarity":1,"vb":0.6,"vc":5,"model":[2e-13,1,1,0.02,0,1],"base":2.374215392051477e-05,"collector":0.0025831468566366784},
  {"polarity":1,"vb":0.6,"vc":1,"model":[2e-13,1,1,0.02,0,1],"base":2.3742157920521695e-05,"collector":0.0023932095800725775},
  {"polarity":1,"vb":0.6,"vc":0.1,"model":[2e-13,1,1,0.02,0,1],"base":7.345155633971446e-05,"collector":0.00225155199187065},
  {"polarity":1,"vb":0.6,"vc":0,"model":[2e-13,1,1,0.02,0,1],"base":0.0023979580105718823,"collector":-0.002374215852051366},
  {"polarity":1,"vb":-0.5,"vc":5,"model":[2e-13,1,1,0.02,0,1],"base":-5.706999999999999e-12,"collector":1.1249999999999998e-11},
  {"polarity":1,"vb":0,"vc":5,"model":[1e-13,1,1,0.02,0,3],"base":-1.6999999999999998e-12,"collector":7.31e-12},
  {"polarity":1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0.02,0,3],"base":1.1871077763257377e-05,"collector":0.0012915734302383403},
  {"polarity":1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0.02,0,3],"base":1.1871079096590689e-05,"collector":0.0011966047904069493},
  {"polarity":1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0.02,0,3],"base":2.0155978983126268e-05,"collector":0.001142345795174554},
  {"polarity":1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0.02,0,3],"base":0.0004075737213718126,"collector":-0.00039570264210855854},
  {"polarity":1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0.02,0,3],"base":-1.8726666666666667e-12,"collector":7.416666666666669e-12},
  {"polarity":1,"vb":0,"vc":5,"model":[1e-13,1.5,2,0.02,0,1],"base":-5.100000000000002e-12,"collector":1.071e-11},
  {"polarity":1,"vb":0.6,"vc":5,"model":[1e-13,1.5,2,0.02,0,1],"base":5.199379365516552e-09,"collector":5.661914709680784e-07},
  {"polarity":1,"vb":0.6,"vc":1,"model":[1e-13,1.5,2,0.02,0,1],"base":5.203379365514851e-09,"collector":5.245520440439533e-07},
  {"polarity":1,"vb":0.6,"vc":0.1,"model":[1e-13,1.5,2,0.02,0,1],"base":6.780816671118138e-09,"collector":5.120459519478751e-07},
  {"polarity":1,"vb":0.6,"vc":0,"model":[1e-13,1.5,2,0.02,0,1],"base":1.6099827616163767e-08,"collector":4.924821361906336e-07},
  {"polarity":1,"vb":-0.5,"vc":5,"model":[1e-13,1.5,2,0.02,0,1],"base":-5.6059999999999985e-12,"collector":1.1150000000000002e-11},
  {"polarity":-1,"vb":0,"vc":5,"model":[1e-13,1,1,0.02,0,1],"base":5.100000000000002e-12,"collector":-1.071e-11},
  {"polarity":-1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0.02,0,1],"base":-1.187107476325736e-05,"collector":-0.0012915734332383383},
  {"polarity":-1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0.02,0,1],"base":-1.1871078763253884e-05,"collector":-0.0011966047907402866},
  {"polarity":-1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0.02,0,1],"base":-3.672577842286062e-05,"collector":-0.0011257759957348178},
  {"polarity":-1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0.02,0,1],"base":-0.0011989790055889418,"collector":0.001187107926325686},
  {"polarity":-1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0.02,0,1],"base":5.6059999999999985e-12,"collector":-1.1150000000000002e-11},
  {"polarity":-1,"vb":0,"vc":5,"model":[1e-13,1,1,0.01,0,1],"base":5.1000000000000005e-12,"collector":-1.0455e-11},
  {"polarity":-1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0.01,0,1],"base":-1.187107476325736e-05,"collector":-0.0012393406842820074},
  {"polarity":-1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0.01,0,1],"base":-1.1871078763257354e-05,"collector":-0.001191856359032984},
  {"polarity":-1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0.01,0,1],"base":-3.672577842285368e-05,"collector":-0.0011315872618706546},
  {"polarity":-1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0.01,0,1],"base":-0.0011989790055889314,"collector":0.0011871079263256756},
  {"polarity":-1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0.01,0,1],"base":5.606e-12,"collector":-1.0875000000000001e-11},
  {"polarity":-1,"vb":0,"vc":5,"model":[1e-13,1,1,0,0.02,1],"base":5.1e-12,"collector":-1.02e-11},
  {"polarity":-1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0,0.02,1],"base":-1.187107476325736e-05,"collector":-0.0011728626401557682},
  {"polarity":-1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0,0.02,1],"base":-1.1871078763257354e-05,"collector":-0.001172862632203774},
  {"polarity":-1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0,0.02,1],"base":-3.672577842286062e-05,"collector":-0.001123451489280487},
  {"polarity":-1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0,0.02,1],"base":-0.0011989790055889418,"collector":0.001187107926325686},
  {"polarity":-1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0,0.02,1],"base":5.606000000000001e-12,"collector":-1.065e-11},
  {"polarity":-1,"vb":0,"vc":5,"model":[1e-13,1,1,0.02,0.03,1],"base":5.100000000000002e-12,"collector":-1.071e-11},
  {"polarity":-1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0.02,0.03,1],"base":-1.187107476325736e-05,"collector":-0.0012702054904834756},
  {"polarity":-1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0.02,0.03,1],"base":-1.1871078763257354e-05,"collector":-0.0011752368480574258},
  {"polarity":-1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0.02,0.03,1],"base":-3.672577842285715e-05,"collector":-0.0011048554376458337},
  {"polarity":-1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0.02,0.03,1],"base":-0.0011989790055889349,"collector":0.0011871079263256756},
  {"polarity":-1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0.02,0.03,1],"base":5.605999999999999e-12,"collector":-1.1225000000000002e-11},
  {"polarity":-1,"vb":0,"vc":5,"model":[2e-13,1,1,0.02,0,1],"base":5.2000000000000005e-12,"collector":-1.0920000000000001e-11},
  {"polarity":-1,"vb":0.6,"vc":5,"model":[2e-13,1,1,0.02,0,1],"base":-2.374215392051477e-05,"collector":-0.0025831468566366784},
  {"polarity":-1,"vb":0.6,"vc":1,"model":[2e-13,1,1,0.02,0,1],"base":-2.3742157920521695e-05,"collector":-0.0023932095800725775},
  {"polarity":-1,"vb":0.6,"vc":0.1,"model":[2e-13,1,1,0.02,0,1],"base":-7.345155633971446e-05,"collector":-0.00225155199187065},
  {"polarity":-1,"vb":0.6,"vc":0,"model":[2e-13,1,1,0.02,0,1],"base":-0.0023979580105718823,"collector":0.002374215852051366},
  {"polarity":-1,"vb":-0.5,"vc":5,"model":[2e-13,1,1,0.02,0,1],"base":5.706999999999999e-12,"collector":-1.1249999999999998e-11},
  {"polarity":-1,"vb":0,"vc":5,"model":[1e-13,1,1,0.02,0,3],"base":1.6999999999999998e-12,"collector":-7.31e-12},
  {"polarity":-1,"vb":0.6,"vc":5,"model":[1e-13,1,1,0.02,0,3],"base":-1.1871077763257377e-05,"collector":-0.0012915734302383403},
  {"polarity":-1,"vb":0.6,"vc":1,"model":[1e-13,1,1,0.02,0,3],"base":-1.1871079096590689e-05,"collector":-0.0011966047904069493},
  {"polarity":-1,"vb":0.6,"vc":0.1,"model":[1e-13,1,1,0.02,0,3],"base":-2.0155978983126268e-05,"collector":-0.001142345795174554},
  {"polarity":-1,"vb":0.6,"vc":0,"model":[1e-13,1,1,0.02,0,3],"base":-0.0004075737213718126,"collector":0.00039570264210855854},
  {"polarity":-1,"vb":-0.5,"vc":5,"model":[1e-13,1,1,0.02,0,3],"base":1.8726666666666667e-12,"collector":-7.416666666666669e-12},
  {"polarity":-1,"vb":0,"vc":5,"model":[1e-13,1.5,2,0.02,0,1],"base":5.100000000000002e-12,"collector":-1.071e-11},
  {"polarity":-1,"vb":0.6,"vc":5,"model":[1e-13,1.5,2,0.02,0,1],"base":-5.199379365516552e-09,"collector":-5.661914709680784e-07},
  {"polarity":-1,"vb":0.6,"vc":1,"model":[1e-13,1.5,2,0.02,0,1],"base":-5.203379365514851e-09,"collector":-5.245520440439533e-07},
  {"polarity":-1,"vb":0.6,"vc":0.1,"model":[1e-13,1.5,2,0.02,0,1],"base":-6.780816671118138e-09,"collector":-5.120459519478751e-07},
  {"polarity":-1,"vb":0.6,"vc":0,"model":[1e-13,1.5,2,0.02,0,1],"base":-1.6099827616163767e-08,"collector":-4.924821361906336e-07},
  {"polarity":-1,"vb":-0.5,"vc":5,"model":[1e-13,1.5,2,0.02,0,1],"base":5.6059999999999985e-12,"collector":-1.1150000000000002e-11}
];

test.each(measured)("custom BJT DC model $model at $vb/$vc V, polarity $polarity", ({ polarity, vb, vc, model, base, collector }) => {
  const [saturation, nf, nr, vaf, reverseEarly, reverseBeta] = model;
  const parameters = `${saturation} 0 0 1.5 0 0 2 ${nf} ${nr} ${vaf} ${reverseEarly} ${reverseBeta}`;
  const legacy = `32 measured 0 ${parameters}
t 100 100 160 100 0 ${polarity} 0 0 100 measured
R 100 100 60 100 0 0 40 ${polarity * vb}
R 160 ${100 - polarity * 16} 200 ${100 - polarity * 16} 0 0 40 ${polarity * vc}
g 160 ${100 + polarity * 16} 160 ${140 + polarity * 16} 0`;
  const xml = `<cir><tm nm="measured" is="${saturation}" nf="${nf}" nr="${nr}" vaf="${vaf}" var="${reverseEarly}" br="${reverseBeta}"/>
<t x="100 100 160 100" pn="${polarity}" mo="measured"/>
<R x="100 100 60 100" maxv="${polarity * vb}"/>
<R x="160 ${100 - polarity * 16} 200 ${100 - polarity * 16}" maxv="${polarity * vc}"/>
<g x="160 ${100 + polarity * 16} 160 ${140 + polarity * 16}"/></cir>`;
  for (const source of [legacy, xml]) {
    const sim = new CircuitSimulation(parseCircuit(source));
    for (let reset = 0; reset < 2; reset++) {
      const state = sim.step(), transistor = state.elements[0]!;
      expect(transistor.currents[0]).toBeCloseTo(base, 14);
      expect(transistor.currents[1]).toBeCloseTo(collector, 14);
      expect(transistor.currents[2]).toBeCloseTo(-base - collector, 14);
      expect(state.elements[1]!.current).toBeCloseTo(-base, 14);
      expect(state.elements[2]!.current).toBeCloseTo(-collector, 14);
      sim.reset();
    }
  }
});

test.each(["ikf", "ikr", "ise", "isc"])("unsupported BJT model %s is rejected instead of ignored", field => {
  expect(() => parseCircuit(`<cir><tm nm="test" ${field}=".001"/></cir>`)).toThrow("unsupported transistor model");
});

test.each(["is", "nf", "nr", "br"])("BJT model %s must be positive", field => {
  expect(() => parseCircuit(`<cir><tm nm="test" ${field}="0"/></cir>`)).toThrow("transistor model");
});

test("BJT models cannot silently replace a duplicate declaration", () => {
  expect(() => parseCircuit('<cir><tm nm="test"/><tm nm="test"/></cir>')).toThrow("duplicate");
});

// Resistor loads require the nonlinear Jacobian to find the terminal bias.
// Compare matching intervals: the first solve can retain a small residual.
test.each([{"source":"<cir><tm nm=\"control\" f=\"0\" is=\"1e-13\" ikf=\"0\" ise=\"0\" ne=\"1.5\" ikr=\"0\" isc=\"0\" nc=\"2\" nf=\"1\" nr=\"1\" vaf=\"0.02\" var=\"0\" br=\"1\"/><t x=\"100 100 160 100\" pn=\"1\" be=\"100\" mo=\"control\"/><r x=\"100 100 60 100\" r=\"10000\"/><R x=\"60 100 20 100\" maxv=\"1\"/><r x=\"160 84 200 84\" r=\"1000\"/><R x=\"200 84 240 84\" maxv=\"5\"/><g x=\"160 116 160 156\"/></cir>","frames":[[0.6294426077700871,1.2485435322257283,0],[0.629442599190027,1.248543438110687,0],[0.6294425991900147,1.2485434381121523,0]],"base":3.705574008099854e-05,"collector":0.0037514565618878477},{"source":"<cir><tm nm=\"control\" f=\"0\" is=\"1e-13\" ikf=\"0\" ise=\"0\" ne=\"1.5\" ikr=\"0\" isc=\"0\" nc=\"2\" nf=\"1\" nr=\"1\" vaf=\"0.02\" var=\"0.03\" br=\"3\"/><t x=\"100 100 160 100\" pn=\"1\" be=\"100\" mo=\"control\"/><r x=\"100 100 60 100\" r=\"10000\"/><R x=\"60 100 20 100\" maxv=\"1\"/><r x=\"160 84 200 84\" r=\"1000\"/><R x=\"200 84 240 84\" maxv=\"5\"/><g x=\"160 116 160 156\"/></cir>","frames":[[0.6294426074715299,1.313688935156744,0],[0.62944259889142,1.3136888438893797,0],[0.6294425988913995,1.313688843891918,0]],"base":3.705574011086006e-05,"collector":0.003686311156108082},{"source":"<cir><tm nm=\"control\" f=\"0\" is=\"1e-13\" ikf=\"0\" ise=\"0\" ne=\"1.5\" ikr=\"0\" isc=\"0\" nc=\"2\" nf=\"1.5\" nr=\"2\" vaf=\"0.02\" var=\"0\" br=\"1\"/><t x=\"100 100 160 100\" pn=\"1\" be=\"100\" mo=\"control\"/><r x=\"100 100 60 100\" r=\"10000\"/><R x=\"60 100 20 100\" maxv=\"1\"/><r x=\"160 84 200 84\" r=\"1000\"/><R x=\"200 84 240 84\" maxv=\"5\"/><g x=\"160 116 160 156\"/></cir>","frames":[[0.8951740405286558,3.8889744715555636,0],[0.895174038638848,3.8889744508444783,0],[0.895174038638847,3.88897445084451,0]],"base":1.0482596136115307e-05,"collector":0.0011110255491554903},{"source":"<cir><tm nm=\"control\" f=\"0\" is=\"1e-13\" ikf=\"0\" ise=\"0\" ne=\"1.5\" ikr=\"0\" isc=\"0\" nc=\"2\" nf=\"1\" nr=\"1\" vaf=\"0.02\" var=\"0\" br=\"1\"/><t x=\"100 100 160 100\" pn=\"-1\" be=\"100\" mo=\"control\"/><r x=\"100 100 60 100\" r=\"10000\"/><R x=\"60 100 20 100\" maxv=\"-1\"/><r x=\"160 116 200 116\" r=\"1000\"/><R x=\"200 116 240 116\" maxv=\"-5\"/><g x=\"160 84 160 124\"/></cir>","frames":[[-0.6294426077700871,-1.2485435322257283,0],[-0.629442599190027,-1.248543438110687,0],[-0.6294425991900147,-1.2485434381121523,0]],"base":-3.705574008099854e-05,"collector":-0.0037514565618878477},{"source":"<cir><tm nm=\"control\" f=\"0\" is=\"1e-13\" ikf=\"0\" ise=\"0\" ne=\"1.5\" ikr=\"0\" isc=\"0\" nc=\"2\" nf=\"1\" nr=\"1\" vaf=\"0.02\" var=\"0.03\" br=\"3\"/><t x=\"100 100 160 100\" pn=\"-1\" be=\"100\" mo=\"control\"/><r x=\"100 100 60 100\" r=\"10000\"/><R x=\"60 100 20 100\" maxv=\"-1\"/><r x=\"160 116 200 116\" r=\"1000\"/><R x=\"200 116 240 116\" maxv=\"-5\"/><g x=\"160 84 160 124\"/></cir>","frames":[[-0.6294426074715299,-1.313688935156744,0],[-0.62944259889142,-1.3136888438893797,0],[-0.6294425988913995,-1.313688843891918,0]],"base":-3.705574011086006e-05,"collector":-0.003686311156108082},{"source":"<cir><tm nm=\"control\" f=\"0\" is=\"1e-13\" ikf=\"0\" ise=\"0\" ne=\"1.5\" ikr=\"0\" isc=\"0\" nc=\"2\" nf=\"1.5\" nr=\"2\" vaf=\"0.02\" var=\"0\" br=\"1\"/><t x=\"100 100 160 100\" pn=\"-1\" be=\"100\" mo=\"control\"/><r x=\"100 100 60 100\" r=\"10000\"/><R x=\"60 100 20 100\" maxv=\"-1\"/><r x=\"160 116 200 116\" r=\"1000\"/><R x=\"200 116 240 116\" maxv=\"-5\"/><g x=\"160 84 160 124\"/></cir>","frames":[[-0.8951740405286558,-3.8889744715555636,0],[-0.895174038638848,-3.8889744508444783,0],[-0.895174038638847,-3.88897445084451,0]],"base":-1.0482596136115307e-05,"collector":-0.0011110255491554903}])("custom BJT loaded bias %#", ({ source, frames, base, collector }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (const voltages of frames) {
    const transistor = sim.step().elements[0]!;
    voltages.forEach((v, pin) => expect(transistor.voltages[pin]).toBeCloseTo(v, 10));
  }
  const transistor = sim.snapshot().elements[0]!;
  expect(transistor.currents[0]).toBeCloseTo(base, 12);
  expect(transistor.currents[1]).toBeCloseTo(collector, 12);
});
