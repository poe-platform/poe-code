import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Independent live probes include integer temperature/resistance rounding and
// the imported slider's whole-percent positions.
test.each([
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" /><g x=\"160 192 160 224\"/></cir>", "current": 0.0005, "temperature": 25.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\"0\" st=\"Temperature\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0003992972368631209, "temperature": 20.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\".25\" st=\"Temperature\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0004574146921599122, "temperature": 23.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\".5\" st=\"Temperature\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0005, "temperature": 25.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\".75\" st=\"Temperature\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0005459111256687411, "temperature": 27.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\"1\" st=\"Temperature\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0006215040397762585, "temperature": 30.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"4700\" r50=\"2000\" mnt=\"-20\" mxt=\"120\" ps=\"0\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.00015721292919129669, "temperature": -19.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"4700\" r50=\"2000\" mnt=\"-20\" mxt=\"120\" ps=\".5\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0025, "temperature": 50.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"4700\" r50=\"2000\" mnt=\"-20\" mxt=\"120\" ps=\"1\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.015015015015015015, "temperature": 119.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"10000\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0005, "temperature": 25.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"20000\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0005, "temperature": 25.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"1000\" r50=\"100\" mnt=\"25\" mxt=\"25\" ps=\".5\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.005, "temperature": 25.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\".2\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0004372922861640721, "temperature": 22.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\".3\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0004574146921599122, "temperature": 23.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\".4\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0004782858236081883, "temperature": 24.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\"-.1\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0003992972368631209, "temperature": 20.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"20\" mxt=\"30\" ps=\"1.1\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0006215040397762585, "temperature": 30.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" mnt=\"0\" mxt=\"1000\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.45454545454545453, "temperature": 342.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" mnt=\"0\" mxt=\"1000\" ps=\".34\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.45454545454545453, "temperature": 342.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" mnt=\"0\" mxt=\"1000\" ps=\".3416\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.45454545454545453, "temperature": 342.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" r25=\"10000\" r50=\"3605\" mnt=\"-40\" mxt=\"150\" ps=\".3416\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0005, "temperature": 25.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" mnt=\"0\" mxt=\"100\" ps=\".256\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0005, "temperature": 25.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" mnt=\"0\" mxt=\"100\" ps=\".265\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0005225206395652628, "temperature": 26.0},
  {"source": "<cir><R x=\"160 80 112 80\" maxv=\"5\"/><ThermistorNTC x=\"160 80 160 192\" mnt=\"0\" mxt=\"100\" ps=\".7475\"/><g x=\"160 192 160 224\"/></cir>", "current": 0.0032175032175032173, "temperature": 74.0}
])("thermistor at $temperature °C follows the measured resistance", ({ source, current, temperature }) => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  expect(circuit.elements[1]!.params[1]).toBe(temperature);
  for (let reset = 0; reset < 2; reset++) {
    const state = sim.step().elements[1]!;
    expect(state.voltages).toEqual([5, 0]);
    expect(state.current).toBeCloseTo(current, 12);
    sim.reset();
  }
});

test.each([
  'r25="0"', 'r50="-1"', 'r25=".1" r50=".05"',
  'mnt="-274" mxt="-274"', 'r25="1e300" r50="1e-300" mnt="-270" mxt="-270"'
])("thermistor rejects a nonphysical or unrepresentable resistance: %s", attrs => {
  expect(() => parseCircuit(`<cir><ThermistorNTC x="0 0 100 0" ${attrs}/></cir>`)).toThrow("thermistor");
});
