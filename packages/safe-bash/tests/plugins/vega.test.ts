import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { agentCommands } from "../../src/plugins/index.js";
import * as core from "../../src/core.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const spec = JSON.stringify({ width: 30, height: 20, padding: 0, marks: [{ type: "rect", encode: { enter: {
  x: { value: 1 }, y: { value: 2 }, width: { value: 10 }, height: { value: 8 }, fill: { value: "red" }
} } }] });

test("default agent composes Vega aliases with pipes and virtual output files", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(agentCommands());
  await writeFuseFile(fs, "/chart.json", encoder.encode(spec));
  const svg = await shell.exec("cat /chart.json | vg2svg --header");
  assert.equal(svg.exitCode, 0, svg.stderr);
  assert.ok(svg.stdout.startsWith("<?xml"));
  assert.ok(svg.stdout.includes('width="30"'));
  for (const [command, extension] of [["vg2png", "png"], ["vg2pdf", "pdf"], ["vega", "html"]]) {
    const result = await shell.exec(`${command} /chart.json /chart.${extension}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    const bytes = await readFuseFile(fs, `/chart.${extension}`);
    if (extension === "png") assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    else assert.ok(decoder.decode(bytes).startsWith(extension === "pdf" ? "%PDF-" : "<!doctype html>"));
  }
});

test("public lazy Vega factories retain captured limits before destination publication", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  const options = { limits: { maxOperations: 0 } };
  const plugin = core.vegaCommands(options);
  options.limits.maxOperations = 10_000_000;
  shell.use(plugin);
  assert.equal(core.createVegaCommand().name, "vega");
  assert.deepEqual(core.createVegaCommands().map(command => command.name), ["vega", "vg2svg", "vg2png", "vg2pdf"]);
  await writeFuseFile(fs, "/chart.json", encoder.encode(spec));
  await writeFuseFile(fs, "/keep.svg", encoder.encode("original"));
  const result = await shell.exec("vega /chart.json /keep.svg");
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("limit"), result.stderr);
  assert.equal(decoder.decode(await readFuseFile(fs, "/keep.svg")), "original");
});

test("Vega lazy commands share the shell filesystem for relative data reads", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.vegaCommands());
  const source = { width: 30, height: 20, padding: 0, data: [{ name: "table", url: "rows.json" }], marks: [
    { type: "rect", from: { data: "table" }, encode: { enter: {
      width: { field: "width" }, height: { value: 8 }, fill: { value: "red" }
    } } }
  ] };
  await writeFuseFile(fs, "/chart.json", encoder.encode(JSON.stringify(source)));
  await writeFuseFile(fs, "/rows.json", encoder.encode('[{"width":17}]'));
  const result = await shell.exec("vega /chart.json");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes('width="17"'), result.stdout);
});
