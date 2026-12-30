import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";
import { scopeMeasurement } from "./scope-measurement.js";

// Public API controls: independent 100 MΩ voltage port and ideal current port.
test.each([
  {
    "source": "<cir><WattmeterTrue x=\"160 80 272 80\" w=\"32\" meter=\"1\"/><R x=\"160 80 112 80\" maxv=\"5\"/><r x=\"272 80 272 200\" r=\"100\"/><g x=\"272 200 272 224\"/><R x=\"80 112 32 112\" maxv=\"2\"/><r x=\"80 112 160 112\" r=\"1000\"/><g x=\"272 112 304 112\"/></cir>",
    "volts": [
      0,
      1.999980000199998,
      5,
      5
    ],
    "current": 0.05
  },
  {
    "source": "<cir><WattmeterTrue x=\"160 80 272 80\" w=\"32\" meter=\"1\"/><R x=\"160 80 112 80\" maxv=\"5\"/><r x=\"272 80 272 200\" r=\"100\"/><g x=\"272 200 272 224\"/><R x=\"80 112 32 112\" maxv=\"2\"/><r x=\"80 112 160 112\" r=\"1000000000\"/><g x=\"272 112 304 112\"/></cir>",
    "volts": [
      0,
      0.18181818181818182,
      5,
      5
    ],
    "current": 0.05
  },
  {
    "source": "<cir><WattmeterTrue x=\"160 80 272 80\" w=\"32\" meter=\"1\"/><R x=\"160 80 112 80\" maxv=\"5\"/><r x=\"272 80 272 200\" r=\"100\"/><g x=\"272 200 272 224\"/><R x=\"80 112 32 112\" maxv=\"2\"/><r x=\"80 112 160 112\" r=\"1000000000000\"/><g x=\"272 112 304 112\"/></cir>",
    "volts": [
      0,
      0.00019998000199980003,
      5,
      5
    ],
    "current": 0.05
  }
])("wattmeter input loading: $source", ({ source, volts, current }) => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  for (let run = 0; run < 2; run++) {
    const state = sim.step().elements[0]!;
    state.voltages.forEach((value, pin) => expect(value).toBeCloseTo(volts[pin]!, 12));
    expect(state.voltage).toBeCloseTo(volts[1]! - volts[0]!, 12);
    expect(state.current).toBeCloseTo(current, 12);
    expect(state.currents).toEqual([-state.voltage * 1e-8, state.voltage * 1e-8, current, -current]);
    expect(scopeMeasurement(circuit.elements[0]!, state, 7)).toEqual({ value: state.voltage * current, unit: "W" });
    sim.reset();
  }
});

