import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
function document(stories = ["header", "footer"], problem = "", crowded = false) {
  const entries: Record<string, string> = {};
  let references = "", relationships = "";
  for (const kind of stories) {
    const tag = kind === "header" ? "hdr" : "ftr";
    references += `<w:${kind}Reference w:type="${problem === "first" || problem === "even" ? problem : "default"}" r:id="${kind}"/>`;
    relationships += `<Relationship Id="${kind}" Type="${r}/${problem === "wrong-type" ? "image" : kind}" Target="${problem === "external" ? "https://example.com/story.xml" : `stories/${kind}.xml`}"${problem === "external" ? ' TargetMode="External"' : ""}/>`;
    entries[`word/stories/${kind}.xml`] = `<w:${tag} xmlns:w="${w}">${problem === "field" ? '<w:p><w:fldSimple w:instr="TIME"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>' : problem === "table" ? `<w:tbl><w:tr><w:tc>${paragraph("Visible")}</w:tc></w:tr></w:tbl>` : paragraph(`Company ${kind}`)}</w:${tag}>`;
  }
  const body = crowded ? Array.from({length: 55}, (_, index) => paragraph(`Body row ${index}`)).join("") : paragraph("First page") + '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Second page</w:t></w:r></w:p>';
  const margins = crowded ? 'w:top="0" w:bottom="0"' : 'w:top="1440" w:bottom="1440"';
  entries["word/document.xml"] = `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}${problem === "sections" ? '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>' : ""}<w:sectPr>${references}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar ${margins} w:left="1800" w:right="1440" w:header="480" w:footer="600"/>${problem === "title" ? '<w:titlePg/>' : ""}</w:sectPr></w:body></w:document>`;
  if (problem !== "missing-rels") entries["word/_rels/document.xml.rels"] = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`;
  if (problem === "missing-part") delete entries["word/stories/header.xml"];
  if (problem === "even-setting") entries["word/settings.xml"] = `<w:settings xmlns:w="${w}"><w:evenAndOddHeaders/></w:settings>`;
  if (problem === "missing-id") entries["word/document.xml"] = entries["word/document.xml"]!.replace('r:id="header"', '');
  if (problem === "duplicate") entries["word/document.xml"] = entries["word/document.xml"]!.replace('<w:pgSz', '<w:headerReference w:type="default" r:id="header"/><w:pgSz');
  if (problem === "wrong-root") entries["word/stories/header.xml"] = `<w:document xmlns:w="${w}">${paragraph("Visible")}</w:document>`;
  if (problem === "overflow") entries["word/stories/header.xml"] = `<w:hdr xmlns:w="${w}">${paragraph("Visible").repeat(60)}</w:hdr>`;
  if (problem === "invalid-margin") entries["word/document.xml"] = entries["word/document.xml"]!.replace('w:header="480"', 'w:header="-1"');
  if (problem === "no-body-space") entries["word/document.xml"] = entries["word/document.xml"]!.replace('w:header="480"', 'w:header="15000"');
  return createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}

function variants(title = "on", even = "on", missing = "") {
  const entries = Object.fromEntries(readZipArchiveEntries(document()));
  const encode = (value: string) => new TextEncoder().encode(value);
  let refs = "", rels = "";
  for (const variant of ["default", "first", "even"]) for (const kind of ["header", "footer"]) {
    if (`${variant}-${kind}` === missing) continue;
    const id = `${variant}-${kind}`, tag = kind === "header" ? "hdr" : "ftr";
    refs += `<w:${kind}Reference w:type="${variant}" r:id="${id}"/>`;
    rels += `<Relationship Id="${id}" Type="${r}/${kind}" Target="${id}.xml"/>`;
    entries[`word/${id}.xml`] = encode(`<w:${tag} xmlns:w="${w}">${paragraph(`${variant.toUpperCase()} ${kind.toUpperCase()}`)}</w:${tag}>`);
  }
  entries["word/document.xml"] = encode(`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${["Alpha overview", "Beta details", "Gamma conclusion"].map((label, index) => (index ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : "") + paragraph(label)).join("")}<w:sectPr>${refs}${title === "absent" ? "" : `<w:titlePg w:val="${title}"/>`}</w:sectPr></w:body></w:document>`);
  entries["word/_rels/document.xml.rels"] = encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
  entries["word/settings.xml"] = encode(`<w:settings xmlns:w="${w}">${even === "absent" ? "" : `<w:evenAndOddHeaders w:val="${even}"/>`}</w:settings>`);
  return createStoredZipArchive(entries);
}

const modes = ["sync", "soffice"] as const;
async function convert(mode: typeof modes[number] | "async" | "retained" | "libreoffice", input: Uint8Array, previous?: Uint8Array) {
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  if (previous) { files.set("/doc.pdf", previous); await writeFuseFile(fs, "/doc.pdf", previous); }
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let diagnostic = "";
  const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } };
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "retained" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await (mode === "libreoffice" ? createLibreofficeCommand() : createSofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  if ("stderr" in result) diagnostic = result.stderr as string;
  const buffered = mode === "sync" || mode === "async";
  assert.deepEqual(buffered ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered && !previous ? ["doc.docx"] : ["doc.docx", "doc.pdf"]);
  return { result, diagnostic, output: buffered ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf") };
}

for (const mode of ["async", "retained", "libreoffice"] as const) {
  it(`preserves DOCX page stories through the ${mode} wrapper`, async () => {
    const input = variants();
    const actual = await convert(mode, input), expected = await convert("soffice", input);
    assert.equal(actual.result.exitCode, 0, actual.diagnostic);
    assert.equal(expected.result.exitCode, 0, expected.diagnostic);
    assert.equal(actual.diagnostic, expected.diagnostic);
    const pdf = PdfDocument.load(actual.output), reference = PdfDocument.load(expected.output);
    assert.equal(pdf.pageCount, 3);
    assert.equal(reference.pageCount, 3);
    for (let page = 0; page < 3; page++) {
      assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), reference.getPage(page).evaluateDisplayList());
    }
  });
  it(`rejects missing DOCX stories atomically through the ${mode} wrapper`, async () => {
    const previous = Uint8Array.of(1, 2, 3);
    const {result, diagnostic, output} = await convert(mode, document(undefined, "missing-part"), previous);
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.toLowerCase().includes("header"), diagnostic);
    assert.deepEqual(output, previous);
  });
}

for (const mode of modes) it(`preserves direct run formatting in every DOCX page story (${mode})`, async () => {
  const entries = Object.fromEntries(readZipArchiveEntries(variants()));
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  for (const variant of ["default", "first", "even"]) for (const kind of ["header", "footer"]) {
    const tag = kind === "header" ? "hdr" : "ftr";
    entries[`word/${variant}-${kind}.xml`] = new TextEncoder().encode(`<w:${tag} xmlns:w="${w}"><w:p>${
      run(`${variant} ${kind} `) + run("RED bold", '<w:b/><w:color w:val="FF0000"/>') + run(" plain ") +
      run("Green", '<w:b w:val="0"/><w:color w:val="00ff00"/>') + run(" auto", '<w:color w:val="auto"/>') +
      run(" history", '<w:rPrChange><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr></w:rPrChange>')
    }</w:p></w:${tag}>`);
  }
  const {result, diagnostic, output} = await convert(mode, createStoredZipArchive(entries));
  assert.equal(result.exitCode, 0, diagnostic);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 3);
  for (const [page, variant] of ["first", "even", "default"].entries()) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    for (const kind of ["header", "footer"]) {
      const story = glyphs.filter(glyph => kind === "header" ? glyph.baselineY > 720 : glyph.baselineY < 70);
      const expected = [[`${variant} ${kind} `, "Carlito-Regular", [0, 0, 0]], ["RED bold", "Carlito-Bold", [255, 0, 0]],
        [" plain ", "Carlito-Regular", [0, 0, 0]], ["Green", "Carlito-Regular", [0, 255, 0]], [" auto history", "Carlito-Regular", [0, 0, 0]]] as const;
      assert.deepEqual(story.flatMap(g => Array.from(g.unicode, char => [char, g.fontName, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))])),
        expected.flatMap(([text, font, color]) => Array.from(text).map(char => [char, font, color])));
      for (let index = 1; index < story.length; index++) {
        const previous = story[index - 1]!, current = story[index]!;
        assert.ok(current.bbox[0] > previous.bbox[0], "story glyphs advance in reading order");
        // Kerning can overlap nominal advances inside a run (for example Carlito's rs).
        if (current.fontName !== previous.fontName || current.color.r !== previous.color.r || current.color.g !== previous.color.g || current.color.b !== previous.color.b)
          assert.ok(current.bbox[0] >= previous.bbox[2] - 0.01, "adjacent styled runs do not overlap");
      }
    }
    const body = glyphs.filter(glyph => glyph.baselineY >= 70 && glyph.baselineY <= 720);
    assert.equal(body.map(glyph => glyph.unicode).join(""), ["Alpha overview", "Beta details", "Gamma conclusion"][page]);
    assert.ok(body.every(glyph => glyph.fontName === "Carlito-Regular" && glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0));
  }
});

for (const mode of modes) it(`measures and wraps bold DOCX story runs without leaking paint (${mode})`, async () => {
  const entries = Object.fromEntries(readZipArchiveEntries(document()));
  const text = "bold segment ".repeat(16);
  entries["word/stories/header.xml"] = new TextEncoder().encode(`<w:hdr xmlns:w="${w}"><w:p><w:r><w:t>Before </w:t></w:r><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:t>${text}</w:t><w:br/><w:t>End</w:t></w:r><w:r><w:t>After</w:t></w:r></w:p></w:hdr>`);
  const {result, diagnostic, output} = await convert(mode, createStoredZipArchive(entries));
  assert.equal(result.exitCode, 0, diagnostic);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const red = glyphs.filter(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0);
    assert.equal(red.filter(g => g.unicode.trim()).map(g => g.unicode).join(""), Array.from(text + "End").filter(c => c.trim()).join(""));
    // PDF glyph widths round independently of the story layout advances.
    assert.ok(red.every(g => g.fontName === "Carlito-Bold" && (!g.unicode.trim() || g.bbox[0] >= 90 && g.bbox[2] <= 540.1)));
    assert.ok(new Set(red.map(g => g.baselineY)).size > 2);
    const after = glyphs.filter(g => g.baselineY === red.at(-1)!.baselineY && g.fontName === "Carlito-Regular");
    assert.equal(after.map(g => g.unicode).join(""), "After");
    assert.ok(after.every(g => g.fontName === "Carlito-Regular" && g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    assert.ok(after[0]!.bbox[0] >= red.at(-1)!.bbox[2] - 0.01);
  }
});

for (const mode of modes) for (const [title, even] of [["on", "on"], ["on", "absent"], ["absent", "on"], ["absent", "absent"], ["0", "0"], ["false", "false"], ["off", "off"]]) {
  it(`selects page stories with title=${title}, even=${even} (${mode})`, async () => {
    const {result, diagnostic, output} = await convert(mode, variants(title, even));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 3);
    for (let page = 0; page < 3; page++) {
      const text = pdf.getPage(page).extractText();
      assert.ok(text.includes(["Alpha overview", "Beta details", "Gamma conclusion"][page]!));
      const selected = page === 0 && title === "on" ? "FIRST" : page === 1 && even === "on" ? "EVEN" : "DEFAULT";
      for (const label of ["FIRST", "EVEN", "DEFAULT"]) for (const kind of ["HEADER", "FOOTER"])
        assert.equal(text.includes(`${label} ${kind}`), label === selected, text);
    }
  });
}
for (const mode of modes) for (const missing of ["first-header", "even-footer", "default-header"]) it(`leaves missing ${missing} blank (${mode})`, async () => {
  const {result, diagnostic, output} = await convert(mode, variants("on", "on", missing));
  assert.equal(result.exitCode, 0, diagnostic);
  const pdf = PdfDocument.load(output);
  for (const [page, variant] of ["first", "even", "default"].entries()) for (const kind of ["header", "footer"])
    assert.equal(pdf.getPage(page).extractText().includes(`${variant.toUpperCase()} ${kind.toUpperCase()}`), `${variant}-${kind}` !== missing);
});

for (const mode of modes) it(`reserves selected story heights during automatic pagination (${mode})`, async () => {
  const entries = Object.fromEntries(readZipArchiveEntries(variants()));
  const decode = new TextDecoder(), encode = new TextEncoder();
  const xml = decode.decode(entries["word/document.xml"]);
  entries["word/document.xml"] = encode.encode(xml.slice(0, xml.indexOf("<w:body>") + 8) + Array.from({length: 120}, (_, index) => paragraph(`Body row ${index}`)).join("") + xml.slice(xml.indexOf("<w:sectPr>")));
  for (const [index, variant] of ["first", "even", "default"].entries()) for (const kind of ["header", "footer"]) {
    const tag = kind === "header" ? "hdr" : "ftr";
    entries[`word/${variant}-${kind}.xml`] = encode.encode(`<w:${tag} xmlns:w="${w}">${paragraph(`${variant.toUpperCase()} ${kind.toUpperCase()}`).repeat(index + 1)}</w:${tag}>`);
  }
  const {result, diagnostic, output} = await convert(mode, createStoredZipArchive(entries));
  assert.equal(result.exitCode, 0, diagnostic);
  const pdf = PdfDocument.load(output);
  assert.ok(pdf.pageCount >= 3);
  for (let page = 0; page < pdf.pageCount; page++) {
    const selected = page === 0 ? "FIRST" : page % 2 === 1 ? "EVEN" : "DEFAULT";
    const text = pdf.getPage(page).extractText();
    for (const label of ["FIRST", "EVEN", "DEFAULT"]) assert.equal(text.includes(`${label} HEADER`), label === selected);
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))].sort((a, b) => a - b);
    // The 11pt header/body boundary uses its 12.65pt font box, without a fixed gap.
    for (let index = 1; index < baselines.length; index++) assert.ok(baselines[index]! - baselines[index - 1]! >= 12.6);
  }
});

for (const mode of modes) {
  for (const stories of [[], ["header"], ["footer"], ["header", "footer"]]) it(`repeats plain DOCX ${stories.join("+") || "body only"} on explicit pages (${mode})`, async () => {
    const { result, diagnostic, output } = await convert(mode, document(stories));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < 2; index++) {
      const page = pdf.getPage(index), text = page.extractText();
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      assert.ok(text.includes(index ? "Second page" : "First page"));
      assert.equal(text.includes("Company header"), stories.includes("header"));
      assert.equal(text.includes("Company footer"), stories.includes("footer"));
      const glyphs = page.evaluateDisplayList().glyphs;
      for (const glyph of glyphs) { assert.ok(glyph.baselineY > 0 && glyph.baselineY < 792); assert.ok(glyph.matrix[4] >= 0 && glyph.matrix[4] < 612); }
      if (stories.length) {
        assert.equal(Math.min(...glyphs.map(glyph => glyph.matrix[4])), 90.1);
        if (stories.includes("header")) assert.ok(glyphs.some(glyph => glyph.baselineY > 740));
        if (stories.includes("footer")) assert.ok(glyphs.some(glyph => glyph.baselineY < 50));
      }
    }
  });
  it(`reserves header/footer space on automatic pages (${mode})`, async () => {
    const { result, diagnostic, output } = await convert(mode, document(undefined, "", true));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.ok(pdf.pageCount > 1);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), text = page.extractText();
      assert.ok(text.includes("Company header")); assert.ok(text.includes("Company footer"));
      const lines = [...new Set(page.evaluateDisplayList().glyphs.map(glyph => glyph.baselineY))].sort((a, b) => a - b);
      assert.ok(lines[1]! - lines[0]! >= 15);
      assert.ok(lines.at(-1)! - lines.at(-2)! >= 12.6);
    }
  });
  for (const problem of ["missing-rels", "missing-part", "wrong-type", "external", "field", "table", "missing-id", "duplicate", "wrong-root", "overflow", "invalid-margin", "no-body-space"]) it(`rejects DOCX story ${problem} atomically (${mode})`, async () => {
    const previous = Uint8Array.of(1, 2, 3);
    const { result, diagnostic, output } = await convert(mode, document(undefined, problem), previous);
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.toLowerCase().includes("header") || diagnostic.toLowerCase().includes("footer"), diagnostic);
    assert.deepEqual(output, previous);
  });
}

for (const mode of modes) it(`wraps multiline plain stories within the page (${mode})`, async () => {
  const entries = Object.fromEntries(readZipArchiveEntries(document()));
  const encode = (value: string) => new TextEncoder().encode(value);
  entries["word/stories/header.xml"] = encode(`<w:hdr xmlns:w="${w}">${paragraph("Start &amp; more "+"wide words ".repeat(40))}<w:p/><w:p><w:r><w:t>Final</w:t><w:br/><w:t>line</w:t></w:r></w:p></w:hdr>`);
  entries["word/stories/footer.xml"] = encode(`<w:ftr xmlns:w="${w}">${paragraph("Footer one")}${paragraph("Footer two")}</w:ftr>`);
  const {result, diagnostic, output} = await convert(mode, createStoredZipArchive(entries));
  assert.equal(result.exitCode, 0, diagnostic);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < 2; index++) {
    const page = pdf.getPage(index), text = page.extractText();
    for (const part of ["Start & more", "Final", "line", "Footer one", "Footer two"]) assert.ok(text.includes(part));
    for (const glyph of page.evaluateDisplayList().glyphs) {
      assert.ok(glyph.bbox[0] >= 90 && glyph.bbox[2] <= 540, JSON.stringify(glyph.bbox));
      assert.ok(glyph.bbox[1] >= 0 && glyph.bbox[3] <= 792);
    }
  }
});

for (const mode of ["write", "finish", "publish", "cancel", "budget"] as const) it(`preserves story input/output and cleans retained storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = variants(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
      if (mode === "publish") throw failure;
      const source = (async function* () {
        for await (const bytes of chunks) {
          if (mode === "write") throw failure;
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
        if (mode === "finish") throw failure;
      })();
      return target.publish!(parent, name, source, options);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
function pageFields(kind: string, complex: boolean, count = 3, instruction = " PAGE ") {
  const entries = Object.fromEntries(readZipArchiveEntries(document()));
  const field = (instruction: string) => complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction.slice(0, 3)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(3)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("999")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${run("999")}</w:fldSimple>`;
  entries[`word/stories/${kind}.xml`] = new TextEncoder().encode(`<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${w}">${paragraph(`Company ${kind}`)}<w:p>${run("Page ")}${field(instruction)}${run(" of ")}${field(" NUMPAGES ")}${run(" end")}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`);
  const xml = new TextDecoder().decode(entries["word/document.xml"]);
  entries["word/document.xml"] = new TextEncoder().encode(xml.slice(0, xml.indexOf("<w:body>") + 8) + Array.from({length: count}, (_, index) => `<w:p>${index ? "<w:pPr><w:pageBreakBefore/></w:pPr>" : ""}${run(`Body page ${index + 1}`)}</w:p>`).join("") + xml.slice(xml.indexOf("<w:sectPr>")));
  return createStoredZipArchive(entries);
}

for (const mode of modes) for (const kind of ["header", "footer"]) for (const complex of [false, true]) {
  it(`evaluates DOCX ${kind} page fields (${mode}, complex=${complex})`, async () => {
    const {result, diagnostic, output} = await convert(mode, pageFields(kind, complex));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 3);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), text = page.extractText();
      for (const expected of [`Body page ${index + 1}`, "Company header", "Company footer", `Page ${index + 1} of 3 end`]) assert.ok(text.includes(expected), text);
      assert.ok(!text.includes("999") && !text.includes("NUMPAGES") && !text.includes("PAGE"), text);
      const story = page.evaluateDisplayList().glyphs.filter(glyph => kind === "header" ? glyph.baselineY > 720 : glyph.baselineY < 70);
      assert.ok(story.map(glyph => glyph.unicode).join("").includes(`Page ${index + 1} of 3 end`));
    }
  });
}

