import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";

const encode = (text: string) => new TextEncoder().encode(text);
const modes = ["sync", "async", "command", "file"] as const;
async function convert(input: Uint8Array, mode: typeof modes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
  fs.write = async (...args) => { assert.ok(args[3].length <= 16384, "bounded backing writes"); return write(...args); };
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    const retained = mode === "file" || mode === "command";
    assert.deepEqual(retained ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), original);
    assert.deepEqual(input, original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8.0.0 controls: all text is 11pt. These are
// label digit advances, independent of the separately handled list indentation.
for (const mode of modes) for (const scope of ["paragraph", "level"]) for (const [family, font, advance] of [
  ["arial", "LiberationSans", 6.116], ["times-new-roman", "LiberationSerif", 5.5], ["courier-new", "LiberationMono", 6.6]
] as const) it(`uses ${scope} ${family} for DOCX labels (${mode})`, async () => {
  const source = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-fonts/list-marker-face-${scope}-${family}.docx`, import.meta.url)));
  const pdf = await convert(source, mode), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.map(g => g.unicode).join(""), `${index + 1}. Item ${index + 1}`);
    assert.ok(line.every(g => g.fontSize === 11));
    assert.ok(line.slice(0, 2).every(g => g.fontName === font), line.map(g => g.fontName).join(","));
    assert.ok(line.slice(3).every(g => g.fontName === (scope === "paragraph" ? font : "LiberationSans")));
    assert.ok(Math.abs(line[1]!.matrix[4] - line[0]!.matrix[4] - advance) < 0.002);
  }
});

const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const face = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
const paragraph = (text: string, id = 1, properties = "") => `<w:p><w:pPr><w:numPr><w:numId w:val="${id}"/></w:numPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const level = (properties = "", template = "%1.") => `<w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:suff w:val="space"/><w:lvlText w:val="${template}"/><w:rPr>${properties}</w:rPr></w:lvl>`;
function document(body: string, levels: string, styles = "", overrides = "", section = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${body}${section}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}>${styles}</w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/>${overrides}</w:num></w:numbering>`)
  });
}

for (const mode of modes) it(`inherits label fonts and resets level and paragraph overrides (${mode})`, async () => {
  const styles = `<w:docDefaults><w:rPrDefault><w:rPr>${face("Arial")}</w:rPr></w:rPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${face("Times New Roman")}</w:rPr></w:style>` +
    '<w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style>' +
    `<w:style w:type="character" w:styleId="Mono"><w:name w:val="Mono"/><w:rPr>${face("Courier New")}</w:rPr></w:style>` +
    '<w:style w:type="character" w:styleId="Label"><w:name w:val="Label"/><w:basedOn w:val="Mono"/></w:style>';
  const styled = '<w:pStyle w:val="Child"/>';
  const input = document(paragraph("Default") + paragraph("Inherited", 1, styled) + paragraph("Direct", 1, `<w:rPr>${face("Courier New")}</w:rPr>`) +
    paragraph("Level", 2, styled) + paragraph("Reset", 1, styled) + paragraph("Default"), level(), styles,
    `<w:lvlOverride w:ilvl="0">${level('<w:rStyle w:val="Label"/>')}</w:lvlOverride>`);
  const glyphs = (await convert(input, mode)).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 6);
  for (const [index, [label, body]] of [
    ["LiberationSans", "LiberationSans"], ["LiberationSerif", "LiberationSerif"], ["LiberationMono", "LiberationSans"],
    ["LiberationMono", "LiberationSerif"], ["LiberationSerif", "LiberationSerif"], ["LiberationSans", "LiberationSans"]
  ].entries()) {
    assert.ok(lines[index]!.slice(0, 2).every(g => g.fontName === label), `label ${index}`);
    assert.ok(lines[index]!.slice(3).every(g => g.fontName === body), `body ${index}`);
  }
});

for (const mode of modes) it(`measures and wraps a Courier label using its actual advances (${mode})`, async () => {
  const input = document(paragraph("Body"), level(face("Courier New"), "iiiiiiiiii"), `<w:docDefaults><w:rPrDefault><w:rPr>${face("Arial")}<w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>`, "",
    '<w:sectPr><w:pgSz w:w="3000" w:h="6000"/><w:pgMar w:left="1000" w:right="1000" w:top="1000" w:bottom="1000"/></w:sectPr>');
  const glyphs = (await convert(input, mode)).getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("").trim()), ["iiiiiii", "iii", "Body"]);
  const label = glyphs.filter(g => g.unicode === "i");
  assert.equal(label.length, 10);
  assert.ok(label.every(g => g.fontName === "LiberationMono"));
  assert.ok(Math.abs(label[1]!.matrix[4] - label[0]!.matrix[4] - 6.6) < 0.002);
  assert.ok(glyphs.filter(g => "Body".includes(g.unicode)).every(g => g.fontName === "LiberationSans"));
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves numbered source and existing PDF on ${failure}`, async t => {
  const input = document(paragraph("Body"), level(face("Courier New"))), previous = encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel label font");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "rFonts") { cancelled = true; controller.abort(reason); }
      return result;
    });
  }
  try {
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.equal(cancelled, true);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

for (const mode of ["sync", "file"] as const) it(`ignores unused numbering fonts (${mode})`, async () => {
  const unused = '<w:lvl w:ilvl="8"><w:numFmt w:val="bullet"/><w:rPr>' + face("Unused font") + '</w:rPr></w:lvl>';
  const pdf = await convert(document(paragraph("Body"), level(face("Arial")) + unused), mode);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs[0]!.fontName, "LiberationSans");
});