test.each([
  {
    "source": "<cir><WattmeterTrue x=\"300 300 412 300\" w=\"32\" meter=\"1\"/><R x=\"300 300 252 252\" maxv=\"5\"/><r x=\"412 300 532 420\" r=\"100\"/><g x=\"532 420 532 452\"/><R x=\"300 332 236 268\" maxv=\"2\"/><g x=\"412 332 460 380\"/><R x=\"300 268 236 204\" maxv=\"3\"/><g x=\"412 268 460 316\"/></cir>",
    "pins": [
      [
        412,
        332
      ],
      [
        300,
        332
      ],
      [
        300,
        300
      ],
      [
        412,
        300
      ]
    ],
    "volts": [
      0,
      2,
      5,
      5
    ]
  },
  {
    "source": "<cir><WattmeterTrue x=\"300 300 300 412\" w=\"32\" meter=\"1\"/><R x=\"300 300 252 252\" maxv=\"5\"/><r x=\"300 412 420 532\" r=\"100\"/><g x=\"420 532 420 564\"/><R x=\"268 300 204 236\" maxv=\"2\"/><g x=\"268 412 316 460\"/><R x=\"332 300 268 236\" maxv=\"3\"/><g x=\"332 412 380 460\"/></cir>",
    "pins": [
      [
        332,
        412
      ],
      [
        332,
        300
      ],
      [
        300,
        300
      ],
      [
        300,
        412
      ]
    ],
    "volts": [
      0,
      3,
      5,
      5
    ]
  },
  {
    "source": "<cir><WattmeterTrue x=\"300 300 188 300\" w=\"32\" meter=\"1\"/><R x=\"300 300 252 252\" maxv=\"5\"/><r x=\"188 300 308 420\" r=\"100\"/><g x=\"308 420 308 452\"/><R x=\"300 268 236 204\" maxv=\"2\"/><g x=\"188 268 236 316\"/><R x=\"300 332 236 268\" maxv=\"3\"/><g x=\"188 332 236 380\"/></cir>",
    "pins": [
      [
        188,
        332
      ],
      [
        300,
        332
      ],
      [
        300,
        300
      ],
      [
        188,
        300
      ]
    ],
    "volts": [
      0,
      3,
      5,
      5
    ]
  },
  {
    "source": "<cir><WattmeterTrue x=\"300 300 300 188\" w=\"32\" meter=\"1\"/><R x=\"300 300 252 252\" maxv=\"5\"/><r x=\"300 188 420 308\" r=\"100\"/><g x=\"420 308 420 340\"/><R x=\"332 300 268 236\" maxv=\"2\"/><g x=\"332 188 380 236\"/><R x=\"268 300 204 236\" maxv=\"3\"/><g x=\"268 188 316 236\"/></cir>",
    "pins": [
      [
        332,
        188
      ],
      [
        332,
        300
      ],
      [
        300,
        300
      ],
      [
        300,
        188
      ]
    ],
    "volts": [
      0,
      2,
      5,
      5
    ]
  },
  {
    "source": "<cir><WattmeterTrue x=\"300 300 380 380\" w=\"32\" meter=\"1\"/><R x=\"300 300 252 252\" maxv=\"5\"/><r x=\"380 380 500 500\" r=\"100\"/><g x=\"500 500 500 532\"/><R x=\"277 323 213 259\" maxv=\"2\"/><g x=\"357 403 405 451\"/><R x=\"323 277 259 213\" maxv=\"3\"/><g x=\"403 357 451 405\"/></cir>",
    "pins": [
      [
        403,
        357
      ],
      [
        323,
        277
      ],
      [
        300,
        300
      ],
      [
        380,
        380
      ]
    ],
    "volts": [
      0,
      3,
      5,
      5
    ]
  },
  {
    "source": "<cir><WattmeterTrue x=\"300 300 220 380\" w=\"32\" meter=\"1\"/><R x=\"300 300 252 252\" maxv=\"5\"/><r x=\"220 380 340 500\" r=\"100\"/><g x=\"340 500 340 532\"/><R x=\"277 277 213 213\" maxv=\"2\"/><g x=\"197 357 245 405\"/><R x=\"323 323 259 259\" maxv=\"3\"/><g x=\"243 403 291 451\"/></cir>",
    "pins": [
      [
        243,
        403
      ],
      [
        323,
        323
      ],
      [
        300,
        300
      ],
      [
        220,
        380
      ]
    ],
    "volts": [
      0,
      3,
      5,
      5
    ]
  },
  {
    "source": "<cir><WattmeterTrue x=\"300 300 220 220\" w=\"32\" meter=\"1\"/><R x=\"300 300 252 252\" maxv=\"5\"/><r x=\"220 220 340 340\" r=\"100\"/><g x=\"340 340 340 372\"/><R x=\"323 277 259 213\" maxv=\"2\"/><g x=\"243 197 291 245\"/><R x=\"277 323 213 259\" maxv=\"3\"/><g x=\"197 243 245 291\"/></cir>",
    "pins": [
      [
        243,
        197
      ],
      [
        323,
        277
      ],
      [
        300,
        300
      ],
      [
        220,
        220
      ]
    ],
    "volts": [
      0,
      2,
      5,
      5
    ]
  },
  {
    "source": "<cir><WattmeterTrue x=\"300 300 380 220\" w=\"32\" meter=\"1\"/><R x=\"300 300 252 252\" maxv=\"5\"/><r x=\"380 220 500 340\" r=\"100\"/><g x=\"500 340 500 372\"/><R x=\"323 323 259 259\" maxv=\"2\"/><g x=\"403 243 451 291\"/><R x=\"277 277 213 213\" maxv=\"3\"/><g x=\"357 197 405 245\"/></cir>",
    "pins": [
      [
        403,
        243
      ],
      [
        323,
        323
      ],
      [
        300,
        300
      ],
      [
        380,
        220
      ]
    ],
    "volts": [
      0,
      2,
      5,
      5
    ]
  }
])("wattmeter terminals preserve saved orientation: $source", ({ source, pins, volts }) => {
  const circuit = parseCircuit(source);
  expect(elementPins(circuit.elements[0]!)).toEqual(pins);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltages).toEqual(volts);
  const svg = renderCircuit(circuit, state);
  for (const label of ["M", "L", "C", "V"]) expect(svg).toContain(`>${label}</text>`);
});

test("wattmeter default width collapses the voltage port without changing current sensing", () => {
  const circuit = parseCircuit('<cir><WattmeterTrue x="160 80 272 80"/><R x="160 80 112 80" maxv="5"/><r x="272 80 272 200" r="100"/><g x="272 200 272 224"/></cir>');
  expect(circuit.elements[0]!.params).toEqual([0, 0]);
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[0]!.voltages).toEqual([5, 5, 5, 5]);
  expect(state.elements[0]!.current).toBe(.05);
  expect(renderCircuit(circuit, state)).toContain('>0 W</text>');
});

