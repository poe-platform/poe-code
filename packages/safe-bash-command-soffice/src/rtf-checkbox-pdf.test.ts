import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PDFDocument} from "pdf-lib";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-checkbox-pdf.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
async function convert(source: string, route: "command" | "file" | "bytes" | "sync" = "command", format = "pdf") {
  const input = encode(source), original = input.slice(), args = ["--headless", "--convert-to", format, "/input.rtf"];
  if (route === "bytes" || route === "sync") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let diagnostic = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}
const display = (bytes: Uint8Array) => PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.05, `${actual} vs ${expected}`);

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Geometry is relative to the
// unchanged empty FORMTEXT control and its text baseline, excluding ordinary
// font/paragraph differences. No live reference process runs in these tests.
for (const route of ["command", "sync"] as const) for (const sample of reference.cases) it(`paints static RTF checkbox ${sample.name} (${route})`, async () => {
  const bytes = await convert(sample.source, route), actual = display(bytes), plain = display(await convert(reference.empty, route));
  assert.equal((await PDFDocument.load(bytes)).getForm().getFields().length, 0);
  assert.equal(actual.paths.length, sample.paths.length);
  assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.fontSize, g.fontName]), plain.glyphs.map(g => [g.unicode, g.fontSize, g.fontName]));
  const after = plain.glyphs.findIndex(g => g.unicode === "A");
  const baseline = plain.glyphs[0]!.baselineY, cursor = plain.glyphs[after]!.matrix[4] - 3;
  actual.glyphs.forEach((glyph, index) => {
    near(glyph.baselineY, plain.glyphs[index]!.baselineY);
    near(glyph.matrix[4] - plain.glyphs[index]!.matrix[4], index >= after - 1 && glyph.baselineY === baseline ? reference.advance : 0);
  });
  actual.paths.forEach((path, index) => {
    near(path.strokeWidth, reference.stroke);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    const points = path.segments.flatMap(segment => segment.kind === "rect"
      ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]]
      : "x" in segment ? [[segment.x, segment.y]] : []);
    const expected = sample.paths[index]!;
    const bounds = [Math.min(...points.map(p => p[0]!)) - cursor, Math.min(...points.map(p => p[1]!)) - baseline,
      Math.max(...points.map(p => p[0]!)) - cursor, Math.max(...points.map(p => p[1]!)) - baseline];
    bounds.forEach((value, axis) => near(value, expected[axis]!));
    if (index > 0) {
      assert.equal(points.length, 2);
      assert.notEqual(points[0]![0], points[1]![0]);
      assert.notEqual(points[0]![1], points[1]![1]);
    }
  });
});
for (const route of ["file", "bytes"] as const) it(`preserves checkbox PDF through the ${route} API`, async () => {
  const source = reference.cases[1]!.source;
  const actual = display(await convert(source, route));
  assert.equal(actual.paths.length, 3);
  const command = display(await convert(source));
  assert.deepEqual(actual.glyphs.map(g => g.unicode), command.glyphs.map(g => g.unicode));
  actual.glyphs.forEach((glyph, index) => glyph.matrix.forEach((value, axis) => near(value, command.glyphs[index]!.matrix[axis]!)));
  assert.deepEqual(actual.paths, command.paths);
});
it("keeps legacy RTF checkboxes static when PDF form export is requested", async () => {
  const bytes = await convert(reference.cases[1]!.source, "command", 'pdf:writer_pdf_Export:{"ExportFormFields":true}');
  assert.equal(display(bytes).paths.length, 3);
  assert.equal((await PDFDocument.load(bytes)).getForm().getFields().length, 0);
});

for (const route of ["command", "sync"] as const) it(`keeps adjacent checkbox state and ignores stale cached text (${route})`, async () => {
  const field = (checked: boolean) => String.raw`{\field{\*\fldinst FORMCHECKBOX {\*\formfield{\fftype1\ffres${Number(checked)}{\*\ffname Hidden}}}}{\fldrslt STALE}}`;
  const source = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 Before ${field(true)}${field(false)}${field(true)} After\par Unchanged ordinary text.\par}`;
  const actual = display(await convert(source, route));
  assert.equal(actual.paths.length, 7);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Before  AfterUnchanged ordinary text.");
  const boxes = actual.paths.flatMap(path => path.segments[0]?.kind === "rect" ? [path.segments[0]] : []);
  for (let i = 1; i < boxes.length; i++) {
    near(boxes[i]!.x - boxes[i - 1]!.x, reference.advance);
  }
});

for (const failure of ["storage", "cancel", "publication", "budget"] as const)
it(`preserves source, existing output and scratch cleanup on ${failure}`, async t => {
  const input = encode(reference.cases[1]!.source), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(`checkbox ${failure}`);
  const scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, "bounded retained writes");
    if (decode(bytes).includes("0 G\n0.1 w\n")) {
      reached = true;
      if (failure === "storage") throw reason;
      if (failure === "cancel") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = createSofficeCommand(failure === "budget" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    if (failure === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(reason.message), diagnostic);}
    else if (failure === "budget") await assert.rejects(async () => await pending, /limit/i);
    else await assert.rejects(async () => await pending, error => error === reason);
    if (failure !== "budget") assert.equal(reached, true);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});
