import { expect, test } from "vitest";
import { CircuitSimulation, parseCircuit } from "./index.js";

// Recorded from CustomLogicModel.escape/unescape in sharpie7/circuitjs1
// dd47cf43a1baa91e2d6ae0f5884ccf0f589989bf (the Java codec, not the simulator).
const names = [
  ["probe", "probe"],
  [String.raw`two\swords`, "two words"],
  [String.raw`A\pB`, "A+B"],
  [String.raw`A\qB`, "A=B"],
  [String.raw`back\\slash`, String.raw`back\slash`],
  [String.raw`hash\htag`, "hash#tag"],
  [String.raw`amp\atag`, "amp&tag"],
  [String.raw`two\\swords`, String.raw`two\swords`],
  [String.raw`μ\slogic`, "μ logic"],
  [String.raw`line\nbreak`, "line\nbreak"],
  [String.raw`carriage\rreturn`, "carriage\rreturn"],
] as const;

test.each(names)("imports legacy model %s without changing its name or saved outputs", (encoded, name) => {
  for (const [saved, initial] of [[0, 0], [2.5, 0], [5, 5]]) {
    const circuit = parseCircuit(`! ${encoded} 0 A Q probe A\\qA\n208 320 240 352 240 0 ${encoded} ${saved}`);
    expect(circuit.elements[0]).toMatchObject({ label: name, params: [5, saved], customLogic: { rules: [["A", "A"]] } });
    const simulation = new CircuitSimulation(circuit);
    expect(simulation.step().elements[0]!.voltages).toEqual([0, initial]);
    expect(simulation.step().elements[0]!.voltages).toEqual([0, 0]);
  }
});

test.each(names)("preserves the actual XML model name corresponding to %s", (_, name) => {
  const attribute = name.replaceAll("&", "&amp;").replaceAll("\n", "&#10;").replaceAll("\r", "&#13;");
  const circuit = parseCircuit(`<cir><clm nm="${attribute}" in="A" o="Q">A=A</clm><cl x="320 240 352 240" mo="${attribute}"/></cir>`);
  expect(circuit.elements[0]!.label).toBe(name);
  expect(new CircuitSimulation(circuit).step().elements[0]!.voltages).toEqual([0, 0]);
});

test("keeps space and literal backslash-s models distinct when looking up multiple instances", () => {
  const circuit = parseCircuit(String.raw`! two\swords 0 A Q copy A\qA
! two\\swords 0 A Q invert 0\q1\n1\q0
208 320 240 352 240 0 two\\swords 0
208 320 400 352 400 0 two\swords 0
208 320 560 352 560 0 two\\swords 0`);
  expect(circuit.elements.map(element => element.label)).toEqual([String.raw`two\swords`, "two words", String.raw`two\swords`]);
  const simulation = new CircuitSimulation(circuit);
  simulation.step();
  expect(simulation.step().elements.map(element => element.voltages)).toEqual([[0, 5], [0, 0], [0, 5]]);
});

test.each([["missing", "missing"], [String.raw`two\swords`, "two words"]])("reports the missing model name %s", (encoded, name) => {
  expect(() => parseCircuit(`! probe 0 A Q probe A\\qA\n208 320 240 352 240 0 ${encoded} 0`))
    .toThrow(`line 2: unknown custom logic model '${name}'`);
});
