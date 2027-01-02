import { parseXml } from "@poe-code/xml-ast";
import { expect, test } from "vitest";
import { parseCircuit, CircuitSimulation, renderCircuit } from "./index.js";
import { elementPins } from "./geometry.js";
import native from "./unijunction-native.json" with { type: "json" };
const { controls, real, orientations } = native;
// Measured through Falstad's public import/export and timestep APIs.
// The 6.5 V switching knee differs by 86.3 pA at startup; bound it to 100 pA.
// Component-law parity uses the captured integration intervals. Adaptive error
// control may accept shorter intervals; step-count parity would compare different
// physical times. Only this test control disables adaptation; captures stay intact.
test.each(controls)("unijunction startup and load currents at recorded intervals: $name", ({ source, frames }) => {
  const circuit = parseCircuit(source);
  const simulation = new CircuitSimulation({ ...circuit, flags: (circuit.flags ?? 0) & ~64 });
  let time = 0;
  for (const frame of frames) {
    const state = simulation.step(frame.dt);
    time += frame.dt;
    expect(state.time).toBe(time);
    frame.v.forEach((voltages, i) => voltages.forEach((value, pin) =>
      expect(state.elements[i]!.voltages[pin]).toBeCloseTo(value, 8)));
    frame.i.forEach((value, i) =>
      expect(Math.abs(state.elements[i]!.current * (i ? -1 : 1) - value)).toBeLessThan(1e-10));
  }
});

test.each([0, 1, 2, 3, 4, 1024, 2048, 4096])("unijunction terminal mapping for flag %s", flags => {
  const element = parseCircuit(`<cir><Unijunction x="320 240 400 240" f="${flags}"/></cir>`).elements[0]!;
  expect(elementPins(element)).toEqual([[320, 240], [400, flags & 2 ? 208 : 272], [400, 240]]);
});

test("public unijunction oscillator startup at recorded integration intervals", () => {
  const circuit = parseCircuit(real.source);
  const simulation = new CircuitSimulation({ ...circuit, flags: (circuit.flags ?? 0) & ~64 });
  let time = 0;
  real.frames.forEach((frame, n) => {
    const state = simulation.step(real.dt[n]);
    time += real.dt[n]!;
    expect(state.time).toBe(time);
    frame.forEach((voltages, i) => voltages.forEach((value, pin) =>
      expect(state.elements[i]!.voltages[pin]).toBeCloseTo(value, 8)));
  });
});

test.each(orientations)("unijunction rotated terminal mapping $dx/$dy flags $flags", ({ source, pins }) => {
  const circuit = parseCircuit(source);
  expect(elementPins(circuit.elements[0]!)).toEqual(pins);
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltages).toEqual([1, 2, 3]);
});

test("separate unijunctions keep their emitter feedback isolated", () => {
  const source = '<cir f="65" ts="5e-6"><Unijunction x="320 240 400 240"/><R x="320 240 240 240" maxv="1"/><R x="400 240 480 200" maxv="10"/><R x="400 272 480 320" maxv="0"/><Unijunction x="320 440 400 440"/><R x="320 440 240 440" maxv="7"/><R x="400 440 480 400" maxv="10"/><R x="400 472 480 520" maxv="0"/></cir>';
  const simulation = new CircuitSimulation(parseCircuit(source));
  const state = simulation.advance(1e-5);
  expect(Math.abs(state.elements[1]!.current)).toBeLessThan(1e-8);
  expect(Math.abs(state.elements[5]!.current)).toBeGreaterThan(.01);
});

test.each(orientations)("unijunction symbol connects all three terminals $dx/$dy flags $flags", ({ source, pins }) => {
  const circuit = parseCircuit(source);
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
  const drawing = root.children.find(node => node.name === "g")!;
  const symbol = drawing.children.find(node => node.attributes.some(a => a.name === "data-element" && a.value === "0"))!;
  expect(symbol.children.find(node => node.name === "title")?.text).toContain("Unijunction");
  expect(symbol.children.some(node => node.name === "rect")).toBe(false);
  expect(symbol.children.some(node => node.name === "polygon")).toBe(true);
  const paths = symbol.children.filter(node => node.name === "path").map(node => node.attributes.find(a => a.name === "d")!.value);
  for (const [x, y] of pins) expect(paths.some(path => path.startsWith(`M${x} ${y}L`))).toBe(true);
  expect(symbol.children.filter(node => node.name === "circle" && node.attributes.some(a => a.name === "r" && a.value === "2.5"))).toHaveLength(3);
});

test("unijunction integrates emitter and upper-base charge without inventing scalar current", () => {
  const control = controls.find(row => row.name === "emitter-7")!;
  const circuit = parseCircuit(control.source), simulation = new CircuitSimulation(circuit);
  // Preserve the original eight captured intervals' physical observation window.
  // The adaptive solver may now need more accepted steps to cover that duration.
  const duration = control.frames.slice(0, 8).reduce((sum, frame) => sum + frame.dt, 0);
  let emitter = 0, upper = 0, time = 0;
  while (time < duration) {
    const state = simulation.step(Math.min(circuit.timeStep, duration - time));
    const device = state.elements[0]!, dt = state.time - time;
    time = state.time; emitter += device.currents[0]! * dt; upper += device.currents[2]! * dt;
    expect(device.current).toBe(0);
    expect(device.charge).toBeCloseTo(emitter, 18);
    expect(device.secondaryCharge).toBeCloseTo(upper, 18);
  }
  expect(time).toBe(duration);
  expect(Math.abs(emitter)).toBeGreaterThan(1e-10);
});

test("unijunction Reset clears feedback and internal capacitor history", () => {
  const source = controls.find(row => row.name === "emitter-7")!.source;
  const simulation = new CircuitSimulation(parseCircuit(source)), fresh = new CircuitSimulation(parseCircuit(source));
  for (let i = 0; i < 32; i++) simulation.step();
  simulation.reset();
  for (let i = 0; i < 8; i++) expect(simulation.step()).toEqual(fresh.step());
});

test.each([
  '<Unijunction x="0 0 64 0" f="8"/>',
  '<Unijunction x="0 0 64 0"><c ix="4" vd="0"/></Unijunction>',
  '<Unijunction x="0 0 64 0"><c ix="5" vd="NaN"/></Unijunction>',
  '<Unijunction x="0 0 64 0"><c ix="5" vd="Infinity"/></Unijunction>',
  '<Unijunction x="0 0 64 0"><c ix="5"/><c ix="5"/></Unijunction>',
  '<Unijunction x="0 0 64 0"><r ix="5"/></Unijunction>',
  '<Unijunction x="0 0 64 0"><c ix="5" c="1"/></Unijunction>',
  '<Unijunction x="0 0 64 0"><c ix="5"><r/></c></Unijunction>'
])("rejects invalid unijunction state %s", element => expect(() => parseCircuit(`<cir>${element}</cir>`)).toThrow());

test("unijunction child devices count against the element budget", () => {
  expect(() => parseCircuit('<cir><Unijunction x="0 0 64 0"/></cir>', { maxElements: 7 })).toThrow("element limit");
});
test("unijunction requires a drawing direction", () => {
  expect(() => new CircuitSimulation(parseCircuit('<cir><Unijunction x="0 0 0 0"/></cir>'))).toThrow("unijunction requires a direction");
});
