import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { scopeMeasurement } from "./scope-measurement.js";

// Live voltage/current and exported-temperature measurements.
test.each([
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"100\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": -0.010454765015002922},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"200\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": -0.008882188516120862},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"293\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.22389642895592846},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"300\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.13888836756377007},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"400\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.028282908499199285},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"600\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.015122746510610971},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"800\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.011878923301951443},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"1000\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.010351032017778447},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"1500\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.008585026879520107},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"2000\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0077504120922300785},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"2500\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.007235568771023374},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"3000\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.006869163779177013},
  {"source": "<cir ts=\"1e-12\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"3500\" np=\"100\" nv=\"120\" wa=\".4\" co=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.00658195544977442},
  {"source": "<cir ts=\".000001\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" /><g x=\"160 192 160 224\"/></cir>", "current": 0.13888836756377007},
  {"source": "<cir ts=\".000001\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"5390\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.00552232878042267},
  {"source": "<cir ts=\".000001\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"6000\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.00552232878042267},
  {"source": "<cir ts=\".000001\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"10000\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.00552232878042267},
  {"source": "<cir ts=\".000001\"><R x=\"160 80 112 80\" maxv=\"1\"/><Lamp x=\"160 80 160 192\" te=\"300\" np=\".5\" nv=\"6\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.27777673512754014}
])("lamp resistance follows saved temperature: $source", ({ source, current }) => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  const state = sim.step().elements[1]!;
  expect(state.current).toBeCloseTo(current, 12);
  expect(state.resistance).toBeCloseTo(1 / current, 10);
  expect(scopeMeasurement(circuit.elements[1]!, state, 2)).toEqual({ value: state.resistance, unit: "Ω" });
});

