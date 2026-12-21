import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const style = (id: string, properties: string, base = "", type = "character") => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
const cases = [
  ["character bold", style("Target", "<w:b/>"), "", '<w:rStyle w:val="Target"/>', "LiberationSans", "LiberationSans-Bold"],
  ["character italic", style("Target", "<w:i/>"), "", '<w:rStyle w:val="Target"/>', "LiberationSans", "LiberationSans-Italic"],
  ["based on", style("Base", "<w:b/>") + style("Target", "<w:i/>", "Base"), "", '<w:rStyle w:val="Target"/>', "LiberationSans", "LiberationSans-BoldItalic"],
  ["paragraph", style("Para", "<w:i/>", "", "paragraph"), '<w:pStyle w:val="Para"/>', "", "LiberationSans-Italic", "LiberationSans-Italic"],
  ["reset", style("Para", "<w:b/><w:i/>", "", "paragraph"), '<w:pStyle w:val="Para"/>', '<w:b w:val="off"/><w:i w:val="0"/>', "LiberationSans-BoldItalic", "LiberationSans"],
  ["nearest bold", style("Base", "<w:b/>") + style("Target", '<w:b/><w:i w:val="false"/>', "Base"), "", '<w:rStyle w:val="Target"/>', "LiberationSans", "LiberationSans-Bold"],
  ["defaults", '<w:docDefaults><w:rPrDefault><w:rPr><w:i/></w:rPr></w:rPrDefault></w:docDefaults>', "", '<w:i w:val="false"/><w:b/>', "LiberationSans-Italic", "LiberationSans-Bold"],
  ["default paragraph", '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:i/></w:rPr></w:style>', "", "", "LiberationSans-Italic", "LiberationSans-Italic"]
];
for (const mode of ["command", "async", "sync"] as const)
for (const [label, definitions, paragraph, properties, surrounding, target] of cases)
it(`resolves ${label} font styles (${mode})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr>${paragraph}</w:pPr>${run("Before")}${run("Target", properties)}${run("After")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${definitions}</w:styles>`)
  });
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, stderr);
  const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => [glyph.unicode, glyph.fontName]),
    [["Before", surrounding], ["Target", target], ["After", surrounding]].flatMap(([text, font]) => Array.from(text!, char => [char, font])));
  assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx"), input);
});

for (const failure of ["cycle", "invalid value", "output limit", "cancellation"])
it(`preserves source and published destination on style ${failure}`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Target", '<w:rStyle w:val="Target"/>')}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${namespace}">${style("Target", failure === "invalid value" ? '<w:b w:val="invalid"/>' : '<w:b/>', failure === "cycle" ? "Target" : "")}</w:styles>`)
  });
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  let stderr = "";
  const result = command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  if (failure === "output limit" || failure === "cancellation") await assert.rejects(async () => result,
    failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  else {
    assert.notEqual((await result).exitCode, 0);
    assert.ok(stderr.includes(failure === "cycle" ? "style inheritance cycle" : "on/off value"), stderr);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});
