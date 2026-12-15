import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const style = (id: string, name: string, properties = "", base = "", type = "character") =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", definitions = "", label = "", paragraph = "", body = "", defaults = "", placeholder = true) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr>${placeholder ? `<w:r><w:rPr>${label}</w:rPr><w:${kind}Ref/></w:r>` : ""}<w:r><w:rPr>${body}</w:rPr><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, value]) => [name, encode(value)])));
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file" = "command") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
  fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    const retained = route === "command" || route === "file";
    assert.deepEqual(input, original);
    assert.deepEqual(retained ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    return pdf;
  } finally { await fs.destroy(); }
}

// Recorded Matbee LibreOffice WASM 2.7.2: dedicated note-number color
// applies without binding; auto resets paragraph green to black on a white page.
const red = '<w:color w:val="FF0000"/>', green = '<w:color w:val="00FF00"/>', blue = '<w:color w:val="0000FF"/>';
const colors = {black: {r: 0, g: 0, b: 0}, red: {r: 1, g: 0, b: 0}, green: {r: 0, g: 1, b: 0}, blue: {r: 0, g: 0, b: 1}};
for (const kind of ["footnote", "endnote"] as const) for (const route of ["command", "sync"] as const) {
  it(`${kind} dedicated label color precedence (${route})`, async t => {
    const paragraph = style("Note", "Note", green, "", "paragraph"), selected = '<w:pStyle w:val="Note"/>';
    const dedicated = style("ParityColor", `${kind} reference`, red);
    const control = (await convert(fixture(kind), route)).getPage(0).evaluateDisplayList();
    for (const [name, definitions, label, paragraphStyle, body, expected, bodyColor, placeholder, anchorColor] of [
      ["plain", "", "", "", "", "black", "black", true, "black"],
      ["paragraph fallback", paragraph, "", selected, "", "green", "green", true, "black"],
      ["unbound", dedicated, "", "", "", "red", "black", true, "red"],
      ["bound", dedicated, '<w:rStyle w:val="ParityColor"/>', "", "", "red", "black", true, "red"],
      ["ordinary blue text", dedicated, "", "", blue, "red", "blue", true, "red"],
      ["body-only blue", "", "", "", blue, "black", "blue", true, "black"],
      ["dedicated blue over paragraph", paragraph + style("ParityColor", `${kind} reference`, blue), "", selected, "", "blue", "green", true, "blue"],
      ["dedicated auto over paragraph", paragraph + style("ParityColor", `${kind} reference`, '<w:color w:val="auto"/>'), "", selected, "", "black", "green", true, "black"],
      ["missing color preserves paragraph", paragraph + style("ParityColor", `${kind} reference`), "", selected, "", "green", "green", true, "black"],
      ["inherited dedicated color", paragraph + style("Base", "Base", red) + style("ParityColor", `${kind} reference`, "", "Base"), "", selected, "", "red", "green", true, "black"],
      ["dedicated auto resets inherited color", paragraph + style("Base", "Base", red) + style("ParityColor", `${kind} reference`, '<w:color w:val="auto"/>', "Base"), "", selected, "", "black", "green", true, "black"],
      ["unrecognized name", paragraph + style("ParityColor", "Custom reference", red), "", selected, "", "green", "green", true, "black"],
      ["built-in ID only", paragraph + style(kind === "footnote" ? "FootnoteReference" : "EndnoteReference", "Custom", red), "", selected, "", "green", "green", true, "black"],
      ["wrong note kind", paragraph + style("ParityColor", kind === "footnote" ? "endnote reference" : "footnote reference", red), "", selected, "", "green", "green", true, "black"],
      ["paragraph named like dedicated style", paragraph + style("ParityColor", `${kind} reference`, red, "", "paragraph"), "", selected, "", "green", "green", true, "black"],
      ["Title Case", style("ParityColor", kind === "footnote" ? "Footnote Reference" : "Endnote Reference", red), "", "", "", "red", "black", true, "red"],
      ["direct RGB override", paragraph + dedicated, blue, selected, "", "blue", "green", true, "red"],
      ["bound direct RGB override", paragraph + dedicated, '<w:rStyle w:val="ParityColor"/>' + blue, selected, "", "blue", "green", true, "red"],
      ["missing placeholder", paragraph + dedicated, "", selected, "", "red", "green", false, "red"]
    ] as const) await t.test(name, async () => {
      const pdf = await convert(fixture(kind, definitions, label, paragraphStyle, body, "", placeholder), route);
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      const text = display.glyphs.map(glyph => glyph.unicode).join("");
      const marker = kind === "footnote" ? "1" : "i";
      assert.equal(text, `Body${marker}${marker}NOTE`);
      const start = text.indexOf("NOTE");
      for (const [index, glyph] of display.glyphs.entries()) {
        assert.deepEqual(glyph.color, colors[index === 4 ? anchorColor : index === start - 1 ? expected : index >= start ? bodyColor : "black"], `color at ${index}: ${glyph.unicode}`);
      }
      const geometry = (value: typeof display) => value.glyphs.map(({unicode, matrix, advanceWidth, fontName, fontSize, bbox}) => ({unicode, matrix, advanceWidth, fontName, fontSize, bbox}));
      assert.deepEqual(geometry(display), geometry(control), "color preserves every glyph, font, size, position and advance");
      assert.deepEqual(display.paths, control.paths, "separators are unchanged");
    });
  });
}
for (const kind of ["footnote", "endnote"] as const) for (const route of ["async", "file"] as const)
it(`${kind} unbound dedicated color through ${route}`, async () => {
  const pdf = await convert(fixture(kind, style("ParityColor", `${kind} reference`, red)), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.at(-5)!.color, colors.red);
  assert.ok(glyphs.slice(-4).every(glyph => glyph.color.r === 0 && glyph.color.g === 0 && glyph.color.b === 0));
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`note label color preserves source, sentinel and cleanup on ${failure}`, async () => {
  const input = fixture("footnote", style("Dedicated", "footnote reference", red)), previous = encode("saved PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel note label color");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancel") controller.abort(reason);
  try {
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
