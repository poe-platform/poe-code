import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { CosByteLexer, dictGet, parseContentOperators, PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
    const streams = Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).getRawContentStream());
    for (const {value} of pdf.cos.objects.values()) {
      if (value.kind !== "stream") continue;
      const subtype = dictGet(value.dict, "Subtype");
      if (subtype?.kind === "name" && subtype.decoded === "Form") streams.push(pdf.cos.decodeStream(value));
    }
    for (const bytes of streams) {
      const lexer = new CosByteLexer(bytes), operators: string[] = [];
      for (let token = lexer.nextToken(); token; token = lexer.nextToken()) {
        if (token.kind === "keyword") operators.push(token.value);
      }
      // The content parser repairs fused operators; raw tokens must already be valid.
      assert.deepEqual(operators, [...parseContentOperators(bytes)].map(command => command.operator), "PDF operators have valid token boundaries");
    }
    return pdf;
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: 12pt Arial shifts the
// underline by (+0.5,+0.5)pt; 18pt Arial by (+0.8,+0.8)pt. The shadow
// uses the glyph shadow color; foreground keeps its independent RGB.
// Compare label lengths with the plain control to preserve authored 100% width.
const contexts = ["body", "footnote", "endnote", "label-space", "label-tab", "label-nothing"] as const;
const orange = {r: 0.8, g: 0.2, b: 0}, black = {r: 0, g: 0, b: 0};
const geometry = (g: PdfPlacedGlyph) => [g.unicode, g.matrix.map(value => +value.toFixed(6)), g.fontSize, g.fontName, +g.advanceWidth.toFixed(6), g.color];
// Sync and file paths have distinct renderers; async and command share the file renderer.
for (const route of routes)
for (const context of route === "async" || route === "command" ? ["body"] as const : contexts)
it(`shadows single underlines in ${context} (${route})`, async () => {
  const results = [];
  for (const variant of ["shadow-1", "shadow-0", "none-omitted"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-single-underline-shadow/${context}-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    results.push(pdf.getPage(0).evaluateDisplayList());
  }
  const [enabled, disabled, omitted] = results;
  assert.deepEqual(disabled, omitted, "explicit false equals omitted");
  assert.deepEqual(enabled!.glyphs.filter(g => g.actualText !== "").map(geometry), disabled!.glyphs.filter(g => g.actualText !== "").map(geometry), "effect preserves glyphs and layout");
  const foreground = enabled!.paths.filter(path => path.strokeColor?.r === orange.r);
  assert.ok(foreground.length);
  // Compare shared paint properties and origins; effect and ordinary device endpoints differ.
  const shift = context === "body" || context === "label-space" || context === "label-nothing" ? 0.1 : 0;
  const paint = (paths: typeof foreground, offset = 0) => paths.map(path => ({...path, strokeMatrix: undefined,
    segments: path.segments.map(point => "x" in point ? {...point, x: shift && point.kind === "line" ? 0 : +(point.x + offset).toFixed(5), y: +point.y.toFixed(5)} : point)}));
  assert.deepEqual(paint(foreground, shift), paint(disabled!.paths.filter(path => path.strokeColor?.r === orange.r)));
  const shadows = enabled!.paths.filter(path => path.strokeColor?.r === 0 && path.strokeWidth === (context.startsWith("label") ? 1 : 0.6));
  assert.equal(shadows.length, foreground.length, "every underline portion has a shadow, including suffixes");
  const offset = context.startsWith("label") ? 0.8 : 0.5;
  for (const [index, shadow] of shadows.entries()) {
    const line = foreground[index]!;
    assert.deepEqual(shadow.strokeColor, black);
    assert.equal(shadow.fillColor, undefined);
    assert.equal(shadow.strokeWidth, line.strokeWidth);
    assert.equal(shadow.segments.length, line.segments.length);
    for (const [i, segment] of shadow.segments.entries()) {
      const plain = line.segments[i]!;
      assert.ok(segment.kind === "move" || segment.kind === "line");
      assert.ok(plain.kind === "move" || plain.kind === "line");
      assert.ok(Math.abs(segment.x - plain.x - offset) < 0.00001);
      assert.ok(Math.abs(segment.y - plain.y + offset) < 0.00001);
    }
    assert.ok(enabled!.operations!.findIndex(op => op.value === shadow) < enabled!.operations!.findIndex(op => op.value === line), "shadow paints before foreground");
  }
  assert.ok(enabled!.paths.some(path => path.fillColor) || enabled!.glyphs.some(g => g.actualText === ""), "glyph shadows remain present");
  assert.deepEqual(enabled!.paths.filter(path => path.strokeColor && !foreground.includes(path) && !shadows.includes(path)), disabled!.paths.filter(path => path.strokeColor?.r !== orange.r), "ordinary note separators stay unchanged");
});

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps shadowed underlines bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-single-underline-shadow/label-space-shadow-1.docx", import.meta.url)));
  const saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0, injected = false;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        const content = new TextDecoder().decode(bytes);
        if (content.includes("/Artifact") && content.includes(" RG\n")) {
          injected = true;
          if (failure === "storage failure") throw stopped;
          controller.abort(stopped);
        }
        return write.call(this, position, bytes);
      });
    }
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const args = ["--convert-to", "pdf", "/doc.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    if (failure === "storage failure" || failure === "cancel conversion") assert.ok(injected, "failure occurs while painting an underline shadow");
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const route of ["sync", "command"] as const) for (const context of ["body", "footnote", "endnote"] as const)
it(`inherits and resets underline shadows across fonts, colors and wraps in ${context} (${route})`, async () => {
  const samples = [
    {family: "Arial", size: 12, color: "FFFFFF", offset: 0.5, paint: 0},
    {family: "Times New Roman", size: 24, color: "000000", offset: 1.1, paint: 192 / 255},
    {family: "Courier New", size: 18, color: "006699", offset: 0.8, paint: 0}
  ];
  const document = (enabled: boolean) => {
    const paragraphs = samples.map(({family, size, color}) => {
      const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/><w:color w:val="${color}"/>`;
      return `<w:p><w:r><w:rPr>${properties}</w:rPr><w:t>Before</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Child"/>${properties}</w:rPr><w:t xml:space="preserve">HH HH HH HH HH HH HH HH HH HH HH HH HH HH HH HH </w:t></w:r><w:r><w:rPr><w:rStyle w:val="Child"/>${properties}<w:shadow w:val="0"/><w:u w:val="single" w:color="006699"/></w:rPr><w:t>Reset</w:t></w:r><w:r><w:rPr>${properties}</w:rPr><w:t>After</w:t></w:r></w:p>`;
    }).join("");
    const parts: Record<string, string> = {
      "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${context === "body" ? paragraphs : `<w:p><w:r><w:t>Body</w:t><w:${context}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="6000" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
      "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:shadow w:val="${enabled ? 1 : 0}"/><w:u w:val="single" w:color="CC3300"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`
    };
    if (context !== "body") {
      parts[`word/${context}s.xml`] = `<w:${context}s xmlns:w="${w}"><w:${context} w:id="1">${paragraphs}</w:${context}></w:${context}s>`;
      parts["word/_rels/document.xml.rels"] = `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${context}s" Target="${context}s.xml"/></Relationships>`;
    }
    return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  };
  const enabled = await convert(document(true), route), disabled = await convert(document(false), route);
  assert.equal(enabled.pageCount, disabled.pageCount);
  let shadowCount = 0;
  for (let page = 0; page < enabled.pageCount; page++) {
    const display = enabled.getPage(page).evaluateDisplayList(), plain = disabled.getPage(page).evaluateDisplayList();
    assert.deepEqual(display.glyphs.filter(g => g.actualText !== "").map(geometry), plain.glyphs.filter(g => g.actualText !== "").map(geometry));
    const foreground = display.paths.filter(path => path.strokeColor?.r === orange.r);
    assert.deepEqual(foreground, plain.paths.filter(path => path.strokeColor?.r === orange.r));
    const shadowLines = display.paths.filter(path => path.strokeColor && !plain.paths.some(original => JSON.stringify(original) === JSON.stringify(path)));
    assert.equal(shadowLines.length, foreground.length, "only inherited shadow underlines get an additional stroke");
    shadowCount += shadowLines.length;
    for (const [index, line] of foreground.entries()) {
      const shadow = shadowLines[index]!, start = line.segments[0]!, shifted = shadow.segments[0]!;
      assert.ok(start.kind === "move" && shifted.kind === "move");
      const glyph = display.glyphs.find(g => g.actualText !== "" && g.unicode === "H" && g.matrix[5] > start.y && g.matrix[5] - start.y < 5);
      assert.ok(glyph, "underline belongs to the inherited run");
      const sample = samples.find(sample => sample.size === glyph.fontSize)!;
      assert.ok(Math.abs(shifted.x - start.x - sample.offset) < 0.00001);
      assert.ok(Math.abs(shifted.y - start.y + sample.offset) < 0.00001);
      for (const value of Object.values(shadow.strokeColor!)) assert.ok(Math.abs(value - sample.paint) < 0.000001);
      assert.equal(shadow.strokeWidth, line.strokeWidth);
    }
    assert.deepEqual(display.paths.filter(path => path.strokeColor?.b === 0.6), plain.paths.filter(path => path.strokeColor?.b === 0.6), "explicit reset keeps its plain underline");
  }
  assert.ok(shadowCount > samples.length, "shadowed underlines wrap across lines");
});

