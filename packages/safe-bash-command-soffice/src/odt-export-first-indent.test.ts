import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-export-first-indent/recorded.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function paragraphs(xml: Uint8Array) {
  return [...elements(parseXml(new TextDecoder().decode(xml)))].filter(n => n.localName === "p");
}
function indents(xml: Uint8Array) {
  return paragraphs(xml).map(p => {
    const attributes = p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "ind")?.attributes;
    const first = attributes?.find(a => a.localName === "firstLine")?.value;
    const hanging = attributes?.find(a => a.localName === "hanging")?.value;
    assert.ok(first === undefined || hanging === undefined, "firstLine and hanging are mutually exclusive");
    assert.ok(Number(first ?? hanging ?? 0) >= 0, "DOCX uses a positive hanging magnitude");
    return hanging === undefined ? first ?? "0" : String(-Number(hanging));
  });
}
async function rtfIndents(bytes: Uint8Array) {
  const indents: number[] = [];
  let first = 0;
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "pard") first = 0;
    if (token.name === "fi") first = token.parameter!;
    if (token.name === "par") indents.push(first);
  }
  return indents;
}
async function convert(input: Uint8Array, format: string, source = "odt") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${source}`, input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", format, `/input.${source}`], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${source}`), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

// Recorded WASM inputs cover three fonts, direct/named/default inheritance,
// and an explicit zero reset between indented paragraphs.
for (const {file, first} of recorded.body) for (const format of ["docx", "rtf"]) {
  it(`exports body first-line and hanging indents: ${file} -> ${format}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-export-first-indent/${file}`, import.meta.url)));
    const output = await convert(input, format);
    const expected = [first * 20, 0, first * 20];
    if (format === "docx") {
      const xml = readZipArchiveEntries(output).get("word/document.xml")!;
      assert.deepEqual(indents(xml), expected.map(String));
      const nodes = [...elements(parseXml(new TextDecoder().decode(xml)))];
      assert.equal(nodes.filter(n => n.localName === "br").length, 3);
      const font = file.includes("arial") ? "Arial" : file.includes("times") ? "Times New Roman" : "Courier New";
      assert.ok(nodes.filter(n => n.localName === "rFonts").every(n => n.attributes.some(a => a.localName === "ascii" && a.value === font)));
      assert.ok(nodes.filter(n => n.localName === "sz").every(n => n.attributes.some(a => a.localName === "val" && a.value === "36")));
      assert.ok(nodes.filter(n => n.localName === "color").every(n => n.attributes.some(a => a.localName === "val" && a.value === "3466A3")));
    } else assert.deepEqual(await rtfIndents(output), expected);
    if (format === "docx") {
      const pages = PdfDocument.load(await convert(output, "pdf", format)).extractPages();
      assert.equal(pages.length, 1);
      const lines = pages[0]!.blocks.flatMap(block => block.lines);
      for (const line of lines) {
        const indented = line.text.startsWith("First marker") || line.text.startsWith("Resume marker");
        assert.ok(Math.abs(line.bbox[0] - (54.1 + (indented ? first : 0))) < 0.15, line.text);
      }
    }
  });
}

for (const {file, first, lines: expected} of recorded.stories) {
  for (const format of ["pdf", "docx", "rtf"]) it(`retains header/footer first-line and hanging indents: ${file} -> ${format}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-export-first-indent/${file}`, import.meta.url)));
    const output = await convert(input, format);
    if (format === "docx") {
      const parts = readZipArchiveEntries(output);
      for (const kind of ["header", "footer"]) assert.deepEqual(indents(parts.get(`word/${kind}1.xml`)!), [String(first * 20)]);
    } else if (format === "rtf") {
      assert.deepEqual((await rtfIndents(output)).slice(0, 2), [first * 20, first * 20]);
    } else {
      const pages = PdfDocument.load(output).extractPages();
      assert.equal(pages.length, 3);
      for (const [page, content] of pages.entries()) {
        const lines = content.blocks.flatMap(block => block.lines);
        assert.ok(lines.some(line => line.text === `BODY ${page + 1}`));
        const stories = lines.filter(line => !line.text.startsWith("BODY"));
        assert.deepEqual(stories.map(line => line.text.trimEnd()), expected.map(line => line.text));
        // The separately owned 0.1pt paint offset does not affect first-line offsets.
        for (const [index, line] of stories.entries()) assert.ok(Math.abs(line.bbox[0] - expected[index]!.x) < 0.15);
      }
    }
  });
}

for (const format of ["docx", "rtf"]) for (const failure of ["input limit", "output limit", "cancel"]) {
  it(`preserves the source and previous ${format} on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-export-first-indent/arial-first24-direct.odt", import.meta.url)));
    const previous = new TextEncoder().encode("previous output"), reason = new Error("cancel conversion");
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, `/input.${format}`, previous);
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "/input.odt"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, `/input.${format}`), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
    } finally {await fs.destroy();}
  });
}
