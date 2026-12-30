import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";
import { elementPins } from "./geometry.js";
import { scopeMeasurement } from "./scope-measurement.js";

// These independent supply currents and terminal positions were measured using
// the live public API. Port ordering is left+, right+, left−, right−.
test.each([{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"500\"/><R x=\"160 128 163 135\" maxv=\"1\"/><R x=\"272 128 275 135\" maxv=\"2\"/><R x=\"160 160 163 167\" maxv=\"3\"/><R x=\"272 160 275 167\" maxv=\"4\"/></cir>","voltages":[1,2,3,4],"currents":[-0.004,0.004,0.004,-0.004],"current":-0.004,"voltage":-1},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"500\"/><R x=\"160 128 163 135\" maxv=\"5\"/><R x=\"272 128 275 135\" maxv=\"0\"/><R x=\"160 160 163 167\" maxv=\"0\"/><R x=\"272 160 275 167\" maxv=\"0\"/></cir>","voltages":[5,0,0,0],"currents":[0,-0.01,0,0.01],"current":0,"voltage":5},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"500\"/><R x=\"160 128 163 135\" maxv=\"0\"/><R x=\"272 128 275 135\" maxv=\"5\"/><R x=\"160 160 163 167\" maxv=\"0\"/><R x=\"272 160 275 167\" maxv=\"0\"/></cir>","voltages":[0,5,0,0],"currents":[0.01,0,-0.01,0],"current":0.01,"voltage":-5},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"500\"/><R x=\"160 128 163 135\" maxv=\"4\"/><R x=\"272 128 275 135\" maxv=\"2\"/><R x=\"160 160 163 167\" maxv=\"1\"/><R x=\"272 160 275 167\" maxv=\"-1\"/></cir>","voltages":[4,2,1,-1],"currents":[0.006,-0.006,-0.006,0.006],"current":0.006,"voltage":2},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"1000\"/><R x=\"160 128 163 135\" maxv=\"1\"/><R x=\"272 128 275 135\" maxv=\"2\"/><R x=\"160 160 163 167\" maxv=\"3\"/><R x=\"272 160 275 167\" maxv=\"4\"/></cir>","voltages":[1,2,3,4],"currents":[-0.002,0.002,0.002,-0.002],"current":-0.002,"voltage":-1},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"1000\"/><R x=\"160 128 163 135\" maxv=\"5\"/><R x=\"272 128 275 135\" maxv=\"0\"/><R x=\"160 160 163 167\" maxv=\"0\"/><R x=\"272 160 275 167\" maxv=\"0\"/></cir>","voltages":[5,0,0,0],"currents":[0,-0.005,0,0.005],"current":0,"voltage":5},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"1000\"/><R x=\"160 128 163 135\" maxv=\"0\"/><R x=\"272 128 275 135\" maxv=\"5\"/><R x=\"160 160 163 167\" maxv=\"0\"/><R x=\"272 160 275 167\" maxv=\"0\"/></cir>","voltages":[0,5,0,0],"currents":[0.005,0,-0.005,0],"current":0.005,"voltage":-5},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"1000\"/><R x=\"160 128 163 135\" maxv=\"4\"/><R x=\"272 128 275 135\" maxv=\"2\"/><R x=\"160 160 163 167\" maxv=\"1\"/><R x=\"272 160 275 167\" maxv=\"-1\"/></cir>","voltages":[4,2,1,-1],"currents":[0.003,-0.003,-0.003,0.003],"current":0.003,"voltage":2},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"2000\"/><R x=\"160 128 163 135\" maxv=\"1\"/><R x=\"272 128 275 135\" maxv=\"2\"/><R x=\"160 160 163 167\" maxv=\"3\"/><R x=\"272 160 275 167\" maxv=\"4\"/></cir>","voltages":[1,2,3,4],"currents":[-0.001,0.001,0.001,-0.001],"current":-0.001,"voltage":-1},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"2000\"/><R x=\"160 128 163 135\" maxv=\"5\"/><R x=\"272 128 275 135\" maxv=\"0\"/><R x=\"160 160 163 167\" maxv=\"0\"/><R x=\"272 160 275 167\" maxv=\"0\"/></cir>","voltages":[5,0,0,0],"currents":[0,-0.0025,0,0.0025],"current":0,"voltage":5},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"2000\"/><R x=\"160 128 163 135\" maxv=\"0\"/><R x=\"272 128 275 135\" maxv=\"5\"/><R x=\"160 160 163 167\" maxv=\"0\"/><R x=\"272 160 275 167\" maxv=\"0\"/></cir>","voltages":[0,5,0,0],"currents":[0.0025,0,-0.0025,0],"current":0.0025,"voltage":-5},{"source":"<cir><Gyrator x=\"160 128 272 128\" r=\"2000\"/><R x=\"160 128 163 135\" maxv=\"4\"/><R x=\"272 128 275 135\" maxv=\"2\"/><R x=\"160 160 163 167\" maxv=\"1\"/><R x=\"272 160 275 167\" maxv=\"-1\"/></cir>","voltages":[4,2,1,-1],"currents":[0.0015,-0.0015,-0.0015,0.0015],"current":0.0015,"voltage":2}])("gyrator terminal currents %#", ({ source, voltages, currents, current, voltage }) => {
  const circuit = parseCircuit(source), sim = new CircuitSimulation(circuit);
  for (let reset = 0; reset < 2; reset++) {
    const state = sim.step(), device = state.elements[0]!;
    expect(device.voltages).toEqual(voltages);
    currents.forEach((value, pin) => expect(device.currents[pin]).toBeCloseTo(value, 14));
    expect(device.current).toBe(current);
    expect(device.voltage).toBe(voltage);
    expect(scopeMeasurement(circuit.elements[0]!, device, 0).value).toBe(voltage);
    expect(scopeMeasurement(circuit.elements[0]!, device, 3).value).toBe(current);
    expect(scopeMeasurement(circuit.elements[0]!, device, 7).value).toBeCloseTo(0, 14);
    expect(device.secondaryCharge).toBeCloseTo(currents[1]! * circuit.timeStep, 18);
    sim.reset();
  }
});

