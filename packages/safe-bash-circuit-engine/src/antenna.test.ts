import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import { elementPins } from "./geometry.js";
import { scopeMeasurement } from "./scope-measurement.js";

// Independent live antenna samples contain three AM stations and one FM signal.
test.each([
  {
    "dt": 5e-06,
    "samples": [
      {
        "step": 1,
        "value": 0
      },
      {
        "step": 2,
        "value": 1.2039577958697332
      },
      {
        "step": 3,
        "value": 2.4001491556136596
      },
      {
        "step": 8,
        "value": 7.977875806462072
      },
      {
        "step": 16,
        "value": 13.77400544543676
      },
      {
        "step": 64,
        "value": -11.282724791553893
      },
      {
        "step": 124,
        "value": -4.378240692925017
      },
      {
        "step": 457,
        "value": -0.32950314173199835
      },
      {
        "step": 1000,
        "value": 4.215598978337763
      },
      {
        "step": 2223,
        "value": 8.962378137369083
      },
      {
        "step": 7001,
        "value": 1.3125360268336488
      },
      {
        "step": 15001,
        "value": 4.468770554046846
      }
    ]
  },
  {
    "dt": 1e-05,
    "samples": [
      {
        "step": 1,
        "value": 0
      },
      {
        "step": 2,
        "value": 2.40015296804089
      },
      {
        "step": 3,
        "value": 4.735988697356467
      },
      {
        "step": 8,
        "value": 13.340458917845789
      },
      {
        "step": 16,
        "value": 8.98162322987017
      },
      {
        "step": 64,
        "value": -5.371596081061295
      },
      {
        "step": 124,
        "value": -3.3583950386825503
      },
      {
        "step": 457,
        "value": 4.286541415532373
      },
      {
        "step": 1000,
        "value": 9.67419119459231
      },
      {
        "step": 2223,
        "value": 5.0454799672159165
      },
      {
        "step": 7001,
        "value": 3.88773729283512
      },
      {
        "step": 15001,
        "value": -0.6498110932207206
      }
    ]
  }
])("antenna signal at timestep $dt", ({ dt, samples }) => {
  for (const source of [`$ 1 ${dt} 1 50 5\nA 160 160 160 112 0\nr 160 160 272 160 0 1000\ng 272 160 272 192 0`,
    `<cir ts="${dt}"><A x="160 160 160 112"/><r x="160 160 272 160" r="1000"/><g x="272 160 272 192"/></cir>`]) {
    const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
    expect(elementPins(circuit.elements[0]!)).toEqual([[160, 160]]);
    for (let reset = 0; reset < 2; reset++) {
      let step = 0;
      for (const sample of samples) {
        while (step < sample.step) { sim.step(); step++; }
        const state = sim.snapshot().elements[0]!;
        expect(state.voltage).toBeCloseTo(sample.value, 8);
        expect(state.current).toBeCloseTo(-sample.value / 1000, 10);
        expect(scopeMeasurement(circuit.elements[0]!, state, 3).value).toBeCloseTo(sample.value / 1000, 10);
      }
      // Runtime reset restores a fresh import, including all source histories.
      sim.reset();
    }
  }
});

