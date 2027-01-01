import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit, formatQuantity } from "./index.js";

test("public bootstrap captions keep their supplied baselines without automatic wrapping", () => {
  const first = "The high-side gate has to go well above the 24 V supply to turn that MOSFET fully on.";
  const second = "Flip the switch to run its gate from the 12 V supply instead.";
  const circuit = parseCircuit(`<cir><x x="50 345 659 348" f="4" si="16" te="${first}"/><x x="50 369 464 372" f="4" si="16" te="${second}"/></cir>`);
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain(`>${first}</text>`);
  expect(svg).toContain(`>${second}</text>`);
  const texts = parseXml(svg).children.flatMap(e => e.children).filter(e => e.name === "text" && [first, second].includes(e.text));
  expect(texts.map(e => e.attributes.find(a => a.name === "y")?.value)).toEqual(["345", "369"]);
});

test("the saved hide-values setting keeps dense schematics readable in both formats", () => {
  for (const source of [
    "$ 17 .000005 1 50 5\nr 0 0 80 0 0 1000\nc 80 0 80 80 0 .000001 0\nl 80 80 0 80 0 .01 0\nx 0 -40 80 -40 4 16 Ladder",
    '<cir f="17"><r x="0 0 80 0" r="1000"/><c x="80 0 80 80" c=".000001"/><l x="80 80 0 80" l=".01"/><x x="0 -40 80 -40" te="Ladder"/></cir>'
  ]) {
    const circuit = parseCircuit(source), svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
    expect(svg).not.toContain(">1 kΩ</text>");
    expect(svg).not.toContain(">1 µF</text>");
    expect(svg).not.toContain(">10 mH</text>");
    expect(svg).toContain(">Ladder</text>");
    expect(svg).toContain('data-kind="capacitor"');
  }
});

test("zero measurements do not acquire a giga prefix", () => {
  expect(formatQuantity(0, "V")).toBe("0 V");
  expect(formatQuantity(0, "s")).toBe("0 s");
});

test("renders electrical symbols with the existing slate/blue design tokens", () => {
  const circuit = parseCircuit("R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nc 100 0 100 80 0 1e-6 0\ng 100 80 100 96 0");
  const state = new CircuitSimulation(circuit).step();
  const svg = renderCircuit(circuit, state);
  expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  expect(svg).toContain("#f8fafc");
  expect(svg).toContain("#2563eb");
  expect(svg).toContain("1 kΩ");
  expect(svg).toContain("1 µF");
  expect(svg).not.toContain("NaN");
  expect(renderCircuit(circuit, state, { theme: "dark" })).toContain("#0b1120");
});

test("escapes source labels and keeps user data out of executable markup", () => {
  const circuit = parseCircuit("x -100 -100 0 0 4 16 <script>&\"");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain("&lt;script&gt;&amp;&quot;");
  expect(svg).not.toContain("<script>");
  expect(svg).not.toContain("http://fonts");
});

test("rejects oversized output before returning a partial SVG", () => {
  const circuit = parseCircuit("r 0 0 100 0 0 1000");
  expect(() => renderCircuit(circuit, new CircuitSimulation(circuit).snapshot(), { limits: { maxOutputBytes: 5 } })).toThrow("output byte limit");
});

test("rotated logic glyphs stay upright and output leads use their own voltage", () => {
  const circuit = parseCircuit("151 100 100 100 200 0 2 0\nL 116 100 148 100 0 0 false 5 0\nL 84 100 52 100 0 1 false 5 0");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).advance(.00001));
  expect(svg).toContain('rotate(-90 50 0)');
  expect(svg).toContain('d="M75 0H100" stroke="#2563eb"');
  expect(svg).toContain('d="M0 -16H32" stroke="#475569"');
});

test("rotated amplifier polarity remains upright", () => {
  const circuit = parseCircuit("a 0 0 0 100 0 15 -15 100000");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain('rotate(-90 39 -16)');
  expect(svg).toContain('rotate(-90 39 16)');
});

