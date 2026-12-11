import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function deck() {
  const entries: Record<string, Uint8Array> = {};
  const slides = [
    { id: 5, show: 'show="0"', text: "HIDDEN FIRST" },
    { id: 4, show: "", text: "VISIBLE FIRST" },
    { id: 3, show: 'show="false"', text: "HIDDEN MIDDLE" },
    { id: 2, show: 'show="true"', text: "VISIBLE SECOND" },
    { id: 1, show: 'show="0"', text: "HIDDEN LAST" }
  ];
  entries["ppt/presentation.xml"] = encode(`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${slides.map(({id}) => `<p:sldId id="${256 + id}" r:id="r${id}"/>`).join("")}</p:sldIdLst></p:presentation>`);
  entries["ppt/_rels/presentation.xml.rels"] = encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides.map(({id}) => `<Relationship Id="r${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${id}.xml"/>`).join("")}</Relationships>`);
  for (const {id, show, text} of slides) entries[`ppt/slides/slide${id}.xml`] = encode(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ${show}><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="9144000" cy="914400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  return createStoredZipArchive(entries);
}

async function convert(input: Uint8Array, filter?: string) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pptx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
    ...createCommandArguments(["--headless", "--convert-to", filter ? `pdf:impress_pdf_Export:${filter}` : "pdf", "/input.pptx"]),
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
}

it("excludes the hidden slide in the supplied presentation by default", async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/presentation-hidden-slide.pptx", import.meta.url))));
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.extractText().includes("VISIBLE marker"));
  assert.ok(!pdf.extractText().includes("HIDDEN marker"));
});

for (const option of [undefined, false, "false", true, "true"]) {
  it(`exports hidden slides only when explicitly enabled (${String(option)})`, async () => {
    const pdf = await convert(deck(), option === undefined ? undefined : JSON.stringify({ExportHiddenSlides: {type: "boolean", value: option}}));
    const expected = option === true || option === "true"
      ? ["HIDDEN FIRST", "VISIBLE FIRST", "HIDDEN MIDDLE", "VISIBLE SECOND", "HIDDEN LAST"]
      : ["VISIBLE FIRST", "VISIBLE SECOND"];
    assert.equal(pdf.pageCount, expected.length);
    for (const [index, text] of expected.entries()) assert.equal(pdf.getPage(index).extractText().trim(), text);
    if (expected.length === 2) assert.ok(!pdf.extractText().includes("HIDDEN"));
  });
}

it("accepts the unwrapped ExportHiddenSlides boolean", async () => {
  assert.equal((await convert(deck(), '{"ExportHiddenSlides":true}')).pageCount, 5);
  assert.equal((await convert(deck(), '{"ExportHiddenSlides":false}')).pageCount, 2);
});

it("keeps hidden slides excluded when filter JSON is malformed", async () => {
  assert.equal((await convert(deck(), '{"ExportHiddenSlides":true')).pageCount, 2);
});
