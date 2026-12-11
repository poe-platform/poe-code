import { rtfTextSteps } from "./rtf-text.js";
import { docxMetadata } from "./docx-parts.js";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file"] as const) for (const red of [false, true]) {
  it(`preserves DOCX ${red ? "red" : "black"} after RTF reopening (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${red ? "docx-rtf-red" : "docx-font-arial"}.docx`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    const reopened = await runSofficeFileCli(["--convert-to", "pdf", "/output/input.rtf"], {filesystem: fs, stdout, stderr});
    assert.equal(reopened.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.length > 0);
    assert.deepEqual(glyphs.map(g => [g.color.r, g.color.g, g.color.b]), glyphs.map(() => [red ? 1 : 0, 0, 0]));
  });
}

const encode = (value: string) => new TextEncoder().encode(value);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

for (const defaults of [false, true]) it(`retains adjacent and inherited DOCX run colors, including explicit black (defaults=${defaults})`, async () => {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, text]) => [name, encode(text)])),
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    "word/document.xml": encode(`<w:document ${namespace}><w:body>
      <w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${run("Red")}${run("Blue", '<w:rStyle w:val="BlueChild"/>')}${run("Black", '<w:rStyle w:val="BlueChild"/><w:color w:val="000000"/>')}${run("Auto", '<w:color w:val="auto"/>')}${run("Red")}${run("Green", '<w:color w:val="00FF00"/>')}${run("Tint", '<w:color w:val="ab12Cd" w:themeColor="accent1" w:themeTint="80"/>')}</w:p>
      <w:p>${run("Default")}</w:p>
    </w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${namespace}>
      ${defaults ? '<w:docDefaults><w:rPrDefault><w:rPr><w:color w:val="112233"/></w:rPr></w:rPrDefault></w:docDefaults>' : ""}
      <w:style w:type="paragraph" w:styleId="Parent"><w:rPr><w:color w:val="FF0000"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>
      <w:style w:type="character" w:styleId="Blue"><w:rPr><w:color w:val="0000FF"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="BlueChild"><w:basedOn w:val="Blue"/></w:style>
    </w:styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let diagnostic = "";
  const context = {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  assert.equal((await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], context)).exitCode, 0, diagnostic);
  assert.equal((await runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], context)).exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  const runs = [["Red", [255, 0, 0]], ["Blue", [0, 0, 255]], ["BlackAuto", [0, 0, 0]], ["Red", [255, 0, 0]], ["Green", [0, 255, 0]], ["Tint", [171, 18, 205]], ["Default", defaults ? [17, 34, 51] : [0, 0, 0]]] as const;
  assert.deepEqual(glyphs.map(g => [g.unicode, [g.color.r, g.color.g, g.color.b].map(c => Math.round(c * 255))]), runs.flatMap(([text, color]) => [...text].map(char => [char, color])));
});

it("includes table-cell colors in the palette and restores uncolored text", async () => {
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, text]) => [name, encode(text)])),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2160"/><w:gridCol w:w="2160"/></w:tblGrid><w:tr><w:tc><w:p>${run("Red", '<w:color w:val="FF0000"/>')}${run("Reset")}</w:p></w:tc><w:tc><w:p>${run("Blue", '<w:color w:val="0000FF"/>')}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const context = {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}};
  assert.equal((await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], context)).exitCode, 0);
  const bytes = await readFuseFile(fs, "/input.rtf"), parser = rtfTextSteps(bytes.length);
  const groups = new Map<number, number>(), colors = new Map<number, number>();
  const pairs: [string, number][] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text" && event.value.trim()) pairs.push([event.value, event.color]);
    step = parser.next(value);
  }
  assert.deepEqual(pairs, ([["Red", 0xff0000], ["Reset", 0], ["Blue", 0x0000ff]] as const).flatMap(([text, color]) =>
    [...text].map(char => [char, color])));
});

for (const failure of ["output limit", "cancellation"] as const) it(`preserves source and existing RTF on color conversion ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-red.docx", import.meta.url))), previous = encode("existing output");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
  const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
    filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
    inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
  else assert.equal((await operation).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
});
