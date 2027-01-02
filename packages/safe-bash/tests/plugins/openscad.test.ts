import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { agentCommands } from "../../src/plugins/index.js";
import * as core from "../../src/core.js";
import { buildGeometry, evaluateScad, meshVolume } from "openscad-engine";

for (const expression of ["pow(1)", "is_num(1,2)", "min()", "rands(0,1)"]) test(`OpenSCAD stops on ${expression} warnings through the lazy plugin`, async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands());
  await writeFuseFile(fs, "/invalid.scad", new TextEncoder().encode(`echo(${expression});cube();`));
  const result = await shell.exec("openscad /invalid.scad -o /invalid.off --hardwarnings");
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`WARNING: ${expression.slice(0, expression.indexOf("("))}()`));
  await assert.rejects(readFuseFile(fs, "/invalid.off"), { code: "ENOENT" });
});

test("OpenSCAD forwards Thrown Together previews without changing solid exports", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands({ preview: "throwntogether" }));
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("difference(){cube(6);translate([2,0,0])cube(6);}"));
  const result = await shell.exec("openscad /model.scad -o /model.html -o /model.off");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/model.html")).includes('"thrownTogether":true'));
  const geometry = await buildGeometry((await evaluateScad('import("/model.off");')).scene, { readFile: path => readFuseFile(fs, path) });
  if (geometry?.dimension !== 3) throw new Error("Expected solid export");
  assert.equal(meshVolume(geometry), 72);
});

test("OpenSCAD forwards SDK summaries and explicit render values through the lazy plugin", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands({ summary: ["geometry", "bounding-box"], summaryFile: "/summary.json" }));
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("cube($preview ? 1 : [2,3,4]);"));
  const result = await shell.exec("openscad /model.scad -o /model.png --imgsize=16,16 --render=true");
  assert.equal(result.exitCode, 0, result.stderr);
  const summary = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/summary.json")));
  assert.deepEqual(summary.geometry.bounding_box.size, [2,3,4]);
  assert.equal(summary.geometry.vertices, 8);
  assert.equal(summary.geometry.facets, 6);
  const override = await shell.exec("openscad /model.scad -o /model.off --summary=camera --summary-file=-");
  assert.equal(override.exitCode, 0, override.stderr);
  assert.deepEqual(Object.keys(JSON.parse(override.stdout)), ["camera"]);
});

test("OpenSCAD imports AMF assets through the lazy plugin filesystem", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands());
  await writeFuseFile(fs, "/cube.scad", new TextEncoder().encode("cube([2,3,4]);"));
  await writeFuseFile(fs, "/import.scad", new TextEncoder().encode('import("cube.amf");'));
  const exported = await shell.exec("openscad /cube.scad -o /cube.amf");
  assert.equal(exported.exitCode, 0, exported.stderr);
  const imported = await shell.exec("openscad /import.scad -o /model.off");
  assert.equal(imported.exitCode, 0, imported.stderr);
  const model = await buildGeometry((await evaluateScad('import("/model.off");')).scene, { readFile: path => readFuseFile(fs, path) });
  assert.equal(model?.dimension, 3);
  if (model?.dimension !== 3) throw new Error("Expected AMF solid");
  assert.equal(meshVolume(model), 24);
});

test("OpenSCAD retains the SDK camera in an offline viewer through the lazy plugin", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("cube([2,4,6]);"));
  shell.use(core.openScadCommands({ camera: { eye: [1,2,13], target: [1,2,3], up: [0,1,0], projection: "perspective" } }));
  const result = await shell.exec("openscad /model.scad -o /model.html");
  assert.equal(result.exitCode, 0, result.stderr);
  const html = new TextDecoder().decode(await readFuseFile(fs, "/model.html"));
  const marker = '<script id="model" type="application/json">', start = html.indexOf(marker) + marker.length;
  const data = JSON.parse(html.slice(start, html.indexOf("</script>", start)));
  assert.deepEqual(data.view.target, [0,0,0]);
  assert.equal(data.view.distance, 10);
  assert.equal(data.view.perspective, true);
});

test("OpenSCAD forwards SDK animation frames through lazy loading", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("cube(2+$t);"));
  shell.use(core.openScadCommands({ animationFrames: 2 }));
  const result = await shell.exec("openscad /model.scad -o /frame.csg");
  assert.equal(result.exitCode, 0, result.stderr);
  for (let frame = 0; frame < 2; frame++) {
    const model = await evaluateScad(new TextDecoder().decode(await readFuseFile(fs, `/frame0000${frame}.csg`)));
    assert.equal(model.scene[0]?.parameters.size, 2 + frame / 2);
  }
});

test("OpenSCAD forwards SVG settings through the lazy plugin", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/profile.scad", new TextEncoder().encode("square([40,30]);"));
  shell.use(core.openScadCommands({ svg: { fill: true, fillColor: "red", stroke: false } }));
  const result = await shell.exec("openscad /profile.scad --export-format=svg -o -");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes('viewBox="0 -30 40 30"'));
  assert.ok(result.stdout.includes('fill="red"'));
  assert.ok(result.stdout.includes('stroke="none"'));
});