test.each([
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"120\"/><Lamp x=\"160 80 160 192\" te=\"293\" np=\"100\" nv=\"120\" wa=\"0.4\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[26.867571474711415, 293.0017148456639], [26.863424851985457, 313.53412189192403], [9.933171854212372, 334.0583303344217], [6.429778345931259, 341.64036012901846], [5.744323680196945, 346.54343548397], [5.386153621861196, 350.9215236468461], [5.108972533110924, 355.0248457858084], [4.8790080832814455, 358.91535644488755], [4.683333481348416, 362.6291880679254], [4.513906604657827, 366.1925863177519], [4.365173339185903, 369.6256450880892], [4.233129011004025, 372.9442092073814], [4.114794932735153, 376.1610594750211], [4.007899040638381, 379.28669741340127], [3.91067146861112, 382.32988578847585], [3.821708729764348, 385.2980327870114]]},
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"0\"/><Lamp x=\"160 80 160 192\" te=\"400\" np=\"100\" nv=\"120\" wa=\"0.4\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[0, 399.97550220480156], [0, 399.9510104110228], [0, 399.9265246171936], [0, 399.90204482184396], [0, 399.87757102350446], [0, 399.853103220706], [0, 399.8286414119797], [0, 399.8041855958572], [0, 399.77973577087045], [0, 399.7552919355518], [0, 399.73085408843383], [0, 399.7064222280496], [0, 399.68199635293246], [0, 399.6575764616162], [0, 399.63316255263493], [0, 399.60875462452304]]},
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"0\"/><Lamp x=\"160 80 160 192\" te=\"1000\" np=\"100\" nv=\"120\" wa=\"0.4\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[0, 999.828515433611], [0, 999.6570728771599], [0, 999.4856723203551], [0, 999.3143137529077], [0, 999.1429971645312], [0, 998.9717225449416], [0, 998.8004898838576], [0, 998.6292991710002], [0, 998.4581503960931], [0, 998.2870435488622], [0, 998.1159786190365], [0, 997.9449555963469], [0, 997.773974470527], [0, 997.6030352313132], [0, 997.4321378684442], [0, 997.2612823716612]]},
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"0\"/><Lamp x=\"160 80 160 192\" te=\"3000\" np=\"100\" nv=\"120\" wa=\"0.4\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[0, 2999.338559529642], [0, 2998.6772810976163], [0, 2998.0161646642264], [0, 2997.3552101897862], [0, 2996.6944176346196], [0, 2996.03378695906], [0, 2995.37331812345], [0, 2994.713011088143], [0, 2994.0528658135013], [0, 2993.392882259897], [0, 2992.7330603877117], [0, 2992.0734001573373], [0, 2991.4139015291753], [0, 2990.7545644636366], [0, 2990.095388921142], [0, 2989.4363748621213]]},
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"60\"/><Lamp x=\"160 80 160 192\" te=\"293\" np=\"100\" nv=\"120\" wa=\"0.4\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[13.433785737355707, 293.0017148456639], [13.431712425992728, 298.1361024264023], [9.248746819488467, 303.2684400412028], [7.121961468169073, 306.8013263825639], [6.176519474855395, 309.5207621481806], [5.615894289437482, 311.8783048148449], [5.213177934271164, 314.0210707592517], [4.898950341732104, 316.0094451368617], [4.642977287492578, 317.8772748472104], [4.428475864577925, 319.6468468480474], [4.244952648166929, 321.33403035876154], [4.0853819190924865, 322.9506814675034], [3.944830180682897, 324.5059690274895], [3.819704826051664, 326.0071746949135], [3.7073126307816695, 327.46020570768655], [3.60558586936185, 328.8699388509832]]},
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"120\"/><Lamp x=\"160 80 160 192\" te=\"293\" np=\"100\" nv=\"120\" wa=\"0.8\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[26.867571474711415, 293.0017148456639], [26.863424851985457, 303.2687755815762], [14.243713067020678, 313.5317368056091], [9.9338447597121, 318.9705455245027], [8.626025635219444, 322.76134192475575], [7.921429425029099, 326.0515286172377], [7.408216595874189, 329.0717028153167], [7.000186226203916, 331.89505289399636], [6.663289560600361, 334.561814341713], [6.378173691508489, 337.0992037145959], [6.132372184058993, 339.5270366975529], [5.917349112620775, 341.860361045595], [5.727007570405962, 344.110959489333], [5.556847549721345, 346.2882824156021], [5.403458331279067, 348.4000585692384], [5.264197229652966, 350.4527116614244]]},
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"0\"/><Lamp x=\"160 80 160 192\" te=\"400\" np=\"100\" nv=\"120\" wa=\"0.4\" co=\"0.8\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[0, 399.9877511024008], [0, 399.97550370515654], [0, 399.96325780808337], [0, 399.95101341099763], [0, 399.93877051371555], [0, 399.9265291160534], [0, 399.91428921782756], [0, 399.90205081885426], [0, 399.8898139189499], [0, 399.87757851793094], [0, 399.8653446156137], [0, 399.8531122118146], [0, 399.8408813063502], [0, 399.8286518990368], [0, 399.81642398969103], [0, 399.80419757812933]]},
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"0\"/><Lamp x=\"160 80 160 192\" te=\"400\" np=\"50\" nv=\"120\" wa=\"0.4\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[0, 399.97550220480156], [0, 399.9510104110228], [0, 399.9265246171936], [0, 399.90204482184396], [0, 399.87757102350446], [0, 399.853103220706], [0, 399.8286414119797], [0, 399.8041855958572], [0, 399.77973577087045], [0, 399.7552919355518], [0, 399.73085408843383], [0, 399.7064222280496], [0, 399.68199635293246], [0, 399.6575764616162], [0, 399.63316255263493], [0, 399.60875462452304]]},
  {"source": "<cir ts=\"0.0001\"><R x=\"160 80 112 80\" maxv=\"120\"/><Lamp x=\"160 80 160 192\" te=\"293\" np=\"50\" nv=\"120\" wa=\"0.4\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[13.433785737355707, 293.0017148456639], [13.431712425992728, 313.53412189192403], [4.966585927106186, 334.0583303344217], [3.2148891729656297, 341.64036012901846], [2.8721618400984723, 346.54343548397], [2.693076810930598, 350.9215236468461], [2.554486266555462, 355.0248457858084], [2.4395040416407228, 358.91535644488755], [2.341666740674208, 362.6291880679254], [2.2569533023289137, 366.1925863177519], [2.1825866695929514, 369.6256450880892], [2.1165645055020126, 372.9442092073814], [2.0573974663675765, 376.1610594750211], [2.0039495203191904, 379.28669741340127], [1.95533573430556, 382.32988578847585], [1.910854364882174, 385.2980327870114]]},
  {"source": "<cir ts=\"0.000005\"><R x=\"160 80 112 80\" maxv=\"6\"/><Lamp x=\"160 80 160 192\" te=\"293\" np=\"0.5\" nv=\"6\" wa=\"0.04\" co=\"0.04\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[2.6867571474711416, 293.0008574228319], [2.6865497995742142, 303.2683187508533], [1.4243998801063282, 313.53373011276744], [0.9933282380016283, 318.97497202393646], [0.8625118479184178, 322.7683416827747], [0.7920249689902648, 326.06137268347896], [0.7406795980741644, 329.08465671248405], [0.69985485803345, 331.9113701103936], [0.6661452838152715, 334.5817382627675], [0.6376151798374087, 337.1229687060084], [0.6130176300548854, 339.55486898728117], [0.591498850412187, 341.8924795269909], [0.5724490095411089, 344.1475764339204], [0.555417999491057, 346.3296040941393], [0.5400646642878603, 348.4462857898116], [0.5261246679268552, 350.50404023598986]]},
  {"source": "<cir ts=\"0.001\"><R x=\"160 80 112 80\" maxv=\"120\"/><Lamp x=\"160 80 160 192\" te=\"293\" np=\"100\" nv=\"120\" wa=\"0.4\" co=\"0.4\"/><g x=\"160 192 160 224\"/></cir>", "samples": [[26.867571474711415, 293.0171484566389], [26.826165493091253, 497.8884091583571], [2.268826126038092, 701.9420769043767], [1.5729418229116623, 718.2562711477578], [1.5441454718233123, 729.2246683331227], [1.5258879006340396, 739.9466350601774], [1.5088285332211295, 750.5031288805129], [1.4927426951314902, 760.9036909760096], [1.4775394124535153, 771.1561261046904], [1.4631404206002114, 781.2675262660771], [1.4494769161092396, 791.2443693506508], [1.4364881146084376, 801.0925927814588], [1.4241200817254902, 810.8176559803962], [1.4123247667698007, 820.4245937676278], [1.4010591986196483, 829.9180622624158], [1.3902848124811986, 839.3023785404721]]}
])("lamp heating and cooling preserve every sampled interval: $source", ({ source, samples }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (const [current, temperature] of samples) {
    const state = sim.step().elements[1]!;
    expect(state.current).toBeCloseTo(current!, 10);
    expect(state.temperature).toBeCloseTo(temperature!, 9);
  }
});

test("reset cools a saved hot lamp before the first electrical interval", () => {
  const circuit = parseCircuit(`<cir ts="1e-5">
    <Lamp x="128 80 224 80" te="1200" np="0.5" nv="6" wa="0.04" co="0.04"/>
    <R x="128 80 80 80" maxv="6"/>
    <r x="224 80 224 112" r="7.2"/>
    <g x="224 112 224 128"/>
  </cir>`);
  const sim = new CircuitSimulation(circuit);
  expect(sim.snapshot().elements[0]!.temperature).toBe(1200);
  expect(sim.step().elements[0]!.current).toBeCloseTo(0.09972980264449019, 12);
  sim.reset();
  const reset = sim.snapshot();
  expect(reset.elements[0]).toMatchObject({ temperature: 300, voltage: 0, current: 0, voltages: [0, 0] });
  expect(reset.elements[0]!.resistance).toBeCloseTo(3.6000135, 6);
  expect(renderCircuit(circuit, reset)).not.toContain('fill="rgb(');
  // Native LampElm.reset() measurements for this circuit.
  const state = sim.step();
  expect(state.elements[0]!.temperature).toBe(300);
  expect(state.elements[0]!.current).toBeCloseTo(0.5555548604536579, 12);
  expect(state.elements[2]!.voltage).toBeCloseTo(3.999994995266335, 12);
});

for (const savedTemperature of [293, 300, 1200, 2600])
for (const [nominalVoltage, nominalPower] of [[6, .5], [120, 100]] as const)
for (const supplyScale of [0, 1, -1])
for (const loadScale of [.1, 1])
for (const [warmTime, coolTime] of [[.04, .04], [.8, .4]] as const)
for (const dt of [1e-5, 1e-4]) {
  test(`lamp import and ambient reset: ${savedTemperature} K, ${nominalVoltage} V/${nominalPower} W, supply ${supplyScale}, load ${loadScale}, thermal ${warmTime}/${coolTime}, dt ${dt}`, () => {
    const nominalResistance = nominalVoltage ** 2 / nominalPower;
    const load = nominalResistance * loadScale, supply = nominalVoltage * supplyScale;
    const circuit = parseCircuit(`<cir ts="${dt}">
      <Lamp x="128 80 224 80" te="${savedTemperature}" np="${nominalPower}" nv="${nominalVoltage}" wa="${warmTime}" co="${coolTime}"/>
      <R x="128 80 80 80" maxv="${supply}"/>
      <r x="224 80 224 112" r="${load}"/>
      <g x="224 112 224 128"/>
    </cir>`);
    const sim = new CircuitSimulation(circuit);
    // Independent series-circuit replay using the native filament curve,
    // previous-interval Joule heating, then cooling toward 300 K.
    const resistanceAt = (temperature: number) => nominalResistance * (1.26104
      - 4.90662 * Math.sqrt(17.1839 / temperature - .00318794) - 7.8569 / (temperature - 187.56));
    const heatCapacity = .000157 * nominalPower * warmTime / .4;
    const coolingTime = .000157 * coolTime / .4 * 2600;
    for (const initialTemperature of [savedTemperature, 300, 300]) {
      const initial = sim.snapshot();
      expect(initial.time).toBe(0);
      expect(initial.elements[0]!.temperature).toBe(initialTemperature);
      expect(initial.elements[0]!.resistance).toBeCloseTo(resistanceAt(initialTemperature), 10);
      expect(initial.elements[0]!.voltage).toBe(0);
      expect(initial.elements[0]!.current).toBe(0);
      let temperature = initialTemperature, previousPower = 0;
      for (let step = 0; step < 32; step++) {
        const resistance = resistanceAt(temperature);
        temperature += previousPower * dt / heatCapacity;
        temperature -= (temperature - 300) * dt / coolingTime;
        const current = supply / (resistance + load);
        const state = sim.step(), lamp = state.elements[0]!, resistor = state.elements[2]!;
        expect(lamp.resistance).toBeCloseTo(resistance, 9);
        expect(lamp.temperature).toBeCloseTo(temperature, 9);
        expect(lamp.current).toBeCloseTo(current, 10);
        expect(lamp.voltage).toBeCloseTo(current * resistance, 10);
        expect(lamp.voltages[0]).toBeCloseTo(supply, 10);
        expect(lamp.voltages[1]).toBeCloseTo(current * load, 10);
        expect(resistor.current).toBeCloseTo(current, 10);
        expect(resistor.voltage).toBeCloseTo(current * load, 10);
        previousPower = current ** 2 * resistance;
      }
      sim.reset();
    }
    expect(circuit.elements[0]!.params[0]).toBe(savedTemperature);
  });
}

test("legacy lamp preserves thermal parameters and offset filament", () => {
  const circuit = parseCircuit("181 0 0 112 0 0 293 100 120 .4 .4");
  expect(circuit.elements[0]!.params).toEqual([293, 100, 120, .4, .4]);
  expect(new CircuitSimulation(circuit).snapshot().elements[0]!.temperature).toBe(293);
  expect(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot())).toContain('data-lamp-bulb="true"');
});

test.each(["0 100 120 .4 .4", "300 0 120 .4 .4", "300 100 0 .4 .4", "300 100 120 0 .4", "300 100 120 .4 0"])("rejects invalid lamp coefficients %s", params => {
  expect(() => parseCircuit(`181 0 0 112 0 0 ${params}`)).toThrow("lamp parameters must be positive");
});

// Interior pixel colors measured from the rendered reference after one interval.
test.each([
  {"temperature": 1000, "rgb": [127, 0, 0]},
  {"temperature": 1200, "rgb": [254, 0, 0]},
  {"temperature": 1400, "rgb": [255, 101, 0]},
  {"temperature": 1600, "rgb": [255, 203, 0]},
  {"temperature": 1800, "rgb": [255, 255, 36]},
  {"temperature": 2000, "rgb": [255, 255, 109]},
  {"temperature": 2200, "rgb": [255, 255, 182]},
  {"temperature": 2500, "rgb": [255, 255, 255]},
  {"temperature": 3000, "rgb": [255, 255, 255]},
  {"temperature": 3500, "rgb": [255, 255, 255]}
])("filament glow at $temperature K", ({ temperature, rgb }) => {
  const circuit = parseCircuit(`<cir ts="1e-12"><R x="160 80 112 80" maxv="1"/><Lamp x="160 80 160 192" te="${temperature}"/><g x="160 192 160 224"/></cir>`);
  const state = new CircuitSimulation(circuit).step();
  expect(renderCircuit(circuit, state)).toContain(`fill="rgb(${rgb.join(",")})"`);
});
