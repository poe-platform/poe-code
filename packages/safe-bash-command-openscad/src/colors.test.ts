import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, writeFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand, type OpenScadCommandsOptions } from "./index.js";
import fixtures from "./colors.native.json" with { type: "json" };

async function run(args: string[], options: OpenScadCommandsOptions = {}, source = "square(10);") {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/model.scad", new TextEncoder().encode(source));
  const result = await createOpenScadCommand(options).execute({ command: "openscad", args: createCommandArguments(["model.scad", ...args]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  return { ...result, fs, stderr: new TextDecoder().decode(new Uint8Array(stderr.flatMap(x => [...x]))) };
}
function model(html: Uint8Array) {
  const text = new TextDecoder().decode(html), marker = '<script id="model" type="application/json">', start = text.indexOf(marker) + marker.length;
  return JSON.parse(text.slice(start, text.indexOf("</script>", start))) as { background: number[]; backgroundBottom: number[]; vertices: string[]; lineVertices: number };
}
async function colors(data: ReturnType<typeof model>) {
  const chunks = data.vertices.map(chunk => Uint8Array.from(atob(chunk), c => c.charCodeAt(0)));
  const bytes = await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(), view = new DataView(bytes);
  return Array.from({ length: bytes.byteLength / 40 }, (_, i) => [24,28,32,36].map(offset => view.getFloat32(i * 40 + offset, true)));
}

async function pngPixels(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength), chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let offset = 8; offset < png.length;) { const size = view.getUint32(offset); if (new TextDecoder().decode(png.subarray(offset + 4, offset + 8)) === "IDAT") chunks.push(png.slice(offset + 8, offset + 8 + size)); offset += size + 12; }
  return new Uint8Array(await new Response(new Blob(chunks).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
}

test.each(fixtures.cases)("matches recorded native $name planar colors in PNG and HTML", async fixture => {
  const result = await run(["-o", "model.png", "-o", "model.html", "--colorscheme=" + fixture.name, "--render", "--imgsize=80,80", "--camera=5,5,0,0,0,0,80", "--projection=o"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const raw = await pngPixels(await readFuseFile(result.fs, "/model.png"));
  for (const [x,y,expected] of [[0,0,fixture.top], [0,79,fixture.bottom], [40,40,fixture.face]] as const) {
    const pixel = [...raw.subarray(y * 321 + 1 + x * 4, y * 321 + 5 + x * 4)];
    for (let i = 0; i < 4; i++) expect(Math.abs(pixel[i]! - expected[i]!)).toBeLessThanOrEqual(1);
  }
  const data = model(await readFuseFile(result.fs, "/model.html"));
  expect(data.background).toEqual(fixture.top.map(n => n / 255));
  expect(data.backgroundBottom).toEqual(fixture.bottom.map(n => n / 255));
  expect((await colors(data)).slice(0, -data.lineVertices || undefined).every(color => color.every((n, i) => Math.abs(n * 255 - fixture.face[i]!) < 0.0001))).toBe(true);
});

test("SDK palettes and CLI overrides apply to solid preview and rendered colors", async () => {
  for (const preview of [false, true]) {
    const result = await run(["-o", "model.html", ...(preview ? ["--preview", "--colorscheme=Tomorrow"] : ["--render"])], { colorScheme: "Tomorrow Night" }, "cube();");
    expect(result.exitCode, result.stderr).toBe(0);
    const data = model(await readFuseFile(result.fs, "/model.html"));
    expect(data.background).toEqual((preview ? [248,248,248,255] : [29,31,33,255]).map(n => n / 255));
    const expected = (preview ? [66,113,174,255] : [138,190,183,255]).map(n => Math.fround(n / 255));
    expect((await colors(data)).every(color => JSON.stringify(color) === JSON.stringify(expected))).toBe(true);
  }
});

test("preserves explicit model colors and does not recolor geometry exports", async () => {
  const result = await run(["-o", "model.html", "-o", "model.off", "--colorscheme=Metallic"], {}, 'color("red")cube();');
  expect(result.exitCode, result.stderr).toBe(0);
  expect((await colors(model(await readFuseFile(result.fs, "/model.html")))).every(color => JSON.stringify(color) === "[1,0,0,1]")).toBe(true);
  const plain = await run(["-o", "model.off"], {}, 'color("red")cube();');
  expect(await readFuseFile(result.fs, "/model.off")).toEqual(await readFuseFile(plain.fs, "/model.off"));
});

for (const name of ["missing", "metallic", "__proto__", "constructor"]) test(`rejects invalid palette ${name} in CLI and SDK`, async () => {
  const result = await run(["-o", "model.png", "--colorscheme=" + name]);
  expect(result.exitCode).toBe(1); expect(result.stderr).toContain("unknown color scheme");
  expect(() => createOpenScadCommand({ colorScheme: name })).toThrow("unknown color scheme");
});

test.each(fixtures.cases)("uses the $name subtraction material in the offline viewer", async fixture => {
  const result = await run(["-o", "model.html", "--colorscheme=" + fixture.name, "--render"], {}, 'difference(){cube(10,center=true);cylinder(h=12,r=3,center=true,$fn=16);}');
  expect(result.exitCode, result.stderr).toBe(0);
  const expected = fixture.cut.map(n => Math.fround(n / 255));
  expect(await colors(model(await readFuseFile(result.fs, "/model.html")))).toContainEqual(expected);
});

test("preview cut colors differ from rendered colors when selected by the palette", async () => {
  const result = await run(["-o", "model.html", "--preview"], { colorScheme: "Tomorrow" }, 'difference(){cube(10,center=true);cylinder(h=12,r=3,center=true,$fn=16);}');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(await colors(model(await readFuseFile(result.fs, "/model.html")))).toContainEqual([245,135,31,255].map(n => Math.fround(n / 255)));
});

test("Cornfield and Monotone use the same uncolored solid material, as in native rendered cubes", async () => {
  const cornfield = await run(["-o", "model.html", "--colorscheme=Cornfield"], {}, "cube();");
  const monotone = await run(["-o", "model.html", "--colorscheme=Monotone"], {}, "cube();");
  expect(cornfield.exitCode).toBe(0); expect(monotone.exitCode).toBe(0);
  expect(await colors(model(await readFuseFile(cornfield.fs, "/model.html")))).toEqual(await colors(model(await readFuseFile(monotone.fs, "/model.html"))));
});

for (const source of ["square(10);", "cube(10);"]) test(`uses native Cornfield colors by default for ${source}`, async () => {
  const args = ["-o", "model.png", "-o", "model.html", "--imgsize=40,40"];
  const implicit = await run(args, {}, source), explicit = await run([...args, "--colorscheme=Cornfield"], {}, source);
  expect(implicit.exitCode, implicit.stderr).toBe(0); expect(explicit.exitCode, explicit.stderr).toBe(0);
  for (const ext of ["png", "html"]) expect(await readFuseFile(implicit.fs, "/model." + ext)).toEqual(await readFuseFile(explicit.fs, "/model." + ext));
});

test("default planar PNG uses the recorded native preview shading", async () => {
  const result = await run(["-o", "model.png", "--imgsize=80,80", "--camera=5,5,0,0,0,0,80", "--projection=o"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const raw = await pngPixels(await readFuseFile(result.fs, "/model.png"));
  expect([...raw.slice(40 * 321 + 1 + 40 * 4, 40 * 321 + 5 + 40 * 4)]).toEqual([194,167,34,255]);
});


test.each(fixtures.cases)("renders recorded native $name outer and hole contours", async fixture => {
  const result = await run(["-o","model.png","-o","model.html","--render","--imgsize=40,40","--camera=0,0,0,0,0,0,20","--projection=o"],
    {colorScheme:fixture.name}, "difference(){square(6,center=true);square(2,center=true);}");
  expect(result.exitCode,result.stderr).toBe(0);
  const raw = await pngPixels(await readFuseFile(result.fs,"/model.png"));
  for (const x of [4,14,24,34]) expect([...raw.slice(20*161+1+x*4,20*161+5+x*4)]).toEqual(fixture.contour);
  const data = model(await readFuseFile(result.fs,"/model.html"));
  expect(data.lineVertices).toBe(16);
  expect((await colors(data)).slice(-16).every(color=>color.every((n,i)=>Math.abs(n*255-fixture.contour[i]!)<0.0001))).toBe(true);
});

test("does not draw rendered contours in default or explicit preview output", async () => {
  for (const flags of [[],["--preview"],["--render","--preview"]]) {
    const result = await run(["-o","model.html",...flags]);
    expect(result.exitCode,result.stderr).toBe(0);
    expect(model(await readFuseFile(result.fs,"/model.html")).lineVertices ?? 0).toBe(0);
  }
});

// Native axis pixels from Cornfield, Starnight and BeforeDawn, with an empty scene.
test.each([
  { name: "Cornfield", color: [0,0,0,255] },
  { name: "Starnight", color: [229,229,229,255] },
  { name: "BeforeDawn", color: [193,193,193,255] }
])("uses visible axis colors in $name", async ({name,color}) => {
  const result = await run(["-o","model.png","-o","model.html","--view=axes","--colorscheme="+name,"--imgsize=80,60","--camera=0,0,100,0,0,0","--projection=o"],{},"cube(0);");
  try {
    expect(result.exitCode,result.stderr).toBe(0);
    const raw = await pngPixels(await readFuseFile(result.fs,"/model.png"));
    expect([...raw.slice(30*321+1+65*4,30*321+5+65*4)]).toEqual(color);
    const data = model(await readFuseFile(result.fs,"/model.html"));
    expect(data).toMatchObject({axesColor:color.map(value=>value/255)});
  } finally { await result.fs.destroy(); }
});
