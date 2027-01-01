import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Public canvas measurements of +/-5 V at binary dt and speed 4: a 584-pixel
// plot retains zero through bucket 584, and loses it at 585. The first bucket
// itself spans zero to the measured value; subsequent buckets contain DC only.
const source = (voltage: number, width?: number) => {
  const scope = `<o en="1" sp="4" f="x102" p="${width ? -1 : 0}"><p v="0" sc="5"/></o>`;
  return `<cir f="1" ts=".0009765625"><R x="160 208 128 208" maxv="${voltage}"/><r x="160 208 160 336" r="1000"/><g x="160 336 160 368"/>${width ? `<Scope x="320 240 ${320 + width} 320">${scope}</Scope>` : scope}</cir>`;
};

for (const width of [undefined, 128, 192]) {
  test.each([-5, 5])(`scope ${width ?? "panel"} retains startup zero only while visible, at %s V`, voltage => {
    const circuit = parseCircuit(source(voltage, width)), sim = new CircuitSimulation(circuit);
    const slots = width ?? 336;
    for (let step = 1; step <= (slots + 1) * 4; step++) {
      sim.step();
      if (![4, slots * 4, (slots + 1) * 4].includes(step)) continue;
      const svg = renderCircuit(circuit, sim.snapshot());
      expect(svg).toContain(`${voltage < 0 ? "min" : "max"} ${voltage} V`);
      expect(svg).toContain(`${voltage < 0 ? "max" : "min"} ${step <= slots * 4 ? 0 : voltage} V`);
    }
    const full = sim.snapshot();
    sim.reset();
    for (let step = 0; step < 4; step++) sim.step();
    expect(renderCircuit(circuit, sim.snapshot())).toContain(`${voltage < 0 ? "max" : "min"} 0 V`);
    expect(renderCircuit(circuit, full)).toContain(`${voltage < 0 ? "max" : "min"} ${voltage} V`);
  });
}

test.each([-5, 5])("the first %s V scope bucket visibly joins the zero startup history", voltage => {
  const circuit = parseCircuit(source(voltage, 128)), sim = new CircuitSimulation(circuit);
  for (let step = 0; step < 8; step++) sim.step();
  const state = sim.snapshot(), saved = structuredClone(state);
  const queue = [parseXml(renderCircuit(circuit, state))];
  let path = "";
  while (queue.length) {
    const node = queue.pop()!;
    if (node.attributes.some(a => a.name === "data-scope-trace")) path = node.attributes.find(a => a.name === "d")!.value;
    queue.push(...node.children);
  }
  // 128 display slots, two completed buckets: blank history ends at x=127.
  expect(path).toContain("M0 40H127");
  expect(path).toContain(voltage < 0 ? "M127 80V40" : "M127 40V0");
  expect(path).toContain(voltage < 0 ? "M128 80V80" : "M128 0V0");
  expect(state).toEqual(saved);
});

for (const width of [undefined, 128]) {
  test.each([0, 1, 3])(`scope ${width ?? "panel"} draws zero before its first bucket at step %s`, steps => {
    const circuit = parseCircuit(source(5, width)), sim = new CircuitSimulation(circuit);
    for (let step = 0; step < steps; step++) sim.step();
    const queue = [parseXml(renderCircuit(circuit, sim.snapshot()))];
    let path = "";
    while (queue.length) {
      const node = queue.pop()!;
      if (node.attributes.some(a => a.name === "data-scope-trace")) path = node.attributes.find(a => a.name === "d")!.value;
      queue.push(...node.children);
    }
    expect(path).toBe(width ? "M0 40H128" : "M0 55H336");
  });
}
