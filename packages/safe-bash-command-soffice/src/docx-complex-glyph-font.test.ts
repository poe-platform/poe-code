import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route: Route, failure?: string) {
  const original = input.slice(), previous = encode("existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const controller = new AbortController();
  if (failure === "cancel") controller.abort();
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const pending = Promise.resolve().then(() => route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? runSofficeCli(args, files)
      : route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...io})
      : createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io}));
    if (failure === "cancel" || failure === "limit") await assert.rejects(pending, failure === "cancel" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    else {
      const result = await pending;
      if ("stderr" in result && typeof result.stderr === "string") stderr = result.stderr;
      assert.equal(result.exitCode, failure ? 1 : 0, stderr);
      if (failure) assert.ok(stderr.includes(failure), stderr);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) assert.deepEqual(output, previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return output;
  } finally { await fs.destroy(); }
}

// Glyph families recorded with Matbee LibreOffice WASM 2.7.2. Position and
// primary line metrics are separate from this independent CS font selection.
const encodeCs = (family: string) => family ? `<w:rFonts w:cs="${family}"/>` : "";
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
function input(western: string, family: string, direction: string, text: string, source = "direct") {
  const cs = encodeCs(family);
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:lang w:bidi="ar-SA"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="P"><w:name w:val="P"/><w:rPr><w:rFonts w:ascii="${western}" w:hAnsi="${western}"/>${source === "paragraph" ? cs : family ? encodeCs("Noto Sans") : ""}</w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="P"/></w:style>
      <w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr>${source === "character" ? cs : ""}</w:rPr></w:style>
      <w:style w:type="character" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="C"/></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:pStyle w:val="Child"/>${direction === "rtl" ? "<w:bidi/>" : ""}</w:pPr><w:r><w:rPr><w:rStyle w:val="Derived"/>${source === "direct" ? cs : ""}</w:rPr><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)
  });
}
for (const route of ["command", "sync", "file", "async"] as const)
for (const family of ["DejaVu Sans", "Noto Sans", ""])
for (const direction of ["ltr", "rtl"])
for (const western of ["Courier New", "Arial"])
for (const text of ["א", "ب", "A"]) {
  if ((route === "file" || route === "async") && (direction !== "ltr" || western !== "Courier New" || text !== "א")) continue;
  it(`independent CS glyph family: ${family || "ar-SA default"}, ${western}, ${text}, ${direction} (${route})`, async () => {
    const pdf = PdfDocument.load(await convert(input(western, family, direction, text), route));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.length, 1);
    assert.equal(glyphs[0]!.unicode, text);
    assert.equal(glyphs[0]!.fontName, text === "A" ? western === "Arial" ? "LiberationSans" : "LiberationMono" : "DejaVuSans");
  });
}
for (const route of ["command", "sync"] as const)
for (const source of ["paragraph", "character", "direct"])
for (const family of ["DejaVu Sans", "Noto Sans"])
it(`inherits and overrides CS independently through ${source}: ${family} (${route})`, async () => {
  const pdf = PdfDocument.load(await convert(input("Courier New", family, "rtl", "אبA", source), route));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "אبA");
  assert.deepEqual(glyphs.map(g => g.fontName), ["DejaVuSans", "DejaVuSans", "LiberationMono"]);
});
for (const route of ["command", "sync", "file", "async"] as const)
it(`retains coverage rejection and prior output for unsupported CS glyph (${route})`, async () => {
  await convert(input("Courier New", "DejaVu Sans", "ltr", "א\u08ff"), route, "no supported font");
});

for (const failure of ["cancel", "limit"])
it(`qualified CS preserves prior output and cleans staging on ${failure}`, async () => {
  await convert(input("Courier New", "Noto Sans", "rtl", "אب"), "command", failure);
});
