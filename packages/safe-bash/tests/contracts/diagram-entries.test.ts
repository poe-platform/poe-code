import assert from "node:assert/strict";
import test from "node:test";
import { createDrawingStyle, defaultStyle, sketchStyle } from "../../src/diagram-style.js";
import * as falstad from "../../src/commands/falstad/index.js";
import * as browser from "../../src/commands/falstad/browser.js";

const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\ng 100 0 100 16 0";

test("the published sketch preset embeds Gallery Ink in standalone diagrams", () => {
  const svg = '<svg><text x="3" y="18">Gallery</text></svg>';
  assert.equal(defaultStyle.styleSvg(svg), svg);
  assert.match(sketchStyle.fontFamily ?? "", /^Gallery Ink,/);
  assert.match(sketchStyle.styleSvg(svg), /@font-face/);
});

for (const [name, entry] of [["falstad", falstad], ["falstad/browser", browser]] as const) {
  test(`${name} accepts the aggregate drawing style API`, () => {
    const circuit = entry.parseCircuit(source);
    const state = new entry.CircuitSimulation(circuit).step();
    const original = entry.renderCircuit(circuit, state);
    assert.match(original, /<svg/);
    assert.equal(entry.renderCircuit(circuit, state, { drawingStyle: defaultStyle }), original);
    const drawingStyle = createDrawingStyle({ paper: "#abcdef" });
    const styled = entry.renderCircuit(circuit, state, { drawingStyle });
    assert.match(styled, /#abcdef/);
    assert.equal(styled, entry.renderCircuit(circuit, state, { drawingStyle }));
  });
}

test("Falstad subpaths expose the command plugin and browser preview separately", () => {
  assert.equal(falstad.createFalstadCommand().name, "falstad");
  assert.deepEqual(falstad.createFalstadCommands().map(command => command.name), ["falstad"]);
  assert.equal(falstad.falstadCommands().name, "falstad-commands");
  assert.equal(typeof browser.mountCircuit, "function");
  assert.equal("mountCircuit" in falstad, false);
  assert.equal("createFalstadCommand" in browser, false);
});
