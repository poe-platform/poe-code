import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, createOpenScadCommands, openScadCommands, type OpenScadCommandsOptions } from "./index.js";
import { buildGeometry, evaluateScad, meshVolume } from "openscad-engine";
import parameterChecks from "./parameter-checks.native.json" with { type: "json" };
import overrides from "./overrides.native.json" with { type: "json" };

async function run(args: string[], source = "cube([2,3,4]);", options: OpenScadCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stdout: new Uint8Array(stdout.flatMap(x => [...x])), stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}

test("exports intersecting twisted walls within the caller's operation budget", async () => {
  const source = "module tube(r){linear_extrude(10,twist=180,slices=8)translate([3,0])circle(r,$fn=8);}difference(){union(){tube(4);rotate(120)tube(4);}union(){tube(3);rotate(120)tube(3);}}";
  const result = await run(["model.scad", "-o", "walls.off"], source, { limits: { maxOperations: 500_000 } });
  expect(result.exitCode, result.stderr).toBe(0);
  const mesh = await buildGeometry((await evaluateScad('import("/walls.off");')).scene, { readFile: filename => readFuseFile(result.fs, filename) });
  if (mesh?.dimension !== 3) throw new Error("Expected twisted walls");
  expect(Math.abs(meshVolume(mesh) / 311.00761461665576 - 1)).toBeLessThan(1e-5);
});

test.each([false, true])("reports tessellation warnings independently of range checks: %s", async checkParameterRanges => {
  const result = await run(["model.scad", "-o", "out.csg"], "linear_extrude(2,$fn=-1){echo($fn);circle();}", { checkParameterRanges });
  expect(result.exitCode).toBe(0);
  expect(result.stderr.split("\n").filter(Boolean).map(line => line.split(" in file ")[0])).toEqual([
    "WARNING: $fn negative - setting to 0", "ECHO: -1", "WARNING: $fn negative - setting to 0"
  ]);
  const output = new TextDecoder().decode(await readFuseFile(result.fs, "/out.csg"));
  expect(output).toContain("$fn = 0");
});

test.each(["csg", "off", "png", "html"])("tessellation hardwarnings stop %s export", async format => {
  const result = await run(["model.scad", "-o", "out." + format, "--hardwarnings"], "sphere($fn=-1);");
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("WARNING: $fn negative - setting to 0");
  await expect(readFuseFile(result.fs, "/out." + format)).rejects.toMatchObject({ code: "ENOENT" });
});