for (const mode of ["sync", "retained"] as const) for (const complex of [false, true]) {
  it(`renders multi-digit page counts and MERGEFORMAT (${mode}, complex=${complex})`, async () => {
    const {result, diagnostic, output} = await convert(mode, pageFields("footer", complex, 12, " PAGE \\* MERGEFORMAT "));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 12);
    for (let index = 0; index < 12; index++) assert.ok(pdf.getPage(index).extractText().includes(`Page ${index + 1} of 12 end`));
  });
  it(`renders live alphabetic PAGE fields (${mode}, complex=${complex})`, async () => {
    const {result, diagnostic, output} = await convert(mode, pageFields("footer", complex, 3, " PAGE \\* ALPHABETIC "));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 3);
    for (const [index, value] of ["A", "B", "C"].entries()) assert.ok(pdf.getPage(index).extractText().includes(`Page ${value} of 3 end`));
  });
  for (const instruction of ["TIME", "PAGE \\* unsupported", "PAGE malicious", ""]) it(`rejects unsupported field instruction atomically (${mode}, complex=${complex}, ${instruction})`, async () => {
    const previous = Uint8Array.of(1, 2, 3);
    const {result, output} = await convert(mode, pageFields("header", complex, 3, instruction), previous);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(output, previous);
  });
}

