import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, createQuotaFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import recorded from "./fixtures/odt-drop-caps/recorded.json" with {type: "json"};
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {SpanMap} from "./retained-office-xml.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {retainOdtBlocks} from "./retained-odt-blocks.js";
import {dropCapCharacters} from "./retained-drop-cap.js";

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live oracle in tests.
for (const sample of recorded) it(`lays out ODT ${sample.name} drop caps`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-drop-caps/${sample.name}.odt`, import.meta.url)));
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const cap = glyphs.filter(g => g.fontSize > 20), body = glyphs.filter(g => g.fontSize === 18);
    assert.equal(cap.map(g => g.unicode).join(""), sample.cap?.text ?? "");
    if (sample.cap) assert.ok(Math.abs(cap[0]!.matrix[4] - sample.cap.origin[0]!) < 0.001);
    for (const [index, glyph] of cap.entries())
      assert.ok(Math.abs(glyph.matrix[4] - sample.capGlyphs[index]!.x) < 0.001, `cap glyph ${glyph.unicode} x=${glyph.matrix[4]}`);
    if (sample.cap) for (const glyph of cap) {
      assert.ok(Math.abs(glyph.fontSize - sample.cap.size) < 0.051, `cap size ${glyph.fontSize}, expected ${sample.cap.size}`);
      assert.equal(glyph.fontName, sample.cap.font);
      assert.deepEqual(glyph.color, {r: (sample.cap.color >> 16) / 255, g: (sample.cap.color >> 8 & 255) / 255, b: (sample.cap.color & 255) / 255});
      assert.ok(Math.abs(792 - glyph.baselineY - sample.cap.origin[1]!) < 0.051, `cap baseline ${792 - glyph.baselineY}`);
    }
    const lines: {text: string; x: number; y: number}[] = [];
    for (const glyph of body) {
      assert.equal(glyph.fontName, sample.name.startsWith("arial") ? "LiberationSans" : "LiberationSerif");
      assert.deepEqual(glyph.color, {r: 34 / 255, g: 34 / 255, b: 34 / 255});
      if (lines.at(-1)?.y !== glyph.baselineY) lines.push({text: "", x: glyph.matrix[4], y: glyph.baselineY});
      lines.at(-1)!.text += glyph.unicode;
    }
    assert.deepEqual(lines.map(l => l.text.trim()), sample.body.map(l => l.text.trim()));
    for (const [index, line] of lines.entries()) {
      assert.ok(Math.abs(line.x - sample.body[index]!.origin[0]!) < 0.051, `line ${index} x=${line.x}`);
      assert.ok(Math.abs(792 - line.y - sample.body[index]!.origin[1]!) < 0.051, `line ${index} y=${792 - line.y}`);
    }
  } finally {await fs.destroy();}
});

it("selects a whole dictionary word and streams Unicode across storage chunks", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    for (const value of ["Can't-stop here", "a".repeat(16383) + "éZ after"]) {
      const bytes = new TextEncoder().encode(value);
      await blocks.paragraph({position: await storage.append(bytes), size: bytes.length}, false);
    }
    for (const [index, expected] of ["Can't", "a".repeat(16383) + "éZ"].entries()) {
      let selected = "";
      for await (const part of dropCapCharacters(blocks, blocks.snapshot(), index, {lines: 3, length: "word", distance: 0}, signal)) selected += part.character;
      assert.equal(selected, expected);
    }
  } finally {await storage.close(); await fs.destroy();}
});

it("inherits drop-cap styles, resets one-line children, and retains Unicode text in bounded storage", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const xml = await openRetainedXml(toByteSource(`<office:document-content ${ns}><office:automatic-styles>
    <style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties><style:drop-cap style:lines="3" style:length="2" style:distance="6pt" style:style-name="Cap"/></style:paragraph-properties></style:style>
    <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/>
    <style:style style:name="Off" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties><style:drop-cap style:lines="1"/></style:paragraph-properties></style:style>
    <style:style style:name="Cap" style:family="text" style:parent-style-name="Blue"/>
    <style:style style:name="Blue" style:family="text"><style:text-properties fo:font-weight="bold" fo:color="#0066cc" fo:font-family="Times New Roman"/></style:style>
    </office:automatic-styles><office:body><office:text><text:p text:style-name="Child">ÉΩlan text</text:p><text:p text:style-name="Off">Plain</text:p></office:text></office:body></office:document-content>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const snapshot = blocks.snapshot(), cap = await blocks.dropCap!(snapshot, 0);
    assert.deepEqual(cap, {lines: 3, length: 2, distance: 6, bold: true, fontFamily: "Times New Roman", color: "0066cc"});
    assert.equal(await blocks.dropCap!(snapshot, 1), undefined);
    const selected = [];
    for await (const part of dropCapCharacters(blocks, snapshot, 0, cap!, signal)) selected.push(part);
    assert.equal(selected.map(p => p.character).join(""), "ÉΩ");
    assert.equal(selected.reduce((sum, p) => sum + p.length, 0), 4);
    controller.abort(new Error("cancel drop-cap retention"));
    await assert.rejects(retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal)), {message: "Operation cancelled."});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["output limit", "publication cancellation"] as const)
it(`preserves the source and previous PDF on drop-cap ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-drop-caps/arial-three-lines.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel drop-cap publication");
    if (failure === "publication cancellation") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "publication cancellation" ? error => error === reason : {message: "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