test("vertical LEDs leave room for emission arrows", () => {
  const circuit = parseCircuit("162 0 0 0 100 0 0 1 0 0");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain('<text x="45.5" y="54"');
});

test("canvas bounds include labels chosen to the left of a component", () => {
  const circuit = parseCircuit("c 0 0 0 100 0 0.0000000000000001 0\nw 20 0 20 100 0");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  const translation = Number(svg.split('<g transform="translate(')[1]!.split(' ')[0]);
  expect(translation).toBeGreaterThan(64);
});

test("loaded logic outputs do not animate current on ideal zero-current inputs", () => {
  const circuit = parseCircuit("L 0 0 -32 0 0 0 false 5 0\nI 0 0 100 0 0 0.5\nr 100 0 100 80 0 1000\ng 100 80 100 96 0");
  const state = new CircuitSimulation(circuit).step();
  expect(state.elements[1]!.currents[0]).toBe(0);
  expect(Math.abs(state.elements[1]!.current)).toBeGreaterThan(0.001);
  const gate = renderCircuit(circuit, state).split('data-element="1"')[1]!.split('data-element="2"')[0]!;
  expect(gate).not.toContain('fill="#2563eb" stroke="none"');
});

test("text annotations use their source origin and preserve complemented signal labels", () => {
  const circuit = parseCircuit("x 438 266 454 266 2 24 Q");
  const svg = renderCircuit(circuit, new CircuitSimulation(circuit).snapshot());
  expect(svg).toContain('text-anchor="start"');
  expect(svg).toContain('text-decoration="overline"');
});

test("adjacent four-input gates in the public mux8 leave clearance between their bodies", () => {
  // Unchanged gate records from circuitjs118/circuits/mux8.txt.
  const circuit = parseCircuit('<cir><And x="448 128 560 128" f="0" in="4"/><And x="448 224 560 224" f="0" in="4"/></cir>');
  const svg = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
  const drawing = svg.children.find(e => e.name === "g")!;
  const gates = drawing.children.filter(e => e.attributes.some(a => a.name === "data-kind" && a.value === "and"));
  const bounds = gates.map((gate, i) => {
    const rect = gate.children.find(e => e.name === "g")!.children.find(e => e.name === "rect")!;
    const top = circuit.elements[i]!.start[1] + Number(rect.attributes.find(a => a.name === "y")!.value);
    return { top, bottom: top + Number(rect.attributes.find(a => a.name === "height")!.value) };
  });
  expect(bounds).toHaveLength(2);
  expect(bounds[0]!.bottom).toBeLessThan(bounds[1]!.top);
  expect(bounds[0]!.top).toBeLessThan(96); // Encloses the outer input at y=96.
  expect(bounds[0]!.bottom).toBeGreaterThan(160);
});

test.each(["$ 1 5.0E-6 10 50 5.0\n", '<cir ts="0.000005"/>'])("intentionally empty circuit renders a bounded empty state: %s", source => {
  // The legacy source is the unchanged public circuits/blank.txt example.
  const circuit = parseCircuit(source), simulation = new CircuitSimulation(circuit);
  const state = simulation.advance(0.001);
  expect(state.elements).toEqual([]);
  expect(state.time).toBeCloseTo(0.001, 12);
  const svg = renderCircuit(circuit, state);
  expect(svg).toContain("Empty circuit");
  const root = parseXml(svg);
  for (const name of ["width", "height"]) {
    const value = Number(root.attributes.find(a => a.name === name)!.value);
    expect(value).toBeGreaterThan(0);
    expect(value).toBeLessThan(1000);
  }
});

