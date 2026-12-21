import assert from "node:assert/strict";
import { it } from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createSofficeCommands, createStoredZipArchive, runSofficeCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<x:r><x:rPr>${properties}</x:rPr><x:t xml:space="preserve">${text}</x:t></x:r>`;
function docx(body: string, styles?: string): Uint8Array {
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<x:document xmlns:x="${namespace}" xmlns:foreign="urn:other"><x:body>${body}</x:body></x:document>`),
    ...(styles ? {"word/styles.xml": new TextEncoder().encode(`<x:styles xmlns:x="${namespace}">${styles}</x:styles>`)} : {})
  });
}

for (const command of createSofficeCommands()) it(`${command.name} renders all Word caps spellings without changing source text`, async () => {
  const cases = [
    ["", false], ["<x:caps/>", true],
    ...["true", "1", "on", "false", "0", "off"].map(value => [`<x:caps x:val="${value}"/>`, ["true", "1", "on"].includes(value)] as const),
    ['<x:caps/><x:smallCaps/>', true], ['<foreign:caps/>', false],
    ['<x:caps foreign:val="false"/>', true], ['<x:caps x:val="&#x74;rue"/>', true]
  ] as const;
  const body = `<x:p>${run("Public summary")}</x:p>` + cases.map(([property]) => `<x:p>${run("Internal drafting note", property)}${run(" mixed ", "<x:b/>")}${run("ending", "<x:i/>")}</x:p>`).join("");
  const input = docx(body), original = input.slice(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/caps.docx", input);
  let stderr = "";
  const result = await command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/caps.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, stderr);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/caps.pdf"));
  assert.equal(pdf.extractText().trim(), ["Public summary", ...cases.map(([, active]) => `${active ? "INTERNAL DRAFTING NOTE" : "Internal drafting note"} mixed ending`)].join("\n"));
  assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.every(glyph => glyph.fontSize === 11), "all caps take precedence over small caps");
  assert.deepEqual(await readFuseFile(fs, "/caps.docx"), original);
  const files = new Map([["/caps.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "txt", "/caps.docx"], files)).exitCode, 0);
  assert.ok(new TextDecoder().decode(files.get("/caps.txt")).includes("Internal drafting note"));
});

it("measures uppercase display text before wrapping and keeps adjacent run font offsets", async () => {
  const source = " ".repeat(16383) + "éß " + "wide café straße ".repeat(35);
  const inputs = [docx(`<x:p>${run(source, '<x:caps/><x:i/>')}${run("mixed tail", '<x:b/>')}</x:p>`),
    docx(`<x:p>${run(source.replaceAll("ß", "ẞ").toUpperCase(), '<x:i/>')}${run("mixed tail", '<x:b/>')}</x:p>`)];
  const outputs = [];
  for (const input of inputs) {
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    outputs.push(PdfDocument.load(files.get("/input.pdf")!));
  }
  assert.equal(outputs[0]!.extractText(), outputs[1]!.extractText());
  assert.deepEqual(outputs[0]!.getPage(0).evaluateDisplayList().glyphs, outputs[1]!.getPage(0).evaluateDisplayList().glyphs);
});

it("inherits caps from a paragraph style and lets direct false reset it", async () => {
  const styles = '<x:style x:type="paragraph" x:styleId="HeadingCaps"><x:name x:val="Heading 1"/><x:rPr><x:caps/></x:rPr></x:style>';
  const input = docx(`<x:p><x:pPr><x:pStyle x:val="HeadingCaps"/></x:pPr>${run("Inherited title")}${run(" Mixed reset", '<x:caps x:val="off"/>')}</x:p>`, styles);
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).extractText().trim(), "INHERITED TITLE Mixed reset");
});


it("resolves default and based-on style toggles without leaking caps between paragraphs or table runs", async () => {
  const styles = '<x:docDefaults><x:rPrDefault><x:rPr><x:caps/></x:rPr></x:rPrDefault></x:docDefaults>' +
    '<x:style x:type="paragraph" x:styleId="Base"><x:rPr><x:caps/></x:rPr></x:style>' +
    '<x:style x:type="paragraph" x:styleId="Derived"><x:basedOn x:val="Base"/><x:rPr><x:caps x:val="off"/></x:rPr></x:style>' +
    '<x:style x:type="character" x:styleId="Toggle"><x:name x:val="Toggle"/><x:rPr><x:caps x:val="on"/></x:rPr></x:style>';
  const input = docx(`<x:p>${run("Default caps")}</x:p><x:p><x:pPr><x:pStyle x:val="Derived"/></x:pPr>${run("Mixed base ")}${run("character caps", '<x:rStyle x:val="Toggle"/>')}</x:p><x:p>${run("Default again")}</x:p><x:tbl><x:tr><x:tc><x:p>${run("Table caps ")}${run("mixed cell", '<x:caps x:val="false"/>')}</x:p></x:tc></x:tr></x:tbl>`, styles);
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).extractText().trim(), "DEFAULT CAPS\nMixed base CHARACTER CAPS\nDEFAULT AGAIN\nTABLE CAPS mixed cell");
});

for (const failure of ["style cycle", "output limit", "cancellation"]) it(`preserves source and destination on caps conversion ${failure}`, async () => {
  const styles = failure === "style cycle" ? '<x:style x:styleId="Cycle"><x:basedOn x:val="Cycle"/><x:rPr><x:caps/></x:rPr></x:style>' : undefined;
  const input = docx(`<x:p><x:pPr><x:pStyle x:val="Cycle"/></x:pPr>${run("Caps text", '<x:caps/>')}</x:p>`, styles);
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommands(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {})[0]!;
  const execution = command.execute({command: command.name, cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  if (failure === "style cycle") assert.notEqual((await execution).exitCode, 0);
  else await assert.rejects(async () => execution, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