test("tessellation diagnostics respect quiet and output limits", async () => {
  const source = "sphere($fn=-1);";
  const quiet = await run(["model.scad", "-o", "out.csg", "--quiet"], source);
  expect(quiet.exitCode).toBe(0);
  expect(quiet.stderr).toBe("");
  const limited = await run(["model.scad", "-o", "out.csg"], source, { limits: { maxOutputBytes: 16 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("output byte limit");
});

test("exports roof solids, images, and standalone HTML", async () => {
  const result = await run(["model.scad", "-o", "roof.stl", "-o", "roof.png", "-o", "roof.html", "--imgsize=32,24"], 'roof()square(4);');
  expect(result.exitCode, result.stderr).toBe(0);
  const { scene } = await evaluateScad('import("/roof.stl");');
  const mesh = await buildGeometry(scene, { readFile: filename => readFuseFile(result.fs, filename) });
  if (mesh?.dimension !== 3) throw new Error("Expected a roof solid");
  expect(meshVolume(mesh)).toBeCloseTo(64 / 6, 6);
  expect([...(await readFuseFile(result.fs, "/roof.png")).subarray(0, 8)]).toEqual([137,80,78,71,13,10,26,10]);
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/roof.html"));
  expect(html).toContain('id="model"');
  expect(html).not.toContain('<script src=');
});

test("exports octahedral spheres as solids, PNG and standalone HTML", async () => {
  const result = await run(["model.scad", "-o", "out.off", "-o", "out.png", "-o", "out.html", "-o", "out.csg", "--imgsize=32,24", "--hardwarnings"], 'sphere(2,$fn=4,style="octa");');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const { scene } = await evaluateScad('import("/out.off");');
  const mesh = await buildGeometry(scene, { readFile: filename => readFuseFile(result.fs, filename) });
  if (mesh?.dimension !== 3) throw new Error("Expected an octahedron");
  expect(mesh.vertices).toHaveLength(6);
  expect(mesh.faces).toHaveLength(8);
  expect(meshVolume(mesh)).toBeCloseTo(32 / 3, 8);
  expect([...(await readFuseFile(result.fs, "/out.png")).subarray(0, 8)]).toEqual([137,80,78,71,13,10,26,10]);
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/out.html"));
  expect(html).toContain('id="model"');
  expect(html).not.toContain('<script src=');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.csg"))).toContain('style = "octa"');
});

test("invalid sphere styles respect hardwarnings", async () => {
  const result = await run(["model.scad", "-o", "out.off", "--hardwarnings"], 'sphere(style="invalid");');
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain('sphere(style="invalid") is not "orig" or "octa"');
  await expect(readFuseFile(result.fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
});

test.each([
  { args: ["model.scad", "-o", "out.ast"] },
  { args: ["-", "-o", "-", "--export-format=ast"] }
])("exports syntax without evaluating expressions or reading assets: $args", async ({ args }) => {
  const source = 'include <missing.scad> function forever()=forever(); assert(false)import("missing.stl");echo(forever());';
  const result = await run(args, source, { limits: { maxSteps: 0, maxVertices: 0, maxFaces: 0, maxFiles: 1 } });
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  const text = new TextDecoder().decode(args.includes("out.ast") ? await readFuseFile(result.fs, "/out.ast") : result.stdout);
  expect(text).toContain("include <missing.scad>");
  expect(text).toContain("function forever()");
  expect(text).toContain("assert(false)");
});

test("preserves exact SDK and CLI declarations in AST output", async () => {
  const result = await run(["model.scad", "-o", "out.ast", "-D", "a=7"], 'a=1;b=2;echo(a,b,s,vector,range,obj);cube([a,b,obj.key]);', {
    defines: { a: 5, b: 0.1234567890123456, s: 'é\n"\\', vector: [true, undefined, -0], range: { kind: "range", start: 1, step: 2, end: 5 }, obj: { kind: "object", members: new Map([["key", 9]]) } }
  });
  expect(result.exitCode).toBe(0);
  const model = await evaluateScad(new TextDecoder().decode(await readFuseFile(result.fs, "/out.ast")));
  expect(model.echoes[0]?.text).toBe('ECHO: 7, 0.123457, "é\n"\\", [true, undef, 0], [1 : 2 : 5], { key : 9 }');
  expect(model.scene[0]?.parameters.size).toEqual([7, 0.1234567890123456, 9]);
});

test("bounds SDK declarations and rejects function values in AST exports", async () => {
  const nodes = await run(["model.scad", "-o", "out.ast"], "", { defines: { a: [1,2,3] }, limits: { maxNodes: 2 } });
  expect(nodes.exitCode).toBe(1);
  expect(nodes.stderr).toContain("syntax node limit");
  const functions = await run(["model.scad", "-o", "out.ast"], "", { defines: { a: { kind: "builtin", name: "sin" } } });
  expect(functions.exitCode).toBe(1);
  expect(functions.stderr).toContain("cannot serialize SDK function values");
});

test("exports legacy polyhedra with the current CSG face parameter", async () => {
  const result = await run(["model.scad", "-o", "out.csg"], "polyhedron(points=[[0,0,0],[2,0,0],[0,2,0],[0,0,3]],triangles=[[0,2,1],[0,1,3],[1,2,3],[2,0,3]]);");
  expect(result.exitCode).toBe(0);
  const source = new TextDecoder().decode(await readFuseFile(result.fs, "/out.csg"));
  expect(source).toContain("faces =");
  expect(source).not.toContain("triangles =");
});

test("preserves sparse SDK vectors as undefined elements in AST output", async () => {
  const vector: number[] = []; vector[2] = 3;
  const result = await run(["model.scad", "-o", "out.ast"], "echo(vector);", { defines: { vector } });
  expect(result.exitCode, result.stderr).toBe(0);
  const exported = await evaluateScad(new TextDecoder().decode(await readFuseFile(result.fs, "/out.ast")));
  expect(exported.echoes[0]?.text).toBe("ECHO: [undef, undef, 3]");
});

test("AST warnings respect quiet, hardwarnings and diagnostic limits", async () => {
  const source = String.raw`echo("\q");`;
  const warning = await run(["model.scad", "-o", "out.ast", "--hardwarnings"], source);
  expect(warning.exitCode).toBe(1);
  expect(warning.stderr).toContain("Undefined escape sequence");
  const quiet = await run(["model.scad", "-o", "out.ast", "-q"], source);
  expect(quiet.exitCode).toBe(0);
  expect(quiet.stderr).toBe("");
  const limited = await run(["model.scad", "-o", "out.ast"], source, { limits: { maxOutputBytes: 16 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("output byte limit");
});

test("AST export shares output limits and rejects syntax errors", async () => {
  const limited = await run(["model.scad", "-o", "a.ast", "-o", "b.ast"], "cube();", { limits: { maxOutputBytes: 8 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("output byte limit");
  const invalid = await run(["model.scad", "-o", "out.ast"], "cube(");
  expect(invalid.exitCode).toBe(1);
  expect(invalid.stderr).toContain("model.scad");
});

test("exports syntax alongside evaluated solids", async () => {
  const result = await run(["model.scad", "-o", "out.ast", "-o", "out.off"], "a=2;cube(a);");
  expect(result.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.ast"))).toContain("cube(a)");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off"))).toContain("OFF");
});

test.each([
  { args: ["model.scad", "-o", "out.pov"] },
  { args: ["-", "-o", "-", "--export-format=pov"] }
])("exports a standalone POV-Ray scene through files and streams: $args", async ({ args }) => {
  const result = await run(args, 'color([1,0,0,0.5]) cube(2);');
  expect(result.exitCode).toBe(0);
  const source = new TextDecoder().decode(args.includes("out.pov") ? await readFuseFile(result.fs, "/out.pov") : result.stdout);
  expect(source).toContain("#version 3.7;");
  expect(source).toContain("polygon { 4,");
  expect(source).toContain("rgbf <1,0,0,0.5>");
  expect(source).not.toContain("#include");
});

test("forwards SDK and overriding CLI cameras to POV-Ray", async () => {
  const options: OpenScadCommandsOptions = { camera: { eye: [0,0,20], target: [0,0,0], up: [1,0,0], height: 10, projection: "perspective" } };
  const sdk = await run(["model.scad", "-o", "-", "--export-format=pov"], "cube(2);", options);
  expect(sdk.exitCode).toBe(0);
  expect(new TextDecoder().decode(sdk.stdout)).toContain("location <0,0,20>");
  expect(new TextDecoder().decode(sdk.stdout)).toContain("perspective");
  const projection = await run(["model.scad", "-o", "-", "--export-format=pov", "--projection=o"], "cube(2);", options);
  expect(projection.exitCode).toBe(0);
  expect(new TextDecoder().decode(projection.stdout)).toContain("up <1,0,0> * (10)");
  const cli = await run(["model.scad", "-o", "-", "--export-format=pov", "--camera=20,-30,10,0,0,0", "--projection=p"], "cube(2);", options);
  expect(cli.exitCode).toBe(0);
  expect(new TextDecoder().decode(cli.stdout)).toContain("location <20,-30,10>");
});

// Recorded native six-value camera rotations: top [0,0,0], bottom [180,0,0].
test.each([40, -40])("renders a six-value camera on the Z axis at %s", async z => {
  const args = ["model.scad", "-o", "out.png", "-o", "out.html", "-o", "out.pov", "--imgsize=32,24", "--projection=p"];
  const source = "translate([2,3,1])cube([2,4,3]);";
  const cli = await run([...args, `--camera=2,3,${z},2,3,0`], source);
  const sdk = await run(args, source, { camera: { eye: [2,3,z], target: [2,3,0], up: [0,z > 0 ? 1 : -1,0], projection: "perspective", fieldOfView: 22.5, height: Math.abs(z) * 2 * Math.tan(Math.PI / 16) } });
  expect(cli.stderr).toBe("");
  expect(cli.exitCode).toBe(0);
  expect(sdk.exitCode).toBe(0);
  for (const file of ["/out.png", "/out.html", "/out.pov"]) expect(await readFuseFile(cli.fs, file)).toEqual(await readFuseFile(sdk.fs, file));
});

test("still rejects a six-value camera with coincident eye and target", async () => {
  const result = await run(["model.scad", "-o", "out.html", "--camera=2,3,4,2,3,4"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("camera direction");
});

test("reports planar POV-Ray and output-budget failures", async () => {
  const planar = await run(["model.scad", "-o", "out.pov"], "square(2);");
  expect(planar.exitCode).toBe(1);
  expect(planar.stderr).toContain("pov export requires 3D geometry");
  const limited = await run(["model.scad", "-o", "out.pov"], "cube(2);", { limits: { maxOutputBytes: 40 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("output byte limit");
});

test.each([
  { args: ["model.scad", "-o", "out.wrl"] },
  { args: ["-", "-o", "-", "--export-format=wrl"] }
])("exports VRML through files and standard streams: $args", async ({ args }) => {
  const result = await run(args, 'color("red") cube(2);');
  expect(result.exitCode).toBe(0);
  const bytes = args.includes("out.wrl") ? await readFuseFile(result.fs, "/out.wrl") : result.stdout;
  const output = new TextDecoder().decode(bytes);
  expect(output.startsWith("#VRML V2.0 utf8\n")).toBe(true);
  expect(output).toContain("IndexedFaceSet");
  expect(output).toContain("colorPerVertex FALSE");
  expect(output).toContain("1 0 0,");
});

test("reports planar VRML and output-budget failures", async () => {
  const planar = await run(["model.scad", "-o", "out.wrl"], "square(2);");
  expect(planar.exitCode).toBe(1);
  expect(planar.stderr).toContain("wrl export requires 3D geometry");
  const limited = await run(["model.scad", "-o", "out.wrl"], "cube(2);", { limits: { maxOutputBytes: 40 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("output byte limit");
});

// Native OpenSCAD 2026.11-RC1 CSG mode follows echo export's $preview rules.
test.each([
  { flags: [], size: 2 },
  { flags: ["--render"], size: 3 },
  { flags: ["--preview"], size: 2 },
  { flags: ["--render", "--preview"], size: 2 },
  { flags: ["--preview", "--render"], size: 2 }
])("exports CSG in the native preview mode: $flags", async ({ flags, size }) => {
  const result = await run(["model.scad", "-o", "out.csg", ...flags], "cube($preview?2:3);");
  expect(result.exitCode).toBe(0);
  const exported = await evaluateScad(new TextDecoder().decode(await readFuseFile(result.fs, "/out.csg")));
  expect(exported.scene[0]?.parameters.size).toBe(size);
});

test("exports CSG on standard streams without building geometry or reading referenced assets", async () => {
  const result = await run(["-", "--export-format=csg", "-o", "-"], 'import("missing.stl");', { limits: { maxVertices: 0, maxFaces: 0, maxFiles: 1 } });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  const exported = await evaluateScad(new TextDecoder().decode(result.stdout));
  expect(exported.scene[0]?.parameters.file).toBe("missing.stl");
});

test("exports empty CSG and applies a shared output byte budget", async () => {
  const empty = await run(["model.scad", "-o", "out.csg"], "");
  expect(empty.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(empty.fs, "/out.csg"))).toBe("\n");
  const first = await run(["model.scad", "-o", "out.csg"], "cube(2);");
  const bytes = (await readFuseFile(first.fs, "/out.csg")).length;
  const result = await run(["model.scad", "-o", "a.csg", "-o", "b.csg"], "cube(2);", { limits: { maxOutputBytes: bytes * 2 - 1 } });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("output byte limit");
});

test.each([false, true])("keeps CSG and solid evaluation modes separate, reverse=%s", async reverse => {
  const outputs = reverse ? ["out.off", "out.csg"] : ["out.csg", "out.off"];
  const result = await run(["model.scad", ...outputs.flatMap(output => ["-o", output])], "cube($preview?2:3);");
  expect(result.exitCode).toBe(0);
  const csg = await evaluateScad(new TextDecoder().decode(await readFuseFile(result.fs, "/out.csg")));
  expect(csg.scene[0]?.parameters.size).toBe(2);
  expect(offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")))).toEqual([[0, 3], [0, 3], [0, 3]]);
});

test("exports geometry controlled by an undeclared module argument", async () => {
  const result = await run(["model.scad", "-o", "out.off"], "module part(){cube(size);}part(size=3);");
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain('variable "size" not specified as parameter');
  expect(offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")))).toEqual([[0, 3], [0, 3], [0, 3]]);
});

// OpenSCAD 2021.01 and 2026.11-RC1 agree on status, warnings and cube bounds.
test.each(["2", "1+1", "x"])("honors module overwrite warnings for x=%s", async expression => {
  const source = `module f(x=1){x=${expression};cube(x);}f(x=3);`;
  for (const hard of [false, true]) for (const quiet of [false, true]) {
    const result = await run(["model.scad", "-o", "out.off", ...hard ? ["--hardwarnings"] : [], ...quiet ? ["--quiet"] : []], source);
    const warning = expression === "2";
    expect(result.exitCode).toBe(hard && warning ? 1 : 0);
    if (warning && !quiet) expect(result.stderr).toContain('WARNING: Parameter "x" is overwritten with a literal');
    else expect(result.stderr).not.toContain("WARNING:");
    if (hard && warning) await expect(readFuseFile(result.fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
    else {
      const size = expression === "x" ? 3 : 2;
      expect(offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")))).toEqual([[0, size], [0, size], [0, size]]);
      if (quiet) expect(result.stderr).toBe("");
    }
  }
});

test.each([
  ['import("missing.stl");cube(2);', "Can't open import file '/missing.stl'"],
  ['linear_extrude(2)text("12",size="5");', 'text(..., size="5") Invalid type: expected number, found string'],
  ['linear_extrude(2)text("12",spacing=true);', 'text(..., spacing=true) Invalid type: expected number, found bool'],
  ['surface("missing.dat");cube(2);', "The file '/missing.dat' couldn't be opened."],
  ['surface();cube(2);', "The file '' couldn't be opened."],
  ['linear_extrude()cube();cube(2);', "Ignoring 3D child object for 2D operation"],
  ['scale(1/0)cube();cube(2);', "Transformation matrix contains Not-a-Number and/or Infinity - removing object."],
  ["linear_extrude(2){polygon();square(3);}", "Unable to convert polygon points"],
  ["linear_extrude(2)polygon([[0,0],[3,0],[3,3],[0,3]],[[0,1,2,3,4]]);", "Point index 4 is out of bounds"]
])("reports geometry warnings and honors quiet and hardwarnings: %s", async (source, message) => {
  const ordinary = await run(["model.scad", "-o", "out.off"], source);
  expect(ordinary.exitCode).toBe(0);
  expect(ordinary.stderr).toContain(`WARNING: ${message}`);
  expect(ordinary.stderr).toContain("/model.scad, line 1");
  const quiet = await run(["model.scad", "-o", "out.off", "--quiet"], source);
  expect(quiet.exitCode).toBe(0); expect(quiet.stderr).toBe("");
  expect(await readFuseFile(quiet.fs, "/out.off")).toEqual(await readFuseFile(ordinary.fs, "/out.off"));
  const strict = await run(["model.scad", "-o", "out.off", "--hardwarnings"], source);
  expect(strict.exitCode).toBe(1);
  expect(strict.stderr).toContain(`WARNING: ${message}`);
  expect(strict.stderr).toContain("stopped because --hardwarnings is enabled");
  await expect(readFuseFile(strict.fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
});

test.each([
  ["rotate_extrude()square(2,center=true);cube(2);", "Children of rotate_extrude() may not lie across the Y axis"],
  ["import();cube(2);", "Unsupported file format while trying to import file"],
  ["polyhedron(points=[[0,0,0],[10,0,0],[0,10,0],[0,0,10]],faces=[[0,1,2],[0,3,1],[0,2,3]]);cube(2);", "Input mesh is not closed"]
])("reports an invalid modeling operation while exporting the remaining model: %s", async (source, message) => {
  const result = await run(["model.scad", "-o", "out.off"], source);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toContain(`ERROR: ${message}`);
  expect(offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")))).toEqual([[0,2],[0,2],[0,2]]);
  const strict = await run(["model.scad", "-o", "out.off", "--hardwarnings"], source);
  expect(strict.exitCode).toBe(1);
  await expect(readFuseFile(strict.fs, "/out.off")).rejects.toMatchObject({ code: "ENOENT" });
});

test.each([-90, 90])("exports the native twisted extrusion volume at twist %s", async twist => {
  const source = `linear_extrude(height=7,twist=${twist},slices=4,segments=0)square([2,3]);`;
  const result = await run(["model.scad", "-o", "out.off", "--quiet"], source);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toEqual(new Uint8Array());
  expect(result.stderr).toBe("");
  const imported = await buildGeometry((await evaluateScad('import("/out.off");')).scene, {
    readFile: filename => readFuseFile(result.fs, filename)
  });
  if (imported?.dimension !== 3) throw new Error("Expected an exported solid");
  // OpenSCAD 2021.01 and 2026.11-RC1, allowing for OFF decimal rounding.
  expect(meshVolume(imported)).toBeCloseTo(46.7383415071, 4);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
});

// Exact .echo output recorded with OpenSCAD 2021.01 and 2026.11-RC1.
// Both versions suppress echo records with --quiet, including file output.
const echoCases = [
  { name: "string and number", source: 'echo("hello",7);', output: 'ECHO: "hello", 7\n' },
  { name: "empty echo", source: "echo();", output: "ECHO: \n" },
  { name: "array, boolean and undef", source: "echo([1,2],true,undef);", output: "ECHO: [1, 2], true, undef\n" },
  { name: "module echo", source: 'module show(){echo("nested");}show();', output: 'ECHO: "nested"\n' },
  { name: "no echo", source: "cube(1);", output: "" }
];

test("exports native character ranges and value display through the command", async () => {
  const result = await run(["model.scad", "-o", "out.echo"], String.raw`echo(chr([65:67]), "a\n\"", str(1e6));`);
  expect(result.exitCode).toBe(0);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe('ECHO: "ABC", "a\n"", "1e+6"\n');
});

for (const input of ["model.scad", "-"]) for (const quiet of [false, true]) {
  const flags = quiet ? ["--quiet"] : [];
  test.each(echoCases)(`matches native .echo output for $name (input=${input}, quiet=${quiet})`, async ({ source, output }) => {
    const result = await run([input, "-o", "out.echo", ...flags], source);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toEqual(new Uint8Array());
    expect(result.stderr).toBe("");
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toBe(quiet ? "" : output);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
  });

  test.each(echoCases)(`formats model echo diagnostics for $name (input=${input}, quiet=${quiet})`, async ({ source, output }) => {
    const baseline = await run([input, "-o", "out.stl", ...flags], "cube(1);");
    const model = source + "\ncube(1);";
    const result = await run([input, "-o", "out.stl", ...flags], model);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toEqual(new Uint8Array());
    expect(result.stderr).toBe(quiet ? "" : output);
    expect(await readFuseFile(result.fs, "/out.stl")).toEqual(await readFuseFile(baseline.fs, "/out.stl"));
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(model);
  });
}

// Encoding choices recorded with OpenSCAD 2026.11-RC1 for cube([2,3,4]).
test.each([
  { format: undefined, filename: "out.stl", binary: false },
  { format: "stl", filename: "out.stl", binary: false },
  { format: "asciistl", filename: "out.stl", binary: false },
  { format: "binstl", filename: "out.stl", binary: true },
  { format: "stl", filename: "-", binary: false },
  { format: "binstl", filename: "-", binary: true }
])("exports STL encoding $format to $filename", async ({ format, filename, binary }) => {
  const result = await run(["model.scad", "-o", filename, ...(format ? ["--export-format=" + format] : [])]);
  expect(result.exitCode, result.stderr).toBe(0);
  const bytes = filename === "-" ? result.stdout : await readFuseFile(result.fs, "/out.stl");
  if (binary) {
    expect(bytes.length).toBe(684);
    expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true)).toBe(12);
  } else {
    const text = new TextDecoder().decode(bytes);
    expect(text.startsWith("solid ")).toBe(true);
    expect(text.split("endfacet")).toHaveLength(13);
    expect(text.trimEnd()).toContain("endsolid ");
  }
  const { scene } = await evaluateScad('import("model.stl");');
  const mesh = await buildGeometry(scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid STL");
  expect(meshVolume(mesh)).toBeCloseTo(24, 8);
});

test("renders one SCAD model to STL, PNG and self-contained HTML through the virtual filesystem", async () => {
  const result = await run(["model.scad", "-o", "model.stl", "-o", "model.png", "-o", "model.html", "--imgsize=64,48"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const stl = await readFuseFile(result.fs, "/model.stl"), png = await readFuseFile(result.fs, "/model.png");
  expect(new TextDecoder().decode(stl).startsWith("solid ")).toBe(true);
  expect([...png.subarray(0, 8)]).toEqual([137,80,78,71,13,10,26,10]);
  expect(new DataView(png.buffer, png.byteOffset).getUint32(16)).toBe(64);
  const html = new TextDecoder().decode(await readFuseFile(result.fs, "/model.html"));
  expect(html).toContain("<!doctype html>");
  expect(html).toContain('id="model"');
  expect(html).not.toContain('<script src=');
});

test("evaluates -D expressions in the model's scope and exports stdin to stdout", async () => {
  // Recorded OpenSCAD 2021.01 and 2026.11-RC1: size=base*2 evaluates to 6 without warnings.
  const result = await run(["-", "-o", "-", "--export-format=off", "-D", "size=base*2", "--hardwarnings"], "base=3;size=2;cube(size);");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(new TextDecoder().decode(result.stdout)).toContain("6 6 6");
  const overridden = await run(["-o","-","--export-format=off","-Dsize=6"], "cube(size);", {defines:{size:1}});
  expect(new TextDecoder().decode(overridden.stdout)).toContain("6 6 6");
});

function offBounds(source: string) {
  const tokens = source.trim().split(/\s+/);
  expect(tokens[0]).toBe("OFF");
  const count = Number(tokens[1]);
  const vertices = Array.from({ length: count }, (_, index) => tokens.slice(4 + index * 3, 7 + index * 3).map(Number));
  return [0, 1, 2].map(axis => [Math.min(...vertices.map(vertex => vertex[axis]!)), Math.max(...vertices.map(vertex => vertex[axis]!))]);
}

test.each([
  { segments: 0, counts: [1,1,1,1] },
  { segments: 8, counts: [2,2,2,2] },
  { segments: 13, counts: [2,4,2,4] }
])("exports the native middle-ring layout with segments=$segments", async ({ segments, counts }) => {
  const source = `linear_extrude(height=7,twist=90,slices=4,segments=${segments})square([2,3]);`;
  const result = await run(["model.scad", "-o", "out.off", "--quiet"], source);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toEqual(new Uint8Array());
  expect(result.stderr).toBe("");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
  const tokens = new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")).trim().split(/\s+/);
  expect(tokens[0]).toBe("OFF");
  const vertices = Array.from({ length: Number(tokens[1]) }, (_, i) => tokens.slice(4 + i * 3, 7 + i * 3).map(Number));
  const ring = vertices.filter(p => p[2] === 3.5).map(p => [(p[0]! - p[1]!) / Math.SQRT2, (p[0]! + p[1]!) / Math.SQRT2]);
  expect(ring).toHaveLength(counts.reduce((a, b) => a + b, 0));
  const profile = [[0,0],[2,0],[2,3],[0,3]];
  for (const [i, count] of counts.entries()) {
    const a = profile[i]!, b = profile[(i + 1) % profile.length]!;
    for (let j = 0; j < count; j++) expect(ring).toContainEqual([
      expect.closeTo(a[0]! + (b[0]! - a[0]!) * j / count, 5),
      expect.closeTo(a[1]! + (b[1]! - a[1]!) * j / count, 5)
    ]);
  }
});

test.each(overrides.cases)("matches recorded native parameter overrides: $name", async ({ source, args, references }) => {
  const result = await run(args.map(arg => arg === "main.scad" ? "model.scad" : arg), source);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const output = new TextDecoder().decode(await readFuseFile(result.fs, "/out.off"));
  for (const reference of references) {
    expect(result.exitCode).toBe(reference.exitCode);
    expect(reference.stderr).not.toContain("WARNING:");
    expect(offBounds(output)).toEqual(offBounds(reference.output));
  }
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/model.scad"))).toBe(source);
});

test("retains genuine source assignment warnings when a CLI override is present", async () => {
  const source = "size=1;\nsize=2;\ncube(size);";
  for (const flags of [[], ["--hardwarnings"], ["--hardwarnings", "--quiet"]]) {
    const result = await run(["model.scad", "-o", "out.off", "-Dsize=5", ...flags], source);
    expect(result.exitCode).toBe(flags.includes("--hardwarnings") ? 1 : 0);
    if (!flags.includes("--quiet")) expect(result.stderr).toContain('WARNING: "size" was assigned on line 1 but was overwritten in file /model.scad, line 2');
    if (flags.includes("--hardwarnings")) await expect(readFuseFile(result.fs, "/out.off")).rejects.toThrow();
    else expect(offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")))).toEqual([[0, 5], [0, 5], [0, 5]]);
  }
});

test("does not turn a failed diagnostic sink into a model error", async () => {
  const failure = new Error("diagnostic consumer closed"); let writes = 0;
  await expect(createOpenScadCommand().execute({command:"openscad",args:createCommandArguments(["-o","-","--export-format=off"]).args,
    cwd:"/",env:{},fs:createMemoryFuseFileSystem(),signal:new AbortController().signal,stdin:toByteSource("echo(1);cube();"),stdout:{async write(){}},
    stderr:{async write(){if(++writes===1)throw failure;}}})).rejects.toBe(failure);
  expect(writes).toBe(1);
});

test("resolves includes, geometry assets and dependency output using only the supplied filesystem", async () => {
  const fs = createMemoryFuseFileSystem(), enc = new TextEncoder();
  for (const [path, source] of [["/main.scad", 'include <lib.scad> surface("heights.dat");'],["/lib.scad", 'echo("library");'],["/heights.dat", "1 2\n3 4"]]) await writeFuseFile(fs, path!, enc.encode(source!));
  let errors = "";
  const result = await createOpenScadCommand().execute({ command: "openscad", args: createCommandArguments(["main.scad","-o","out.off","-d","out.d"]).args,
    cwd:"/",env:{},fs,signal:new AbortController().signal,stdin:toByteSource(""),stdout:{async write(){}},stderr:{async write(b){errors+=new TextDecoder().decode(b);}} });
  expect(result.exitCode,errors).toBe(0);
  expect(errors).toContain('ECHO: "library"');
  const deps=new TextDecoder().decode(await readFuseFile(fs,"/out.d"));
  for (const name of ["/main.scad","/lib.scad","/heights.dat"]) expect(deps).toContain(name);
});

test("reads JSON model dimensions and tracks data dependencies", async () => {
  const fs = createMemoryFuseFileSystem(), enc = new TextEncoder();
  try {
    await writeFuseFile(fs, "/model.scad", enc.encode('cube(import("dimensions.json").size);'));
    await writeFuseFile(fs, "/dimensions.json", enc.encode('{"size":[2,3,4]}'));
    let errors = "";
    const result = await createOpenScadCommand().execute({ command: "openscad",
      args: createCommandArguments(["model.scad", "-o", "out.off", "-o", "out.png", "-o", "out.html", "-d", "out.d", "--imgsize=32,24", "--hardwarnings"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } } });
    expect(result.exitCode, errors).toBe(0);
    const mesh = await buildGeometry((await evaluateScad('import("/out.off");')).scene, { readFile: path => readFuseFile(fs, path) });
    if (mesh?.dimension !== 3) throw new Error("Expected JSON dimensions to produce a solid");
    expect(meshVolume(mesh)).toBe(24);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.d"))).toContain("/dimensions.json");
    expect([...(await readFuseFile(fs, "/out.png")).subarray(0, 8)]).toEqual([137,80,78,71,13,10,26,10]);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.html"))).toContain('id="model"');
  } finally { await fs.destroy(); }
});

test("rejects invalid options and resource limits without producing model output", async () => {
  for (const args of [["-o"],["--unknown"],["-o","out.bad"],["-o","out.png","--imgsize=0,10"]]) expect((await run(args)).exitCode).toBe(1);
  expect((await run(["-o","out.png"], undefined, {limits:{maxPixels:10}})).exitCode).toBe(1);
  await expect(run(["-o","out.off"], "cube();", {limits:{maxInputBytes:1}})).rejects.toThrow("input byte limit");
});

test("preserves cancellation reasons and exposes the standard command plugin contract", async () => {
  const reason = new Error("cancel model");
  await expect(run(["-o","out.stl"], undefined, {}, AbortSignal.abort(reason))).rejects.toBe(reason);
  expect(createOpenScadCommands().map(command=>command.name)).toEqual(["openscad"]);
  const registered: string[]=[];
  openScadCommands().setup({commands:{register(command: {name:string}){registered.push(command.name);}}} as never);
  expect(registered).toEqual(["openscad"]);
});


test("uses module special variables for forwarded child geometry", async () => {
  const result = await run(["model.scad", "-o", "out.off", "--hardwarnings"], `
    $size=1;
    module wrap(){ $size=3; children(); }
    module forward(){ wrap()children(); }
    forward()cube($size);
  `);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")))).toEqual([[0,3],[0,3],[0,3]]);
});

test("exports a cross section whose endpoints straddle a spatial cell", async () => {
  const result = await run(["model.scad", "-o", "out.off", "--hardwarnings"], `
    linear_extrude(1)projection(cut=true)translate([0,0,-0.984375])hull(){
      translate([-60,-25,0])cube([120,25,0.0001]);
      translate([-60,-0.01,1])cube([120,0.01,0.0001]);
    }
  `);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const bounds = offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")));
  expect(bounds[0]).toEqual([-60,60]);
  expect(bounds[1]![0]).toBeCloseTo(-0.40296775, 8);
  expect(bounds[2]).toEqual([0,1]);
});

test("exports a diameter cylinder despite an invalid positional radius", async () => {
  const result = await run(["model.scad", "-o", "out.off", "--hardwarnings"], 'cylinder(10,d=8,false,$fn=8);');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")))).toEqual([[-4,4],[-4,4],[0,10]]);
});

test("uses string search to distinguish numeric dimensions from unit suffixes", async () => {
  const result = await run(["model.scad", "-o", "out.off", "--hardwarnings"], `
    function digit(c)=len(search(c,"0123456789"))>0;
    function number(s,i=0,n=0)=i==len(s)||!digit(s[i])?n:number(s,i+1,n*10+search(s[i],"0123456789")[0]);
    cube([number("25mm"),number("10mm"),2]);
  `);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(offBounds(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off")))).toEqual([[0,25],[0,10],[0,2]]);
});

// Recorded with OpenSCAD 2026.11-RC1, including its string-to-boolean parsing.
test.each(parameterChecks)("matches native parameter checks: $args", async ({ args, exitCode, warns }) => {
  const result = await run(["model.scad", "-o", "out.echo", ...args], "module m(a=1){echo(a,extra);}m(extra=2);");
  expect(result.exitCode, result.stderr).toBe(exitCode);
  if (exitCode === 0) {
    expect(result.stderr.includes('variable "extra" not specified as parameter')).toBe(warns);
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.echo"))).toContain("ECHO: 1, 2");
  } else await expect(readFuseFile(result.fs, "/out.echo")).rejects.toThrow();
});

test("parameter checks support SDK defaults and CLI overrides", async () => {
  const source = "module m(){cube();}m(extra=1);";
  for (const [options, flags, exitCode] of [
    [{}, [], 1],
    [{ checkParameters: false }, [], 0],
    [{ checkParameters: true }, ["--check-parameters=false"], 0],
    [{ checkParameters: false }, ["--check-parameters=true"], 1]
  ] as const) {
    const result = await run(["model.scad", "-o", "out.off", "--hardwarnings", ...flags], source, options);
    expect(result.exitCode, result.stderr).toBe(exitCode);
    if (exitCode === 0) expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.off"))).toContain("OFF");
    else await expect(readFuseFile(result.fs, "/out.off")).rejects.toThrow();
  }
  expect(() => createOpenScadCommand({ checkParameters: 0 as unknown as boolean })).toThrow("checkParameters must be a boolean");
});

test.each([
  ["module m(){}m(1,2);cube();", 0, ""],
  ["module m(a){}m(a=1,a=2);cube();", 1, 'argument "a" supplied more than once'],
  ["echo(pow(2));cube();", 1, "pow() number of parameters does not match"]
])("disabled parameter checks preserve other hardwarnings: %s", async (source, code, warning) => {
  const result = await run(["model.scad", "-o", "out.off", "--hardwarnings", "--check-parameters=false"], source);
  expect(result.exitCode, result.stderr).toBe(code);
  if (warning) expect(result.stderr).toContain(warning);
  else expect(result.stderr).toBe("");
});

test.each([{ flags: [] }, { flags: ["--preview=throwntogether"] }])("limits preview normalization while preserving simultaneous solid exports: $flags", async ({ flags }) => {
  const source = "difference(){cube(6);translate([2,0,0])cube(6);}";
  const empty = await run(["model.scad", "-o", "out.png", "--imgsize=32,24", ...flags], "");
  const limited = await run(["model.scad", "-o", "out.png", "-o", "out.html", "-o", "out.off", "--imgsize=32,24", "--csglimit=0", ...flags], source);
  expect(limited.exitCode, limited.stderr).toBe(0);
  expect(limited.stderr).toContain("Normalized tree is growing past 0 elements. Aborting normalization.");
  expect(await readFuseFile(limited.fs, "/out.png")).toEqual(await readFuseFile(empty.fs, "/out.png"));
  expect(new TextDecoder().decode(await readFuseFile(limited.fs, "/out.html"))).toContain("<canvas");
  const { scene } = await evaluateScad('import("/out.off");');
  const solid = await buildGeometry(scene, { readFile: filename => readFuseFile(limited.fs, filename) });
  if (solid?.dimension !== 3) throw new Error("Expected the exported solid");
  expect(solid.vertices.length).toBeGreaterThan(0);
  const passing = await run(["model.scad", "-o", "out.png", "--imgsize=32,24", "--csglimit", "1", ...flags], source);
  expect(passing.exitCode, passing.stderr).toBe(0);
  expect(passing.stderr).toBe("");
  expect(await readFuseFile(passing.fs, "/out.png")).not.toEqual(await readFuseFile(empty.fs, "/out.png"));
});

test("preview normalization supports SDK defaults, CLI overrides and hardwarnings", async () => {
  const source = "cube();translate([2,0,0])cube();";
  const limited = await run(["model.scad", "-o", "out.png", "--hardwarnings"], source, { csgLimit: 0 });
  expect(limited.exitCode).toBe(1);
  expect(limited.stderr).toContain("Aborting normalization");
  await expect(readFuseFile(limited.fs, "/out.png")).rejects.toThrow();
  const passing = await run(["model.scad", "-o", "out.png", "--imgsize=32,24", "--csglimit=1", "--hardwarnings"], source, { csgLimit: 0 });
  expect(passing.exitCode, passing.stderr).toBe(0);
  const rendered = await run(["model.scad", "-o", "out.png", "--imgsize=32,24", "--render", "--hardwarnings"], source, { csgLimit: 0 });
  expect(rendered.exitCode, rendered.stderr).toBe(0);
  for (const csgLimit of [-1, 0.5, Infinity, NaN]) expect(() => createOpenScadCommand({ csgLimit })).toThrow("csgLimit must be a nonnegative safe integer");
});

test.each(["1", "+1", "01", "-1", "-2147483649", "4294967295"])("accepts native integer syntax for preview limits: %s", async value => {
  const result = await run(["model.scad", "-o", "out.png", "--imgsize=32,24", "--csglimit=" + value, "--hardwarnings"], "cube();cube(2);");
  expect(result.exitCode, result.stderr).toBe(0);
});

test.each(["", "foo", "1.0", "1e2", " 1", "1 ", "9007199254740992"])("rejects invalid or inexact preview limits: %s", async value => {
  const result = await run(["model.scad", "-o", "out.png", "--csglimit=" + value]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("--csglimit requires a safe integer");
  await expect(readFuseFile(result.fs, "/out.png")).rejects.toThrow();
});

test("rejects repeated or missing preview limits", async () => {
  const repeated = await run(["model.scad", "-o", "out.png", "--csglimit=1", "--csglimit=2"]);
  expect(repeated.exitCode).toBe(1);
  expect(repeated.stderr).toContain("--csglimit cannot be specified more than once");
  const missing = await run(["model.scad", "-o", "out.png", "--csglimit"]);
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr).toContain("--csglimit requires a value");
});

test.each(parameterChecks)("matches native range-check flag parsing: $args", async ({ args, exitCode, warns }) => {
  const flags = args.map(argument => argument.replace("--check-parameters", "--check-parameter-ranges"));
  const result = await run(["model.scad", "-o", "out.echo", ...flags], "cube(-1);");
  expect(result.exitCode, result.stderr).toBe(exitCode);
  if (exitCode === 0) expect(result.stderr.includes("cube(size=-1, ...)")).toBe(warns);
});

test("builtin range checks support SDK defaults, CLI overrides and hardwarnings", async () => {
  for (const [options, flags, exitCode] of [
    [{}, [], 0],
    [{ checkParameterRanges: true }, [], 1],
    [{ checkParameterRanges: true }, ["--check-parameter-ranges=false"], 0],
    [{ checkParameterRanges: false }, ["--check-parameter-ranges=true"], 1]
  ] as const) {
    const result = await run(["model.scad", "-o", "out.csg", "--hardwarnings", ...flags], "cube(-1);", options);
    expect(result.exitCode, result.stderr).toBe(exitCode);
    if (exitCode === 1) {
      expect(result.stderr).toContain("cube(size=-1, ...)");
      await expect(readFuseFile(result.fs, "/out.csg")).rejects.toThrow();
    } else expect(new TextDecoder().decode(await readFuseFile(result.fs, "/out.csg"))).toContain("cube");
  }
  expect(() => createOpenScadCommand({ checkParameterRanges: 1 as unknown as boolean })).toThrow("checkParameterRanges must be a boolean");
});

test("range checks remain independent of user parameter checks and quiet output", async () => {
  const range = await run(["model.scad", "-o", "out.csg", "--check-parameters=false", "--check-parameter-ranges=true"], "module m(){}m(extra=1);cube(-1);");
  expect(range.exitCode, range.stderr).toBe(0);
  expect(range.stderr).toContain("cube(size=-1, ...)");
  expect(range.stderr).not.toContain("not specified as parameter");
  const quiet = await run(["model.scad", "-o", "out.csg", "--check-parameter-ranges=true", "--quiet"], "cube(-1);");
  expect(quiet.exitCode).toBe(0);
  expect(quiet.stderr).toBe("");
  const invalidType = await run(["model.scad", "-o", "out.off", "--check-parameter-ranges=false", "--hardwarnings"], "cube(true);");
  expect(invalidType.exitCode).toBe(1);
  expect(invalidType.stderr).toContain("Unable to convert cube(size=true");
});