test("OpenSCAD forwards PDF settings through the lazy plugin", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/profile.scad", new TextEncoder().encode("square([40,30]);"));
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands({ pdf: { paperSize: "letter", showScale: false } }));
  const result = await shell.exec("openscad /profile.scad --export-format=pdf -o -");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.startsWith("%PDF-1.4\n"));
  assert.ok(result.stdout.includes("/MediaBox [0 0 612 792]"));
  assert.ok(!result.stdout.includes("Scale is to calibrate"));
});

test("OpenSCAD lazy plugin retains library asset paths in CSG exports", async context => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands());
  await mkdirFusePath(fs, "/models/lib", { recursive: true });
  for (const [path, source] of [
    ["/models/main.scad", "use <lib/part.scad> part();"],
    ["/models/lib/part.scad", 'module part(){surface("heights.dat");}']
  ] as const) await writeFuseFile(fs, path, new TextEncoder().encode(source));
  const result = await shell.exec("openscad /models/main.scad -o /models/model.csg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(new TextDecoder().decode(await readFuseFile(fs, "/models/model.csg")), /file = "lib\/heights.dat"/);
});

test("OpenSCAD exports evaluated CSG through the lazy plugin without a mesh budget", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("cube($preview?2:3);"));
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands({ limits: { maxVertices: 0, maxFaces: 0 } }));
  const result = await shell.exec("openscad /model.scad --export-format=csg -o -");
  assert.equal(result.exitCode, 0, result.stderr);
  const evaluated = await evaluateScad(result.stdout);
  assert.equal(evaluated.scene[0]?.parameters.size, 2);
});

test("OpenSCAD shell arguments select preview by default for echo exports", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("module probe() { echo($preview ? 1 : 2); } probe();"));
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands());
  for (const flags of ["", "--preview", "--render"]) {
    const result = await shell.exec(`openscad /model.scad -o /out.echo ${flags}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.echo")), flags === "--render" ? "ECHO: 2\n" : "ECHO: 1\n");
  }
});

test("default agent renders a virtual SCAD model to mesh, PNG and offline HTML", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("cube([2,3,4]);"));
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(agentCommands());
  const result = await shell.exec("openscad /model.scad -o /model.stl -o /model.wrl -o /model.pov -o /model.png -o /model.html --imgsize=64,48 --camera=0,0,40,0,0,0");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/model.stl")).startsWith("solid "));
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/model.wrl")).startsWith("#VRML V2.0 utf8\n"));
  const pov = new TextDecoder().decode(await readFuseFile(fs, "/model.pov"));
  assert.ok(pov.startsWith("#version 3.7;\n"));
  assert.ok(pov.includes("polygon { 4,"));
  assert.ok(!pov.includes("#include"));
  const png = await readFuseFile(fs, "/model.png");
  assert.deepEqual([...png.subarray(0, 8)], [137,80,78,71,13,10,26,10]);
  assert.equal(new DataView(png.buffer, png.byteOffset).getUint32(16), 64);
  const html = new TextDecoder().decode(await readFuseFile(fs, "/model.html"));
  assert.ok(html.includes('<!doctype html>'));
  assert.ok(html.includes('id="model"'));
  assert.ok(!html.includes('<script src='));
});

test("OpenSCAD forwards SDK customizer presets through lazy loading", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("diameter=12;echo(diameter);"));
  await writeFuseFile(fs, "/sizes.json", new TextEncoder().encode(JSON.stringify({ parameterSets: { Large: { diameter: "24" } } })));
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  shell.use(core.openScadCommands({ parameterFile: "/sizes.json", parameterSet: "Large" }));
  const result = await shell.exec("openscad /model.scad -o /model.echo -o /model.param -o /model.ast");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/model.echo")), "ECHO: 24\n");
  const ast = await evaluateScad(new TextDecoder().decode(await readFuseFile(fs, "/model.ast")));
  assert.equal(ast.echoes[0]?.text, "ECHO: 24");
  const parameters = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/model.param")));
  assert.deepEqual(parameters, { title: "model", parameters: [{ name: "diameter", group: "Parameters", type: "number", initial: 24, step: 1 }] });
});

for (const factory of ["command", "commands", "plugin", "family"] as const) {
  test(`OpenSCAD ${factory} retains configured limits across lazy loading`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/model.scad", new TextEncoder().encode("cube();"));
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());
    const limits = { maxOutputBytes: 1 };
    if (factory === "plugin") shell.use(core.openScadCommands({ limits }));
    else for (const command of factory === "command" ? [core.createOpenScadCommand({ limits })]
      : factory === "commands" ? core.createOpenScadCommands({ limits })
      : core.createOptionalCommands({ families: ["openscad"], configuration: { openscad: { limits } } })) shell.register(command);
    limits.maxOutputBytes = 100000;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await shell.exec("openscad /model.scad -o /model.stl");
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("output byte limit exceeded"), result.stderr);
    }
  });
}
