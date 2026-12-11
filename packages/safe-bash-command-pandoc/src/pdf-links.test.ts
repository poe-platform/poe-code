import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { SaxesParser } from "saxes";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts/io";
import { createPandocCommand } from "./command.js";
import { convert, readDocument } from "./engine.js";

const uri = "https://example.org/help?a=1&b=2";
// Independently authored PDF: its Link rectangle covers only "support", without Contents.
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/pdf/uri-label.pdf", import.meta.url)));
const expected = [{ t: "Para", c: [
  { t: "Str", c: "Contact" }, { t: "Space" },
  { t: "Link", c: [["", [], []], [{ t: "Str", c: "support" }], [uri, ""]] },
] }];

it("reads the independent PDF as one paragraph with one non-nested link", async () => {
  expect((await readDocument({ bytes: fixture }, { from: "pdf" }, {})).blocks).toEqual(expected);
});

it.each([undefined, "Annotation tooltip"])("preserves the visible label and surrounding text with Contents=%s", async contents => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText("Contact support today", { x: 72, y: 720, size: 12 });
  const glyphs = page.getDisplayList().glyphs.slice(8, 15);
  page.addLinkAnnotation({ uri, contents, rect: [
    Math.min(...glyphs.map(g => g.bbox[0])), Math.min(...glyphs.map(g => g.bbox[1])),
    Math.max(...glyphs.map(g => g.bbox[2])), Math.max(...glyphs.map(g => g.bbox[3])),
  ] });
  expect((await readDocument({ bytes: doc.save() }, { from: "pdf" }, {})).blocks).toEqual([
    { t: "Para", c: [...expected[0]!.c, { t: "Space" }, { t: "Str", c: "today" }] },
  ]);
});

it("does not auto-link the label inside an explicit annotation link", async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  const label = "https://example.org/visible";
  page.drawText(label, { x: 72, y: 720, size: 12 });
  page.addLinkAnnotation({ uri, rect: [70, 700, 400, 740] });
  expect((await readDocument({ bytes: doc.save() }, { from: "pdf" }, {})).blocks).toEqual([
    { t: "Para", c: [{ t: "Link", c: [["", [], []], [{ t: "Str", c: label }], [uri, ""]] }] },
  ]);
});

it("converts the real PDF command to DOCX and JSON without appending a URL or changing the input", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pdf", fixture);
    for (const format of ["docx", "json"]) {
      const errors: string[] = [];
      const result = await createPandocCommand().execute({
        command: "pandoc", args: ["-f", "pdf", "-t", format, "/input.pdf", "-o", `/output.${format}`],
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      });
      expect(result, errors.join("")).toEqual({ exitCode: 0 });
    }
    expect(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/output.json"))).blocks).toEqual(expected);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output.docx"));
    const paragraphs: string[] = [], labels: string[] = [], ids: string[] = [];
    let paragraph = "", label = "", inText = false, inLink = false;
    const parser = new SaxesParser();
    parser.on("opentag", tag => {
      if (tag.name === "w:p") paragraph = "";
      if (tag.name === "w:hyperlink") { expect(inLink).toBe(false); inLink = true; label = ""; ids.push(tag.attributes["r:id"]!); }
      if (tag.name === "w:t") inText = true;
    });
    parser.on("text", text => { if (inText) { paragraph += text; if (inLink) label += text; } });
    parser.on("closetag", tag => {
      if (tag.name === "w:t") inText = false;
      if (tag.name === "w:hyperlink") { inLink = false; labels.push(label); }
      if (tag.name === "w:p") paragraphs.push(paragraph);
    });
    parser.write(new TextDecoder().decode(parts.get("word/document.xml"))).close();
    expect(paragraphs).toEqual(["Contact support"]);
    expect(labels).toEqual(["support"]);
    const targets: string[] = [];
    const relationships = new SaxesParser();
    relationships.on("opentag", tag => { if (tag.name === "Relationship" && ids.includes(tag.attributes.Id!)) targets.push(tag.attributes.Target!); });
    relationships.write(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels"))).close();
    expect(targets).toEqual([uri]);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(fixture);
  } finally { await fs.destroy(); }
});

it.each(["binaryBytes", "outputBytes", "work"] as const)("retains the %s limit without publishing partial output", async limit => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pdf", fixture);
    const original = new TextEncoder().encode("Existing output");
    await writeFuseFile(fs, "/output.docx", original);
    const result = await createPandocCommand({ limits: { [limit]: 1 } }).execute({
      command: "pandoc", args: ["-f", "pdf", "-t", "docx", "/input.pdf", "-o", "/output.docx"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} },
    });
    expect(result.exitCode).not.toBe(0);
    expect(await readFuseFile(fs, "/output.docx")).toEqual(original);
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(fixture);
  } finally { await fs.destroy(); }
});

it("preserves cancellation before publishing converted Word output", async () => {
  const controller = new AbortController();
  let published = false;
  await expect(convert([{ bytes: fixture }], { from: "pdf", to: "docx" }, {
    signal: controller.signal, yield: async () => { controller.abort(); },
    output: { publish: async () => { published = true; } },
  })).rejects.toMatchObject({ code: "E_CANCELLED" });
  expect(published).toBe(false);
});
