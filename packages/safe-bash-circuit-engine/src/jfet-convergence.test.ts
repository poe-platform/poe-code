import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Independent first-step JFET rails; an isolated inverter reveals another solve.
test.each([
  {"polarity": 1, "beta": null, "pin": 0, "voltage": 0.009999, "output": 5},
  {"polarity": 1, "beta": null, "pin": 0, "voltage": 0.01, "output": 0},
  {"polarity": 1, "beta": null, "pin": 0, "voltage": 0.010001, "output": 0},
  {"polarity": 1, "beta": null, "pin": 1, "voltage": 0.009999, "output": 5},
  {"polarity": 1, "beta": null, "pin": 1, "voltage": 0.01, "output": 0},
  {"polarity": 1, "beta": null, "pin": 1, "voltage": 0.010001, "output": 0},
  {"polarity": 1, "beta": null, "pin": 2, "voltage": 0.009999, "output": 5},
  {"polarity": 1, "beta": null, "pin": 2, "voltage": 0.01, "output": 0},
  {"polarity": 1, "beta": null, "pin": 2, "voltage": 0.010001, "output": 0},
  {"polarity": 1, "beta": 1, "pin": 0, "voltage": 0.009999, "output": 5},
  {"polarity": 1, "beta": 1, "pin": 0, "voltage": 0.01, "output": 0},
  {"polarity": 1, "beta": 1, "pin": 0, "voltage": 0.010001, "output": 0},
  {"polarity": 1, "beta": 1, "pin": 1, "voltage": 0.009999, "output": 5},
  {"polarity": 1, "beta": 1, "pin": 1, "voltage": 0.01, "output": 0},
  {"polarity": 1, "beta": 1, "pin": 1, "voltage": 0.010001, "output": 0},
  {"polarity": 1, "beta": 1, "pin": 2, "voltage": 0.009999, "output": 5},
  {"polarity": 1, "beta": 1, "pin": 2, "voltage": 0.01, "output": 0},
  {"polarity": 1, "beta": 1, "pin": 2, "voltage": 0.010001, "output": 0},
  {"polarity": 1, "beta": 1.001, "pin": 0, "voltage": 9.99e-05, "output": 5},
  {"polarity": 1, "beta": 1.001, "pin": 0, "voltage": 0.0001, "output": 0},
  {"polarity": 1, "beta": 1.001, "pin": 0, "voltage": 0.0001001, "output": 0},
  {"polarity": 1, "beta": 1.001, "pin": 1, "voltage": 9.99e-05, "output": 5},
  {"polarity": 1, "beta": 1.001, "pin": 1, "voltage": 0.0001001, "output": 0},
  {"polarity": 1, "beta": 1.001, "pin": 2, "voltage": 9.99e-05, "output": 5},
  {"polarity": 1, "beta": 1.001, "pin": 2, "voltage": 0.0001, "output": 0},
  {"polarity": 1, "beta": 1.001, "pin": 2, "voltage": 0.0001001, "output": 0},
  {"polarity": -1, "beta": null, "pin": 0, "voltage": 0.009999, "output": 5},
  {"polarity": -1, "beta": null, "pin": 0, "voltage": 0.01, "output": 0},
  {"polarity": -1, "beta": null, "pin": 0, "voltage": 0.010001, "output": 0},
  {"polarity": -1, "beta": null, "pin": 1, "voltage": 0.009999, "output": 5},
  {"polarity": -1, "beta": null, "pin": 1, "voltage": 0.01, "output": 0},
  {"polarity": -1, "beta": null, "pin": 1, "voltage": 0.010001, "output": 0},
  {"polarity": -1, "beta": null, "pin": 2, "voltage": 0.009999, "output": 5},
  {"polarity": -1, "beta": null, "pin": 2, "voltage": 0.01, "output": 0},
  {"polarity": -1, "beta": null, "pin": 2, "voltage": 0.010001, "output": 0},
  {"polarity": -1, "beta": 1, "pin": 0, "voltage": 0.009999, "output": 5},
  {"polarity": -1, "beta": 1, "pin": 0, "voltage": 0.01, "output": 0},
  {"polarity": -1, "beta": 1, "pin": 0, "voltage": 0.010001, "output": 0},
  {"polarity": -1, "beta": 1, "pin": 1, "voltage": 0.009999, "output": 5},
  {"polarity": -1, "beta": 1, "pin": 1, "voltage": 0.01, "output": 0},
  {"polarity": -1, "beta": 1, "pin": 1, "voltage": 0.010001, "output": 0},
  {"polarity": -1, "beta": 1, "pin": 2, "voltage": 0.009999, "output": 5},
  {"polarity": -1, "beta": 1, "pin": 2, "voltage": 0.01, "output": 0},
  {"polarity": -1, "beta": 1, "pin": 2, "voltage": 0.010001, "output": 0},
  {"polarity": -1, "beta": 1.001, "pin": 0, "voltage": 9.99e-05, "output": 5},
  {"polarity": -1, "beta": 1.001, "pin": 0, "voltage": 0.0001, "output": 0},
  {"polarity": -1, "beta": 1.001, "pin": 0, "voltage": 0.0001001, "output": 0},
  {"polarity": -1, "beta": 1.001, "pin": 1, "voltage": 9.99e-05, "output": 5},
  {"polarity": -1, "beta": 1.001, "pin": 1, "voltage": 0.0001001, "output": 0},
  {"polarity": -1, "beta": 1.001, "pin": 2, "voltage": 9.99e-05, "output": 5},
  {"polarity": -1, "beta": 1.001, "pin": 2, "voltage": 0.0001, "output": 0},
  {"polarity": -1, "beta": 1.001, "pin": 2, "voltage": 0.0001001, "output": 0}
])(
  "JFET terminal convergence: polarity=$polarity beta=$beta pin=$pin voltage=$voltage",
  ({ polarity, beta, pin, voltage, output }) => {
    const values = [0, 0, 0];
    values[pin] = polarity * voltage;
    const source = `<cir ts="1e-7"><R x="0 0 -32 0" maxv="5"/><I x="0 0 80 0"/><r x="80 0 80 80" r="1000"/><g x="80 80 80 112"/><j x="400 200 448 200" f="${polarity === 1 ? 0 : 1}" ${beta === null ? 'mo="default-jfet"' : `vt="-4" be="${beta}"`}/><R x="400 200 360 200" maxv="${values[0]}"/><R x="448 216 448 248" maxv="${values[1]}"/><R x="448 184 448 152" maxv="${values[2]}"/></cir>`;
    expect(new CircuitSimulation(parseCircuit(source)).step().elements[1]!.voltages[1]).toBe(output);
  }
);
