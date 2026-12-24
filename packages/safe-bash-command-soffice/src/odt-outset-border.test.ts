import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import {odfBorders} from "./odp-cell-borders.js";
import {OfficeXml} from "./retained-office-xml.js";
import {retainOdtParagraphProperties} from "./retained-odt-paragraph-properties.js";
import recorded from "./fixtures/odt-outset-border/cases.json" with {type: "json"};

const near = (actual: number, expected: number, tolerance = 0.06) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);
for (const sample of recorded.cases) it(`preserves recorded WASM ODT ${sample.input} bands and text`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-outset-border/${sample.input}`, import.meta.url)));
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(page.images.length, 0);
    assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g.text).join(""));
    page.glyphs.forEach((glyph, i) => {
      near(glyph.matrix[4], sample.glyphs[i]!.x, 0.15);
      near(page.height - glyph.baselineY, sample.glyphs[i]!.y, 0.15);
    });
    assert.equal(page.paths.length, sample.paths.length);
    page.paths.forEach((path, i) => {
      const expected = sample.paths[i]!;
      const move = path.segments[0], line = path.segments[1];
      assert.ok(move?.kind === "move" && line?.kind === "line");
      const points = sample.input.endsWith("solid-2-cc0000.odt") && i >= 2 ? [...expected.points.slice(2), ...expected.points.slice(0, 2)] : expected.points;
      [move.x, page.height - move.y, line.x, page.height - line.y].forEach((value, axis) => near(value, points[axis]!));
      near(path.strokeWidth, expected.width, sample.input.startsWith("outset") ? 0.001 : 0.02);
      assert.ok(path.strokeColor);
      [path.strokeColor.r, path.strokeColor.g, path.strokeColor.b].forEach((value, channel) => near(value, expected.color[channel]!, 0.001));
      assert.ok(!path.dashArray?.length);
      assert.equal(path.lineCap ?? 0, 0);
    });
  } finally { await fs.destroy(); }
});

it("retains the authored outset width, color and explicit removal only on the paragraph route", () => {
  const attributes = new Map([["border", "2.01pt outset #CC0000"], ["border-right", "none"]]);
  assert.deepEqual(odfBorders(attributes, "paragraph"), {
    top: {width: 2.01, color: "cc0000", style: "outset"}, right: null,
    bottom: {width: 2.01, color: "cc0000", style: "outset"}, left: {width: 2.01, color: "cc0000", style: "outset"}
  });
  for (const kind of ["page", "table", "presentation", "picture"] as const) assert.throws(() => odfBorders(attributes, kind), /Unsupported ODF cell border/);
});

it("keeps authored outset properties through inherited styles, cached overrides and resets", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office:document-content><office:automatic-styles>
    <style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties fo:border="2.01pt outset #cc0000"/></style:style>
    <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties fo:border-right="none" fo:border-bottom="3pt solid #0000cc"/></style:style>
    <style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Child"><style:paragraph-properties fo:border="none"/></style:style>
    </office:automatic-styles><office:body><text:p text:style-name="Child"/><text:p text:style-name="Child"/>
    <text:p text:style-name="Reset"/><text:p text:style-name="Parent"/></office:body></office:document-content>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const content = new OfficeXml(xml, storage, signal);
    await content.retain();
    const resolve = await retainOdtParagraphProperties(content, undefined, storage, signal), borders = [];
    for await (const paragraph of content.elements(0, content.count, ["p"], true)) borders.push((await resolve(paragraph)).box.borders);
    const outset = {width: 2.01, color: "cc0000", style: "outset"};
    const child = {top: outset, left: outset, right: null, bottom: {width: 3, color: "0000cc"}};
    assert.deepEqual(borders, [child, child, {top: null, right: null, bottom: null, left: null}, {top: outset, right: outset, bottom: outset, left: outset}]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

it("ODT outset output limits preserve source and destination and release scratch handles", async () => {
  const fs = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-outset-border/outset-2-cc0000.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {
      filesystem, stdout: {async write() {}}, stderr: {async write() {}}, limits: {maxOutputBytes: 1}
    }), {name: "RangeError"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