for (const mode of ["sync", "retained"] as const) {
  it(`repaginates when a wider field wraps the header (${mode})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(pageFields("header", false, 12)));
    // Fix the measurement font so this wrapping boundary does not depend on DOCX defaults.
    entries["word/styles.xml"] = new TextEncoder().encode(`<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`);
    const font = PdfDocument.create().embedStandardFont("Helvetica");
    let prefix = "";
    while (font.widthOfTextAtSize(prefix + "x Page 1 of 1 end", 11) <= 450) prefix += "x";
    const story = new TextDecoder().decode(entries["word/stories/header.xml"]).replace("Page ", prefix + " Page ");
    entries["word/stories/header.xml"] = new TextEncoder().encode(story);
    entries["word/document.xml"] = new TextEncoder().encode(new TextDecoder().decode(entries["word/document.xml"]).replace('w:top="1440"', 'w:top="0"'));
    const {result, diagnostic, output} = await convert(mode, createStoredZipArchive(entries));
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 12);
    for (let index = 0; index < pdf.pageCount; index++) {
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      const body = glyphs.find(glyph => glyph.unicode === "B")!;
      const aboveBody = glyphs.filter(glyph => glyph.baselineY > body.baselineY);
      assert.ok(aboveBody.length > 0);
      assert.ok(Math.min(...aboveBody.map(glyph => glyph.bbox[1])) > body.bbox[3], "wrapped header stays above the body glyph bounds");
      const lines = [...new Set(aboveBody.map(glyph => glyph.baselineY))];
      assert.equal(lines.length, 3, "company line plus two wrapped field lines");
    }
  });
  for (const broken of ["unclosed", "nested", "orphan", "after-result"]) it(`rejects malformed complex page fields atomically (${mode}, ${broken})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(pageFields("footer", true)));
    let xml = new TextDecoder().decode(entries["word/stories/footer.xml"]);
    if (broken === "unclosed") xml = xml.replace('<w:r><w:fldChar w:fldCharType="end"/></w:r>', "");
    if (broken === "nested") xml = xml.replace('<w:fldChar w:fldCharType="separate"/>', '<w:fldChar w:fldCharType="begin"/>');
    if (broken === "orphan") xml = xml.replace('<w:r><w:fldChar w:fldCharType="begin"/></w:r>', "");
    if (broken === "after-result") xml = xml.replace('>999</w:t>', '>999</w:t><w:instrText>DATE</w:instrText>');
    entries["word/stories/footer.xml"] = new TextEncoder().encode(xml);
    const previous = Uint8Array.of(1, 2, 3);
    const {result, output} = await convert(mode, createStoredZipArchive(entries), previous);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(output, previous);
  });
}

for (const mode of ["sync", "retained"] as const) it(`keeps original PAGE and NUMPAGES values when exporting a page range (${mode})`, async () => {
  const input = pageFields("footer", true), files = new Map([["/doc.docx", input]]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--convert-to", 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2"}}', "/doc.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
  assert.equal(result.exitCode, 0);
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.extractText().includes("Page 2 of 3 end"));
  assert.ok(pdf.extractText().includes("Body page 2"));
});
