import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import recorded from "./fixtures/odt-justified-advances/wasm.json" with { type: "json" };

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM output. Compare
// every painted origin, including unchanged left controls and final lines.
for (const expected of recorded) it(`matches recorded ODT ${expected.name} word advances`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-justified-advances/${expected.name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.equal(baselines.length, expected.lines.length);
    for (const [index, line] of expected.lines.entries()) {
      const actual = glyphs.filter(g => g.baselineY === baselines[index]);
      // The recorded 18pt final blank is visually empty and outside this comparison.
      if ((expected.name === "Arial-justify-18-300" || expected.name === "Times-New-Roman-justify-18-300") && index === expected.lines.length - 1)
        while (actual.at(-1)?.unicode === " ") actual.pop();
      assert.equal(actual.map(g => g.unicode).join(""), line.text);
      for (const [i, glyph] of actual.entries()) {
        assert.equal(glyph.fontName, expected.font);
        assert.equal(glyph.fontSize, expected.size);
        assert.ok(Math.abs(glyph.baselineY - (792 - line.y)) < 0.001);
        assert.ok(Math.abs(glyph.matrix[4] - line.x[i]!) < 0.001,
          `line ${index + 1} glyph ${i} (${glyph.unicode}): ${glyph.matrix[4]} != ${line.x[i]}`);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

// Change the line budget by a whole PDF/font and twip grid step per gap.
// This is an arithmetic invariant of the recorded first line, not a new oracle
// record: fitting still selects that line, and only completed spaces move ink.
for (const name of ["Times-New-Roman-justify-12-300", "Times-New-Roman-justify-18-300", "reduced-Arial-justify-12-330"]) for (const direction of [-1, 1])
it(`keeps ${name} word advances on both grids at ${direction < 0 ? "narrower" : "wider"} widths`, async () => {
  const expected = recorded.find(sample => sample.name === name)!, size = expected.size;
  const reduced = name.startsWith("reduced-"), family = reduced ? "Arial" : "Times New Roman";
  const line = expected.lines[0]!, gaps = line.text.split(" ").length - 1;
  const gapStep = direction * size / 20, width = (reduced ? 174 : 204) + gaps * gapStep;
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:master-page-name="Standard"><style:paragraph-properties fo:text-align="justify" fo:margin-right="${504 - width}pt"/><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">${reduced ? "three four five six seven eight Tail" : "One two three four five six seven eight nine ten. ".repeat(5)}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const first = glyphs.filter(g => g.baselineY === glyphs[0]!.baselineY);
    assert.equal(first.map(g => g.unicode).join(""), line.text);
    let spaces = 0;
    for (const [index, glyph] of first.entries()) {
      assert.equal(glyph.fontName, expected.font);
      assert.equal(glyph.fontSize, size);
      assert.ok(Math.abs(glyph.baselineY - (792 - line.y)) < 0.001);
      if (glyph.unicode === " ") { spaces++; continue; }
      assert.ok(Math.abs(glyph.matrix[4] - (line.x[index]! + spaces * gapStep)) < 0.001,
        `glyph ${index}: ${glyph.matrix[4]} != ${line.x[index]! + spaces * gapStep}`);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});

for (const name of ["Arial-justify-12-300", "Times-New-Roman-justify-12-300", "reduced-Arial-justify-12-330"]) for (const failure of ["output limit", "cancel"] as const)
it(`justified ${name} ODT preserves source and prior output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-justified-advances/${name}.odt`, import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel justified PDF");
  const previous = new TextEncoder().encode("previous PDF"), handles = new Set<unknown>();
  let reads = 0;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); reads++; return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(parent: Parameters<NonNullable<typeof backing.publish>>[0], name: Parameters<NonNullable<typeof backing.publish>>[1], chunks: Parameters<NonNullable<typeof backing.publish>>[2], options: Parameters<NonNullable<typeof backing.publish>>[3]) {
      return backing.publish!(parent, name, (async function* () {
        for await (const bytes of chunks) {
          assert.ok(bytes.length <= 16384);
          if (failure === "cancel") controller.abort(reason);
          yield bytes;
        }
      })(), options);
    }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input); await writeFuseFile(backing, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 100}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof RangeError);
    assert.ok(reads > 0); assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await backing.destroy();}
});
