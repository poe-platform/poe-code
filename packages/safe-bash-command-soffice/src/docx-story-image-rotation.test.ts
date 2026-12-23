import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-story-image-rotation/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0.
// Unused styles and package parts removed; authored content and bitmap unchanged.
// Coordinates use top-down page points; input bitmaps remain untransformed.
const fixture = (story: string, mode: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-image-rotation/story-rotation-${story}-${mode}.docx`, import.meta.url)));
const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) <= 0.15, `${label}: ${actual} vs ${expected}`);
for (const route of ["sync", "retained"] as const) for (const reference of references)
it(`renders signed inline ${reference.story} picture rotation and repeated story flow (${reference.mode}, ${route})`, async () => {
  const input = fixture(reference.story, reference.mode), files = new Map([["/doc.docx", input]]);
  const source = [...readZipArchiveEntries(input)].find(([path]) => path.endsWith(".png"))![1];
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < 2; index++) {
      const page = pdf.getPage(index), {images, glyphs} = page.evaluateDisplayList();
      assert.equal(images.length, 1);
      const image = images[0]!, [a, b, c, d, x, y] = image.matrix;
      assert.deepEqual([image.width, image.height], [80, 40]);
      assert.deepEqual(image.decodedRgba, decodePngImage(source).data);
      const angle = reference.degrees * Math.PI / 180;
      for (const [i, expected] of [48 * Math.cos(angle), -48 * Math.sin(angle), 24 * Math.sin(angle), 24 * Math.cos(angle)].entries()) close(image.matrix[i]!, expected, `orientation ${i}`);
      const bounds = [Math.min(x, x + a, x + c, x + a + c), page.height - Math.max(y, y + b, y + d, y + b + d),
        Math.max(x, x + a, x + c, x + a + c), page.height - Math.min(y, y + b, y + d, y + b + d)];
      bounds.forEach((value, axis) => close(value, reference.image[axis]!, `image bound ${axis}`));
      for (const span of reference.text) {
        const text = span.text.startsWith("Page ") ? `Page ${index + 1}` : span.text;
        const start = glyphs.findIndex(glyph => glyph.unicode === text[0]);
        const run = glyphs.slice(start, start + text.length);
        assert.equal(run.map(glyph => glyph.unicode).join(""), text);
        close(run[0]!.matrix[4], span.x, `${text} x`);
        for (const glyph of run) close(page.height - glyph.baselineY, span.y, `${text} baseline`);
      }
    }
    assert.deepEqual(route === "sync" ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" ? ["doc.docx"] : ["doc.docx", "doc.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "retained"] as const) for (const invalid of ["NaN", "2147483648", "9".repeat(65), "multiple"])
it(`rejects invalid story rotations without replacing output (${route}, ${invalid})`, async () => {
  const entries = readZipArchiveEntries(fixture("header", "cw90")), path = "word/audit-header.xml";
  const xml = new TextDecoder().decode(entries.get(path));
  assert.ok(xml.includes('rot="5400000"'));
  entries.set(path, new TextEncoder().encode(invalid === "multiple" ? xml.replace("</a:xfrm>", '</a:xfrm><a:xfrm rot="0"/>') : xml.replace('rot="5400000"', `rot="${invalid}"`)));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input], ["/doc.pdf", saved]]);
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(["--convert-to", "pdf", "/doc.docx"], files)
      : await runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.match("stderr" in result ? result.stderr : stderr, /DOCX image rotation/);
    assert.deepEqual(route === "sync" ? files.get("/doc.pdf") : await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await fs.destroy();}
});

for (const failure of ["output limit", "cancel", "publication"] as const)
it(`keeps rotated story IO bounded and publication atomic (${failure})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), handles = new Set<unknown>();
  const input = fixture("footer", "ccw90"), saved = new TextEncoder().encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel") controller.abort(new Error("cancel rotated story publication"));
      if (failure === "publication") throw new Error("rotated story publication failed");
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/doc.docx", input); await writeFuseFile(backing, "/doc.pdf", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}}));
    assert.deepEqual(await readFuseFile(backing, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/doc.pdf"), saved);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally {await backing.destroy();}
});