test.each([
  ["r 256 96 336 96 0 3.3", "x 254 67 350 70 4 16 current sense", 254, 67, "current sense"],
  ["r 560 96 560 224 0 81.28305161640989", "x 606 166 636 169 4 16 load", 606, 166, "load"],
  ["c 336 176 336 272 0 .000102 3.5256269570800893\nr 416 176 416 272 0 430", "x 451 232 481 235 4 16 load", 451, 232, "load"]
] as const)("component values avoid the fixed public foldback annotation: %s", (resistor, annotation, x, y, label) => {
  const circuit = parseCircuit(`${resistor}\n${annotation}`);
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
  const drawing = root.children.find(e => e.name === "g")!;
  const resistorNode = drawing.children.find(e => e.attributes.some(a => a.name === "data-kind" && a.value === "resistor"))!;
  const value = resistorNode.children.find(e => e.name === "text")!;
  const px = Number(value.attributes.find(a => a.name === "x")!.value), py = Number(value.attributes.find(a => a.name === "y")!.value);
  const halfWidth = value.text.length * 3.5 + 3;
  const overlaps = px - halfWidth < x + label.length * 16 * .65 && px + halfWidth > x && py - 12 < y + 3 && py + 3 > y - 16;
  expect(overlaps).toBe(false);
});

test("crowded foldback values prefer wire clearance over covering a transistor", () => {
  const circuit = parseCircuit(`t 208 160 208 96 1 1 0 0 200
r 256 96 336 96 0 3.3
r 256 96 256 176 0 270
t 256 176 304 176 1 1 0 0 100
w 304 160 336 160 0
w 336 160 336 96 0
w 208 224 208 160 0
x 254 67 350 70 4 16 current sense`);
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).snapshot()));
  const drawing = root.children.find(e => e.name === "g")!;
  const value = drawing.children.flatMap(e => e.children).find(e => e.name === "text" && e.text === "270 Ω")!;
  const x = Number(value.attributes.find(a => a.name === "x")!.value), y = Number(value.attributes.find(a => a.name === "y")!.value);
  const halfWidth = value.text.length * 3.5 + 3;
  expect(x - halfWidth < 224 && x + halfWidth > 192 && y - 12 < 160 && y + 3 > 96).toBe(false);
});

test("public ternary gate threshold labels stay clear of their own MOSFET pins", () => {
  const circuit = parseCircuit(`$ 1 5.0E-6 11.251013186076355 50 5.0 50
f 352 416 464 416 6 3.25
f 352 368 464 368 6 3.25
w 464 384 464 400 0
f 304 304 352 304 7 -1.75
f 224 304 272 304 7 -1.75
w 352 320 352 336 0
w 272 320 272 336 0
w 272 336 352 336 0
w 352 336 464 336 0
w 464 336 464 352 0
w 272 272 272 288 0
w 272 272 352 272 0
w 352 272 352 288 0
f 304 240 352 240 6 -1.75
f 304 192 352 192 6 -1.75
w 352 256 352 272 0
w 352 208 352 224 0
R 352 176 352 144 0 0 40.0 2.5 0.0 0.0 0.5
w 304 192 224 192 0
w 224 192 224 304 0
w 304 240 304 304 0
w 304 240 192 240 0
w 192 240 192 368 0
w 192 368 352 368 0
w 160 192 224 192 0
w 160 192 160 416 0
w 160 416 352 416 0
g 464 432 464 448 0
f 368 112 416 112 7 3.25
f 400 64 464 64 7 3.25
w 464 16 464 48 0
w 416 16 416 96 0
w 416 16 464 16 0
w 464 240 464 336 0
w 400 64 160 64 0
w 160 64 160 192 0
w 192 240 192 112 0
w 192 112 368 112 0
R 416 16 368 16 0 0 40.0 5.0 0.0 0.0 0.5
w 416 128 416 144 0
w 416 144 464 144 0
w 464 144 464 80 0
w 464 144 464 240 0
M 464 240 528 240 1 2.5
L 160 192 96 192 1 2 false 5.0 0.0
L 192 240 96 240 1 1 false 5.0 0.0`);
  const root = parseXml(renderCircuit(circuit, new CircuitSimulation(circuit).step()));
  const drawing = root.children.find(e => e.name === "g")!;
  for (const node of drawing.children.filter(e => e.attributes.some(a => a.name === "data-kind" && a.value === "mosfet"))) {
    const index = Number(node.attributes.find(a => a.name === "data-element")!.value);
    const element = circuit.elements[index]!, value = node.children.find(e => e.name === "text")!;
    const x = Number(value.attributes.find(a => a.name === "x")!.value), y = Number(value.attributes.find(a => a.name === "y")!.value);
    const halfWidth = value.text.length * 3.5 + 3;
    // All devices in this unchanged example point right, with source/drain at end.y ±16.
    expect(x - halfWidth < element.end[0] + 3 && x + halfWidth > element.start[0] - 3 &&
      y - 12 < element.end[1] + 19 && y + 3 > element.end[1] - 19).toBe(false);
    for (const wire of circuit.elements.filter(e => e.kind === "wire")) {
      expect(x - halfWidth < Math.max(wire.start[0], wire.end[0]) + 3 && x + halfWidth > Math.min(wire.start[0], wire.end[0]) - 3 &&
        y - 12 < Math.max(wire.start[1], wire.end[1]) + 3 && y + 3 > Math.min(wire.start[1], wire.end[1]) - 3).toBe(false);
    }
  }
});