test.each([{"coords":"160 128 272 128","flags":0,"width":32,"pins":[[160,128],[272,128],[160,160],[272,160]]},{"coords":"160 128 272 128","flags":1,"width":32,"pins":[[160,128],[272,128],[160,160],[272,160]]},{"coords":"160 128 272 128","flags":2,"width":32,"pins":[[160,128],[272,128],[160,160],[272,160]]},{"coords":"272 128 160 128","flags":0,"width":32,"pins":[[272,128],[160,128],[272,160],[160,160]]},{"coords":"160 128 272 128","flags":0,"width":64,"pins":[[160,128],[272,128],[160,192],[272,192]]},{"coords":"160 128 272 128","flags":0,"width":-32,"pins":[[160,128],[272,128],[160,96],[272,96]]},{"coords":"160 128 272 240","flags":0,"width":32,"pins":[[160,128],[272,128],[160,160],[272,160]]},{"coords":"272 240 160 128","flags":0,"width":32,"pins":[[272,240],[160,240],[272,272],[160,272]]}])("gyrator geometry $coords, flags $flags, width $width", ({coords,flags,width,pins}) => {
  const circuit = parseCircuit(`<cir><Gyrator x="${coords}" f="${flags}" wi="${width}"/></cir>`);
  expect(elementPins(circuit.elements[0]!)).toEqual(pins);
});

test.each(["0", "-1", "NaN"])("reject invalid gyration resistance %s", resistance => {
  expect(() => parseCircuit(`<cir><Gyrator x="0 0 100 0" r="${resistance}"/></cir>`)).toThrow();
});

test("gyrator ports require distinct columns and nonzero integer spacing", () => {
  expect(() => parseCircuit('<cir><Gyrator x="0 0 0 100"/></cir>')).toThrow("gyrator");
  expect(() => parseCircuit('<cir><Gyrator x="0 0 100 0" wi="0"/></cir>')).toThrow("gyrator");
  expect(() => parseCircuit('<cir><Gyrator x="0 0 100 0" wi="1.5"/></cir>')).toThrow("gyrator");
});

test.each([500, 2000])("a floating %s ohm load appears as the reciprocal impedance at port one", resistance => {
  const circuit = parseCircuit(`<cir><Gyrator x="160 128 272 128"/>
    <R x="160 128 100 128" maxv="5"/><g x="160 160 160 192"/>
    <r x="272 128 272 160" r="${resistance}"/></cir>`);
  const sim = new CircuitSimulation(circuit);
  const first = sim.step().elements[0]!, second = sim.step().elements[0]!;
  expect(first.current).toBeCloseTo(5 * resistance / 1e6, 12);
  expect(first.voltages[1]! - first.voltages[3]!).toBeCloseTo(5 * resistance / 1000, 10);
  expect(second.charge).toBeCloseTo(2 * first.current * circuit.timeStep, 18);
  expect(second.secondaryCharge).toBeCloseTo(-.005 * 2 * circuit.timeStep, 18);
});
