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

// Recorded LibreOffice WASM 24.8.8.0.0: labels inherit paragraph bold;
// level bold and explicit reset affect only the label, with 11pt Arial unchanged.
for (const mode of modes) for (const [control, labelBold, bodyBold] of [
  ["plain", false, false], ["paragraph", true, true], ["level", true, false], ["reset", false, true]
] as const) it(`preserves DOCX list ${control} bold (${mode})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-bold/list-marker-next-bold-${control}.docx`, import.meta.url)));
  const pdf = await convert(input, mode), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.map(g => g.unicode).join(""), `${index + 1}. Item ${index + 1}`);
    assert.ok(line.every(g => g.fontSize === 11));
    assert.ok(line.slice(0, 2).every(g => g.fontName === (labelBold ? "LiberationSans-Bold" : "LiberationSans")), JSON.stringify(line.slice(0, 2).map(g => g.fontName)));
    assert.ok(line.slice(3).every(g => g.fontName === (bodyBold ? "LiberationSans-Bold" : "LiberationSans")));
  }
});
const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const face = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
const paragraph = (text: string, id = 1, properties = "") => `<w:p><w:pPr><w:numPr><w:numId w:val="${id}"/></w:numPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const level = (properties = "", template = "%1.") => `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:suff w:val="space"/><w:lvlText w:val="${template}"/><w:rPr>${properties}</w:rPr></w:lvl>`;
function document(body: string, levels: string, styles = "", overrides = "", section = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${body}${section}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}>${styles}</w:styles>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/>${overrides}</w:num></w:numbering>`)
  });
}


for (const mode of modes) for (const [defaults, inherited, override] of [[true, "", ""], [false, "<w:b/>", ""], [false, "", "<w:b/>"], [true, "", '<w:b w:val="0"/>']] as const) {
  it(`resolves default/style bold and effective lvlOverride ${defaults}/${inherited}/${override} (${mode})`, async () => {
    const styles = `<w:docDefaults><w:rPrDefault><w:rPr>${face("Arial")}<w:sz w:val="22"/>${defaults ? "<w:b/>" : ""}</w:rPr></w:rPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${inherited}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style>`;
    const input = document(paragraph("Body", 2, '<w:pStyle w:val="Child"/>'), level('<w:b w:val="0"/>'), styles,
      `<w:lvlOverride w:ilvl="0">${level(override)}</w:lvlOverride>`);
    const glyphs = (await convert(input, mode)).getPage(0).evaluateDisplayList().glyphs;
    const bodyBold = defaults || !!inherited, labelBold = override ? override === "<w:b/>" : bodyBold;
    assert.equal(glyphs.map(g => g.unicode).join(""), "1. Body");
    assert.ok(glyphs.every(g => g.fontSize === 11));
    assert.ok(glyphs.slice(0, 2).every(g => g.fontName === (labelBold ? "LiberationSans-Bold" : "LiberationSans")));
    assert.ok(glyphs.slice(3).every(g => g.fontName === (bodyBold ? "LiberationSans-Bold" : "LiberationSans")));
  });
}
for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves bold numbered source and existing PDF on ${failure}`, async t => {
  const input = document(paragraph("Body"), level(face("Arial") + "<w:b/>")), previous = encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel label bold");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "b") { cancelled = true; controller.abort(reason); }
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

