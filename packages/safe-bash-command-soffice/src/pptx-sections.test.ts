import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const p = "http://schemas.openxmlformats.org/presentationml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const section = `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><s:sectionLst xmlns:s="http://schemas.microsoft.com/office/powerpoint/2010/main"><s:section name="Main" id="{00000000-0000-0000-0000-000000000001}"><s:sldIdLst><s:sldId id="257"/><s:sldId id="259"/><s:sldId id="256"/></s:sldIdLst></s:section></s:sectionLst></p:ext></p:extLst>`;

function deck(problem = "", before = false) {
  const entries: Record<string, Uint8Array> = {
    "ppt/presentation.xml": encode(`<p:presentation xmlns:p="${p}" xmlns:rel="${r}">${before ? section : ""}<p:sldIdLst>${[4, 1, 2].map(id => `<alias:sldId xmlns:alias="${p}" id="${255 + id}" rel:id="slide${id}"/>`).join("")}</p:sldIdLst>${before ? "" : section}</p:presentation>`),
    "ppt/_rels/presentation.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[1, 2, 3, 4].map(id => `<Relationship Id="slide${id}" Type="${r}/slide" Target="slides/slide${id}.xml"/>`).join("")}</Relationships>`)
  };
  for (const id of [1, 2, 3, 4]) entries[`ppt/slides/slide${id}.xml`] = encode(`<p:sld xmlns:p="${p}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>SLIDE ${id}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  if (problem === "missing slide") delete entries["ppt/slides/slide4.xml"];
  if (problem === "missing relationships") delete entries["ppt/_rels/presentation.xml.rels"];
  if (problem === "malformed slide") entries["ppt/slides/slide4.xml"] = encode(`<p:sld xmlns:p="${p}"><p:cSld></p:sld>`);
  if (problem === "malformed presentation") entries["ppt/presentation.xml"] = encode(new TextDecoder().decode(entries["ppt/presentation.xml"]).replace('</p:sldIdLst>', '').replace('</s:sldIdLst>', ''));
  return createStoredZipArchive(entries);
}

async function convert(input: Uint8Array, sync: boolean, failure = false) {
  const args = ["--headless", "--convert-to", "pdf", "/deck.pptx"];
  const files = new Map([["/deck.pptx", input.slice()]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/deck.pptx", input);
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.deepEqual(sync ? files.get("/deck.pptx") : await readFuseFile(fs, "/deck.pptx"), input);
    if (failure) {
      assert.notEqual(result.exitCode, 0);
      assert.ok('stderr' in result ? result.stderr : stderr);
      if (sync) assert.equal(files.has("/deck.pdf"), false);
      else assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["deck.pptx"]);
      return;
    }
    assert.equal(result.exitCode, 0, 'stderr' in result ? result.stderr : stderr);
    return PdfDocument.load(sync ? files.get("/deck.pdf")! : await readFuseFile(fs, "/deck.pdf"));
  } finally {await fs.destroy();}
}

for (const sync of [false, true]) {
  for (const name of ["original", "control"]) it(`renders the sectioned ${name} deck without changing its package (sync=${sync})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/presentation-sections/${name}.pptx`, import.meta.url)));
    const pdf = (await convert(input, sync))!;
    assert.equal(pdf.pageCount, 3);
    for (const [index, title] of ["Overview", "Alpha details", "Appendix"].entries()) assert.ok(pdf.getPage(index).extractText().includes(title));
  });
  for (const before of [false, true]) it(`uses only the presentation slide list, preserving order and excluding unlisted slides (sync=${sync}, sections first=${before})`, async () => {
    const pdf = (await convert(deck("", before), sync))!;
    assert.equal(pdf.pageCount, 3);
    assert.deepEqual([0, 1, 2].map(index => pdf.getPage(index).extractText().trim()), ["SLIDE 4", "SLIDE 1", "SLIDE 2"]);
  });
  for (const problem of ["missing slide", "missing relationships", "malformed slide", "malformed presentation"]) it(`still rejects a sectioned deck with ${problem} (sync=${sync})`, async () => {
    await convert(deck(problem), sync, true);
  });
}