test.each(["2", "3", "-1"])("rejects invalid wattmeter measurement %s", meter => {
  expect(() => parseCircuit(`<cir><WattmeterTrue x="0 0 112 0" w="32" meter="${meter}"/></cir>`)).toThrow("measurement");
});

// Averaged display observations include startup and completed-cycle updates.
test.each([
{"source":"<cir ts=\".0001\"><WattmeterTrue x=\"160 80 272 80\" w=\"32\" meter=\"1\"/><R x=\"160 80 112 80\" wf=\"1\" fr=\"50\" maxv=\"5\"/><r x=\"272 80 272 200\" r=\"100\"/><g x=\"272 200 272 224\"/><R x=\"160 112 112 112\" wf=\"1\" fr=\"50\" maxv=\"2\" phaseShift=\"0\"/><g x=\"272 112 304 112\"/></cir>","samples":[[1,0.0],[2,4.9332e-05],[3,0.00016431],[100,0.05],[123,0.043406],[124,0.044119],[177,0.044119],[203,0.044119],[227,0.05],[303,0.05],[528,0.050061999999999995],[628,0.05],[801,0.05]]},
{"source":"<cir ts=\".0001\"><WattmeterTrue x=\"160 80 272 80\" w=\"32\" meter=\"1\"/><R x=\"160 80 112 80\" wf=\"1\" fr=\"50\" maxv=\"5\"/><r x=\"272 80 272 200\" r=\"100\"/><g x=\"272 200 272 224\"/><R x=\"160 112 112 112\" wf=\"1\" fr=\"50\" maxv=\"2\" phaseShift=\"1.5707963267948966\"/><g x=\"272 112 304 112\"/></cir>","samples":[[1,0.0],[2,0.00157],[3,0.0031349999999999998],[100,0.0],[123,0.0],[124,0.0],[177,0.0],[203,6.2046e-05],[227,6.2046e-05],[303,0.0],[528,0.0],[628,0.0],[801,0.0]]},
{"source":"<cir ts=\".0001\"><WattmeterTrue x=\"160 80 272 80\" w=\"32\" meter=\"1\"/><R x=\"160 80 112 80\" wf=\"1\" fr=\"50\" maxv=\"5\"/><r x=\"272 80 272 200\" r=\"100\"/><g x=\"272 200 272 224\"/><R x=\"160 112 112 112\" wf=\"1\" fr=\"50\" maxv=\"2\" phaseShift=\"3.141592653589793\"/><g x=\"272 112 304 112\"/></cir>","samples":[[1,0.0],[2,-4.9332e-05],[3,-0.00016431],[100,-0.05],[123,-0.043406],[124,-0.043408],[177,-0.05006],[203,-0.05006],[227,-0.05006],[303,-0.05],[528,-0.049938],[628,-0.05],[801,-0.05]]},
{"source":"<cir ts=\".0001\"><WattmeterTrue x=\"160 80 272 80\" w=\"32\" meter=\"1\"/><R x=\"160 80 112 80\" maxv=\"5\"/><r x=\"272 80 272 200\" r=\"100\"/><g x=\"272 200 272 224\"/><R x=\"160 112 112 112\" wf=\"2\" fr=\"50\" maxv=\"2\" bias=\"0\"/><g x=\"272 112 304 112\"/></cir>","samples":[[1,0.1],[2,0.1],[3,0.1],[100,0.1],[101,0.1],[201,0.000497512],[202,-0.002041],[401,0.000502513],[601,0.0],[801,0.0]]},
{"source":"<cir ts=\".0001\"><WattmeterTrue x=\"160 80 272 80\" w=\"32\" meter=\"1\"/><R x=\"160 80 112 80\" maxv=\"5\"/><r x=\"272 80 272 200\" r=\"100\"/><g x=\"272 200 272 224\"/><R x=\"160 112 112 112\" wf=\"2\" fr=\"50\" maxv=\"2\" bias=\"2\"/><g x=\"272 112 304 112\"/></cir>","samples":[[1,0.2],[2,0.2],[3,0.2],[100,0.2],[101,0.2],[201,0.100498],[202,0.097959],[401,0.10050300000000001],[601,0.1],[801,0.1]]}
])("wattmeter average follows measured cycle updates: $source", ({ source, samples }) => {
  const sim = new CircuitSimulation(parseCircuit(source));
  for (let run = 0; run < 2; run++) {
    let completed = 0;
    for (const [step, average] of samples) {
      while (completed < step!) { sim.step(); completed++; }
      expect(sim.snapshot().elements[0]).toHaveProperty("averagePower", expect.closeTo(average!, 6));
    }
    sim.reset();
  }
});