test("stacked resistor values stay outside all resistor bodies", () => {
  const c = parseCircuit(`<cir>${[240, 272, 304, 336].map(y => `<r x="416 ${y} 480 ${y}" r="1000"/><g x="480 ${y} 496 ${y}"/>`).join("")}</cir>`);
  const root = parseXml(renderCircuit(c, new CircuitSimulation(c).snapshot()));
  const labels = root.children.find(e => e.name === "g")!.children.flatMap(e => e.children).filter(e => e.name === "text");
  expect(labels).toHaveLength(4);
  for (const label of labels) {
    const x = Number(label.attributes.find(a => a.name === "x")!.value), y = Number(label.attributes.find(a => a.name === "y")!.value);
    for (const row of [240, 272, 304, 336]) expect(x + 18 <= 430 || x - 18 >= 466 || y + 3 <= row - 6 || y - 12 >= row + 6).toBe(true);
  }
});

test("drawing styles receive the complete escaped SVG without changing circuit state", () => {
  const circuit = parseCircuit("r 0 0 100 0 0 1000\nx 0 -30 100 -30 4 16 <clock>&");
  const state = new CircuitSimulation(circuit).snapshot();
  const before = JSON.stringify({ circuit, state });
  const original = renderCircuit(circuit, state);
  const inputs: string[] = [];
  const drawingStyle = Object.freeze({ styleSvg(svg: string) { inputs.push(svg); return svg + "<!-- styled -->"; } });
  expect(renderCircuit(circuit, state, { drawingStyle })).toBe(original + "<!-- styled -->");
  expect(inputs).toEqual([original]);
  expect(inputs[0]).toContain("&lt;clock&gt;&amp;");
  expect(inputs[0]).toContain('aria-label="Circuit simulation"');
  expect(inputs[0]).toContain('data-element="0"');
  expect(renderCircuit(circuit, state, { drawingStyle: Object.freeze({ styleSvg: (svg: string) => svg }) })).toBe(original);
  expect(JSON.stringify({ circuit, state })).toBe(before);
});

test("drawing style output must fit the UTF-8 byte budget", () => {
  const circuit = parseCircuit("r 0 0 100 0 0 1000");
  const state = new CircuitSimulation(circuit).snapshot();
  const original = renderCircuit(circuit, state);
  const suffix = "<!-- 漢字 -->";
  const drawingStyle = Object.freeze({ styleSvg: (svg: string) => svg + suffix });
  const maxOutputBytes = new TextEncoder().encode(original + suffix).length;
  expect(() => renderCircuit(circuit, state, { drawingStyle, limits: { maxOutputBytes: maxOutputBytes - 1 } })).toThrow("output byte limit");
  expect(renderCircuit(circuit, state, { drawingStyle, limits: { maxOutputBytes } })).toBe(original + suffix);
  expect(() => renderCircuit(circuit, state, { drawingStyle: { styleSvg: () => "" }, limits: { maxOutputBytes: 5 } })).toThrow("output byte limit");
});
