import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-header-final-spacing.json" with {type: "json"};

// Recorded actual LibreOffice WASM 24.8.8 / converter 2.7.2 coordinates
// (wrapper b72a3d5, self-reported core d1c9e0e4), measured from the page top.
// Complete OPC packages and a named Normal style retain the recorded reference defaults.
const encode = (text: string) => new TextEncoder().encode(text);
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.011, `${actual} != ${expected}`);
function input(family: string, size: number, after: number | undefined, top = 72, paragraphs = 1, variants = false) {
  const entries = new Map([
    ["word/styles.xml", encode(`<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style></w:styles>`)],
    ["word/document.xml", encode(`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${["Before X After", "Second body paragraph."].map(text => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`).join("")}<w:sectPr><w:headerReference w:type="default" r:id="header"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="${top * 20}" w:bottom="1440" w:left="1800" w:right="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)],
    ["word/_rels/document.xml.rels", encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="header" Type="${r}/header" Target="header-script.xml"/><Relationship Id="styles" Type="${r}/styles" Target="styles.xml"/></Relationships>`)]
  ]);
  const header = (after: number | undefined) => `<w:hdr xmlns:w="${w}">${Array.from({length: paragraphs}, (_, index) => `<w:p><w:pPr><w:spacing w:before="0"${after === undefined ? "" : ` w:after="${index === paragraphs - 1 ? after * 20 : 0}"`} w:line="276" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>HH HH</w:t></w:r></w:p>`).join("")}</w:hdr>`;
  entries.set("word/header-script.xml", encode(header(after)));
  if (variants) {
    entries.set("word/first.xml", encode(header(10)));
    entries.set("word/even.xml", encode(header(0)));
    entries.set("word/settings.xml", encode(`<w:settings xmlns:w="${w}"><w:evenAndOddHeaders/></w:settings>`));
    entries.set("word/_rels/document.xml.rels", encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[["default", "header-script"], ["first", "first"], ["even", "even"]].map(([id, file]) => `<Relationship Id="${id}" Type="${r}/header" Target="${file}.xml"/>`).join("")}<Relationship Id="styles" Type="${r}/styles" Target="styles.xml"/><Relationship Id="settings" Type="${r}/settings" Target="settings.xml"/></Relationships>`));
    entries.set("word/document.xml", encode(`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${Array.from({length: 4}, (_, index) => `<w:p>${index ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Body</w:t></w:r></w:p>`).join("")}<w:sectPr>${["default", "first", "even"].map(id => `<w:headerReference w:type="${id}" r:id="${id}"/>`).join("")}<w:titlePg/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`));
  }
  entries.set("[Content_Types].xml", encode(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[...entries.keys()].filter(name => name.endsWith(".xml")).map(name => `<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${name === "word/document.xml" ? "document.main" : name === "word/styles.xml" ? "styles" : name === "word/settings.xml" ? "settings" : "header"}+xml"/>`).join("")}</Types>`));
  entries.set("_rels/.rels", encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: string) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return Array.from({length: pdf.pageCount}, (_, page) => {
      assert.equal(pdf.getPage(page).width, 612);
      assert.equal(pdf.getPage(page).height, 792);
      return pdf.getPage(page).evaluateDisplayList().glyphs.map(g => ({text: g.unicode, x: g.matrix[4], y: 792 - g.baselineY, font: g.fontName, size: g.fontSize})).sort((a, b) => a.y - b.y || a.x - b.x);
    });
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync", "bytes"]) for (const expected of measurements)
it(`reserves final header spacing for ${expected.family} ${expected.size}pt after ${expected.after} (${route})`, async () => {
  const pages = await convert(input(expected.family, expected.size, expected.after), route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!;
  assert.equal(glyphs.map(g => g.text).join(""), "HH HHBefore X AfterSecond body paragraph.");
  for (const [index, char] of ["H", "B", "S"].entries()) near(glyphs.find(g => g.text === char)!.y, expected.baselines[index]!);
  assert.ok(glyphs.slice(0, 5).every(g => g.size === expected.size));
});

for (const route of ["command", "sync"]) {
  for (const top of [48, 96]) it(`honors the ${top}pt top-margin minimum (${route})`, async () => {
    for (const after of [0, 10]) {
      const [glyphs] = await convert(input("Arial", 24, after, top), route);
      near(glyphs![0]!.y, 58.55);
      near(glyphs!.find(g => g.text === "B")!.y, Math.max(top, 65.65 + after) + 11.25);
      near(glyphs!.find(g => g.text === "S")!.y, Math.max(top, 65.65 + after) + 37.1);
    }
  });
  it(`retains inherited final after-spacing (${route})`, async () => {
    assert.deepEqual(await convert(input("Arial", 24, undefined), route), await convert(input("Arial", 24, 10), route));
  });
  it(`reserves final spacing after a multi-paragraph header without moving its text (${route})`, async () => {
    const [zero] = await convert(input("Arial", 24, 0, 48, 2), route);
    const [spaced] = await convert(input("Arial", 24, 10, 48, 2), route);
    assert.equal(zero!.map(g => g.text).join(""), "HH HHHH HHBefore X AfterSecond body paragraph.");
    assert.deepEqual(spaced!.slice(0, 10), zero!.slice(0, 10));
    for (let index = 10; index < zero!.length; index++) near(spaced![index]!.y - zero![index]!.y, 10);
  });
  it(`reserves the selected first, even and repeating header (${route})`, async () => {
    const pages = await convert(input("Arial", 24, 20, 72, 1, true), route);
    assert.equal(pages.length, 4);
    for (const [index, glyphs] of pages.entries()) {
      assert.equal(glyphs.map(g => g.text).join(""), "HH HHBody");
      near(glyphs[0]!.y, 58.55);
      near(glyphs.find(g => g.text === "B")!.y, [86.9, 83.25, 96.9, 83.25][index]!);
    }
  });
}

for (const failure of ["header overflow", "output limit", "cancellation"])
it(`preserves source and previous output on spaced-header ${failure}`, async () => {
  const bytes = input("Arial", 24, failure === "header overflow" ? 800 : 10), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", bytes);
    await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    let stderr = "";
    const execute = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    if (failure === "header overflow") {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(stderr.includes("does not fit"), stderr);
    } else await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), bytes);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
