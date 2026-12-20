import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const encoder = new TextEncoder();
function level(index: number, format: string, start: number | undefined, template = `%${index + 1}.`) {
  return `<w:lvl w:ilvl="${index}">${start === undefined ? "" : `<w:start w:val="${start}"/>`}<w:numFmt w:val="${format}"/><w:lvlText w:val="${template}"/><w:suff w:val="space"/></w:lvl>`;
}
function document(levels: string, overrides = "", items = [0, 0]) {
  const body = items.map((index, item) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${index}"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item${item + 1}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...docxMetadata,
    "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix,
    "word/numbering.xml": `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1">${levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${overrides}</w:num></w:numbering>`,
    "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>'
  }).map(([name, text]) => [name, encoder.encode(text)])));
}
async function convert(source: Uint8Array) {
  const original = source.slice(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  const text = PdfDocument.load(await readFuseFile(fs, "/out/input.pdf")).extractText().trim();
  const files = new Map([["/input.docx", source]]);
  const sync = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(sync.exitCode, 0, sync.stderr);
  assert.equal(PdfDocument.load(files.get("/input.pdf")!).extractText().trim(), text);
  assert.deepEqual(files.get("/input.docx"), original);
  await fs.destroy();
  return text;
}

for (const [format, normal, overridden] of [
  ["upperRoman", ["IV", "V"], ["VII", "VIII"]],
  ["lowerRoman", ["iv", "v"], ["vii", "viii"]],
  ["upperLetter", ["D", "E"], ["G", "H"]],
  ["lowerLetter", ["d", "e"], ["g", "h"]],
  ["decimal", ["4", "5"], ["7", "8"]]
] as const) for (const override of [false, true]) it(`preserves ${format} PDF markers with start${override ? "Override" : ""}`, async () => {
  const markers = override ? overridden : normal;
  assert.equal(await convert(document(level(0, format, 4, "(%1)."), override ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride>' : "")),
    `(${markers[0]}). Item1\n(${markers[1]}). Item2`);
});

for (const [format, start, markers] of [
  ["upperLetter", 26, ["Z", "AA", "BB"]], ["lowerLetter", 52, ["zz", "aaa", "bbb"]],
  ["upperRoman", 8, ["VIII", "IX", "X"]], ["lowerRoman", 39, ["xxxix", "xl", "xli"]],
  ["upperRoman", 399, ["CCCXCIX", "CD", "CDI"]], ["lowerRoman", 999, ["cmxcix", "m", "mi"]]
] as const) it(`preserves ${format} counter transitions at ${start}`, async () => {
  assert.equal(await convert(document(level(0, format, start), "", [0, 0, 0])), markers.map((marker, item) => `${marker}. Item${item + 1}`).join("\n"));
});

it("uses each referenced level's format and instance override, and restarts child counters", async () => {
  const levels = level(0, "decimal", 4) + level(1, "lowerLetter", 26, "%1.(%2)") + level(2, "lowerRoman", 9, "%1.%2.%3)");
  const override = `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/>${level(0, "upperRoman", 2)}</w:lvlOverride>`;
  assert.equal(await convert(document(levels, override, [0, 1, 1, 2, 0, 1])),
    "VII. Item1\nVII.(z) Item2\nVII.(aa) Item3\nVII.aa.ix) Item4\nVIII. Item5\nVIII.(z) Item6");
});

it("uses an unvisited parent level's start and format", async () => {
  assert.equal(await convert(document(level(0, "upperRoman", 4) + level(1, "upperLetter", 7, "%1.%2)"), "", [1, 1])), "IV.G) Item1\nIV.H) Item2");
});

it("inherits Roman numbering through paragraph styles", async () => {
  const entries = readZipArchiveEntries(document(level(0, "upperRoman", 3999)));
  const numbering = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  entries.set("word/document.xml", encoder.encode(new TextDecoder().decode(entries.get("word/document.xml")).replaceAll(numbering, '<w:pStyle w:val="Child"/>')));
  entries.set("word/styles.xml", encoder.encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Base"><w:pPr>${numbering}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`));
  assert.equal(await convert(createStoredZipArchive(Object.fromEntries(entries))), "MMMCMXCIX. Item1\nMMMM. Item2");
});

for (const [format, template, marker] of [["bullet", "•", "• "], ["none", "%1.", ""]] as const) it(`preserves ${format} marker ${template}`, async () => {
  assert.equal(await convert(document(level(0, format, 4, template))), `${marker}Item1\n${marker}Item2`);
});

for (const mode of ["cancel", "huge Roman start"]) it(`preserves source and destination on ${mode}`, async t => {
  const source = document(level(0, "upperRoman", mode === "cancel" ? 7 : Number.MAX_SAFE_INTEGER));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel numbering");
  await writeFuseFile(fs, "/input.docx", source);
  await writeFuseFile(fs, "/input.pdf", encoder.encode("saved"));
  let cancelled = false, stderr = "";
  if (mode === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "numFmt") { cancelled = true; controller.abort(reason); }
      return result;
    });
  }
  const execution = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
    filesystem: fs, signal: controller.signal,
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  if (mode === "cancel") {
    await assert.rejects(execution, error => error === reason);
    assert.equal(cancelled, true);
  } else {
    assert.equal((await execution).exitCode, 1);
    assert.ok(stderr.includes("Roman list number exceeds supported range"), stderr);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.pdf")), "saved");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});

it("starts omitted ancestors at zero and advances them after skipped levels", async () => {
  assert.equal(await convert(document(level(0, "decimal", undefined) + level(1, "decimal", 3, "%1.%2)"), "", [1, 1, 0, 1])),
    "0.3) Item1\n0.4) Item2\n1. Item3\n1.3) Item4");
});

it("uses zero for an unvisited referenced level with no authored start", async () => {
  assert.equal(await convert(document(level(0, "decimal", 9, "%1.%2)") + level(1, "decimal", undefined))),
    "9.0) Item1\n10.0) Item2");
});

it("preserves explicit zero ancestors, continuation and descendant restarts", async () => {
  assert.equal(await convert(document(level(0, "decimal", 0) + level(1, "decimal", 9, "%1.%2)"), "", [1, 1, 0, 1, 0])),
    "0.9) Item1\n0.10) Item2\n1. Item3\n1.9) Item4\n2. Item5");
});

it("applies an explicit zero override only once after a skipped ancestor", async () => {
  const override = '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="0"/></w:lvlOverride>';
  assert.equal(await convert(document(level(0, "decimal", 9) + level(1, "decimal", 1, "%1.%2)"), override, [1, 0, 0, 1, 0])),
    "0.1) Item1\n0. Item2\n1. Item3\n1.1) Item4\n2. Item5");
});