for (const route of ["sync", "file"] as const)
it(`inherits and resets numbering underline shadows without styling wrapped body text (${route})`, async () => {
  for (const suffix of ["space", "tab", "nothing"]) {
    const document = (enabled: boolean, reset = false) => createStoredZipArchive(Object.fromEntries(Object.entries({
      "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:shadow w:val="0"/></w:rPr><w:t>Body word word word word word word word</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="5600" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
      "word/numbering.xml": `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="H%1."/><w:suff w:val="${suffix}"/><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="36"/><w:color w:val="000000"/><w:u w:val="single" w:color="CC3300"/>${reset ? '<w:shadow w:val="0"/>' : ''}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
      "word/_rels/document.xml.rels": '<Relationships><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
      "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:shadow w:val="${enabled ? 1 : 0}"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`
    }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
    const inherited = (await convert(document(true), route)).getPage(0).evaluateDisplayList();
    const disabled = (await convert(document(false), route)).getPage(0).evaluateDisplayList();
    const reset = (await convert(document(true, true), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(reset, disabled, "numbering reset overrides the inherited shadow");
    assert.deepEqual(inherited.glyphs.filter(g => g.actualText !== "").map(geometry), disabled.glyphs.filter(g => g.actualText !== "").map(geometry));
    assert.ok(new Set(inherited.glyphs.map(g => g.baselineY)).size > 1, "body wraps");
    const foreground = inherited.paths.filter(p => p.strokeColor?.r === orange.r);
    const shadows = inherited.paths.filter(p => p.strokeColor && p.strokeColor.r !== orange.r);
    assert.ok(foreground.length);
    assert.equal(shadows.length, foreground.length);
    const paint = (paths: typeof disabled.paths, shift: number) => paths.map(path => ({...path, strokeMatrix: undefined,
      segments: path.segments.map(point => "x" in point ? {...point, x: +(point.x + shift).toFixed(5), y: +point.y.toFixed(5)} : point)}));
    assert.deepEqual(paint(foreground, suffix === "tab" ? 0 : 0.1), paint(disabled.paths, 0));
    for (const [index, line] of foreground.entries()) {
      const shadow = shadows[index]!;
      assert.deepEqual(Object.values(shadow.strokeColor!).map(v => Math.round(v * 255)), [192, 192, 192]);
      assert.equal(shadow.strokeWidth, line.strokeWidth);
      for (const [i, segment] of shadow.segments.entries()) {
        const plain = line.segments[i]!;
        assert.ok(segment.kind === "move" || segment.kind === "line");
        assert.ok(plain.kind === "move" || plain.kind === "line");
        assert.ok(Math.abs(segment.x - plain.x - 0.8) < 0.00001);
        assert.ok(Math.abs(segment.y - plain.y + 0.8) < 0.00001);
      }
    }
  }
});