test.each([
  {
    "attr": "",
    "samples": [
      {
        "step": 1,
        "value": 0
      },
      {
        "step": 2,
        "value": 2.40015296804089
      },
      {
        "step": 8,
        "value": 13.340458917845789
      },
      {
        "step": 16,
        "value": 8.98162322987017
      },
      {
        "step": 32,
        "value": -11.75992743420745
      },
      {
        "step": 64,
        "value": -5.371596081061295
      }
    ]
  },
  {
    "attr": "wf=\"1\" fr=\"100\" maxv=\"2\" bias=\"3\" phaseShift=\"1\" dutyCycle=\".2\"",
    "samples": [
      {
        "step": 1,
        "value": 0
      },
      {
        "step": 2,
        "value": 2.40015296804089
      },
      {
        "step": 8,
        "value": 13.340458917845789
      },
      {
        "step": 16,
        "value": 8.98162322987017
      },
      {
        "step": 32,
        "value": -11.75992743420745
      },
      {
        "step": 64,
        "value": -5.371596081061295
      }
    ]
  },
  {
    "attr": "wf=\"0\"",
    "samples": [
      {
        "step": 1,
        "value": 0
      },
      {
        "step": 2,
        "value": 0
      },
      {
        "step": 8,
        "value": 0
      },
      {
        "step": 16,
        "value": 0
      },
      {
        "step": 32,
        "value": 0
      },
      {
        "step": 64,
        "value": 0
      }
    ]
  },
  {
    "attr": "wf=\"2\"",
    "samples": [
      {
        "step": 1,
        "value": 0
      },
      {
        "step": 2,
        "value": 2.40015296804089
      },
      {
        "step": 8,
        "value": 13.340458917845789
      },
      {
        "step": 16,
        "value": 8.98162322987017
      },
      {
        "step": 32,
        "value": -11.75992743420745
      },
      {
        "step": 64,
        "value": -5.371596081061295
      }
    ]
  },
  {
    "attr": "wf=\"6\"",
    "samples": [
      {
        "step": 1,
        "value": 0
      },
      {
        "step": 2,
        "value": 2.40015296804089
      },
      {
        "step": 8,
        "value": 13.340458917845789
      },
      {
        "step": 16,
        "value": 8.98162322987017
      },
      {
        "step": 32,
        "value": -11.75992743420745
      },
      {
        "step": 64,
        "value": -5.371596081061295
      }
    ]
  },
  {
    "attr": "ir=\"100\"",
    "samples": [
      {
        "step": 1,
        "value": 0
      },
      {
        "step": 2,
        "value": 2.1819572436735366
      },
      {
        "step": 8,
        "value": 12.127689925314353
      },
      {
        "step": 16,
        "value": 8.1651120271547
      },
      {
        "step": 32,
        "value": -10.690843122006774
      },
      {
        "step": 64,
        "value": -4.883269164601177
      }
    ]
  }
])("antenna inherited settings: $attr", ({ attr, samples }) => {
  const circuit = parseCircuit(`<cir ts=".00001"><A x="160 160 160 112" ${attr}/><r x="160 160 272 160" r="1000"/><g x="272 160 272 192"/></cir>`);
  const sim = new CircuitSimulation(circuit);
  let step = 0;
  for (const sample of samples) {
    while (step < sample.step) { sim.step(); step++; }
    expect(sim.snapshot().elements[0]!.voltage).toBeCloseTo(sample.value, 10);
  }
});

// Live reference changes the integration interval after 64 samples.
test("antenna retains its phase when the timestep changes", () => {
  const sim = new CircuitSimulation(parseCircuit("<cir ts=\".00001\"><A x=\"160 160 160 112\"/><r x=\"160 160 272 160\" r=\"1000\"/><g x=\"272 160 272 192\"/></cir>"));
  for (let i = 0; i < 64; i++) sim.step();
  const values = [
    -5.80269116442653, -5.947578605689994, -6.0456577631880695, -6.097612420406636, -6.104478269852713, -6.067625869273502, -5.988741086732084, -5.869803246261446, -5.7130612028213585, -5.5210075900817746, -5.296351497045162, -5.041989839612345, -4.760977700827225, -4.4564979186638185, -4.131830202824059, -3.7903200620991444, -3.4353478214369257, -3.070298002998332, -2.6985293382461086, -2.323345668576618, -1.9479679802897274, -1.5755078059180132, -1.2089422082486747, -0.8510905459302429, -0.5045932005339044, -0.17189242452317677, 0.14478455202688645, 0.44344004072240795, 0.7223179482962911, 0.9799132962853325, 1.214979163290665, 1.4265310305602679, 1.6138485359100434, 1.776474664948707, 1.914212431978438, 2.0271191255979293, 2.11549821573981, 2.179889039439253, 2.2210544018791527, 2.239966247024991, 2.2377895682994238, 2.215864744121471, 2.1756884956299287, 2.1188936744284748, 2.047228096651236, 1.9625326459929253, 1.866718872536369, 1.7617463162234477, 1.6495997836525746, 1.53226680456724, 1.4117154899660112, 1.2898730072733366, 1.1686048795406103, 1.0496953052923985, 0.9348286835072364, 0.825572514451749, 0.7233618318138307, 0.6294853049600407, 0.5450731323403137, 0.4710868282555194, 0.4083109855747431, 0.35734707673048804, 0.31860933462617735, 0.29232273415926757
  ];
  for (const value of values) expect(sim.step(.000005).elements[0]!.voltage).toBeCloseTo(value, 9);
});
